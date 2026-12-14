const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { createBackgroundWorker } = require('../extension/background.js');
const { createInlineTranslationSession } = require('../extension/inline-translation-session.js');
const { createTestDocument, createReasoningFixture } = require('./inline-block.test.js');
const protocol = require('../extension/inline-diagnostics-protocol.js');
const diagnostics = require('../extension/translation-diagnostics.js');
const { activeVoiceFixture, preservedExpression } = require('./language-example-fixture.js');

const SETTINGS = { service: 'openai', model: 'gpt-5.4-mini', reasoningEffort: 'none', targetLanguage: 'Korean', tone: 'technical' };

function createWorker(answer, storageOptions = {}) {
  const stored = { settings: { ...SETTINGS, apiKey: 'synthetic-request-flow-key' } };
  if (storageOptions.failCleanup) stored.inlineTranslationLogs = [];
  const requests = [];
  const storageReads = [];
  const storageWrites = [];
  const worker = createBackgroundWorker({
    crypto: webcrypto,
    chrome: {
      webNavigation: { getFrame: async () => ({ documentId: 'document-71' }) },
      runtime: { getManifest: () => ({ version: 'test' }) },
      storage: { local: {
        ...(storageOptions.supportsGetKeys === false ? {} : { async getKeys() {
          if (storageOptions.failKeys) throw new Error('enumeration unavailable');
          return Object.keys(stored);
        } }),
        async get(keys) {
          storageReads.push(keys);
          return structuredClone(keys === null ? stored : Object.fromEntries(
            keys.filter(key => Object.hasOwn(stored, key)).map(key => [key, stored[key]])
          ));
        },
        async set(values) {
          const failedDetail = Object.values(values).some(run => run?.outcome === 'failed' && run.blocks.length);
          if (storageOptions.failFailedDetail && failedDetail) throw new Error('detail write failed');
          storageWrites.push(values);
          Object.assign(stored, values);
        },
        async remove(keys) {
          if (storageOptions.failCleanup) throw new Error('cleanup failed');
          for (const key of keys) delete stored[key];
        },
      } },
    },
    async fetch(url, options) {
      const body = JSON.parse(options.body);
      requests.push({ url, options, body });
      if (requests.length === storageOptions.rateLimitAttempt) {
        return { ok: false, status: 429, async json() { return {}; } };
      }
      const translations = answer(JSON.parse(body.input).records, requests.length)
        .map(item => ({ preservedExpressions: [], ...item }));
      return { ok: true, async json() {
        return { status: 'completed', output: [{ type: 'message', content: [
          { type: 'output_text', text: JSON.stringify({ translations }) },
        ] }] };
      } };
    },
  });
  return {
    requests,
    storageReads,
    storageWrites,
    send(message) {
      return new Promise(resolve => worker.handlers.onMessage(message, { tab: { id: 71 }, documentId: 'document-71', frameId: 0 }, resolve));
    },
  };
}

async function translateBatch(visit, worker) {
  const batch = visit.takeBatch();
  const response = await worker.send({
    type: 'TRANSLATE_VISIBLE_BLOCK_BATCH', records: batch,
    settingsSnapshot: SETTINGS, operationId: visit.operationId,
  });
  assert.equal(response.ok, true, JSON.stringify(response.error));
  const runtime = visit.settle(batch, response);
  const reported = await worker.send({ type: protocol.messages.recordRuntime, operationId: visit.operationId, ...runtime });
  assert.equal(reported.ok, true);
  return { batch, response };
}

