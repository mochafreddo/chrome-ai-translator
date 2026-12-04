const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, chmodSync, symlinkSync, rmSync, realpathSync, statSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { loadQualityCorpus } = require('./integration/model-quality-corpus.mjs');
const { coverageMatches, summarizeQuality, inlineQualityCompleted, inlineQualityTerminal, mockDisplayedProseMatches } = require('./integration/model-quality-observation.mjs');
const { runEvaluation } = require('./integration/evaluation-execution.mjs');
const { createQualityExperiment, resolveQualityOutput } = require('./integration/model-quality.mjs');
const { createBudget } = require('./integration/routing-budget.mjs');

const APPROVED_DOCUMENT_IDS = [
  'en-ko_KR_#_news_#_en.ndtv.com.357237',
  'en-ko_KR_#_news_#_guardian.229338',
  'en-ko_KR_#_social_#_114151944720213193',
  'en-ko_KR_#_social_#_114157282362077575',
  'en-ko_KR_#_literary_#_rink_rats_chapter1',
  'en-ko_KR_#_literary_#_rink_rats_chapter2',
];
const WMT_SOURCE_SHA256 = '33b14dc670e28225ce742290718c513c1545c2c500d33667a4d01d776ca58dbc';
const hash = value => createHash('sha256').update(value).digest('hex');

