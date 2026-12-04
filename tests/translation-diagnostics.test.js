const assert = require('node:assert/strict');
const diagnostics = require('../extension/translation-diagnostics.js');

// A signing, writing diagnostics module built with the platform's own crypto. Built per
// check rather than once for the file, because the installation secret, the imported-key
// cache and the write chain belong to a construction: a check that wants a fresh secret and
// an empty cache asks for one here instead of reaching into the module for them.
function createDiagnostics(cryptoApi = globalThis.crypto) {
  return diagnostics.createTranslationDiagnostics(cryptoApi);
}

function readStored(stored, keys) {
  return structuredClone(keys === null ? stored : Object.fromEntries(
    keys.filter(key => Object.hasOwn(stored, key)).map(key => [key, stored[key]])
  ));
}

function createMemoryChrome(stored = {}, supportsGetKeys = true) {
  const ops = [];
  const reads = [];
  const returnedCharacters = [];
  return {
    stored,
    ops,
    reads,
    returnedCharacters,
    chromeApi: {
      storage: {
        local: {
          ...(supportsGetKeys ? { async getKeys() { return Object.keys(stored); } } : {}),
          async get(keys) {
            reads.push(keys);
            const values = readStored(stored, keys);
            returnedCharacters.push(JSON.stringify(values).length);
            return values;
          },
          async set(values) {
            ops.push({ op: 'set', keys: Object.keys(values).sort() });
            Object.assign(stored, values);
          },
          async remove(keys) {
            const list = Array.isArray(keys) ? keys : [keys];
            ops.push({ op: 'remove', keys: [...list].sort() });
            for (const key of list) delete stored[key];
          },
        },
      },
    },
  };
}