exports.name = 'inline request flow';
exports.tests = [{
  name: 'repairs empty links and disclosure labels before applying any translated DOM',
  async fn() {
    for (const repair of [false, true]) {
      const { document, element, text } = createTestDocument();
      const link = element('a', element('strong', text('Read the guide')));
      link.setAttribute('href', '/guide');
      const summary = element('summary', text('Installation details'));
      const disclosureBlock = element('p', summary, text(' More context follows.'));
      const detail = element('details', disclosureBlock);
      detail.setAttribute('open', '');
      const block = element('p', link, text(' for more context.'));
      document.body.appendChild(block);
      document.body.appendChild(detail);
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      visit.admit(block);
      visit.admit(disclosureBlock);
      const worker = createWorker((records, attempt) => records.map(({ id, template }) => ({
        id, template: template.replace(/Read the guide|Installation details/g,
          () => repair && attempt === 2 ? '설치 안내' : '')
          .replace(' for more context.', ' 추가 설명입니다.')
          .replace('More context follows.', '추가 내용입니다.'),
      })));
      const { response } = await translateBatch(visit, worker);
      assert.equal(worker.requests.length, 2);
      assert.deepEqual(response.results.map(result => result.disposition), repair ? ['apply', 'apply'] : ['reject', 'reject']);
      assert.equal(link.textContent, repair ? '설치 안내' : 'Read the guide');
      assert.equal(summary.textContent, repair ? '설치 안내' : 'Installation details');
      assert.equal(block.childNodes[0], link);
      assert.equal(disclosureBlock.childNodes[0], summary);
    }
  },
}, {
  name: 'retains failed provider runs through detail and cleanup write failures',
  async fn() {
    const { document, element, text } = createTestDocument();
    const block = element('p', text('An ordinary sentence reaches the provider.'));
    document.body.appendChild(block);
    for (const failFailedDetail of [true, false]) {
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      visit.admit(block);
      const worker = createWorker(null, { rateLimitAttempt: 1, failFailedDetail, failCleanup: !failFailedDetail });
      const response = await worker.send({ type: 'TRANSLATE_VISIBLE_BLOCK_BATCH',
        records: visit.takeBatch(), settingsSnapshot: SETTINGS, operationId: visit.operationId });
      assert.equal(response.ok, false);
      assert.equal(response.error.code, 'openai.rate_limit');
      assert.equal(response.error.diagnosticsUnavailable === true, failFailedDetail);
      const saved = worker.storageWrites.flatMap(Object.values)
        .filter(value => value?.schemaVersion === 3);
      assert.equal(saved.at(-1).runId, saved[0].runId);
      assert.equal(saved.at(-1).outcome, 'failed');
      assert.equal(saved.at(-1).summary.modelRequestAttempts, 1);
      assert.equal(saved.at(-1).blocks.length, failFailedDetail ? 0 : 1);
    }
  },
}, {
  name: 'keeps an OpenAI repair rate limit alongside an applied sibling through the worker',
  async fn() {
    const { document, element, text } = createTestDocument();
    const first = element('p', text('An ordinary sentence has an acceptable translation.'));
    const second = element('p', text('This ordinary sentence needs another translation attempt.'));
    document.body.appendChild(first);
    document.body.appendChild(second);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(first);
    visit.admit(second);
    const worker = createWorker(records => records.map(({ id, template }, index) =>
      ({ id, template: index === 0 ? '첫 문장의 번역입니다.' : template })), { rateLimitAttempt: 2 });
    const { response } = await translateBatch(visit, worker);
    assert.equal(worker.requests.length, 2);
    assert.deepEqual(response.results.map(item => [item.disposition, item.attemptCount, item.terminalCode]),
      [['apply', 1, null], ['reject', 2, 'openai.rate_limit']]);
    assert.equal(first.textContent, '첫 문장의 번역입니다.');
    assert.equal(second.textContent, 'This ordinary sentence needs another translation attempt.');
  },
}, {

  name: 'applies both Arena invocation phrases with Korean meanings and restores the article',
  async fn() {
    const source = 'To start, type "arena this" or say "throw it in the arena".';
    const template = '시작하려면 "arena this"(이것을 아레나에서 검토해)라고 입력하거나 "throw it in the arena"(아레나에 넣어 봐)라고 말하세요.';
    const { document, element, text } = createTestDocument();
    const paragraph = element('p', text(source));
    const original = paragraph.childNodes[0];
    document.body.appendChild(paragraph);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(paragraph);
    const worker = createWorker(records => records.map(({ id }) => ({ id, template, preservedExpressions: [
      preservedExpression(source, template, 'arena this', '이것을 아레나에서 검토해'),
      preservedExpression(source, template, 'throw it in the arena', '아레나에 넣어 봐'),
    ] })));
    const { response } = await translateBatch(visit, worker);
    assert.equal(response.results[0].disposition, 'apply');
    assert.equal(worker.requests.length, 1);
    assert.equal(paragraph.textContent, template);
    visit.restore();
    assert.equal(paragraph.textContent, source);
    assert.equal(paragraph.childNodes[0], original);
  },
}, {
  name: 'preserves repaired bilingual completion and warnings through Stop, cache, restore and private diagnostics',
  async fn() {
    const fixture = activeVoiceFixture();
    const { document, element, text } = createTestDocument();
    const blocks = ['completeMode', 'partialMode'].map(label => {
      const code = element('code', text(label));
      const block = element('p', element('em', text('Prefer active voice.')),
        text(`${fixture.source.slice('Prefer active voice.'.length)} Put the person performing the action first, so readers can immediately identify the subject and understand the sentence without reconstructing the relationship between the person and the action. See ./docs/guide.md. `), code);
      document.body.appendChild(block);
      return { block, code, originalText: block.textContent, originalNodes: [...block.childNodes] };
    });
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    blocks.forEach(({ block }) => visit.admit(block));
    const worker = createWorker((records, attempt) => records.map((record, index) => {
      const prefix = attempt === 1 ? fixture.template.replace('능동태를 쓰세요.', 'Prefer active voice.')
        : `수정한 예문: ${fixture.template}${index ? ' Prefer active voice.' : ''}`;
      const template = `${prefix} ./docs/guide.md ${record.atoms[0].token}`;
      return { id: record.id, template, preservedExpressions: fixture.preservedExpressions.map(item =>
        preservedExpression(record.template, template, item.source, item.meaning)) };
    }));
    const { batch, response } = await translateBatch(visit, worker);
    assert.equal(batch.length, 2);
    assert.equal(batch.every(record => record.contract.sourceSyntax.some(item => item.value === './docs/guide.md')), true);
    assert.deepEqual(response.results.map(result => result.disposition), ['apply', 'apply_with_warning']);
    assert.deepEqual(response.results.map(result => result.attemptCount), [2, 2]);
    assert.equal(response.results[1].terminalCode, 'quality.english_residue');
    assert.equal(worker.requests.length, 2);
    const writesAfterRepair = worker.storageWrites.length;
    const repairRecords = JSON.parse(worker.requests[1].body.input).records;
    repairRecords.forEach((record, index) => {
      assert.equal(record.template, batch[index].template);
      assert.deepEqual(record.repair.untranslatedPhrases, ['Prefer active voice']);
      assert.equal(record.repair.attempt, 1);
      assert.equal(response.results[index].repairRecordCost,
        record.template.length + JSON.stringify(record.atoms).length + JSON.stringify(record.repair).length);
    });
    for (const { body } of worker.requests) {
      assert.equal(body.store, false);
      assert.ok(body.input.length <= 12000);
      assert.equal(body.max_output_tokens, 4096);
    }
    const expectedText = blocks.map(({ code }, index) =>
      `수정한 예문: ${fixture.template}${index ? ' Prefer active voice.' : ''} ./docs/guide.md ${code.textContent}`);
    const expectedCounts = { translated: 1, partial: 1, pending: 0, changed: 0, unsupported: 0, failed: 0 };
    const assertApplied = () => {
      assert.deepEqual(blocks.map(({ block }) => block.textContent), expectedText);
      assert.deepEqual(visit.progress().counts, expectedCounts);
      blocks.forEach(({ block, code }) => assert.equal(block.childNodes.includes(code), true));
    };
    assertApplied();
    visit.stop();
    visit.begin(SETTINGS);
    blocks.forEach(({ block }) => assert.equal(visit.admit(block), null));
    assert.deepEqual(visit.takeBatch(), []);
    assertApplied();
    for (let reuse = 0; reuse < 2; reuse += 1) {
      visit.restore();
      blocks.forEach(({ block, originalText, originalNodes }) => {
        assert.equal(block.textContent, originalText);
        assert.deepEqual([...block.childNodes], originalNodes);
      });
      visit.begin(SETTINGS);
      blocks.forEach(({ block }) => assert.equal(visit.admit(block), null));
      assert.deepEqual(visit.takeBatch(), []);
      assertApplied();
    }
    assert.equal(worker.requests.length, 2);
    assert.equal(worker.storageWrites.length, writesAfterRepair);
    const saved = worker.storageWrites.flatMap(values => Object.values(values)).filter(value => value?.schemaVersion === 3);
    assert.equal(saved.at(-1).blocks.length, 2);
    assert.equal(saved.at(-1).summary.modelRequestAttempts, 2);
    assert.equal(saved.at(-1).summary.translatedBlocks, 1);
    assert.equal(saved.at(-1).summary.translatedWithWarningBlocks, 1);
    assert.equal(saved.at(-1).summary.repairAttemptedBlocks, 2);
    assert.equal(saved.at(-1).outcome, 'partial');
    for (const payload of [response, saved, diagnostics.exportDiagnostics(saved)]) {
      const json = JSON.stringify(payload);
      for (const privateValue of ['preservedExpressions', 'sourceStart', 'sourceEnd', 'outputStart', 'outputEnd', 'meaningStart', 'meaningEnd']) {
        assert.equal(json.includes(privateValue), false, privateValue);
      }
    }
    for (const payload of [saved, diagnostics.exportDiagnostics(saved)]) {
      const json = JSON.stringify(payload);
      for (const privateValue of [fixture.source, fixture.template, 'The report was written by Maya.', '마야가 보고서를 작성했다.',
        ...expectedText]) assert.equal(json.includes(privateValue), false, privateValue);
    }
    visit.restore();
    blocks.forEach(({ block, originalText, originalNodes }) => {
      assert.equal(block.textContent, originalText);
      assert.deepEqual([...block.childNodes], originalNodes);
    });
    visit.begin(SETTINGS);
    const charged = worker.requests.reduce((total, { body }) => total + JSON.parse(body.input).records.reduce(
      (cost, record) => cost + record.template.length + JSON.stringify(record.atoms).length + JSON.stringify(record.repair).length, 0), 0);
    let remaining = 150000 - charged;
    while (remaining > 0) {
      let cost = Math.min(4000, remaining);
      if (remaining > cost && remaining - cost < 26) cost -= 26;
      const block = element('p', text('x'.repeat(cost - 6)));
      document.body.appendChild(block);
      visit.admit(block);
      const spending = visit.takeBatch();
      assert.equal(spending.length, 1, 'cache reuse must not consume initial or repair record cost');
      visit.settle(spending, null);
      remaining -= cost;
    }
    const overflow = element('p', text('A final budget probe.'));
    document.body.appendChild(overflow);
    visit.admit(overflow);
    assert.deepEqual(visit.takeBatch(), []);
    assert.equal(visit.outbox.at(-1).code, 'runtime.session_too_large');
    assert.equal(visit.outbox.at(-1).evidence.sessionCost, 150000);
    assert.equal(worker.requests.length, 2);
  },
}, {
  name: 'keeps repaired bilingual answers behind structure, target-language and current page ownership checks',
  async fn() {
    const fixture = activeVoiceFixture();
    for (const failure of ['token', 'source syntax', 'target language', 'page change', 'stopped']) {
      const { document, element, text } = createTestDocument();
      const code = element('code', text('voiceMode'));
      const block = element('p', text(`${fixture.source} ./docs/guide.md `), code);
      document.body.appendChild(block);
      const originalText = block.textContent;
      const originalNodes = [...block.childNodes];
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      visit.admit(block);
      const batch = visit.takeBatch();
      const worker = createWorker((records, attempt) => records.map(record => {
        let template = `${fixture.template} ./docs/guide.md ${record.atoms[0].token}`;
        if (attempt === 1) template += ' Prefer active voice.';
        else if (failure === 'token') template = template.replace(record.atoms[0].token, '');
        else if (failure === 'source syntax') template = template.replace('./docs/guide.md', './docs/changed.md');
        else if (failure === 'target language') template = record.template;
        return { id: record.id, template, preservedExpressions: fixture.preservedExpressions.map(item =>
          preservedExpression(record.template, template, item.source, item.meaning)) };
      }));
      const response = await worker.send({ type: 'TRANSLATE_VISIBLE_BLOCK_BATCH', records: batch,
        settingsSnapshot: SETTINGS, operationId: visit.operationId });
      assert.equal(response.ok, true);
      assert.equal(worker.requests.length, 2);
      assert.equal(response.results[0].attemptCount, 2);
      if (failure === 'page change') code.childNodes[0].nodeValue = 'pageOwnedMode';
      if (failure === 'stopped') {
        visit.stop();
        visit.begin(SETTINGS);
      }
      const runtime = visit.settle(batch, response);
      const recorded = await worker.send({ type: protocol.messages.recordRuntime,
        operationId: batch[0].operationId, ...runtime });
      assert.equal(recorded.ok, true);
      assert.equal(block.textContent, failure === 'page change' ? originalText.replace('voiceMode', 'pageOwnedMode') : originalText);
      assert.deepEqual([...block.childNodes], originalNodes);
      if (failure === 'page change') {
        const retry = visit.takeBatch();
        assert.equal(retry.length, 1);
        assert.equal(retry[0].atoms[0].label, 'pageOwnedMode');
      } else if (failure === 'stopped') {
        assert.deepEqual(visit.takeBatch(), []);
        assert.deepEqual(runtime.runtimeOutcomes, []);
      } else {
        assert.equal(response.results[0].disposition, 'reject');
        assert.equal(Object.hasOwn(response.results[0], 'template'), false);
        assert.equal(response.results[0].terminalCode, {
          token: 'structure.token_missing', 'source syntax': 'structure.source_syntax_changed',
          'target language': 'quality.target_language_missing',
        }[failure]);
        assert.equal(visit.progress().counts.failed, 1);
      }
      visit.restore();
      assert.equal(block.childNodes.includes(code), true);
    }
  },
}, {
  name: 'applies synthetic active-voice examples through worker, Session, codec, cache and diagnostic export',
  async fn() {
    const fixture = activeVoiceFixture();
    const { document, element, text } = createTestDocument();
    const emphasis = element('em', text('Prefer active voice.'));
    const code = element('code', text('voiceMode'));
    const block = element('p', emphasis, text(fixture.source.slice('Prefer active voice.'.length)), text(' '), code);
    document.body.appendChild(block);
    const originalText = block.textContent;
    const originalNodes = [...block.childNodes];
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(block);
    const worker = createWorker(records => records.map(record => {
      const template = `${fixture.template} ${record.atoms.find(atom => atom.label === 'voiceMode').token}`;
      return { id: record.id, template, preservedExpressions: fixture.preservedExpressions.map(item =>
        preservedExpression(record.template, template, item.source, item.meaning)) };
    }));
    const { response } = await translateBatch(visit, worker);
    assert.equal(response.results[0].disposition, 'apply');
    assert.equal(response.results[0].attemptCount, 1);
    assert.equal(worker.requests.length, 1);
    assert.equal(worker.requests[0].body.store, false);
    assert.ok(worker.requests[0].body.input.length <= 12000);
    assert.equal(worker.requests[0].body.max_output_tokens, 4096);
    assert.equal(block.textContent, `${fixture.template} voiceMode`);
    assert.equal(block.childNodes.includes(code), true);
    assert.equal(code.textContent, 'voiceMode');
    assert.deepEqual(visit.progress().counts, { translated: 1, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 });
    const saved = worker.storageWrites.flatMap(values => Object.values(values)).filter(value => value?.schemaVersion === 3);
    assert.equal(saved.at(-1).blocks.length, 1);
    const exported = diagnostics.exportDiagnostics(saved);
    for (const payload of [saved, exported]) {
      const json = JSON.stringify(payload);
      for (const privateValue of [fixture.source, fixture.template, 'The report was written by Maya.', '마야가 보고서를 작성했다.',
        'preservedExpressions', 'sourceStart', 'outputStart', 'meaningStart']) assert.equal(json.includes(privateValue), false, privateValue);
    }
    visit.restore();
    assert.equal(block.textContent, originalText);
    assert.deepEqual([...block.childNodes], originalNodes);
    visit.begin(SETTINGS);
    visit.admit(block);
    assert.deepEqual(visit.takeBatch(), []);
    assert.equal(block.textContent, `${fixture.template} voiceMode`);
    assert.equal(block.childNodes.includes(code), true);
    assert.equal(worker.requests.length, 1);
    visit.restore();
    assert.equal(block.textContent, originalText);
    assert.deepEqual([...block.childNodes], originalNodes);
  },
}, {
  name: 'persists diagnostics with selective or legacy storage through public batch messages',
  async fn() {
    for (const supported of [false, true]) {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Read the guide carefully.'));
      document.body.appendChild(block);
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      visit.admit(block);
      const worker = createWorker(records => records.map(({ id }) => ({ id, template: '안내서를 주의 깊게 읽으세요.' })), {
        supportsGetKeys: supported,
      });
      await translateBatch(visit, worker);
      assert.equal(block.textContent, '안내서를 주의 깊게 읽으세요.');
      const reads = worker.storageReads.filter(keys => keys === null || keys.includes('inlineDiagnostics:v3:index'));
      assert.equal(reads.length, 2);
      if (supported) assert.ok(reads.every(keys => Array.isArray(keys) && keys.length === 4 && !keys.includes('settings')));
      else assert.deepEqual(reads, [null, null]);
      const saved = worker.storageWrites.flatMap(values => Object.values(values)).filter(value => value?.schemaVersion === 3);
      assert.deepEqual(saved.map(run => run.outcome), ['interrupted', 'done']);
      assert.equal(saved[1].summary.modelRequestAttempts, 1);
    }
  },
}, {
  name: 'applies a public batch result when diagnostic key enumeration fails',
  async fn() {
    const { document, element, text } = createTestDocument();
    const block = element('p', text('Read the guide carefully.'));
    document.body.appendChild(block);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(block);
    const worker = createWorker(records => records.map(({ id }) => ({ id, template: '안내서를 주의 깊게 읽으세요.' })), { failKeys: true });
    const { response } = await translateBatch(visit, worker);
    assert.equal(block.textContent, '안내서를 주의 깊게 읽으세요.');
    assert.equal(response.results[0].diagnosticsUnavailable, true);
    assert.equal(worker.requests.length, 1);
    assert.equal(worker.storageReads.includes(null), false);
  },
}, {
  name: 'repairs Korean phase references once and restores both complete and partial translations',
  async fn() {
    const source = 'After Phase A, review Phase E.';
    const initial = 'A 단계 후 Phase E를 검토하세요.';
    for (const [repaired, partial] of [['A 단계 후 E 단계를 검토하세요.', 0], [initial, 1]]) {
      const { document, element, text } = createTestDocument();
      const heading = element('h2', text('Phase A'));
      const paragraph = element('p', text(source));
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      for (const block of [heading, paragraph]) {
        document.body.appendChild(block);
        visit.admit(block);
      }
      const worker = createWorker((records, attempt) => records.map(({ id, template }) => {
        if (template === 'Phase A') return { id, template: 'A 단계' };
        return { id, template: attempt === 1 ? initial : repaired };
      }));
      const { response } = await translateBatch(visit, worker);
      assert.equal(worker.requests.length, 2);
      const records = JSON.parse(worker.requests[1].body.input).records;
      assert.deepEqual(records.map(record => record.repair.untranslatedPhrases), [['Phase E']]);
      assert.deepEqual(response.results.map(result => result.attemptCount), [1, 2]);
      assert.equal(heading.textContent, 'A 단계');
      assert.equal(paragraph.textContent, repaired);
      assert.equal(visit.progress().counts.partial, partial);
      assert.equal(visit.progress().counts.translated, 2 - partial);
      visit.restore();
      assert.equal(heading.textContent, 'Phase A');
      assert.equal(paragraph.textContent, source);
    }
  },
}, {
  name: 'characterizes Session to worker repair requests with quoted prose and cache restoration',
  async fn() {
    const cases = [
      ['Read the "Setup guide" section.', '"Setup guide" 절을 읽으세요.', '설정 안내 절을 읽으세요.', ['Setup guide']],
      ['Use the Spawned session block.', 'Spawned session 블록을 사용하세요.', '생성된 세션 블록을 사용하세요.', ['Spawned session']],
    ];
    const { document, element, text } = createTestDocument();
    const blocks = cases.map(([source]) => element('p', text(source)));
    blocks.forEach(block => document.body.appendChild(block));
    const originals = blocks.map(block => [...block.childNodes]);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    blocks.forEach(block => visit.admit(block));
    const worker = createWorker((records, attempt) => records.map((record, index) => ({
      id: record.id, template: cases[index][attempt === 1 ? 1 : 2],
    })));
    const { batch, response } = await translateBatch(visit, worker);
    assert.equal(batch.length, 2);
    assert.equal(worker.requests.length, 2);
    for (const [index, request] of worker.requests.entries()) {
      assert.equal(request.url, 'https://api.openai.com/v1/responses');
      assert.equal(request.options.headers.Authorization, 'Bearer synthetic-request-flow-key');
      assert.equal(request.body.store, false);
      assert.ok(request.body.input.length <= 12000);
      assert.deepEqual(JSON.parse(request.body.input).records, cases.map(([source, initial, , phrases], i) => ({
        id: batch[i].id, template: source, atoms: [], repair: index === 0 ? null : {
          attempt: 1, previousErrorCode: 'quality.english_residue', previousTemplate: initial, untranslatedPhrases: phrases,
        },
      })));
    }
    assert.deepEqual(response.results.map(result => result.attemptCount), [2, 2]);
    assert.equal(response.results.every(result => Number.isSafeInteger(result.repairRecordCost) && result.repairRecordCost > 35), true);
    assert.deepEqual(blocks.map(block => block.textContent), cases.map(values => values[2]));
    assert.deepEqual(visit.progress().counts, { translated: 2, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 });
    visit.restore();
    blocks.forEach((block, index) => {
      assert.equal(block.textContent, cases[index][0]);
      assert.deepEqual([...block.childNodes], originals[index]);
    });
    visit.begin(SETTINGS);
    blocks.forEach(block => visit.admit(block));
    assert.deepEqual(visit.takeBatch(), []);
    assert.deepEqual(blocks.map(block => block.textContent), cases.map(values => values[2]));
    assert.equal(worker.requests.length, 2);
    visit.restore();
  },
}];

