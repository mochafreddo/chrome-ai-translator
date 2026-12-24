import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { closeSessionBrowser, createChecks, launchExtensionBrowser, serveFixture, until } from './harness.mjs';
import { withApiKey } from './live-key.mjs';
import { observeModelRequests } from './model-request-evidence.mjs';
import { createRunBudget, parseComparison } from './prompt-comparison.mjs';
import { followsPrompt, isKeptOftenEnough, PROMPT_SAMPLES, requestFailed, RUNS } from './prompt-samples.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const EXTENSION = join(ROOT, 'extension');
const TARGET_LANGUAGE = 'Korean';
const CODEC_SCRIPTS = ['placeholder-tokens.js', 'inline-template.js', 'inline-block.js'];

const { check, finish } = createChecks('prompt samples live');

async function loadCodec(scripts) {
  for (const src of scripts) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      Object.assign(script, { src, onload: resolve, onerror: () => reject(new Error(`Could not load ${src}`)) });
      document.head.append(script);
    });
  }
}

function prepareRecords(samples) {
  globalThis.promptBlocks = {};
  return samples.map(([id, html]) => {
    const block = document.createElement('p');
    block.innerHTML = html;
    document.body.append(block);
    const { ok, template, atoms, contract, snapshot } = globalThis.ChromeAiTranslatorInlineBlock.serializeBlock(block);
    if (!ok) throw new Error(`Sample ${id} cannot be serialized`);
    globalThis.promptBlocks[id] = { block, snapshot };
    return { id, template, atoms, contract };
  });
}

async function translateRecords(records) {
  const worker = globalThis.createBackgroundWorker({
    chrome, crypto: globalThis.crypto, fetch: (...args) => globalThis.fetch(...args),
  });
  return Promise.all(records.map(async (record) => {
    try {
      const [{ disposition, template, terminalCode, messageKey }] = await worker.translateVisibleBlockBatch([record]);
      return { id: record.id, disposition, template, terminalCode, messageKey };
    } catch (error) {
      return { id: record.id, terminalCode: String(error.code || error.name), messageKey: 'request_failed' };
    }
  }));
}

function readTranslation(id, template) {
  const { block, snapshot } = globalThis.promptBlocks[id];
  const applied = globalThis.ChromeAiTranslatorInlineBlock.applyTranslatedTemplate(snapshot, template);
  return applied.ok ? block.textContent : '';
}