exports.name = 'translation diagnostics';
exports.tests = [
  {
    name: 'exports defined current and legacy diagnostic result codes',
    fn() {
      const legacy = { schemaVersion: 2, blocks: [{ terminalCode: 'quality.target_language_uncertain' }] };
      const current = { schemaVersion: 3, blocks: [{ terminalCode: 'runtime.apply_failed',
        quality: { codes: ['quality.target_language_missing'] },
        timeline: [{ codes: ['quality.unclassified'] }] }] };
      const { runs } = diagnostics.exportDiagnostics([legacy, current]);
      assert.equal(runs[0].blocks[0].terminalCode, 'quality.target_language_uncertain');
      assert.equal(runs[1].blocks[0].terminalCode, 'runtime.apply_failed');
      assert.deepEqual(runs[1].blocks[0].quality.codes, ['quality.target_language_missing']);
      assert.deepEqual(runs[1].blocks[0].timeline[0].codes, ['runtime.request_failed']);
    },
  },

  {
    name: 'reads only indexes and the current run when key enumeration is available',
    async fn() {
      for (const method of ['persistRun', 'persistRunIdempotent']) {
        const memory = createMemoryChrome({
          'inlineDiagnostics:v3:index': ['old'],
          'inlineDiagnostics:v2:index': [],
          'inlineDiagnostics:v3:run:old': { runId: 'old', blocks: 'x'.repeat(10000) },
          unrelated: 'x'.repeat(10000),
          'inlineDiagnostics:v3:run:orphan': { runId: 'orphan' },
          inlineTranslationLogs: ['legacy'],
          'inlineTranslationLogs:old': ['legacy'],
        });
        const result = await createDiagnostics()[method](memory.chromeApi, { runId: 'fresh' });
        assert.equal(result.persisted, true);
        assert.deepEqual(memory.reads, [[
          'inlineDiagnostics:v3:index', 'inlineDiagnostics:v2:index',
          'inlineDiagnostics:v3:run:fresh', 'inlineDiagnostics:v2:run:fresh',
        ]]);
        assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['fresh', 'old']);
        assert.ok(memory.stored['inlineDiagnostics:v3:run:old']);
        assert.deepEqual(memory.ops[1], { op: 'remove', keys: [
          'inlineDiagnostics:v3:run:orphan', 'inlineTranslationLogs', 'inlineTranslationLogs:old',
        ] });
      }
    },
  },
  {
    name: 'keeps full reads without getKeys and reduces returned characters for identical retained data',
    async fn() {
      const stored = { 'inlineDiagnostics:v3:index': [], unrelated: 'x'.repeat(100000) };
      for (let index = 0; index < 20; index += 1) {
        const runId = `old-${index}`;
        stored['inlineDiagnostics:v3:index'].push(runId);
        stored[`inlineDiagnostics:v3:run:${runId}`] = diagnostics.exportDiagnostics([{
          runId,
          blocks: Array.from({ length: 100 }, (_, block) => ({
            diagnosticId: `d${block}`, terminalCode: 'quality.english_residue',
          })),
        }]).runs[0];
      }
      const memories = [false, true].map(supported => createMemoryChrome(structuredClone(stored), supported));
      for (const memory of memories) {
        const writing = createDiagnostics();
        assert.deepEqual(await writing.persistRun(memory.chromeApi, { runId: 'fresh', outcome: 'interrupted' }), { persisted: true });
        assert.deepEqual(await writing.persistRun(memory.chromeApi, { runId: 'fresh', outcome: 'done' }), { persisted: true });
      }
      const [legacy, supported] = memories;
      assert.deepEqual(legacy.reads, [null, null]);
      assert.deepEqual(supported.stored, legacy.stored);
      const characters = memories.map(memory => memory.returnedCharacters.reduce((sum, count) => sum + count, 0));
      assert.ok(characters[1] < characters[0] / 10);
      console.log(`diagnostics returned JSON characters: full=${characters[0]} selective=${characters[1]}`);
    },
  },
  {
    name: 'fails key enumeration and selective reads without falling back and permits later writes',
    async fn() {
      for (const method of ['persistRun', 'persistRunIdempotent']) {
        for (const failure of ['getKeys', 'get']) {
          const memory = createMemoryChrome({ 'inlineDiagnostics:v3:index': ['kept'] });
          const storage = memory.chromeApi.storage.local;
          const original = storage[failure];
          const failedCalls = [];
          storage[failure] = async (...args) => {
            failedCalls.push(args);
            throw new Error('storage unavailable');
          };
          const writing = createDiagnostics();
          assert.deepEqual(await writing[method](memory.chromeApi, { runId: 'fresh' }), { persisted: false });
          assert.deepEqual(memory.reads, []);
          assert.deepEqual(failedCalls, failure === 'getKeys' ? [[]] : [[[
            'inlineDiagnostics:v3:index', 'inlineDiagnostics:v2:index',
            'inlineDiagnostics:v3:run:fresh', 'inlineDiagnostics:v2:run:fresh',
          ]]]);
          assert.deepEqual(memory.ops, []);
          assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['kept']);
          storage[failure] = original;
          assert.equal((await writing[method](memory.chromeApi, { runId: 'later' })).persisted, true);
        }
      }
    },
  },
  {
    name: 'characterizes unindexed same-run v2 and v3 conflicts duplicates and corrupt record recovery',
    async fn() {
      const fingerprint = `hmac-sha256:${'A'.repeat(43)}`;
      for (const supported of [false, true]) {
        for (const version of [2, 3]) {
          for (const previous of [`hmac-sha256:${'B'.repeat(43)}`, fingerprint, 'corrupt']) {
            const runKey = `inlineDiagnostics:v${version}:run:same`;
            const memory = createMemoryChrome({
              'inlineDiagnostics:v3:index': [], 'inlineDiagnostics:v2:index': [],
              [runKey]: { runId: 'wrong', idempotencyFingerprint: previous },
            }, supported);
            const result = await createDiagnostics().persistRunIdempotent(memory.chromeApi, {
              runId: 'same', idempotencyFingerprint: fingerprint, outcome: 'failed',
            });
            if (previous.endsWith('B'.repeat(43))) {
              assert.deepEqual(result, { persisted: false, conflict: true });
              assert.deepEqual(memory.ops, []);
              assert.equal(memory.stored[runKey].runId, 'wrong');
            } else {
              assert.deepEqual(result, { persisted: true, duplicate: previous === fingerprint });
              assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['same']);
              assert.equal(memory.stored['inlineDiagnostics:v3:run:same'].runId, 'same');
              assert.equal(memory.stored['inlineDiagnostics:v3:run:same'].outcome, 'failed');
            }
          }
        }
      }
    },
  },
  {
    name: 'characterizes failed writes preserving history and cleanup retry after retained writes',
    async fn() {
      for (const supported of [false, true]) {
        const memory = createMemoryChrome({
          'inlineDiagnostics:v3:index': Array.from({ length: 20 }, (_, index) => `old-${index}`),
          'inlineDiagnostics:v3:run:old-19': { runId: 'old-19' },
          'inlineDiagnostics:v2:run:orphan': { runId: 'orphan' },
          inlineTranslationLogs: [],
        }, supported);
        const storage = memory.chromeApi.storage.local;
        const set = storage.set;
        const remove = storage.remove;
        const writing = createDiagnostics();
        storage.set = async () => { throw new Error('write unavailable'); };
        assert.deepEqual(await writing.persistRun(memory.chromeApi, { runId: 'fresh' }), { persisted: false });
        assert.equal(memory.stored['inlineDiagnostics:v3:run:fresh'], undefined);
        assert.ok(memory.stored['inlineDiagnostics:v3:run:old-19']);
        assert.deepEqual(memory.ops, []);
        storage.set = set;
        storage.remove = async () => { throw new Error('cleanup unavailable'); };
        assert.deepEqual(await writing.persistRun(memory.chromeApi, { runId: 'fresh' }), { persisted: true });
        assert.ok(memory.stored['inlineDiagnostics:v3:run:fresh']);
        assert.ok(memory.stored['inlineDiagnostics:v3:run:old-19']);
        assert.equal(memory.stored['inlineDiagnostics:v3:index'].length, 20);
        storage.remove = remove;
        assert.deepEqual(await writing.persistRun(memory.chromeApi, { runId: 'fresh' }), { persisted: true });
        assert.equal(memory.stored['inlineDiagnostics:v3:run:old-19'], undefined);
        assert.equal(memory.stored['inlineDiagnostics:v2:run:orphan'], undefined);
        assert.equal(memory.stored.inlineTranslationLogs, undefined);
      }
    },
  },
  {
    name: 'serializes key enumeration with later persistence and retains both writes',
    async fn() {
      const memory = createMemoryChrome();
      const storage = memory.chromeApi.storage.local;
      const getKeys = storage.getKeys;
      let release;
      const blocked = new Promise(resolve => { release = resolve; });
      let enumerations = 0;
      storage.getKeys = async () => {
        if (++enumerations === 1) await blocked;
        return getKeys();
      };
      const writing = createDiagnostics();
      const first = writing.persistRun(memory.chromeApi, { runId: 'first' });
      const second = writing.persistRun(memory.chromeApi, { runId: 'second' });
      await Promise.resolve();
      await Promise.resolve();
      const whileBlocked = enumerations;
      release();
      assert.deepEqual(await first, { persisted: true });
      assert.deepEqual(await second, { persisted: true });
      assert.equal(whileBlocked, 1);
      assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['second', 'first']);
    },
  },
  {
    name: 'characterizes mixed namespace global retention and v3 precedence on both read paths',
    async fn() {
      for (const supported of [false, true]) {
        const stored = { 'inlineDiagnostics:v3:index': ['shared'], 'inlineDiagnostics:v2:index': [] };
        stored['inlineDiagnostics:v3:run:shared'] = { runId: 'shared', outcome: 'done' };
        stored['inlineDiagnostics:v2:run:shared'] = { runId: 'shared', outcome: 'failed' };
        stored['inlineDiagnostics:v2:index'].push('shared');
        for (let index = 0; index < 20; index += 1) {
          const id = `legacy-${index}`;
          stored['inlineDiagnostics:v2:index'].push(id);
          stored[`inlineDiagnostics:v2:run:${id}`] = { runId: id, outcome: 'done' };
        }
        const memory = createMemoryChrome(stored, supported);
        assert.deepEqual(await createDiagnostics().persistRun(memory.chromeApi, { runId: 'fresh' }), { persisted: true });
        const payload = await diagnostics.loadDiagnostics(memory.chromeApi);
        assert.equal(payload.runs.length, 20);
        assert.deepEqual(payload.runs.slice(0, 2).map(run => [run.runId, run.outcome]), [
          ['fresh', 'interrupted'], ['shared', 'done'],
        ]);
        assert.equal(payload.runs.at(-1).runId, 'legacy-17');
        assert.equal(stored['inlineDiagnostics:v2:run:legacy-18'], undefined);
        assert.equal(stored['inlineDiagnostics:v2:run:legacy-19'], undefined);
      }
    },
  },
  {
    name: 'allowlists problem fields and removes sensitive values',
    fn() {
      const block = diagnostics.serializeProblemBlock({
        diagnosticId: 'd1',
        terminalCode: 'structure.token_missing',
        terminalDisposition: 'reject',
        attemptCount: 2,
        structure: { status: 'unsafe', codes: ['structure.token_missing'] },
        quality: {
          status: 'uncertain',
          codes: [],
          evidence: {
            sourceChars: 10,
            sourceProseWordCount: 4,
            outputLetterCount: 24,
            outputHangulCount: 0,
            translatedText: 'translated evidence sentinel',
          },
        },
        source: 'source prose', template: 'translated prose',
        url: 'https://example.com/private', apiKey: 'sk-test-secret',
      });
      const json = JSON.stringify(block);
      for (const secret of ['source prose', 'translated prose', 'https://example.com', 'sk-test']) {
        assert.equal(json.includes(secret), false);
      }
      assert.equal(block.terminalCode, 'structure.token_missing');
      assert.equal(block.quality.evidence.sourceProseWordCount, 4);
      assert.equal(block.quality.evidence.outputLetterCount, 24);
      assert.equal(block.quality.evidence.outputHangulCount, 0);
      assert.equal('translatedText' in block.quality.evidence, false);
    },
  },
  {
    name: 'creates installation-scoped stable HMAC fingerprints',
    async fn() {
      const signing = createDiagnostics();
      const a = new Uint8Array(32).fill(1);
      const b = new Uint8Array(32).fill(2);
      assert.equal(await signing.fingerprint(a, 'same'), await signing.fingerprint(a, 'same'));
      assert.notEqual(await signing.fingerprint(a, 'same'), await signing.fingerprint(b, 'same'));
    },
  },
  {
    // A failed import must not poison the key cache: the second call has to try again rather
    // than await the rejection the first one left behind. The crypto that fails once is
    // handed over rather than patched onto the global one, so nothing outside this check
    // sees it and nothing has to be put back afterwards.
    name: 'retries a transient HMAC key import failure',
    async fn() {
      let calls = 0;
      const signing = createDiagnostics({
        subtle: {
          importKey(...args) {
            calls += 1;
            if (calls === 1) return Promise.reject(new Error('transient'));
            return globalThis.crypto.subtle.importKey(...args);
          },
          sign: (...args) => globalThis.crypto.subtle.sign(...args),
        },
      });
      const secret = new Uint8Array(32).fill(9);

      await assert.rejects(signing.fingerprint(secret, 'value'), /transient/);
      assert.match(await signing.fingerprint(secret, 'value'), /^hmac-sha256:/);
      assert.equal(calls, 2);
    },
  },
  {
    // Two constructions share nothing. The first imports a key for the secret Chrome kept
    // and caches it; the second is built with a crypto that cannot import one at all and
    // has to fail on its own account, which it only does if the cache and the secret went
    // with the construction rather than staying on the module.
    name: 'gives each construction its own installation secret and key cache',
    async fn() {
      const stored = {};
      const chromeApi = { storage: { local: {
        async get(keys) { return readStored(stored, keys); },
        async set(values) { Object.assign(stored, values); },
      } } };

      const signed = await createDiagnostics().fingerprintBlock(chromeApi, 'template', {});
      assert.match(signed.sourceFingerprint, /^hmac-sha256:/);

      const second = createDiagnostics({
        getRandomValues: (bytes) => globalThis.crypto.getRandomValues(bytes),
        subtle: {
          importKey: () => Promise.reject(new Error('no key for this construction')),
          sign: (...args) => globalThis.crypto.subtle.sign(...args),
        },
      });
      await assert.rejects(
        second.fingerprintBlock(chromeApi, 'template', {}),
        /no key for this construction/
      );
    },
  },
  {
    // The contract, stated the way the worker's platform states it: a construction handed no
    // crypto says which piece it was built without rather than failing on an undefined
    // property several frames further in.
    name: 'says what a construction with no crypto was built without',
    async fn() {
      const chromeApi = { storage: { local: {
        async get() { return {}; },
        async set() {},
      } } };

      await assert.rejects(
        createDiagnostics(null).fingerprintBlock(chromeApi, 'template', {}),
        /built without crypto/
      );
    },
  },
  {
    name: 'bounds runs and problem blocks',
    fn() {
      const runs = Array.from({ length: 21 }, (_, index) => ({
        runId: `r${index}`,
        blocks: Array.from({ length: 101 }, (_, block) => ({
          diagnosticId: `d${block}`,
          terminalCode: 'quality.english_residue',
          terminalDisposition: 'apply_with_warning',
          attemptCount: 2,
        })),
      }));
      const exported = diagnostics.exportDiagnostics(runs);
      assert.equal(exported.runs.length, 20);
      assert.equal(exported.runs[0].blocks.length, 100);
    },
  },
  {
    name: 'preserves successful repair and changed dispositions',
    fn() {
      const repaired = diagnostics.serializeProblemBlock({
        diagnosticId: 'repaired',
        terminalCode: null,
        terminalDisposition: 'apply',
        attemptCount: 2,
        structure: { status: 'safe', codes: [] },
        quality: { status: 'complete', codes: [], evidence: {} },
        timeline: [
          { stage: 'initial_validation', disposition: 'retry', codes: ['quality.english_residue'] },
          { stage: 'repair_validation', disposition: 'apply', codes: [] },
        ],
      });
      const changed = diagnostics.serializeProblemBlock({
        diagnosticId: 'changed',
        terminalCode: 'runtime.page_changed',
        terminalDisposition: 'changed',
        timeline: [{ stage: 'runtime_application', disposition: 'changed', codes: ['runtime.page_changed'] }],
      });
      assert.equal(repaired.terminalDisposition, 'apply');
      assert.equal(repaired.terminalCode, '');
      assert.equal(repaired.timeline[1].disposition, 'apply');
      assert.equal(changed.timeline[0].disposition, 'changed');
    },
  },
  {
    name: 'keeps a local preflight timeline stage',
    fn() {
      const block = diagnostics.serializeProblemBlock({
        diagnosticId: 'local',
        terminalCode: 'runtime.unsupported_block',
        terminalDisposition: 'reject',
        timeline: [{
          stage: 'local_preflight',
          disposition: 'reject',
          codes: ['runtime.unsupported_block'],
        }],
      });
      assert.equal(block.timeline[0].stage, 'local_preflight');
    },
  },
  {
    name: 'allowlists local rejection reason and tag and drops the rest',
    fn() {
      const kept = diagnostics.serializeProblemBlock({
        diagnosticId: 'd1',
        terminalDisposition: 'reject',
        localRejection: {
          reason: 'unsupported_descendant',
          tag: 'SUMMARY',
          source: 'page prose',
          selector: 'div.article > p',
        },
      });
      assert.deepEqual(kept.localRejection, { reason: 'unsupported_descendant', tag: 'SUMMARY' });
      assert.equal(JSON.stringify(kept).includes('page prose'), false);

      const dropped = diagnostics.serializeProblemBlock({
        diagnosticId: 'd2',
        localRejection: {
          reason: 'forged_reason',
          tag: 'MY-WIDGET',
          path: '/html/body/p',
        },
      });
      assert.equal('localRejection' in dropped, false);
    },
  },
  {
    name: 'exports every local rejection reason and omits unsafe tags',
    fn() {
      const reasons = [
        'invalid_root',
        'hidden_content',
        'editable_content',
        'interactive_content',
        'custom_element',
        'nested_semantic_block',
        'unsupported_descendant',
        'structure_limit_exceeded',
        'empty_content',
      ];
      const exported = diagnostics.exportDiagnostics([{
        runId: 'local-reasons',
        blocks: reasons.map((reason) => ({
          diagnosticId: reason,
          terminalCode: 'runtime.unsupported_block',
          terminalDisposition: 'reject',
          localRejection: {
            reason,
            tag: reason === 'custom_element' ? 'MY-WIDGET' : 'P',
            source: 'page prose',
            extra: true,
          },
        })),
      }]).runs[0];
      assert.deepEqual(
        exported.blocks.map((block) => block.localRejection),
        reasons.map((reason) => (
          reason === 'custom_element' ? { reason } : { reason, tag: 'P' }
        ))
      );
      assert.equal(JSON.stringify(exported).includes('page prose'), false);
      assert.equal(JSON.stringify(exported).includes('MY-WIDGET'), false);

      const malformed = diagnostics.serializeProblemBlock({
        localRejection: { reason: 'hidden_content', tag: 'p' },
      });
      assert.deepEqual(malformed.localRejection, { reason: 'hidden_content' });
    },
  },
  {
    name: 'uses the same tag allowlist for fresh writes and legacy exports',
    async fn() {
      const blocks = ['SAMPLE', 'SAMP'].map((tag) => ({
        diagnosticId: tag,
        terminalDisposition: 'reject',
        localRejection: { reason: 'unsupported_descendant', tag },
      }));
      const memory = createMemoryChrome({
        'inlineDiagnostics:v2:index': ['legacy'],
        'inlineDiagnostics:v2:run:legacy': { runId: 'legacy', blocks },
        'inlineDiagnostics:v3:index': ['previous'],
        'inlineDiagnostics:v3:run:previous': { runId: 'previous', blocks },
      });
      const expected = [{ reason: 'unsupported_descendant' }, { reason: 'unsupported_descendant', tag: 'SAMP' }];
      assert.equal((await createDiagnostics().persistRun(memory.chromeApi, { runId: 'fresh', blocks })).persisted, true);
      assert.deepEqual(memory.stored['inlineDiagnostics:v3:run:fresh'].blocks.map(block => block.localRejection), expected);
      const runs = diagnostics.exportDiagnostics((await diagnostics.loadDiagnostics(memory.chromeApi)).runs).runs;
      assert.equal(runs.length, 3);
      for (const run of runs) assert.deepEqual(run.blocks.map(block => block.localRejection), expected);
    },
  },
  {
    name: 'stamps the schema version on an export with no runs',
    fn() {
      // The options page hands the export straight to the clipboard and to a file, so an
      // empty export still has to say which schema a reader is looking at.
      assert.equal(diagnostics.exportDiagnostics([]).schemaVersion, 3);
    },
  },
  {
    name: 'names every summary count by unit and leaves unknown model attempts null',
    fn() {
      const exported = diagnostics.exportDiagnostics([{
        runId: 'v3-run',
        outcome: 'done',
        summary: {
          attemptedBlocks: 4,
          translatedBlocks: 1,
          translatedWithWarningBlocks: 1,
          failedBlocks: 1,
          changedBlocks: 1,
          repairAttemptedBlocks: 2,
          modelRequestAttempts: 3,
        },
      }]).runs[0];
      assert.equal(exported.schemaVersion, 3);
      assert.equal(exported.summary.attemptedBlocks, 4);
      assert.equal(exported.summary.translatedBlocks, 1);
      assert.equal(exported.summary.translatedWithWarningBlocks, 1);
      assert.equal(exported.summary.failedBlocks, 1);
      assert.equal(exported.summary.changedBlocks, 1);
      assert.equal(exported.summary.repairAttemptedBlocks, 2);
      assert.equal(exported.summary.modelRequestAttempts, 3);
      assert.equal('requested' in exported.summary, false);
      assert.equal('repairs' in exported.summary, false);
      assert.equal(
        diagnostics.exportDiagnostics([{
          runId: 'local-only',
          summary: { attemptedBlocks: 1, failedBlocks: 1, modelRequestAttempts: 0 },
        }]).runs[0].summary.modelRequestAttempts,
        0
      );
      assert.equal(
        diagnostics.exportDiagnostics([{
          runId: 'interrupted',
          summary: { attemptedBlocks: 1, modelRequestAttempts: null },
        }]).runs[0].summary.modelRequestAttempts,
        null
      );
    },
  },
  {
    name: 'projects a schema-2 summary into the v3 export shape',
    fn() {
      const exported = diagnostics.exportDiagnostics([{
        schemaVersion: 2,
        runId: 'legacy',
        outcome: 'partial',
        summary: {
          requested: 3,
          translated: 1,
          translatedWithWarning: 1,
          failed: 1,
          changed: 0,
          repairs: 1,
        },
      }]).runs[0];
      assert.equal(exported.schemaVersion, 3);
      assert.equal(exported.summary.attemptedBlocks, 3);
      assert.equal(exported.summary.translatedBlocks, 1);
      assert.equal(exported.summary.translatedWithWarningBlocks, 1);
      assert.equal(exported.summary.failedBlocks, 1);
      assert.equal(exported.summary.changedBlocks, 0);
      assert.equal(exported.summary.repairAttemptedBlocks, 1);
      assert.equal(exported.summary.modelRequestAttempts, null);
    },
  },
  {
    name: 'ignores legacy summary field names on a current v3 write',
    fn() {
      const exported = diagnostics.exportDiagnostics([{
        runId: 'current',
        outcome: 'failed',
        summary: {
          requested: 3,
          translated: 1,
          translatedWithWarning: 1,
          failed: 2,
          changed: 1,
          repairs: 4,
        },
      }]).runs[0];
      assert.equal(exported.schemaVersion, 3);
      assert.equal(exported.summary.attemptedBlocks, 0);
      assert.equal(exported.summary.translatedBlocks, 0);
      assert.equal(exported.summary.translatedWithWarningBlocks, 0);
      assert.equal(exported.summary.failedBlocks, 0);
      assert.equal(exported.summary.changedBlocks, 0);
      assert.equal(exported.summary.repairAttemptedBlocks, 0);
      assert.equal(exported.summary.modelRequestAttempts, null);
      assert.equal('requested' in exported.summary, false);
    },
  },
  {
    name: 'exports canonical newest-first run order',
    fn() {
      const exported = diagnostics.exportDiagnostics([
        { runId: 'newest', outcome: 'done' },
        { runId: 'older', outcome: 'done' },
      ]);
      assert.deepEqual(exported.runs.map((run) => run.runId), ['newest', 'older']);
    },
  },
  {
    name: 'discards a provisional run from its record and index',
    async fn() {
      const stored = {
        'inlineDiagnostics:v3:index': ['provisional', 'kept'],
        'inlineDiagnostics:v3:run:provisional': { outcome: 'interrupted' },
        'inlineDiagnostics:v3:run:kept': { outcome: 'done' },
      };
      const chromeApi = { storage: { local: {
        async get(keys) { return readStored(stored, keys); },
        async set(values) { Object.assign(stored, values); },
        async remove(key) {
          for (const item of Array.isArray(key) ? key : [key]) delete stored[item];
        },
      } } };

      assert.deepEqual(await createDiagnostics().discardRun(chromeApi, 'provisional'), { discarded: true });
      assert.deepEqual(stored['inlineDiagnostics:v3:index'], ['kept']);
      assert.equal(stored['inlineDiagnostics:v3:run:provisional'], undefined);
    },
  },
  {
    name: 'serializes discard with writes and continues after a deletion failure',
    async fn() {
      for (const failRemoval of [false, true]) {
        const memory = createMemoryChrome();
        const storage = memory.chromeApi.storage.local;
        const get = storage.get;
        const remove = storage.remove;
        let release;
        let entered;
        const blocked = new Promise((resolve) => { release = resolve; });
        const started = new Promise((resolve) => { entered = resolve; });
        let reads = 0;
        storage.get = async (...args) => {
          if (++reads === 1) {
            entered();
            await blocked;
          }
          return get(...args);
        };
        let removals = 0;
        storage.remove = async (...args) => {
          if (failRemoval && ++removals === 1) throw new Error('deletion unavailable');
          return remove(...args);
        };
        const writing = createDiagnostics();
        const first = writing.persistRun(memory.chromeApi, { runId: 'provisional' });
        await started;
        const discard = writing.discardRun(memory.chromeApi, 'provisional');
        const later = writing.persistRun(memory.chromeApi, { runId: 'later' });
        await Promise.resolve();
        await Promise.resolve();
        const readsWhileBlocked = reads;
        release();
        assert.deepEqual(await first, { persisted: true });
        assert.deepEqual(await discard, { discarded: !failRemoval });
        assert.deepEqual(await later, { persisted: true });
        assert.equal(readsWhileBlocked, 1);
        assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['later']);
      }
    },
  },
  {
    name: 'repairs idempotent run indexes and replaces corrupt records',
    async fn() {
      const fingerprint = `hmac-sha256:${'A'.repeat(43)}`;
      const runKey = 'inlineDiagnostics:v3:run:local-test';
      const stored = {
        'inlineDiagnostics:v3:index': [],
        [runKey]: {
          runId: 'wrong-run',
          idempotencyFingerprint: fingerprint,
          outcome: 'interrupted',
          summary: { failedBlocks: 999 },
        },
      };
      const chromeApi = { storage: { local: {
        async get(keys) { return readStored(stored, keys); },
        async set(values) { Object.assign(stored, values); },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key];
        },
      } } };
      const run = {
        runId: 'local-test',
        idempotencyFingerprint: fingerprint,
        outcome: 'failed',
        summary: { attemptedBlocks: 1, failedBlocks: 1, modelRequestAttempts: 0 },
        blocks: [],
      };
      const writing = createDiagnostics();

      assert.deepEqual(await writing.persistRunIdempotent(chromeApi, run), {
        persisted: true,
        duplicate: true,
      });
      assert.deepEqual(stored['inlineDiagnostics:v3:index'], ['local-test']);
      assert.equal(stored[runKey].runId, 'local-test');
      assert.equal(stored[runKey].outcome, 'failed');
      assert.equal(stored[runKey].summary.failedBlocks, 1);
      assert.equal(stored[runKey].summary.attemptedBlocks, 1);
      assert.equal(stored[runKey].summary.modelRequestAttempts, 0);

      stored[runKey] = { runId: 'local-test', idempotencyFingerprint: 'corrupt', outcome: 'interrupted' };
      assert.deepEqual(await writing.persistRunIdempotent(chromeApi, run), {
        persisted: true,
        duplicate: false,
      });
      assert.equal(stored[runKey].idempotencyFingerprint, fingerprint);
      assert.equal(stored[runKey].outcome, 'failed');
    },
  },
  {
    name: 'preserves changed-only run outcome and summary',
    fn() {
      const exported = diagnostics.exportDiagnostics([{
        runId: 'changed-run',
        outcome: 'changed',
        summary: { attemptedBlocks: 2, changedBlocks: 2, failedBlocks: 0, modelRequestAttempts: 0 },
      }]).runs[0];
      assert.equal(exported.outcome, 'changed');
      assert.equal(exported.summary.changedBlocks, 2);
      assert.equal(exported.summary.failedBlocks, 0);
    },
  },
  {
    name: 'loads schema-2 history through the v3 export shape',
    async fn() {
      const stored = {
        'inlineDiagnostics:v2:index': ['legacy'],
        'inlineDiagnostics:v2:run:legacy': {
          runId: 'legacy',
          startedAt: '2026-08-01T00:00:00.000Z',
          outcome: 'failed',
          summary: { requested: 2, translated: 0, failed: 2, repairs: 0 },
        },
      };
      const payload = await diagnostics.loadDiagnostics(createMemoryChrome(stored).chromeApi);
      assert.equal(payload.schemaVersion, 3);
      assert.equal(payload.runs.length, 1);
      assert.equal(payload.runs[0].runId, 'legacy');
      assert.equal(payload.runs[0].summary.attemptedBlocks, 2);
      assert.equal(payload.runs[0].summary.failedBlocks, 2);
      assert.equal(payload.runs[0].summary.modelRequestAttempts, null);
    },
  },
  {
    name: 'merges mixed history newest first and prefers v3 for a duplicate run id',
    async fn() {
      const stored = {
        'inlineDiagnostics:v2:index': ['older', 'shared'],
        'inlineDiagnostics:v2:run:older': {
          runId: 'older',
          startedAt: '2026-08-01T00:00:00.000Z',
          outcome: 'done',
          summary: { requested: 1, translated: 1 },
        },
        'inlineDiagnostics:v2:run:shared': {
          runId: 'shared',
          startedAt: '2026-08-02T00:00:00.000Z',
          outcome: 'failed',
          summary: { requested: 1, failed: 1 },
        },
        'inlineDiagnostics:v3:index': ['newest', 'shared'],
        'inlineDiagnostics:v3:run:newest': {
          runId: 'newest',
          startedAt: '2026-08-03T00:00:00.000Z',
          outcome: 'done',
          summary: { attemptedBlocks: 1, translatedBlocks: 1, modelRequestAttempts: 1 },
        },
        'inlineDiagnostics:v3:run:shared': {
          runId: 'shared',
          startedAt: '2026-08-02T00:00:00.000Z',
          outcome: 'done',
          summary: { attemptedBlocks: 1, translatedBlocks: 1, modelRequestAttempts: 1 },
        },
      };
      const payload = await diagnostics.loadDiagnostics(createMemoryChrome(stored).chromeApi);
      assert.deepEqual(payload.runs.map((run) => run.runId), ['newest', 'shared', 'older']);
      assert.equal(payload.runs[1].outcome, 'done');
      assert.equal(payload.runs[1].summary.modelRequestAttempts, 1);
    },
  },
  {
    name: 'caps mixed history at twenty unique runs',
    async fn() {
      const stored = { 'inlineDiagnostics:v3:index': [], 'inlineDiagnostics:v2:index': [] };
      for (let index = 0; index < 12; index += 1) {
        const id = `v3-${index}`;
        stored['inlineDiagnostics:v3:index'].push(id);
        stored[`inlineDiagnostics:v3:run:${id}`] = { runId: id, outcome: 'done' };
      }
      for (let index = 0; index < 12; index += 1) {
        const id = `v2-${index}`;
        stored['inlineDiagnostics:v2:index'].push(id);
        stored[`inlineDiagnostics:v2:run:${id}`] = { runId: id, outcome: 'done' };
      }
      const payload = await diagnostics.loadDiagnostics(createMemoryChrome(stored).chromeApi);
      assert.equal(payload.runs.length, 20);
      assert.deepEqual(payload.runs.map((run) => run.runId), [
        ...Array.from({ length: 12 }, (_, index) => `v3-${index}`),
        ...Array.from({ length: 8 }, (_, index) => `v2-${index}`),
      ]);
    },
  },
  {
    name: 'writes only v3 records and keeps the installation HMAC key where it was',
    async fn() {
      const memory = createMemoryChrome({
        'inlineDiagnostics:v2:hmacSecret': 'keep-this-secret-record',
      });
      await createDiagnostics().persistRun(memory.chromeApi, {
        runId: 'fresh',
        outcome: 'done',
        summary: { attemptedBlocks: 1, translatedBlocks: 1, modelRequestAttempts: 1 },
      });
      assert.equal(memory.stored['inlineDiagnostics:v2:hmacSecret'], 'keep-this-secret-record');
      assert.equal(memory.stored['inlineDiagnostics:v3:hmacSecret'], undefined);
      assert.deepEqual(memory.stored['inlineDiagnostics:v3:index'], ['fresh']);
      assert.equal(memory.stored['inlineDiagnostics:v2:index'], undefined);
      assert.equal(memory.stored['inlineDiagnostics:v3:run:fresh'].schemaVersion, 3);
      assert.equal(memory.stored['inlineDiagnostics:v3:run:fresh'].summary.attemptedBlocks, 1);
      assert.equal(memory.stored['inlineDiagnostics:v3:run:fresh'].summary.translatedBlocks, 1);
      assert.equal('requested' in memory.stored['inlineDiagnostics:v3:run:fresh'].summary, false);
      assert.equal(memory.stored['inlineDiagnostics:v2:run:fresh'], undefined);
    },
  },
  {
    name: 'evicts globally after writing retained indexes and records',
    async fn() {
      const stored = {
        'inlineDiagnostics:v2:index': Array.from({ length: 20 }, (_, index) => `old-${index}`),
      };
      for (let index = 0; index < 20; index += 1) {
        stored[`inlineDiagnostics:v2:run:old-${index}`] = { runId: `old-${index}`, outcome: 'done' };
      }
      const memory = createMemoryChrome(stored);
      await createDiagnostics().persistRun(memory.chromeApi, {
        runId: 'fresh',
        outcome: 'done',
        summary: { attemptedBlocks: 1, translatedBlocks: 1, modelRequestAttempts: 1 },
      });
      assert.equal(memory.ops[0].op, 'set');
      assert.equal(memory.ops.length, 2);
      assert.deepEqual(memory.ops[0].keys, [
        'inlineDiagnostics:v2:index',
        'inlineDiagnostics:v3:index',
        'inlineDiagnostics:v3:run:fresh',
      ]);
      assert.equal(memory.ops[1].op, 'remove');
      assert.deepEqual(memory.ops[1].keys, ['inlineDiagnostics:v2:run:old-19']);
      assert.equal(memory.stored['inlineDiagnostics:v3:run:fresh'].runId, 'fresh');
      assert.equal(memory.stored['inlineDiagnostics:v2:run:old-19'], undefined);
      assert.equal(memory.stored['inlineDiagnostics:v2:index'].includes('old-19'), false);
      assert.equal(memory.stored['inlineDiagnostics:v2:index'].length, 19);
    },
  },
  {
    name: 'does not remove evicted records when the retained write fails',
    async fn() {
      const stored = {
        'inlineDiagnostics:v2:index': [
          ...Array.from({ length: 19 }, (_, index) => `keep-${index}`),
          'drop',
        ],
      };
      for (const id of stored['inlineDiagnostics:v2:index']) {
        stored[`inlineDiagnostics:v2:run:${id}`] = { runId: id, outcome: 'done' };
      }
      let removed = false;
      const chromeApi = { storage: { local: {
        async get(keys) { return readStored(stored, keys); },
        async set() { throw new Error('quota'); },
        async remove() { removed = true; },
      } } };
      assert.deepEqual(await createDiagnostics().persistRun(chromeApi, {
        runId: 'fresh',
        outcome: 'done',
      }), { persisted: false });
      assert.equal(removed, false);
      assert.ok(stored['inlineDiagnostics:v2:run:drop']);
    },
  },
  {
    name: 'treats a matching v2 fingerprint as a duplicate represented in v3',
    async fn() {
      const fingerprint = `hmac-sha256:${'B'.repeat(43)}`;
      const memory = createMemoryChrome({
        'inlineDiagnostics:v2:index': ['local-test'],
        'inlineDiagnostics:v2:run:local-test': {
          runId: 'local-test',
          idempotencyFingerprint: fingerprint,
          outcome: 'failed',
          summary: { requested: 1, failed: 1 },
        },
      });
      const result = await createDiagnostics().persistRunIdempotent(memory.chromeApi, {
        runId: 'local-test',
        idempotencyFingerprint: fingerprint,
        outcome: 'failed',
        summary: { attemptedBlocks: 1, failedBlocks: 1, modelRequestAttempts: 0 },
      });
      assert.deepEqual(result, { persisted: true, duplicate: true });
      assert.equal(memory.stored['inlineDiagnostics:v3:run:local-test'].summary.failedBlocks, 1);
      assert.equal(memory.stored['inlineDiagnostics:v2:run:local-test'].runId, 'local-test');
    },
  },
  {
    name: 'conflicts when the same run id already exists with a different fingerprint',
    async fn() {
      const memory = createMemoryChrome({
        'inlineDiagnostics:v2:index': ['local-test'],
        'inlineDiagnostics:v2:run:local-test': {
          runId: 'local-test',
          idempotencyFingerprint: `hmac-sha256:${'C'.repeat(43)}`,
          outcome: 'failed',
          summary: { requested: 1, failed: 1 },
        },
      });
      const result = await createDiagnostics().persistRunIdempotent(memory.chromeApi, {
        runId: 'local-test',
        idempotencyFingerprint: `hmac-sha256:${'D'.repeat(43)}`,
        outcome: 'failed',
        summary: { attemptedBlocks: 1, failedBlocks: 1, modelRequestAttempts: 0 },
      });
      assert.deepEqual(result, { persisted: false, conflict: true });
      assert.equal(memory.stored['inlineDiagnostics:v3:run:local-test'], undefined);
      assert.equal(
        memory.stored['inlineDiagnostics:v2:run:local-test'].idempotencyFingerprint,
        `hmac-sha256:${'C'.repeat(43)}`
      );
    },
  },
];