exports.tests.push({
  name: 'reuses viewport admissions through worker translation, cache, Stop and Original text',
  async fn() {
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    const pending = createReasoningFixture();
    const translated = createReasoningFixture();
    const originalPending = [...pending.block.childNodes];
    const originalTranslated = [...translated.block.childNodes];
    const first = visit.admit(pending.block);
    visit.resetQueue();
    const worker = createWorker(records => records.map(record => ({
      id: record.id,
      template: record.template.replace('Reasoning models', '추론 모델')
        .replace(' like ', ' 예: ').replace(' use internal reasoning tokens.', ' 내부 추론 토큰을 사용합니다.'),
    })));
    visit.admit(translated.block);
    await translateBatch(visit, worker);
    assert.equal(visit.admit(pending.block), null);
    assert.deepEqual(visit.takeBatch(), []);
    assert.equal(worker.requests.length, 1);
    assert.deepEqual(visit.progress().counts, { translated: 2, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 });
    visit.stop();
    visit.begin(SETTINGS);
    assert.equal(visit.admit(pending.block), null);
    assert.deepEqual(visit.progress().counts, { translated: 2, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 });
    visit.restore();
    assert.deepEqual([...pending.block.childNodes], originalPending);
    assert.deepEqual([...translated.block.childNodes], originalTranslated);
    const uncached = createReasoningFixture();
    uncached.strong.childNodes[0].nodeValue = 'New reasoning models';
    visit.begin(SETTINGS);
    const admitted = visit.admit(uncached.block);
    visit.resetQueue();
    assert.equal(visit.admit(uncached.block).id, admitted.id);
    assert.notEqual(admitted.id, first.id);
    visit.stop();
    visit.begin(SETTINGS);
    const restarted = visit.admit(uncached.block);
    assert.notEqual(restarted.id, admitted.id);
    assert.deepEqual(visit.progress().counts, { translated: 0, partial: 0, pending: 1, changed: 0, unsupported: 0, failed: 0 });
  },
}, {
  name: 'exports unsupported prose as one local failure without a model request',
  async fn() {
    const { document, element, text } = createTestDocument();
    const block = element('p', text('Private introduction.'), element('private-widget', text('Private details.')));
    block.setAttribute('id', 'private-selector');
    document.body.appendChild(block);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(block);
    visit.admit(block);
    assert.deepEqual(visit.takeBatch(), []);
    assert.equal(visit.progress().counts.unsupported, 1);
    assert.equal(visit.progress().counts.failed, 0);
    const worker = createWorker(() => assert.fail('Unexpected model request'));
    assert.deepEqual(await worker.send({
      type: protocol.messages.recordLocal, operationId: visit.operationId,
      diagnosticBatchId: '11111111-1111-4111-8111-111111111111',
      settingsSnapshot: SETTINGS, diagnostics: visit.outbox,
    }), { ok: true });
    assert.equal(worker.requests.length, 0);
    const saved = worker.storageWrites.flatMap(Object.values).filter(value => value?.summary);
    const exported = diagnostics.exportDiagnostics(saved);
    assert.equal(exported.schemaVersion, 3);
    assert.equal(exported.runs.length, 1);
    const [run] = exported.runs;
    assert.equal(run.summary.failedBlocks, 1);
    assert.equal(run.summary.modelRequestAttempts, 0);
    assert.equal(run.blocks.length, 1);
    assert.equal(run.blocks[0].terminalCode, 'runtime.unsupported_block');
    assert.equal(run.blocks[0].timeline[0].stage, 'local_preflight');
    assert.deepEqual(run.blocks[0].localRejection, { reason: 'custom_element' });
    assert.doesNotMatch(JSON.stringify(exported), /private/i);
  },
}, {
  name: 'characterizes actual-cost worker admission separately from Session reservation',
  async fn() {
    const { document, element, text } = createTestDocument();
    const source = 'Read this guide carefully. '.repeat(240).trim();
    const block = element('p', text(source));
    document.body.appendChild(block);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    const record = visit.admit(block);
    assert.deepEqual(visit.takeBatch(), []);
    const diagnostic = visit.outbox.at(-1);
    assert.equal(diagnostic.code, 'runtime.block_too_large');
    assert.ok(diagnostic.evidence.recordCost > diagnostic.evidence.limit);
    assert.equal(Object.hasOwn(diagnostic, 'template'), false);
    assert.equal(Object.hasOwn(diagnostic, 'contract'), false);
    const worker = createWorker(records => records.map(({ id }) => ({ id, template: '안내서를 주의 깊게 읽으세요.' })));
    assert.deepEqual(await worker.send({
      type: protocol.messages.recordLocal,
      operationId: visit.operationId,
      diagnosticBatchId: '11111111-1111-4111-8111-111111111111',
      settingsSnapshot: SETTINGS,
      diagnostics: [diagnostic],
    }), { ok: true });
    const run = worker.storageWrites.flatMap(Object.values).find(value => value?.blocks?.[0]?.terminalCode === diagnostic.code);
    assert.deepEqual(run.blocks[0].quality.evidence, diagnostic.evidence);
    assert.equal(run.blocks[0].sourceFingerprint, '');
    assert.equal(run.blocks[0].contractFingerprint, '');
    assert.equal(worker.requests.length, 0);
    const response = await worker.send({
      type: 'TRANSLATE_VISIBLE_BLOCK_BATCH', records: [record], settingsSnapshot: SETTINGS,
      operationId: visit.operationId,
    });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.equal(worker.requests.length, 1);
    assert.equal(JSON.parse(worker.requests[0].body.input).records[0].template, source);
    assert.equal(response.results[0].disposition, 'apply');
  },
}, {
  name: 'rejects a source missing its droppable emphasis pair before model transport',
  async fn() {
    const fixture = createReasoningFixture();
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(fixture.block);
    const [record] = visit.takeBatch();
    const wrapper = record.contract.entries.find(entry => entry.kind === 'wrapper' && entry.droppable);
    assert.ok(wrapper);
    const worker = createWorker(records => records.map(({ id }) => ({ id, template: '안전한 번역입니다.' })));
    const response = await worker.send({
      type: 'TRANSLATE_VISIBLE_BLOCK_BATCH',
      records: [{ ...record, template: record.template.replace(wrapper.openToken, '').replace(wrapper.closeToken, '') }],
      settingsSnapshot: SETTINGS, operationId: visit.operationId,
    });
    assert.equal(response.ok, false);
    assert.equal(response.error.message, `Invalid source token contract for block ${record.id}: output_parse_failed`);
    assert.equal(worker.requests.length, 0);
  },
});