function withTemporaryWmt(test) {
  const root = mkdtempSync(join(tmpdir(), 'model-quality-preparation-'));
  chmodSync(root, 0o700);
  const fixtureDir = root;
  const pages = [];
  for (let index = 1; index <= 6; index += 1) {
    const filename = `synthetic-${index}.html`;
    const contents = `<!doctype html><html><body><p>Synthetic fixture ${index}.</p></body></html>`;
    writeFileSync(join(fixtureDir, filename), contents, { flag: 'wx', mode: 0o600 });
    pages.push({
      id: `synthetic-${index}`,
      file: filename,
      fixture_sha256: hash(contents),
      doc_id: APPROVED_DOCUMENT_IDS[index - 1],
      reference_file: `reference-must-not-be-read-${index}.txt`,
    });
  }
  const manifestPath = join(root, 'wmt-manifest.json');
  const manifest = { source_sha256: WMT_SOURCE_SHA256, pages };
  writeFileSync(manifestPath, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
  try {
    return test({ root, fixtureDir, pages, manifest, manifestPath });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function makeRecord(profileKey, inputHash, networkId, flow = 'inline') {
  return {
    id: `${profileKey}-${flow}`,
    page: 'technical',
    flow,
    profileKey,
    profile: { priceCap: { prompt: 0.3, completion: 1.2, request: 0 } },
    success: true,
    requests: [{
      networkId,
      phase: 'initial',
      inputHash,
      maxOutputTokens: 4096,
      inputBytes: 200,
    }],
  };
}

function makeObserver(records) {
  const ids = records.flatMap(record => record.requests.map(request => request.networkId));
  return {
    requestIds: new Set(ids),
    responses: new Map(ids.map(id => [id, { valid: true }])),
  };
}

exports.name = 'model quality preparation';
exports.tests = [{
  name: 'both model quality commands reject a repository output through its real parent before creating it',
  fn() {
    withTemporaryWmt(({ root }) => {
      assert.equal(resolveQualityOutput(join(root, 'evaluation')), join(realpathSync(root), 'evaluation'));
      assert.throws(() => resolveQualityOutput(__dirname), /output must be outside the repository/i);
      const corpus = ['--wmt-corpus', join(root, 'missing.json')];
      for (const layout of ['main', 'linked']) {
        const checkout = join(root, layout);
        const parent = join(checkout, 'reports');
        mkdirSync(parent, { recursive: true });
        if (layout === 'main') mkdirSync(join(checkout, '.git'));
        else writeFileSync(join(checkout, '.git'), 'gitdir: ../main/.git/worktrees/linked\n');
        const alias = join(root, layout + '-reports');
        symlinkSync(parent, alias, 'dir');
        const output = join(alias, 'evaluation');
        for (const [entry, args] of [
          ['mock', [...corpus, '--output', output]],
          ['live', ['--output', output, ...corpus, '--budget-usd', '5']],
        ]) {
          const result = spawnSync(process.execPath, [join(__dirname, 'integration', `model-quality.${entry}.mjs`), ...args],
            { cwd: root, encoding: 'utf8' });
          assert.equal(result.status, 1);
          assert.match(result.stderr, /output must be outside the repository/i);
          assert.equal(existsSync(output), false);
        }
      }
    });
  },
}, {
  name: 'loads the frozen 3 regression, 3 application, and 6 synthetic WMT fixtures without references',
  fn() {
    let temporaryRoot;
    withTemporaryWmt(({ fixtureDir, manifestPath, pages }) => {
      temporaryRoot = fixtureDir;
      assert.equal((statSync(fixtureDir).mode & 0o777), 0o700);
      assert.equal((statSync(manifestPath).mode & 0o777), 0o600);
      for (const page of pages) {
        assert.equal((statSync(join(fixtureDir, page.file)).mode & 0o777), 0o600);
        assert.equal(existsSync(join(fixtureDir, page.reference_file)), false);
      }
      const corpus = loadQualityCorpus(manifestPath);
      assert.equal(corpus.pages.length, 12);
      assert.equal(corpus.pages.filter(page => page.id.startsWith('regression-')).length, 3);
      assert.equal(corpus.pages.filter(page => page.id.startsWith('application-')).length, 3);
      assert.equal(corpus.pages.filter(page => page.id.startsWith('synthetic-')).length, 6);
      assert.equal(new Set(corpus.pages.map(page => page.id)).size, 12);
      assert.equal(corpus.wmtSourceSha256, WMT_SOURCE_SHA256);
      assert.equal(corpus.pages.some(page => 'reference_file' in page), false);
    });
    assert.equal(existsSync(temporaryRoot), false);
  },
}, {
  name: 'rejects an unapproved or repeated WMT document ID even when HTML hashes match',
  fn() {
    withTemporaryWmt(({ manifestPath, manifest, pages }) => {
      for (const docId of ['unapproved-document', pages[0].doc_id]) {
        pages[1].doc_id = docId;
        writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
        assert.throws(() => loadQualityCorpus(manifestPath), /confirmed six-document WMT snapshot/);
      }
    });
  },
}, {
  name: 'rejects a changed frozen fixture hash',
  fn() {
    withTemporaryWmt(({ fixtureDir, manifestPath, pages }) => {
      writeFileSync(join(fixtureDir, pages[2].file), '<html>changed</html>', { mode: 0o600 });
      assert.throws(() => loadQualityCorpus(manifestPath), /fingerprint mismatch/);
    });
  },
}, {
  name: 'rejects traversal, symlinks, and duplicate synthetic page ids',
  fn() {
    withTemporaryWmt(({ fixtureDir, manifestPath, manifest, pages }) => {
      const original = pages[0].file;
      pages[0].file = '../outside.html';
      writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
      assert.throws(() => loadQualityCorpus(manifestPath), /Invalid corpus page path/);
      pages[0].file = original;

      const alias = 'synthetic-alias.html';
      symlinkSync(join(fixtureDir, original), join(fixtureDir, alias));
      pages[0].file = alias;
      writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
      assert.throws(() => loadQualityCorpus(manifestPath), /symlinks are not supported/);
      rmSync(join(fixtureDir, alias));
      pages[0].file = original;

      pages[1].id = pages[0].id;
      writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
      assert.throws(() => loadQualityCorpus(manifestPath), /12 unique pages/);
    });
  },
}, {
  name: 'matches Inline blocks as a multiset',
  fn() {
    const duplicate = JSON.stringify({ template: 'same block', atoms: [] });
    const other = JSON.stringify({ template: 'other block', atoms: [{ token: '⟦ATOM⟧' }] });
    const inline = {
      flow: 'inline',
      expected: { blocks: [
        { template: 'same block', atoms: [] },
        { template: 'same block', atoms: [] },
        { template: 'other block', atoms: [{ token: '⟦ATOM⟧' }] },
      ] },
      requests: [
        { phase: 'initial', blockKeys: [other, duplicate] },
        { phase: 'repair', blockKeys: ['uncensused repair input'] },
        { phase: 'initial', blockKeys: [duplicate] },
      ],
    };
    assert.equal(coverageMatches(inline), true);
    inline.requests[2].blockKeys = [];
    assert.equal(coverageMatches(inline), false);

  },
}, {
  name: 'requires an observed completion for every request and matching initial inputs across profiles',
  fn() {
    const records = [makeRecord('candidate-a', 'same-input', 'network-a'), makeRecord('candidate-b', 'same-input', 'network-b')];
    const observer = makeObserver(records);
    assert.equal(summarizeQuality(records, observer).groups.length, 2);

    const unmatched = { ...observer, requestIds: new Set([...observer.requestIds, 'orphan-request']) };
    assert.throws(() => summarizeQuality(records, unmatched), /completion evidence/);
    const failedResponse = { ...observer, responses: new Map(observer.responses) };
    failedResponse.responses.set('network-b', { valid: false });
    assert.throws(() => summarizeQuality(records, failedResponse), /completion evidence/);

    const mismatched = [records[0], { ...records[1], requests: [{ ...records[1].requests[0], inputHash: 'different-input' }] }];
    assert.equal(summarizeQuality(mismatched, makeObserver(mismatched)).initialInputsMatched, false);

    const [first, second] = records;
    first.requests.push({ ...first.requests[0], networkId: 'a2', inputHash: 'another-input' });
    second.requests.unshift({ ...second.requests[0], networkId: 'b2', inputHash: 'another-input' });
    assert.equal(summarizeQuality(records, makeObserver(records)).initialInputsMatched, true);
    assert.deepEqual(second.requests.map(request => request.networkId), ['b2', 'network-b']);
    second.requests[0].maxOutputTokens++;
    assert.equal(summarizeQuality(records, makeObserver(records)).initialInputsMatched, false);
    second.requests[0].maxOutputTokens--;
    second.requests.push({ ...second.requests[0], networkId: 'b3' });
    assert.equal(summarizeQuality(records, makeObserver(records)).initialInputsMatched, false);
  },
}, {
  name: 'rejects missing source prose and serializer refusals',
  fn() {
    const inline = { flow: 'inline', expected: { blocks: [{ template: 'source', atoms: [] }],
      census: { inlineMissing: ['missing source paragraph'], rejectedBlocks: [] } },
      requests: [{ phase: 'initial', blockKeys: [JSON.stringify({ template: 'source', atoms: [] })] }] };
    assert.equal(coverageMatches(inline), false);
    inline.expected.census.inlineMissing = [];
    inline.expected.census.rejectedBlocks = [{ tag: 'P', code: 'unsupported' }];
    assert.equal(coverageMatches(inline), false);
  },
}, {
  name: 'requires every mock block to be applied with no pending, changed, or failed outcomes',
  fn() {
    const outcomes = { translated: 1, partial: 2, pending: 0, changed: 0, failed: 0 };
    assert.equal(inlineQualityCompleted(outcomes, 3, true), true);
    assert.equal(inlineQualityCompleted(outcomes, 3, false), false);
    assert.equal(inlineQualityCompleted(outcomes, 4, true), false);
    for (const key of ['pending', 'changed', 'failed']) {
      assert.equal(inlineQualityCompleted({ ...outcomes, [key]: 1 }, 3, true), false);
    }
  },
}, {
  name: 'distinguishes known terminal outcomes from pending or incomplete mock work',
  fn() {
    assert.equal(inlineQualityTerminal({ translated: 1, partial: 0, changed: 1, failed: 1, pending: 0 }, 3), true);
    assert.equal(inlineQualityTerminal({ translated: 0, partial: 0, changed: 0, failed: 2, pending: 0 }, 2), true);
    const invalid = [
      [{ translated: 1, partial: 0, changed: 0, failed: 0, pending: 0 }, 2],
      [{ translated: 1, partial: 0, changed: 0, failed: 0, pending: 1 }, 1],
      [{ translated: 1, partial: 0, changed: -1, failed: 0, pending: 0 }, 0],
      [{ translated: 1, partial: 0, failed: 0, pending: 0 }, 1],
      [{ translated: 1, partial: 0, changed: 0, failed: 0 }, 1],
      [{ translated: 1, partial: 0, changed: 0, failed: 0, pending: 0 }, 0],
      [{ translated: 1, partial: 0, changed: 0, failed: 0, pending: 0 }, -1],
      [{ translated: 1, partial: 0, changed: 0, failed: 0, pending: 0 }, 1.5],
    ];
    for (const [outcomes, expectedBlocks] of invalid) assert.equal(inlineQualityTerminal(outcomes, expectedBlocks), false);
  },
}, {
  name: 'rejects a lost or reused displayed prose occurrence while allowing synthetic prefixes',
  fn() {
    const pieces = ['The first sentence.', 'Repeated sentence.', 'Repeated sentence.'];
    assert.equal(mockDisplayedProseMatches(pieces, '모의 응답입니다. The first sentence. Repeated sentence. 모의 응답입니다. Repeated sentence.'), true);
    assert.equal(mockDisplayedProseMatches(pieces, 'The first sentence. Repeated sentence. ```code()```'), false);
    assert.equal(mockDisplayedProseMatches(pieces, 'Repeated sentence. Repeated sentence. ```code()```'), false);
  },
}, {
  name: 'rejects quality live without the approved shared USD 5 ledger before preparing output or credentials',
  async fn() {
    const root = mkdtempSync(join(tmpdir(), 'quality-ledger-'));
    const output = join(root, 'must-not-exist');
    let transportOpened = false;
    try {
      await assert.rejects(runEvaluation({ output,
        experiment: createQualityExperiment({ corpus: { pages: [{ id: 'compatibility' }] }, profileKeys: ['deepseek'] }),
        adapter: { live: true, withTransport() { transportOpened = true; } },
        budget: createBudget({ inputTokenLimit: 1048576 }) }), /approved shared USD 5 ledger/);
      assert.equal(transportOpened, false);
      assert.equal(existsSync(output), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

exports.tests.push({
  name: 'quality CLI records eligible, ineligible and unstarted comparisons with accounting',
  async fn() {
    const { PROFILES } = await import('./integration/model-quality.mjs');
    const profiles = PROFILES.slice(0, 2);
    const endpoints = { data: { endpoints: [{
      tag: 'synthetic', status: 0, context_length: 1_048_576, max_completion_tokens: 16000,
      supported_parameters: ['structured_outputs', 'reasoning', 'response_format'],
      pricing: { prompt: 0, completion: 0 },
    }] } };
    const zdr = { data: profiles.map(profile => ({ model_id: profile.model, tag: 'synthetic' })) };
    const adapter = `
      import { createRequire } from 'node:module';
      import { adaptQualityRequest } from './model-quality.mjs';
      import { coverageMatches } from './model-quality-observation.mjs';
      const { originalBody, plainRecord } = createRequire(import.meta.url)('../model-quality.test.js');

      export function createBrowserAdapter() {
        const responses = new Map();
        let callbacks;
        const transport = async ({ body }) => ({ status: 200, text: async () => JSON.stringify({
          status: 'completed', model: body.model,
          usage: { cost: 0.0001, output_tokens_details: { reasoning_tokens: 0 } },
          output: [{ type: 'message', content: [{ type: 'output_text',
            text: JSON.stringify({ translations: [{ id: 'block-1', template: '번역', preservedExpressions: [], namesOnly: false }] }),
          }] }],
        }) });
        return {
          live: true,
          withTransport: execute => execute(transport),
          async prepare(value) { callbacks = value; },
          async execute(entry, record) {
            const block = plainRecord();
            const body = adaptQualityRequest(originalBody([block]), entry.profile);
            if (SCENARIO === 'different' && entry.profileKey === 'gpt-6-luna') body.instructions += ' Different.';
            record.expected = { blocks: [block] };
            await callbacks.request({ body, networkId: entry.id,
              fulfill: async () => { responses.set(entry.id, { valid: true }); },
              fail() { throw new Error('Synthetic quality request was refused.'); },
            });
            Object.assign(record, { success: SCENARIO !== 'unstarted', protectedContent: true,
              appliedAllBlocks: true, targetLanguagePresent: true,
              coverage: { matched: coverageMatches(record), expectedBlocks: 1 },
              outcomes: { translated: 1, partial: 0, pending: 0, changed: 0, failed: 0 } });
            return { source: block.template, translated: '번역', complete: true };
          },
          async settle() {},
          evidence: () => ({ requestIds: new Set(responses.keys()), responses }),
          async close() {},
        };
      }
    `;
    withTemporaryWmt(({ root, manifestPath }) => {
      for (const [scenario, expected] of [['same', true], ['different', false], ['unstarted', null]]) {
        const output = join(root, scenario);
        const preload = `
          import { registerHooks } from 'node:module';
          globalThis.fetch = async url => ({ ok: true, json: async () => String(url).endsWith('/endpoints/zdr')
            ? ${JSON.stringify(zdr)} : ${JSON.stringify(endpoints)} });
          registerHooks({ load(url, context, nextLoad) {
            return url.endsWith('/routing-pilot-browser.mjs')
              ? { format: 'module', shortCircuit: true, source: ${JSON.stringify(adapter.replaceAll('SCENARIO', JSON.stringify(scenario)))} }
              : nextLoad(url, context);
          } });
        `;
        const cli = join(__dirname, 'integration', 'model-quality.live.mjs');
        const execution = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
          cli, '--output', output, '--wmt-corpus', manifestPath, '--budget-usd', '5'], { encoding: 'utf8', timeout: 10000 });
        assert.ifError(execution.error);
        assert.equal(execution.status, expected === true ? 0 : 1, execution.stderr);
        const read = (...parts) => JSON.parse(readFileSync(join(output, ...parts), 'utf8'));
        const completion = read('completion.json');
        assert.equal(completion.comparisonEligible, expected);
        assert.equal(completion.completePlan, expected !== null);
        assert.equal(completion.budget.reservedUsd, 0);
        assert.ok(completion.budget.spentUsd > 0);
        if (expected === null) {
          assert.match(execution.stderr, /safe qualified comparison/);
          assert.equal(completion.comparisonRuns, null);
          assert.equal(existsSync(join(output, 'result.json')), false);
        } else {
          assert.equal(read('result.json').comparisonEligible, expected);
          assert.equal(read('quality', 'summary.json').initialInputsMatched, expected);
        }
        for (const phase of expected === null ? ['compatibility'] : ['compatibility', 'quality']) {
          const accounting = readdirSync(join(output, phase)).filter(name => name.startsWith('accounting-'));
          assert.ok(accounting.length > 0);
          for (const name of accounting) {
            const record = read(phase, name).request;
            assert.equal(record.accounted, true);
            assert.equal(record.cost, 0.0001);
          }
        }
      }
    });
  },
});