const inPage = (fn, ...args) => `(${fn})(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;

const noneKept = () => Object.fromEntries(Object.keys(PROMPT_SAMPLES).map((name) => [name, 0]));

async function translateSamples({ page, worker }) {
  const samples = Object.entries(PROMPT_SAMPLES).map(([name, { html }]) => [name, html]);
  const records = await page.evaluate(inPage(prepareRecords, samples));
  const results = await worker.evaluate(inPage(translateRecords, records), 200000);
  const failed = results.filter(requestFailed)
    .map(({ id, terminalCode, messageKey }) => `${id}: ${messageKey} ${terminalCode}`);
  const answers = [];
  for (const { id, disposition, template } of results) {
    answers.push({ id, disposition, text: template ? await page.evaluate(inPage(readTranslation, id, template)) : '' });
  }
  return { failed, answers };
}

function countKept(kept, answers, run) {
  for (const { id, disposition, text } of answers) {
    if (followsPrompt(id, { disposition, text })) kept[id] += 1;
    else console.log(`  ${id}, ${run}: ${disposition} ${JSON.stringify(text)}`);
  }
}

async function judge(version) {
  const kept = noneKept();
  for (let run = 1; run <= RUNS; run += 1) {
    const { failed, answers } = await translateSamples(version);
    if (!check(`run ${run} reaches the model`, !failed.length, failed.join(', '))) return;
    countKept(kept, answers, `run ${run}`);
  }
  for (const [name, count] of Object.entries(kept)) {
    check(`${name} follows the prompt often enough (${count}/${RUNS})`, isKeptOftenEnough(name, count));
  }
}

async function settleRun(version, budget) {
  const { model, evidence, usages, settled } = version;
  await until(() => evidence.completedRequests.size === evidence.requestIds.size, 5000, 50);
  await evidence.settle();
  budget.settleRun(model, {
    requests: evidence.requests.slice(settled.requests), usages: usages.slice(settled.usages),
  });
  version.settled = { requests: evidence.requests.length, usages: usages.length };
}

async function compareVersions(versions, budget, budgetUsd) {
  const totals = versions.map(() => ({ runs: 0, kept: noneKept() }));
  async function translateAlternately() {
    for (let run = 1; run <= RUNS; run += 1) {
      for (const [index, version] of versions.entries()) {
        const name = `${version.label} run ${run}`;
        if (!check(`the budget covers ${name}`, budget.canStartRun(version.model))) return;
        const { failed, answers } = await translateSamples(version);
        await settleRun(version, budget);
        if (!check(`${name} reaches the model`, !failed.length, failed.join(', '))) return;
        totals[index].runs += 1;
        countKept(totals[index].kept, answers, name);
      }
    }
  }
  try {
    await translateAlternately();
  } finally {
    for (const name of Object.keys(PROMPT_SAMPLES)) {
      console.log(`  ${name}: ` +
        versions.map(({ label }, index) => `${label} ${totals[index].kept[name]}/${totals[index].runs}`).join(', '));
    }
    console.log(`  spent at most USD ${budget.spentUsd().toFixed(4)} of ${budgetUsd}`);
  }
}

function defaultModelOf(extensionDir) {
  return createRequire(import.meta.url)(join(extensionDir, 'default-model.js')).DEFAULT_MODEL;
}

async function withExtension({ extensionDir, url, label }, run) {
  const session = randomUUID();
  const named = (name) => (label ? `${label}: ${name}` : name);
  const model = defaultModelOf(extensionDir);
  const usages = [];
  let ctx = null;
  try {
    ctx = await launchExtensionBrowser({ session, url, extensionDir });
    const target = await ctx.findTarget((candidate) => candidate.type === 'service_worker' &&
      candidate.url.startsWith(`chrome-extension://${ctx.extension.id}/`));
    if (!check(named('extension worker is available'), Boolean(target))) return;
    const worker = await ctx.attach(target.id, 'service_worker');
    const evidence = await observeModelRequests(ctx.cdp, worker.sessionId, {
      onResponse: async (response) => { usages.push(response); },
    });
    await withApiKey({
      page: ctx.page,
      extension: ctx.extension,
      envPath: join(ROOT, '.env.local'),
      targetLanguage: TARGET_LANGUAGE,
      onCleared: (cleared) => check(named('the API key is cleared from the browser profile'), cleared),
    }, async (saved) => {
      if (!check(named('options page saves an API key and the target language'),
        saved.hasKey === true && saved.targetLanguage === TARGET_LANGUAGE)) return;
      await ctx.page.evaluate(inPage(loadCodec, CODEC_SCRIPTS));
      await run({ label, model, page: ctx.page, worker, evidence, usages, settled: { requests: 0, usages: 0 } });
    });
    await evidence.settle();
    evidence.close();
    check(named('every request asks for the default model'),
      evidence.requests.length > 0 && evidence.requests.every((request) => request.model === model),
      [...new Set(evidence.requests.map((request) => request.model))].join(', '));
    const sum = (field) => usages.reduce((total, usage) => total + (usage[field] || 0), 0);
    const answeredBy = new Set(usages.map((usage) => usage.model).filter(Boolean));
    console.log(`  ${named(`${usages.length} requests to ${[...answeredBy].join(', ') || 'no model'}`)}: ` +
      `${sum('inputTokens')} input and ${sum('outputTokens')} output tokens`);
  } finally {
    ctx?.cdp.close();
    await closeSessionBrowser(session);
  }
}

async function withBaseExtension(base, run) {
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`);
  const directory = mkdtempSync(join(tmpdir(), 'chrome-ai-translator-base-'));
  try {
    const archive = join(directory, 'extension.tar');
    git('archive', '--output', archive, commit, 'extension');
    execFileSync('tar', ['-xf', archive, '-C', directory]);
    await run({ extensionDir: join(directory, 'extension'), label: `base ${commit.slice(0, 7)}` });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function main() {
  const comparison = parseComparison(process.argv.slice(2));
  const fixture = await serveFixture(join(HERE, 'fixtures', 'inline-translation.html'));
  const { url } = fixture;
  try {
    if (!comparison) {
      await withExtension({ extensionDir: EXTENSION, url }, judge);
      return;
    }
    const { base, budgetUsd } = comparison;
    const budget = createRunBudget(budgetUsd);
    await withBaseExtension(base, async (baseVersion) => {
      if (![baseVersion.extensionDir, EXTENSION].every((directory) => budget.canStartRun(defaultModelOf(directory)))) {
        throw new Error(`USD ${budgetUsd} cannot cover the worst case of one run.`);
      }
      await withExtension({ ...baseVersion, url }, (before) =>
        withExtension({ extensionDir: EXTENSION, label: 'current', url }, (after) =>
          compareVersions([before, after], budget, budgetUsd)));
    });
  } finally {
    fixture.close();
  }
}

main().catch((error) => check('completes without an unexpected error', false, error.message)).finally(finish);