exports.tests.push({
  name: 'records an oversized Semantic Block alongside an independent model request',
  async fn() {
    const { document, element, text } = createTestDocument();
    const oversized = element('p', text('This synthetic paragraph exceeds the admission limit. '.repeat(300)));
    const sibling = element('p', text('A short paragraph can still be translated.'));
    document.body.appendChild(oversized);
    document.body.appendChild(sibling);
    const visit = createInlineTranslationSession();
    visit.begin(SETTINGS);
    visit.admit(oversized);
    visit.admit(sibling);
    const worker = createWorker(records => records.map(({ id }) => ({ id, template: '짧은 문장은 번역할 수 있습니다.' })));
    await translateBatch(visit, worker);
    assert.deepEqual(JSON.parse(worker.requests[0].body.input).records.map(record => record.template), ['A short paragraph can still be translated.']);
    const [rejected] = visit.outbox;
    assert.equal(rejected.code, 'runtime.block_too_large');
    assert.ok(rejected.evidence.recordCost > rejected.evidence.limit);
    assert.deepEqual(await worker.send({
      type: protocol.messages.recordLocal, operationId: visit.operationId,
      diagnosticBatchId: '11111111-1111-4111-8111-111111111111',
      settingsSnapshot: SETTINGS, diagnostics: [rejected],
    }), { ok: true });
    const run = worker.storageWrites.flatMap(Object.values).find(value => value?.blocks?.[0]?.terminalCode === rejected.code);
    assert.deepEqual(run.blocks[0].quality.evidence, rejected.evidence);
    assert.equal(run.blocks[0].sourceFingerprint, '');
    assert.equal(worker.requests.length, 1);
  },
});

