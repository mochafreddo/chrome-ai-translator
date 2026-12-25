(function initInlineTranslationSession(globalScope) {
  const inlineBlockCodec =
    globalScope.ChromeAiTranslatorInlineBlock ||
    (typeof module !== 'undefined' && module.exports
      ? require('./inline-block.js')
      : null);
  const inlineDiagnosticsProtocol =
    globalScope.ChromeAiTranslatorInlineDiagnosticsProtocol ||
    (typeof module !== 'undefined' && module.exports
      ? require('./inline-diagnostics-protocol.js')
      : null);
  const { DEFAULT_MODEL, getEffectiveModelSettings } =
    globalScope.ChromeAiTranslatorDefaultModel ||
    (typeof module !== 'undefined' && module.exports
      ? require('./default-model.js')
      : {});

  const INLINE_MAX_RECORDS = 500;
  const INLINE_BLOCK_BATCH_MAX_CHARS = 12000;
  const INLINE_BLOCK_SESSION_MAX_RECORD_COST = 150000;
  const INLINE_VIEWPORT_MAX_IN_FLIGHT = 2;

  const SETTINGS_DEFAULTS = Object.freeze({
    targetLanguage: 'Korean',
    tone: 'technical',
    model: DEFAULT_MODEL,
    reasoningEffort: 'none',
  });

  function createSettingsSnapshot(settings = {}) {
    const safe = settings || {};
    return {
      targetLanguage: String(safe.targetLanguage || SETTINGS_DEFAULTS.targetLanguage),
      tone: String(safe.tone || SETTINGS_DEFAULTS.tone),
      ...getEffectiveModelSettings(safe),
    };
  }

  function getSettingsSignature(settings = {}) {
    return JSON.stringify(createSettingsSnapshot(settings));
  }

  function isTranslatedState(state) {
    return state === 'translated' || state === 'translated_with_warning';
  }

  const { validateSourceTemplate } = globalScope.ChromeAiTranslatorInlineTemplate ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-template.js') : {});
  const { measureRecord } =
    globalScope.ChromeAiTranslatorInlineRequest ||
    (typeof module !== 'undefined' && module.exports ? require('./inline-request.js') : {});

  function createOperation(
    operationId,
    translationCache = null,
    translationSettings = null,
    session
  ) {
    const settingsSnapshot = translationSettings
      ? createSettingsSnapshot(translationSettings)
      : null;
    return {
      operationId,
      session,
      byBlock: new WeakMap(),
      responsiveByLabel: new WeakMap(),
      deferredTranslations: new WeakMap(),
      records: [],
      queue: [],
      inFlight: 0,
      nextBlockId: 0,
      localDiagnostics: [],
      translationByOriginal: translationCache instanceof Map ? translationCache : new Map(),
      stopped: false,
      translationSettingsSignature: settingsSnapshot
        ? getSettingsSignature(settingsSnapshot)
        : null,
    };
  }

  function queueLocalDiagnostic(operation, code, evidence = {}, localRejection = null) {
    const sanitizedRejection = inlineDiagnosticsProtocol.serializeLocalRejection(localRejection);
    operation.localDiagnostics.push({
      code,
      evidence,
      ...(sanitizedRejection ? { localRejection: sanitizedRejection } : {}),
    });
  }

  function hasSettingsSignatureMismatch(operation, record) {
    const operationSignature = operation?.translationSettingsSignature || '';
    const recordSignature = record?.translationSettingsSignature || '';
    if (!operationSignature && !recordSignature) return false;
    return operationSignature !== recordSignature;
  }

  function stampRecordSettings(operation, record) {
    if (operation?.translationSettingsSignature && record) {
      record.translationSettingsSignature = operation.translationSettingsSignature;
    }
    return record;
  }

  function createRecord(operation, blockElement) {
    const record = {
      id: `b${Number(operation.operationId) || 0}-${operation.nextBlockId + 1}`,
      blockElement,
      state: 'original',
      operationId: operation.operationId,
      pageChangeRetryCount: 0,
      repair: null,
    };
    operation.nextBlockId += 1;
    stampRecordSettings(operation, record);
    operation.byBlock.set(blockElement, record);
    operation.records.push(record);
    return record;
  }

  function indexResponsiveLabels(operation, record) {
    const { snapshot } = record;
    for (const { hidden, visible } of snapshot.responsiveLabels) {
      operation.responsiveByLabel.set(hidden, { record, snapshot, wasHidden: true, counterpart: visible });
      operation.responsiveByLabel.set(visible, { record, snapshot, wasHidden: false, counterpart: hidden });
    }
  }

  function createQueuedRecordFromSerialized(operation, blockElement, serialized, options = {}) {
    const record = Object.assign(options.record || createRecord(operation, blockElement), {
      template: serialized.template,
      atoms: serialized.atoms,
      contract: serialized.contract,
      snapshot: serialized.snapshot,
      cacheKey: `block:${serialized.cacheKey}`,
      pageChangeRetryCount: Number(options.pageChangeRetryCount) || 0,
      retryOf: options.retryOf || null,
      repair: options.repair || null,
      state: 'queued',
      code: null,
    });
    indexResponsiveLabels(operation, record);
    return record;
  }

  function cacheTranslation(operation, record) {
    if (
      !operation?.translationByOriginal ||
      !isTranslatedState(record?.state) ||
      !record.cacheKey ||
      typeof record.translatedTemplate !== 'string' ||
      hasSettingsSignatureMismatch(operation, record)
    ) {
      return false;
    }
    operation.translationByOriginal.set(record.cacheKey, {
      codecVersion: inlineBlockCodec.CODEC_VERSION,
      translatedTemplate: record.translatedTemplate,
      state: record.state,
      code: record.code || null,
      attemptCount: Math.min(2, Math.max(1, Number(record.attemptCount) || 1)),
    });
    return true;
  }

  function applyCachedTranslation(operation, record) {
    const cached = operation?.translationByOriginal?.get(record?.cacheKey);
    if (
      cached?.codecVersion !== inlineBlockCodec.CODEC_VERSION ||
      typeof cached?.translatedTemplate !== 'string'
    ) {
      return false;
    }
    const applied = inlineBlockCodec.applyTranslatedTemplate(record.snapshot, cached.translatedTemplate);
    if (!applied.ok) return false;
    record.state = cached.state === 'translated_with_warning'
      ? 'translated_with_warning'
      : 'translated';
    record.code = record.state === 'translated_with_warning'
      ? cached.code || 'quality.target_language_uncertain'
      : null;
    record.attemptCount = Math.min(2, Math.max(1, Number(cached.attemptCount) || 1));
    record.translatedTemplate = cached.translatedTemplate;
    return true;
  }

  function clearBlockRecord(operation, blockElement) {
    const record = operation.byBlock.get(blockElement);
    if (record) {
      record.state = 'original';
      record.code = null;
      operation.byBlock.delete(blockElement);
    }
  }

  function skipPreservedOnlyBlock(operation, blockElement) {
    if (!inlineBlockCodec.isPreservedOnlyBlock(blockElement) || !isWithinSelectedRoot(operation, blockElement)) {
      return false;
    }
    clearBlockRecord(operation, blockElement);
    return true;
  }

  function needsResponsiveRefresh(record, readStyle) {
    const { snapshot } = record;
    return record.responsiveChanged || (snapshot.responsiveLabels.length > 0 &&
      (!inlineBlockCodec.matchesAppliedGraph(snapshot) || inlineBlockCodec.hasResponsiveVisibilityChange(snapshot, readStyle)));
  }

  function admitBlock(operation, blockElement, revisitInitialRejections, readStyle) {
    if (!operation?.byBlock || !blockElement?.isConnected || !inlineBlockCodec) {
      return null;
    }
    const existing = operation.byBlock.get(blockElement);
    if (existing?.state === 'translating') return null;
    let queuePosition = -1;
    if (existing?.state === 'queued') {
      if (existing.retryOf || inlineBlockCodec.matchesOriginalOwnership(existing.snapshot)) return null;
      queuePosition = operation.queue.indexOf(existing);
      operation.queue.splice(queuePosition, 1);
      existing.state = 'original';
    }
    if (isTranslatedState(existing?.state)) {
      if (needsResponsiveRefresh(existing, readStyle)) {
        if (!inlineBlockCodec.restoreBlock(existing.snapshot).ok) {
          existing.responsiveChanged = true;
          return null;
        }
        existing.responsiveChanged = false;
        existing.state = 'original';
      } else if (inlineBlockCodec.matchesAppliedGraph(existing.snapshot)) return null;
    }
    if (skipPreservedOnlyBlock(operation, blockElement)) return null;
    const recoverableRejection = existing?.state === 'failed' &&
      existing.code === 'runtime.unsupported_block' &&
      (existing.snapshot || revisitInitialRejections);
    if (recoverableRejection && !revisitInitialRejections && existing.snapshot &&
        inlineBlockCodec.matchesOriginalOwnership(existing.snapshot)) return null;
    if (existing) {
      if (queuePosition < 0 && existing.state === 'original' && !existing.retryOf && existing.operationId === operation.operationId &&
        inlineBlockCodec.matchesOriginalOwnership(existing.snapshot)) {
        existing.state = 'queued';
        if (applyCachedTranslation(operation, existing)) return null;
        operation.queue.push(existing);
        return existing;
      }
      if (isTranslatedState(existing.state)) {
        existing.state = 'stale';
        existing.code = 'runtime.page_changed';
        operation.byBlock.delete(blockElement);
      } else if (existing.state === 'stale' || (existing.state === 'failed' && !recoverableRejection)) {
        return null;
      }
    }

    const reusable = existing?.operationId === operation.operationId && !existing.retryOf &&
      (existing.state === 'original' || recoverableRejection);
    const serialized = inlineBlockCodec.serializeBlock(blockElement);
    if (!serialized.ok) {
      if (serialized.localRejection?.reason === 'empty_content') {
        clearBlockRecord(operation, blockElement);
        return null;
      }
      if (recoverableRejection) return null;
      const failedRecord = reusable ? existing : createRecord(operation, blockElement);
      failedRecord.state = 'failed';
      failedRecord.code = 'runtime.unsupported_block';
      queueLocalDiagnostic(operation, failedRecord.code, {}, serialized.localRejection);
      return failedRecord;
    }
    const record = createQueuedRecordFromSerialized(operation, blockElement, serialized, {
      record: reusable ? existing : null,
    });
    if (applyCachedTranslation(operation, record)) return null;
    if (queuePosition < 0) operation.queue.push(record);
    else operation.queue.splice(queuePosition, 0, record);
    return record;
  }

  function canSubmit(operation) {
    if (!operation?.articleRoot) return true;
    if (!operation.articleRoot.isConnected) operation.rootDetached = true;
    return !operation.rootDetached;
  }

  function isEligibleBlock(operation, block, candidate = null) {
    return block?.isConnected && isWithinSelectedRoot(operation, block) &&
      (!operation.isEligibleElement || operation.isEligibleElement(block, candidate));
  }

  function isWithinSelectedRoot(operation, block) {
    if (!canSubmit(operation)) return false;
    if (!operation?.articleRoot) return true;
    for (let node = block; node; node = node.parentNode) {
      if (node === operation.articleRoot) return true;
    }
    return false;
  }

  function takeBatch(operation) {
    if (!operation || operation.stopped || !canSubmit(operation) || operation.inFlight >= INLINE_VIEWPORT_MAX_IN_FLIGHT) {
      return [];
    }
    const limit = INLINE_BLOCK_BATCH_MAX_CHARS;
    const batch = [];
    let batchCost = 0;

    while (operation.queue.length) {
      if (batch.length >= INLINE_MAX_RECORDS) break;
      const record = operation.queue[0];
      const eligible = isEligibleBlock(operation, record.blockElement);
      if (eligible && skipPreservedOnlyBlock(operation, record.blockElement)) {
        operation.queue.shift();
        continue;
      }
      if (!eligible || !inlineBlockCodec.matchesOriginalOwnership(record.snapshot)) {
        operation.queue.shift();
        record.state = record.retryOf ? 'stale' : 'original';
        record.code = record.retryOf ? 'runtime.page_changed' : null;
        continue;
      }
      const { actualCost: cost, reservedCost } = measureRecord(record);
      if (cost > limit || reservedCost > limit) {
        operation.queue.shift();
        record.state = 'failed';
        record.code = 'runtime.block_too_large';
        queueLocalDiagnostic(operation, record.code, {
          recordCost: cost > limit ? cost : reservedCost,
          limit,
        });
        continue;
      }
      if (operation.session.spent + cost > INLINE_BLOCK_SESSION_MAX_RECORD_COST) {
        operation.queue.shift();
        record.state = 'failed';
        record.code = 'runtime.session_too_large';
        queueLocalDiagnostic(operation, record.code, {
          recordCost: cost,
          sessionCost: operation.session.spent,
          limit: INLINE_BLOCK_SESSION_MAX_RECORD_COST,
        });
        continue;
      }
      if (batch.length && batchCost + reservedCost > limit) break;
      if (!validateSourceTemplate(record.template, record.contract).ok) {
        operation.queue.shift();
        record.state = 'failed';
        record.code = 'runtime.unsupported_block';
        queueLocalDiagnostic(operation, record.code);
        continue;
      }

      operation.queue.shift();
      record.state = 'translating';
      batch.push(record);
      batchCost += reservedCost;
      operation.session.charge(cost);
      if (batchCost >= limit) break;
    }
    if (batch.length) operation.inFlight += 1;
    return batch;
  }

  function queuePageChangeRetry(operation, parentRecord) {
    if (
      !operation ||
      operation.stopped ||
      !isEligibleBlock(operation, parentRecord?.blockElement) ||
      operation.byBlock?.get(parentRecord.blockElement) !== parentRecord
    ) {
      return null;
    }
    const pageChangeRetryCount = Number(parentRecord.pageChangeRetryCount) || 0;
    if (pageChangeRetryCount >= 1) return null;

    const serialized = inlineBlockCodec.serializeBlock(parentRecord.blockElement);
    if (!serialized.ok) return null;
    const retryRecord = createQueuedRecordFromSerialized(
      operation,
      parentRecord.blockElement,
      serialized,
      { pageChangeRetryCount: pageChangeRetryCount + 1, retryOf: parentRecord.id, repair: null }
    );
    parentRecord.supersededByRetryId = retryRecord.id;
    if (!applyCachedTranslation(operation, retryRecord)) {
      operation.queue.push(retryRecord);
    }
    return retryRecord;
  }

  function applyResults(records, results, operationId, operation = null) {
    const byId = new Map((results || []).map((result) => [result.id, result]));
    const runtimeOutcomes = [];

    function fileRuntimeOutcome(record) {
      runtimeOutcomes.push({
        code: record.code,
        correlationToken: record.correlationToken,
      });
    }

    function markChanged(record) {
      record.state = 'stale';
      record.code = 'runtime.page_changed';
      if (queuePageChangeRetry(operation, record)) {
        return;
      }
      fileRuntimeOutcome(record);
    }

    function failApplication(record, codecCode) {
      record.state = 'failed';
      record.code = `runtime.${codecCode || 'apply_failed'}`;
      fileRuntimeOutcome(record);
    }

    for (const record of records || []) {
      const result = byId.get(record.id);
      if (record.operationId !== operationId) {
        continue;
      }
      record.correlationToken = result?.correlationToken || null;
      if (skipPreservedOnlyBlock(operation, record.blockElement)) continue;
      if (!result) {
        record.state = 'failed';
        record.code = 'runtime.request_failed';
        continue;
      }
      if (!isEligibleBlock(operation, record.blockElement)) {
        record.state = 'stale';
        record.code = 'runtime.page_changed';
        fileRuntimeOutcome(record);
        continue;
      }
      if (result.disposition === 'reject' || typeof result.template !== 'string') {
        if (!inlineBlockCodec.matchesOriginalOwnership(record.snapshot)) {
          markChanged(record);
          continue;
        }
        record.state = 'failed';
        record.code = result.terminalCode || 'runtime.request_failed';
        record.attemptCount = result.attemptCount || 1;
        continue;
      }

      const applied = inlineBlockCodec.applyTranslatedTemplate(record.snapshot, result.template);
      if (!applied.ok) {
        if (applied.errorCode === 'block_changed') markChanged(record);
        else failApplication(record, applied.errorCode);
        continue;
      }

      record.state = result.disposition === 'apply_with_warning'
        ? 'translated_with_warning'
        : 'translated';
      record.code = result.terminalCode ||
        (record.state === 'translated_with_warning' ? 'quality.target_language_uncertain' : null);
      record.attemptCount = result.attemptCount || 1;
      record.translatedTemplate = result.template;
      stampRecordSettings(operation, record);
      cacheTranslation(operation, record);
    }
    return runtimeOutcomes;
  }

  function failBatch(records, operation) {
    for (const record of records || []) {
      if (record.operationId === operation.operationId && record.state === 'translating' &&
        !skipPreservedOnlyBlock(operation, record.blockElement)) {
        record.state = 'failed';
        record.code = 'runtime.request_failed';
      }
    }
  }

  function chargeRepairs(session, records, response) {
    if (!response?.ok || !Array.isArray(response.results)) return;
    const byId = new Map(response.results.map((result) => [result?.id, result]));
    for (const record of records) {
      const result = byId.get(record.id);
      if (Number(result?.attemptCount) === 2) {
        const { actualCost: sourceCost } = measureRecord(record);
        const reportedCost = result.repairRecordCost;
        const hasReportedCost = Object.prototype.hasOwnProperty.call(result, 'repairRecordCost');
        const validReportedCost = typeof reportedCost === 'number' &&
          Number.isFinite(reportedCost) && Number.isInteger(reportedCost) &&
          reportedCost >= sourceCost && reportedCost <= INLINE_BLOCK_BATCH_MAX_CHARS;
        session.charge(!hasReportedCost ? sourceCost : validReportedCost
          ? reportedCost
          : INLINE_BLOCK_BATCH_MAX_CHARS);
      }
    }
  }

  function findRecordById(operation, id) {
    if (!id) return null;
    return (operation?.records || []).find((record) => record?.id === id) || null;
  }

  function clearRetrySupersession(operation, retryRecord) {
    if (!retryRecord?.retryOf) return false;
    const parent = findRecordById(operation, retryRecord.retryOf);
    if (!parent || parent.supersededByRetryId !== retryRecord.id) return false;
    delete parent.supersededByRetryId;
    return true;
  }

  function orderPending(operation) {
    const positions = [];
    const firstAttempts = [];
    for (const [index, record] of operation.queue.entries()) {
      if (record.retryOf || !record.blockElement.isConnected || !isWithinSelectedRoot(operation, record.blockElement)) continue;
      positions.push(index);
      firstAttempts.push(record);
    }
    const preceding = 2;
    const following = 4;
    firstAttempts.sort((left, right) => {
      const order = left.blockElement.compareDocumentPosition(right.blockElement);
      if (order & preceding) return 1;
      if (order & following) return -1;
      return 0;
    });
    positions.forEach((position, index) => { operation.queue[position] = firstAttempts[index]; });
  }

  function resetQueuedFirstAttempts(operation) {
    if (!operation?.queue?.length) return;

    const retained = [];
    for (const record of operation.queue) {
      if (record?.state === 'queued' && !record.retryOf) {
        record.state = 'original';
      } else {
        retained.push(record);
      }
    }
    operation.queue = retained;
  }

  function stopOperation(operation) {
    for (const record of operation.records) {
      if (record?.retryOf && (record.state === 'queued' || record.state === 'translating')) {
        clearRetrySupersession(operation, record);
      }
    }
    resetQueuedFirstAttempts(operation);
    operation.stopped = true;
    operation.queue = [];
  }

  function getStatusCounts(records) {
    const counts = { translated: 0, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 };
    for (const record of records || []) {
      if (record.responsiveChanged) {
        counts.changed += 1;
        continue;
      }
      if (record.state === 'translated') counts.translated += 1;
      if (record.state === 'translated_with_warning') counts.partial += 1;
      if (record.state === 'queued' || record.state === 'translating') {
        counts.pending += 1;
      }
      if (record.state === 'stale' && !record.supersededByRetryId) {
        counts.changed += 1;
      }
      if (record.state === 'failed' && !record.supersededByRetryId) {
        if (record.code === 'runtime.unsupported_block') counts.unsupported += 1;
        else counts.failed += 1;
      }
    }
    return counts;
  }

  const RUNTIME_CODE_CATEGORIES = Object.freeze({
    'runtime.page_changed': 'page_changed',
    'runtime.apply_failed': 'application_failed',
    'runtime.unsupported_block': 'unsupported_block',
    'runtime.block_too_large': 'block_too_large',
    'runtime.session_too_large': 'session_too_large',
  });

  const TERMINAL_REASON_CATEGORIES = Object.freeze([
    {
      key: 'target_language_missing',
      message: 'Translation failed ({count}): The model did not return the target language, so the original was kept.',
    },
    {
      key: 'residual_source_prose',
      message: 'Partial translation ({count}): Some source-language prose remained after one repair attempt.',
    },
    {
      key: 'protected_structure',
      message: 'Translation failed ({count}): Protected page structure could not be preserved, so the original was kept.',
    },
    {
      key: 'malformed_response',
      message: 'Translation failed ({count}): The model response was malformed or incomplete.',
    },
    {
      key: 'application_failed',
      message: 'Translation failed ({count}): The page rejected the translated update, so the original was kept.',
    },
    {
      key: 'unsupported_block',
      message: 'Unsupported ({count}): The page structure prevented safe translation. The original text was kept and no translation request was sent for this content.',
    },
    {
      key: 'block_too_large',
      message: 'Translation failed ({count}): This page block exceeds the 12,000-character request limit, so no request was sent.',
    },
    {
      key: 'session_too_large',
      message: 'Translation failed ({count}): The visible translation reached this page visit\'s limit, so no request was sent. Reload the page to continue.',
    },
    {
      key: 'page_changed',
      message: 'Changed ({count}): Page changed before translation could be applied.',
    },
    {
      key: 'request_failed',
      message: 'Translation failed ({count}): The translation request could not be completed.',
    },
  ]);

  function getTerminalReasonCategory(record) {
    if (record?.responsiveChanged) return 'page_changed';
    if (
      !record ||
      record.supersededByRetryId ||
      !['translated_with_warning', 'failed', 'stale'].includes(record.state)
    ) {
      return '';
    }
    const code = String(record.code || '');
    if (code === 'quality.target_language_missing') {
      return 'target_language_missing';
    }
    if (record.state === 'translated_with_warning') {
      return 'residual_source_prose';
    }
    if (code.startsWith('structure.')) {
      return 'protected_structure';
    }
    if (code.startsWith('protocol.') || code === 'quality.unexpected_newline_escape') {
      return 'malformed_response';
    }
    return RUNTIME_CODE_CATEGORIES[code] || 'request_failed';
  }

  function getTerminalFeedback(records) {
    const counts = new Map();
    for (const record of records || []) {
      const category = getTerminalReasonCategory(record);
      if (category) counts.set(category, (counts.get(category) || 0) + 1);
    }
    const failures = [];
    const details = [];
    let warning = '';
    for (const { key, message } of TERMINAL_REASON_CATEGORIES) {
      const count = counts.get(key);
      if (!count) continue;
      const text = message.replace('{count}', `${count} ${count === 1 ? 'block' : 'blocks'}`);
      if (key === 'unsupported_block' || key === 'page_changed') details.push(text);
      else if (key === 'residual_source_prose') warning = text;
      else failures.push(text);
    }
    return {
      reason: failures.join('\n'),
      ...(warning && { warning }),
      ...(details.length && { details: details.join('\n') }),
    };
  }

  function createSessionBudget() {
    let spent = 0;
    return {
      get spent() { return spent; },
      charge(cost) { spent += cost; },
    };
  }

  function createInlineTranslationSession() {
    let status = 'original';
    let operationId = 0;
    let budget = createSessionBudget();
    const batchBudgets = new WeakMap();
    const cacheBySettings = new Map();
    let translatedRecords = [];
    const pendingRestores = new Map();
    let session;
    let operation = null;

    function keepTranslated() {
      const seen = new Set(translatedRecords);
      for (const record of operation.records) {
        if (isTranslatedState(record?.state) && !seen.has(record)) {
          translatedRecords.push(record);
          seen.add(record);
        }
      }
    }

    function getCacheBucket(signature) {
      let cache = cacheBySettings.get(signature);
      if (!cache) {
        cache = new Map();
        cacheBySettings.set(signature, cache);
      }
      return cache;
    }

    function isCurrent(id) {
      return (
        status === 'active' &&
        operationId === id &&
        operation.operationId === id &&
        !operation.stopped
      );
    }

    function restorePriorTranslation(record) {
      if (!inlineBlockCodec.restoreBlock(record.snapshot).ok) return false;
      const block = record.snapshot.blockElement;
      record.state = 'original';
      pendingRestores.delete(block);
      operation.byBlock.delete(block);
      return true;
    }

    function carryTranslation(record) {
      operation.byBlock.set(record.snapshot.blockElement, record);
      operation.records.push(record);
      indexResponsiveLabels(operation, record);
    }

    // A previous translation is carried or restored according to its settings and DOM
    // ownership. A detached block is checked when discovery sees it again.
    function begin(settings) {
      keepTranslated();
      const signature = getSettingsSignature(settings);
      operationId += 1;
      status = 'active';
      operation = createOperation(operationId, getCacheBucket(signature), settings, budget);
      for (const record of translatedRecords) {
        const blockElement = record.snapshot?.blockElement;
        if (!blockElement || !isTranslatedState(record.state)) continue;
        if (!blockElement.isConnected) {
          operation.deferredTranslations.set(blockElement, record);
          continue;
        }
        if (pendingRestores.get(blockElement) === record) operation.byBlock.set(blockElement, record);
        if (needsResponsiveRefresh(record)) {
          if (hasSettingsSignatureMismatch(operation, record) && restorePriorTranslation(record)) continue;
          carryTranslation(record);
          continue;
        }
        if (!inlineBlockCodec.matchesAppliedGraph(record.snapshot)) continue;
        if (hasSettingsSignatureMismatch(operation, record)) {
          if (restorePriorTranslation(record)) continue;
        } else if (inlineBlockCodec.matchesAppliedOwnership(record.snapshot)) {
          carryTranslation(record);
          continue;
        }
        operation.deferredTranslations.set(blockElement, record);
      }
      return operationId;
    }

    function stop() {
      stopOperation(operation);
      keepTranslated();
      if (status !== 'stopped') operationId += 1;
      status = 'stopped';
      return operationId;
    }

    // Puts back every block the visit translated, including those of earlier operations,
    // and returns each of the current operation's records to `original` with them. A block
    // the page has changed since is marked changed. Detached or hidden blocks stay pending.
    function restore() {
      const restoredBlocks = new Set();
      pendingRestores.clear();
      for (const record of new Set([...translatedRecords, ...operation.records])) {
        const blockElement = record.snapshot?.blockElement;
        if (
          blockElement &&
          isTranslatedState(record.state) &&
          !restoredBlocks.has(blockElement)
        ) {
          if (!blockElement.isConnected) {
            pendingRestores.set(blockElement, record);
            continue;
          }
          const result = inlineBlockCodec.restoreBlock(record.snapshot);
          if (!result.ok && (result.errorCode === 'restore_hidden' || record.snapshot.responsiveLabels.length)) {
            pendingRestores.set(blockElement, record);
            continue;
          }
          if (!result.ok) {
            record.state = 'stale';
            record.code = 'runtime.page_changed';
            continue;
          }
          restoredBlocks.add(blockElement);
        }
        record.state = 'original';
      }
      translatedRecords = [...pendingRestores.values()];
      status = 'original';
      operationId += 1;
      operation = createOperation(operationId, null, null, budget);
      return operationId;
    }

    // Pass the array returned by takeBatch so repairs charge the originating visit.
    // A stale batch can only return correlation tokens for release.
    function settle(batch, response) {
      const records = batch || [];
      const batchOperationId = records[0]?.operationId;
      const submittedBudget = batchBudgets.get(batch);
      if (submittedBudget) chargeRepairs(submittedBudget, records, response);
      if (!isCurrent(batchOperationId)) {
        return {
          runtimeOutcomes: [],
          releaseTokens: Array.isArray(response?.results)
            ? response.results.map((result) => result?.correlationToken).filter(Boolean)
            : [],
          diagnosticsUnavailable: false,
        };
      }
      operation.inFlight = Math.max(0, operation.inFlight - 1);
      if (!response?.ok || !Array.isArray(response.results)) {
        failBatch(records, operation);
        return { runtimeOutcomes: [], releaseTokens: [], diagnosticsUnavailable: false };
      }
      let runtimeOutcomes;
      try {
        runtimeOutcomes = applyResults(records, response.results, batchOperationId, operation);
      } catch {
        failBatch(records, operation);
        return { runtimeOutcomes: [], releaseTokens: [], diagnosticsUnavailable: false };
      }
      const runtimeTokens = new Set(runtimeOutcomes.map((outcome) => outcome.correlationToken));
      return {
        runtimeOutcomes,
        releaseTokens: records
          .map((record) => record.correlationToken)
          .filter((token) => token && !runtimeTokens.has(token)),
        diagnosticsUnavailable: response.results.some((result) => result?.diagnosticsUnavailable),
      };
    }

    function isUnsupportedBlock(block) {
      const record = operation.byBlock.get(block);
      return record?.state === 'failed' && record.code === 'runtime.unsupported_block';
    }

    session = Object.freeze({
      get status() {
        return status;
      },
      get operationId() {
        return operationId;
      },
      get pendingRestoreCount() {
        return [...pendingRestores.values()].filter(record => isTranslatedState(record.state)).length;
      },
      // The current operation's local diagnostics, oldest first. The content script's
      // send-and-retry loop takes them from the front.
      get outbox() {
        return operation.localDiagnostics;
      },
      isCurrent,
      canSubmit: () => isCurrent(operationId) && canSubmit(operation),
      pauseRoot() { operation.rootDetached = true; },
      selectRoot(root, isEligibleElement) {
        if (operation.articleRoot === root && !operation.rootDetached) return false;
        resetQueuedFirstAttempts(operation);
        operation.articleRoot = root;
        operation.isEligibleElement = isEligibleElement;
        operation.rootDetached = false;
        return true;
      },
      begin,
      stop,
      depart() {
        const departingWithTranslation = status !== 'original';
        stopOperation(operation);
        budget = createSessionBudget();
        cacheBySettings.clear();
        restore();
        if (departingWithTranslation) status = 'stopped';
      },
      restore,
      admit(blockElement, revisitInitialRejections, candidate, readStyle) {
        if (!isEligibleBlock(operation, blockElement, candidate)) return null;
        const pending = pendingRestores.get(blockElement);
        if (pending) {
          if (pending.snapshot.responsiveLabels.length || inlineBlockCodec.matchesAppliedGraph(pending.snapshot)) return null;
          pendingRestores.delete(blockElement);
        }
        const deferred = operation.deferredTranslations.get(blockElement);
        if (deferred && needsResponsiveRefresh(deferred, readStyle)) {
          operation.deferredTranslations.delete(blockElement);
          carryTranslation(deferred);
        } else if (deferred && inlineBlockCodec.matchesAppliedGraph(deferred.snapshot)) {
          if (hasSettingsSignatureMismatch(operation, deferred)) {
            if (!restorePriorTranslation(deferred)) return null;
          } else {
            if (inlineBlockCodec.matchesAppliedOwnership(deferred.snapshot)) {
              operation.deferredTranslations.delete(blockElement);
              carryTranslation(deferred);
            }
            return null;
          }
        }
        operation.deferredTranslations.delete(blockElement);
        return admitBlock(operation, blockElement, revisitInitialRejections, readStyle);
      },
      observeResponsiveLabel(node, display, readStyle) {
        const label = operation.responsiveByLabel.get(node);
        if (!label || label.wasHidden === (display === 'none')) return;
        const { record, snapshot, counterpart } = label;
        // The reader sees no change until the label that takes over is visible.
        if (display === 'none' && inlineBlockCodec.hasHiddenVisibility(counterpart, readStyle)) return;
        if (isTranslatedState(record.state) && record.snapshot === snapshot &&
            operation.byBlock.get(record.blockElement) === record) record.responsiveChanged = true;
      },
      isUnsupportedBlock,
      clearUnsupportedBlock(block) {
        if (isUnsupportedBlock(block)) clearBlockRecord(operation, block);
      },
      hasInitialRejections: () => operation.records.some(record =>
        record.state === 'failed' && record.code === 'runtime.unsupported_block' && !record.snapshot),
      takeBatch() {
        const batch = takeBatch(operation);
        if (batch.length) batchBudgets.set(batch, operation.session);
        return batch;
      },
      settle,
      orderPending: () => orderPending(operation),
      resetQueue: () => resetQueuedFirstAttempts(operation),
      progress: () => ({
        counts: getStatusCounts(operation.records),
        ...getTerminalFeedback(operation.records),
      }),
    });
    operation = createOperation(operationId, null, null, budget);
    return session;
  }

  const api = {
    SETTINGS_DEFAULTS,
    createSettingsSnapshot,
    getSettingsSignature,
    createInlineTranslationSession,
  };
  globalScope.ChromeAiTranslatorInlineTranslationSession = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
