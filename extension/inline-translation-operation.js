// One page visit's controls own preparation and the lifecycle around the Session and
// viewport. Only the Session admits, settles, applies and accounts for Semantic Blocks.
(function exposeInlineTranslationOperation(globalScope) {
  const sessions = globalScope.ChromeAiTranslatorInlineTranslationSession ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-translation-session') : null);
  const viewport = globalScope.ChromeAiTranslatorInlineViewport ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-viewport') : null);
  const diagnostics = globalScope.ChromeAiTranslatorInlineDiagnosticsProtocol ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-diagnostics-protocol') : null);
  const transport = globalScope.ChromeAiTranslatorInlineLocalDiagnosticTransport ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-local-diagnostic-transport') : null);
  const { getServiceFailureMessage, isServiceFailureCode } = globalScope.ChromeAiTranslatorDefaultModel ||
    (typeof module !== 'undefined' && module.exports ? require('./default-model') : {});
  const AUTH_MS = 5 * 60 * 1000;

  function formatProgress(counts, status) {
    return [
      status === 'stopped' ? 'Visible translation stopped' : 'Visible translation on',
      `Translated ${Number(counts.translated) || 0} · Partial ${Number(counts.partial) || 0} · Pending ${
        status === 'stopped' ? 0 : Number(counts.pending) || 0
      } · Changed ${Number(counts.changed) || 0} · Failed ${Number(counts.failed) || 0}`,
    ].join('\n');
  }

  function createInlineTranslationOperation({
    sendMessage,
    pickArticleRoot,
    viewportPlatform = globalThis,
    now = Date.now,
    crypto = globalThis.crypto,
    onChange = () => {},
    onSettings = () => {},
  }) {
    const session = sessions.createInlineTranslationSession();
    let authorizedUntil = 0;
    let preparation = null;
    let current = null;
    let workerOperationId = null;
    let endUnconfirmed = false;
    let progress = '';
    let error = '';
    let blockFeedback = '';
    const unconfirmed = 'The worker could not confirm that translation stopped.';

    function isCurrent(store) {
      return current === store && session.isCurrent(store.id);
    }

    function update() {
      const { counts, reason } = session.progress();
      progress = formatProgress(counts, session.status);
      blockFeedback = reason;
      onChange();
    }

    function reportFailure(failure, store) {
      if (!isCurrent(store)) return;
      error = failure?.message || String(failure);
      onChange();
    }

    function unavailable(store) {
      if (!isCurrent(store)) return;
      store.diagnosticsUnavailable = true;
      update();
    }

    function fileOutcomes(store, { runtimeOutcomes, releaseTokens }) {
      if (!runtimeOutcomes.length && !releaseTokens.length) return;
      sendMessage({
        type: diagnostics.messages.recordRuntime,
        operationId: store.id,
        outcomes: runtimeOutcomes,
        releaseTokens,
      }).then(response => {
        if (response?.ok !== true) unavailable(store);
      }, () => unavailable(store));
    }

    async function sendBatch(store, batch) {
      return sendMessage({
        type: 'TRANSLATE_VISIBLE_BLOCK_BATCH',
        operationId: store.id,
        settingsSnapshot: store.settings,
        records: batch.map(record => ({
          id: record.id, template: record.template, atoms: record.atoms,
          contract: record.contract, repair: record.repair,
        })),
      });
    }

    async function drain(store) {
      await Promise.resolve();
      while (isCurrent(store) && store.scanner.canDispatch() && session.canSubmit()) {
        const batch = session.takeBatch();
        if (batch.length) {
          sendBatch(store, batch).catch(() => null).then(response => {
            const settled = session.settle(batch, response);
            if (isCurrent(store)) {
              const service = store.settings.service;
              if (response?.ok === false) {
                store.serviceError = getServiceFailureMessage(service, response.error?.code);
              } else if (Array.isArray(response?.results)) {
                const failure = response.results.find(result => result?.disposition === 'reject' &&
                  isServiceFailureCode(service, result.terminalCode));
                if (failure) store.serviceError = getServiceFailureMessage(service, failure.terminalCode);
              }
              if (settled.diagnosticsUnavailable || response?.error?.diagnosticsUnavailable === true) {
                store.diagnosticsUnavailable = true;
              }
            }
            fileOutcomes(store, settled);
          }).catch(() => {}) // Filing failures cannot undo already settled Semantic Blocks.
            .finally(() => {
              if (!isCurrent(store)) return;
              update();
              drain(store).catch(failure => reportFailure(failure, store));
            });
        }
        store.transport.flush();
        update();
        if (!batch.length) return;
      }
    }

    function begin(settings) {
      current?.scanner.stop();
      current?.transport.stop();
      session.begin(settings);
      const store = { id: session.operationId, settings };
      current = store;
      workerOperationId = store.id;
      endUnconfirmed = false;
      error = '';
      blockFeedback = '';
      store.transport = transport.createInlineLocalDiagnosticTransport({
        outbox: session.outbox,
        operationId: store.id,
        settingsSnapshot: settings,
        sendMessage, crypto,
        setTimeout: (callback, delay) => viewportPlatform.setTimeout(callback, delay),
        clearTimeout: timer => viewportPlatform.clearTimeout(timer),
        onUnavailable: () => unavailable(store),
      });
      store.scanner = viewport.createInlineViewport({
        session, platform: viewportPlatform,
        onScan() {
          if (!isCurrent(store)) return;
          update();
          drain(store).catch(failure => reportFailure(failure, store));
        },
      });
      return store;
    }

    async function prepare(requested, confirmStart) {
      const response = await sendMessage({ type: 'GET_SETTINGS' });
      if (preparation !== requested) return;
      if (confirmStart && !(await confirmStart())) return;
      if (preparation !== requested) return;
      if (!response?.ok) throw new Error(response?.error?.message || 'Unable to load extension settings.');
      const settings = sessions.createSettingsSnapshot(response.settings);
      const openrouter = settings.service === 'openrouter';
      if (!(openrouter ? response.settings?.openrouterApiKey : response.settings?.apiKey)) {
        error = `Open Options and paste your ${openrouter ? 'OpenRouter' : 'OpenAI'} API key.`;
        return;
      }
      const root = pickArticleRoot();
      if (!root) throw new Error('No article content found.');
      const store = begin(settings);
      session.selectRoot(root, store.scanner.isEligibleElement);
      // Display settings have their own lifetime; content receives a separate snapshot.
      onSettings({ ...settings });
      store.scanner.start(root);
    }

    function start(confirmStart) {
      error = '';
      // An existing operation keeps its authorization even when the initial grant expires.
      if (session.status === 'active') {
        const root = pickArticleRoot();
        if (!root?.isConnected) {
          error = 'No article content found.';
          update();
          return;
        }
        if (session.selectRoot(root, current.scanner.isEligibleElement)) current.scanner.selectRoot(root);
        else current.scanner.rescan();
        update();
        return;
      }
      if (authorizedUntil <= now()) {
        error = 'Use the extension toolbar or shortcut first to authorize inline translation.';
        onChange();
        return;
      }
      const requested = preparation = {};
      onChange();
      prepare(requested, confirmStart).catch(failure => {
        if (preparation === requested) error = failure?.message || String(failure);
      }).finally(() => {
        if (preparation !== requested) return;
        preparation = null;
        onChange();
      });
    }

    async function endWorkerOperation(readerGesture) {
      const operationId = workerOperationId;
      if (operationId === null && !readerGesture && !endUnconfirmed) return;
      try {
        const response = await sendMessage({ type: 'END_INLINE_TRANSLATION_OPERATION', operationId,
          ...(readerGesture && { readerGesture }) });
        if (!response?.ok) throw new Error(unconfirmed);
      } catch (failure) {
        if (workerOperationId === operationId) {
          endUnconfirmed = true;
          onChange();
        }
        throw failure;
      }
      if (workerOperationId === operationId) {
        workerOperationId = null;
        if (endUnconfirmed) {
          endUnconfirmed = false;
          onChange();
        }
      }
    }

    function stop(readerGesture = false, departing = false) {
      preparation = null;
      if (departing) {
        authorizedUntil = 0;
        session.depart();
      } else session.stop();
      current?.scanner.stop();
      current?.transport.stop();
      if (departing) {
        current = null;
        error = '';
      }
      if (departing && session.status === 'original') {
        progress = '';
        blockFeedback = '';
        onChange();
      } else update();
      return endWorkerOperation(readerGesture);
    }

    return Object.freeze({
      authorize() { authorizedUntil = now() + AUTH_MS; },
      start, stop,
      depart: () => stop(false, true),
      restore(readerGesture = false) {
        preparation = null;
        current?.scanner.stop();
        session.restore();
        // Original text leaves the preceding transport to finish its own outbox/retry.
        // Its feedback ownership ends here; only Stop requests the final flush.
        current = null;
        progress = '';
        error = '';
        blockFeedback = '';
        onChange();
        return endWorkerOperation(readerGesture);
      },
      getStatus: () => ({
        status: session.status, progress,
        ...(preparation && session.status !== 'active' && { preparing: true }),
        error: [endUnconfirmed && unconfirmed, error, blockFeedback, current?.serviceError,
          current?.diagnosticsUnavailable && 'Diagnostics could not be saved.'].filter(Boolean).join('\n'),
        ...(endUnconfirmed && { endUnconfirmed }),
        ...(session.pendingRestoreCount && { pendingRestoreCount: session.pendingRestoreCount }),
      }),
    });
  }

  const api = { createInlineTranslationOperation };
  globalScope.ChromeAiTranslatorInlineTranslationOperation = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
