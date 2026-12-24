import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import defaultModel from '../../extension/default-model.js';
import { closeSessionBrowser, createChecks, launchExtensionBrowser, serveFixture } from './harness.mjs';
import { withApiKey } from './live-key.mjs';
import { observeModelRequests } from './model-request-evidence.mjs';
import { followsPrompt, isKeptOftenEnough, PROMPT_SAMPLES, requestFailed, RUNS } from './prompt-samples.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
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

async function runSamples({ page, worker }) {
  const kept = Object.fromEntries(Object.keys(PROMPT_SAMPLES).map((name) => [name, 0]));
  const samples = Object.entries(PROMPT_SAMPLES).map(([name, { html }]) => [name, html]);
  await page.evaluate(inPage(loadCodec, CODEC_SCRIPTS));
  for (let run = 1; run <= RUNS; run += 1) {
    const records = await page.evaluate(inPage(prepareRecords, samples));
    const results = await worker.evaluate(inPage(translateRecords, records), 200000);
    const failed = results.filter(requestFailed);
    if (!check(`run ${run} reaches the model`, !failed.length,
      failed.map(({ id, terminalCode, messageKey }) => `${id}: ${messageKey} ${terminalCode}`).join(', '))) return;
    for (const { id, disposition, template } of results) {
      const text = template ? await page.evaluate(inPage(readTranslation, id, template)) : '';
      if (followsPrompt(id, { disposition, text })) kept[id] += 1;
      else console.log(`  ${id}, run ${run}: ${disposition} ${JSON.stringify(text)}`);
    }
  }
  for (const [name, count] of Object.entries(kept)) {
    check(`${name} follows the prompt often enough (${count}/${RUNS})`, isKeptOftenEnough(name, count));
  }
}

async function main() {
  const session = randomUUID();
  const fixture = await serveFixture(join(HERE, 'fixtures', 'inline-translation.html'));
  const usage = { requests: 0, inputTokens: 0, outputTokens: 0, models: new Set() };
  let ctx = null;
  try {
    ctx = await launchExtensionBrowser({ session, url: fixture.url, extensionDir: join(ROOT, 'extension') });
    const target = await ctx.findTarget(({ type, url }) => type === 'service_worker' &&
      url.startsWith(`chrome-extension://${ctx.extension.id}/`));
    if (!check('extension worker is available', Boolean(target))) return;
    const worker = await ctx.attach(target.id, 'service_worker');
    const evidence = await observeModelRequests(ctx.cdp, worker.sessionId, {
      onResponse: async ({ model, inputTokens, outputTokens }) => {
        usage.requests += 1;
        usage.inputTokens += inputTokens || 0;
        usage.outputTokens += outputTokens || 0;
        if (model) usage.models.add(model);
      },
    });
    await withApiKey({
      page: ctx.page,
      extension: ctx.extension,
      envPath: join(ROOT, '.env.local'),
      targetLanguage: TARGET_LANGUAGE,
      onCleared: (cleared) => check('the API key is cleared from the browser profile', cleared),
    }, async (saved) => {
      if (!check('options page saves an API key and the target language',
        saved.hasKey === true && saved.targetLanguage === TARGET_LANGUAGE)) return;
      await runSamples({ page: ctx.page, worker });
    });
    await evidence.settle();
    evidence.close();
    check('every request asks for the default model',
      evidence.requests.length > 0 && evidence.requests.every(({ model }) => model === defaultModel.DEFAULT_MODEL),
      [...new Set(evidence.requests.map(({ model }) => model))].join(', '));
    console.log(`  ${usage.requests} requests to ${[...usage.models].join(', ') || 'no model'}: ` +
      `${usage.inputTokens} input and ${usage.outputTokens} output tokens`);
  } finally {
    ctx?.cdp.close();
    await closeSessionBrowser(session);
    fixture.close();
  }
}

main().catch((error) => check('completes without an unexpected error', false, error.message)).finally(finish);