exports.tests.push({
  name: 'Inline discovery keeps valid siblings and sends eligible prose to the provider',
  async fn() {
    const { createOperationFixture, flushMicrotasks } = require('./inline-translation-operation.test');
    const { createContentPage } = require('./content-harness');
    const f = createOperationFixture();
    const { document } = f;
    const text = value => document.createTextNode(value);
    const element = (tag, ...children) => {
      const node = document.createElement(tag);
      for (const child of children) node.appendChild(child);
      return node;
    };
    document.body.removeChild(f.block);
    const menu = element('span', text('Secondary menu items'));
    menu.setAttribute('role', ' navigation ');
    const a = element('a', text('npm packages can be installed locally.'));
    a.setAttribute('href', 'https://example.test/guide');
    const button = element('button', text('Details'));
    button.setAttribute('type', 'button');
    button.setAttribute('role', 'button');
    const inert = element('span');
    inert.setAttribute('aria-hidden', 'true');
    document.body.appendChild(element('p', text('Consult /opt/app and /opt/app/logs.')));
    document.body.appendChild(element('p', text('Read the literal ⟦other:'), text('token⟧ exactly.')));
    document.body.appendChild(element('p', text('Hidden navigation block '), menu));
    document.body.appendChild(element('p', text('npm run build')));
    document.body.appendChild(element('p', text('https://example.test/docs')));
    document.body.appendChild(element('p', text('npm run build is faster locally.')));
    document.body.appendChild(element('p', text('Read more or '), button, inert, text(' about this process: '), a));
    const worker = createWorker(records => records.map(({ id, template }) => ({ id, template })));
    const refusals = [];
    f.adapters.sendMessage = message => {
      if (message.type === protocol.messages.recordLocal) refusals.push(...message.diagnostics);
      return worker.send(message);
    };
    const page = createContentPage(f);
    page.inject();
    await page.instruct('grantInlineTranslationAuthorization');
    await page.instruct('startInlineTranslation');
    await flushMicrotasks(512);
    const request = worker.requests[0];
    assert.ok(request, 'valid siblings reach the provider despite the invalid source template');
    const records = JSON.parse(request.body.input).records;
    assert.equal(records.length, 3);
    assert.equal(records[0].template, 'Consult /opt/app and /opt/app/logs.');
    assert.equal(records[1].template, 'npm run build is faster locally.');
    assert.match(records[2].template, /npm packages can be installed locally\./);
    assert.ok(records[2].atoms.some(atom => atom.label === 'Details'));
    assert.ok(records[2].atoms.some(atom => atom.kind === 'span' && atom.preserveText === false));
    assert.equal(refusals.length, 2);
    f.viewportEvent();
    f.advance();
    await flushMicrotasks(512);
    assert.equal(refusals.length, 2);
    await page.instruct('stopInlineTranslation');
  },
}, {
  name: 'Session Budget refusals reach diagnostic summary through normal and Stop flushing',
  async fn() {
    const { createInlineLocalDiagnosticTransport } = require('../extension/inline-local-diagnostic-transport');
    const { document, element, text } = createTestDocument();
    const paragraph = length => {
      const block = element('p', text('word '.repeat(length / 5).trim()));
      document.body.appendChild(block);
      return block;
    };
    for (const flush of ['flush', 'stop']) {
      const visit = createInlineTranslationSession();
      visit.begin(SETTINGS);
      for (let index = 0; index < 38; index++) {
        visit.admit(paragraph(4000));
        const batch = visit.takeBatch();
        if (batch.length) visit.settle(batch, null);
      }
      visit.stop();
      visit.begin(SETTINGS);
      for (let index = 0; index < 101; index++) visit.admit(paragraph(3000));
      assert.deepEqual(visit.takeBatch(), []);
      const worker = createWorker(() => { throw new Error('No model calls are expected'); });
      const pending = [];
      const messages = [];
      const transport = createInlineLocalDiagnosticTransport({ outbox: visit.outbox, crypto: webcrypto,
        operationId: visit.operationId, settingsSnapshot: SETTINGS,
        sendMessage(message) { messages.push(message); const promise = worker.send(message); pending.push(promise); return promise; },
      });
      transport[flush]();
      assert.equal(pending.length, 1);
      assert.ok((await Promise.all(pending)).every(response => response.ok));
      const run = worker.storageWrites.flatMap(values => Object.values(values)).find(value => value?.summary);
      assert.equal(run.summary.attemptedBlocks, 101);
      assert.equal(run.summary.failedBlocks, 101);
      assert.equal(run.summary.modelRequestAttempts, 0);
      assert.equal(run.blocks.length, 100);
      for (const item of messages[0].diagnostics) {
        assert.deepEqual(Object.keys(item).sort(), ['code', 'evidence']);
        assert.equal(item.code, 'runtime.session_too_large');
        assert.ok(Object.values(item.evidence).every(Number.isFinite));
      }
      transport.stop();
    }
  },
});
