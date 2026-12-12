// Unbilled regression and reported-page check. Collection, serialization, DOM
// apply, focus/click behavior, and exact restoration use deterministic output.
// No key is read and no translation request is made. The live heading count is
// observed, not pinned; markup drift or a missing page fails this check.
import { readFileSync } from 'node:fs';
import viewportHarness from '../viewport-harness.js';
import domTree from '../dom-tree.js';
import background from '../../extension/background.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserSessionId, browser, createChecks, launchExtensionBrowser, serveFixture, until } from './harness.mjs';
import { parseBrowserCheckMode } from './browser-check-mode.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIR = join(HERE, '..', '..', 'extension');
const SESSION = createBrowserSessionId('heading-permalink');
const PAGE_URL = 'https://code.claude.com/docs/en/advisor';
const mode = parseBrowserCheckMode(process.argv.slice(2));
const { check, failures, finish } = createChecks('heading permalink');

async function inject(evaluate) {
  for (const file of background.getInlineContentScriptFiles()) {
    await evaluate(readFileSync(join(EXTENSION_DIR, file), 'utf8'));
  }
  await evaluate(`globalThis.createViewportProbe = ${viewportHarness.createViewportProbe.toString()}`);
  await evaluate(`globalThis.captureDomTree = ${domTree.captureDomTree.toString()}`);
}

// Runs in the page, so references never leave the DOM being checked.
async function exerciseHeadings(fixture) {
  const headings = document.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]');
  const results = [];
  for (const heading of headings) {
    const button = fixture && heading.querySelector(':scope > button[data-anchor-id]');
    const action = button || Array.from(heading.querySelectorAll('a')).find((link) =>
      link.getAttribute('href') === `#${heading.id}` && !/[\p{L}\p{N}]/u.test(link.textContent));
    if (!action) continue;
    if (fixture && Boolean(button) !== (heading.id === 'copy')) {
      results.push({ expectedControl: false });
      continue;
    }
    heading.scrollIntoView({ block: 'center', behavior: 'instant' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!heading.getBoundingClientRect().width || !heading.getBoundingClientRect().height) continue;
    const originalHtml = heading.outerHTML;
    const graph = captureDomTree(heading);
    let control = action;
    while (control.parentElement !== heading) control = control.parentElement;
    const leading = heading.firstChild === control;
    const controlHtml = control.outerHTML;
    const target = action.getAttribute(button ? 'data-anchor-id' : 'href');
    const label = action.getAttribute('aria-label');
    let clicks = 0;
    let buttonClicks = 0;
    if (button) button.onclick = () => { buttonClicks += 1; };
    const clickReachedTarget = (count) => {
      action.click();
      return clicks === count && (button ? buttonClicks === count && target === heading.id : location.hash === target);
    };
    const onClick = () => { clicks += 1; };
    action.addEventListener('click', onClick);
    const session = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
    session.begin({});
    const viewport = createViewportProbe(session);
    try { viewport.start(heading); } finally { viewport.stop(); }
    const records = viewport.records;
    const [record] = records;
    if (records.length !== 1 || session.progress().counts.pending !== 1) {
      results.push({ collected: false, rejection: session.outbox.map((item) => item.localRejection) });
      action.removeEventListener('click', onClick);
      continue;
    }
    // The reported headings wrap their prose in a span. Preserve every Placeholder Token
    // literally while substituting deterministic text between placeholder boundaries.
    const output = record.template.split(/(⟦[^⟧]+⟧)/g)
      .map((part) => part.startsWith('⟦') || !part.trim() ? part : '번역된 제목')
      .join('');
    action.focus();
    const focusedBefore = document.activeElement === action;
    session.settle(session.takeBatch(), { ok: true, results: [{ id: record.id, disposition: 'apply', template: output }] });
    const applied = session.progress().counts.translated === 1 && heading.textContent.includes('번역된 제목');
    const request = JSON.stringify({ template: record.template, atoms: record.atoms, contract: record.contract });
    const localOnly = !request.includes(target) && !request.includes(label) && !request.includes('\u200b');
    const preserved = control.outerHTML === controlHtml && action.isConnected &&
      (leading ? heading.firstChild === control : heading.lastChild === control) &&
      document.activeElement === action;
    const clickedAfterApply = clickReachedTarget(1);
    // Fragment navigation may move focus to the heading; focus the control
    // again so restoration is tested independently from that native behavior.
    action.focus();
    const focusedBeforeRestore = document.activeElement === action;
    session.restore();
    const restored = session.status === 'original';
    const exactGraph = graph.matches();
    const focusedAfterRestore = document.activeElement === action;
    results.push({ collected: true, applied, translated: output !== record.template,
      localOnly, preserved, focusedBefore, clickedAfterApply, restored,
      exactGraph, exactHtml: heading.outerHTML === originalHtml, focusedBeforeRestore, focusedAfterRestore,
      clickedAfterRestore: clickReachedTarget(2) });
    action.removeEventListener('click', onClick);
  }
  return results;
}

async function verifyPage(page, label) {
  await inject(page.evaluate);
  const results = await page.evaluate(`(${exerciseHeadings.toString()})(${label === 'fixture'}).catch(error => ({ error: error.message, stack: error.stack }))`, 20000);
  check(`${label}: observed heading count`, Array.isArray(results) && results.length > 0, JSON.stringify(results));
  if (label === 'fixture') check('fixture exercises both links and the copy button', results?.length === 3);
  console.log(`INFO ${label}: ${results?.length ?? 0} affected visible headings observed`);
  if (!Array.isArray(results)) return;
  for (const [index, result] of results.entries()) {
    check(`${label}: heading ${index + 1} collects, applies, and restores`,
      Object.values(result).every((value) => value === true), JSON.stringify(result));
  }
}

let ctx;
let fixture;
try {
  if (mode.fixture) fixture = await serveFixture(join(HERE, 'fixtures', 'heading-permalink.html'));
  ctx = await launchExtensionBrowser({ session: SESSION, url: fixture?.url || PAGE_URL, extensionDir: EXTENSION_DIR });
  if (!ctx.page || !ctx.extension) throw new Error('Fixture page or extension did not load');
  if (mode.fixture) await verifyPage(ctx.page, 'fixture');
  if (mode.reported) {
    if (mode.fixture) await ctx.page.navigate(PAGE_URL);
    const ready = await until(() => ctx.page.evaluate(`document.querySelectorAll('h2[id] a[href^="#"]').length > 0`), 20000);
    if (check('reported page renders heading permalinks', ready)) await verifyPage(ctx.page, 'reported page');
  }
} catch (error) {
  failures.push('harness');
  console.error(`FAIL heading permalink - ${error?.message || error}`);
} finally {
  ctx?.close();
  fixture?.close();
  await browser(['--session', SESSION, 'close']).catch(() => {});
}
finish();
