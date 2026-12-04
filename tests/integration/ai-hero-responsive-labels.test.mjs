// Read-only regression check for the reported AI Hero responsive skill labels.
// It uses the shipped collector and deterministic output at desktop and mobile
// widths. No key is read and no translation request is made.
import { readFileSync } from 'node:fs';
import viewportHarness from '../viewport-harness.js';
import domTree from '../dom-tree.js';
import background from '../../extension/background.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserSessionId,
  browser,
  createChecks,
  launchExtensionBrowser,
  serveFixture,
  until,
  wait,
} from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const [mode, extensionPath, ...extra] = process.argv.slice(2);
if (extra.length || (mode && mode !== '--fixture')) throw new Error('Use --fixture [extension-directory] for the local comparison.');
const EXTENSION_DIR = extensionPath || join(ROOT, 'extension');
const SESSION = createBrowserSessionId('ai-hero-responsive-labels');
const PAGE_URL = 'https://www.aihero.dev/skills-to-tickets';
const { check, failures, finish } = createChecks('ai hero responsive labels');

async function injectInlineTranslation(evaluate) {
  for (const file of background.getInlineContentScriptFiles()) {
    await evaluate(readFileSync(join(EXTENSION_DIR, file), 'utf8'));
  }
}

async function exerciseLabels(page, context, width) {
  await context.cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: width < 901,
    },
    page.sessionId
  );
  await wait(250);
  return page.evaluate(`(async () => {
    const createViewportProbe = ${viewportHarness.createViewportProbe.toString()};
    const captureDomTree = ${domTree.captureDomTree.toString()};
    const cards = [
        ['/skills-to-spec', 'Previous skill'],
        ['/skills-implement', 'Next skill'],
      ]
        .map(([href, label]) => Array.from(
          document.querySelectorAll(\`a[href="\${href}"].min-w-0.flex-1\`)
        ).find((anchor) => anchor.textContent.trim().startsWith(label))
          ?.querySelector('p:last-child'))
        .filter(Boolean);
      const results = [];
      for (const block of cards) {
        block.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise((resolve) => setTimeout(resolve, 75));
        const labels = Array.from(block.querySelectorAll(':scope > span > span'))
          .filter((node) => node.textContent.trim());
        const hidden = labels.find(
          (node) => getComputedStyle(node).display === 'none'
        );
        const visible = labels.find(
          (node) => getComputedStyle(node).display !== 'none'
        );
        const graph = captureDomTree(block);
        const originalHtml = block.outerHTML;
        const hiddenHtml = hidden?.outerHTML || '';
        const originalParent = block.parentNode;
        const originalNextSibling = block.nextSibling;
        const host = document.createElement('div');
        host.style.cssText =
          'position:fixed;left:20px;top:20px;width:400px;z-index:-1';
        document.body.appendChild(host);
        host.appendChild(block);
        const session = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
        session.begin({});
        const viewport = createViewportProbe(session);
        try { viewport.start(block); } finally { viewport.stop(); }
        const records = viewport.records;
        const [record] = records;
        const responsiveAtom = record?.atoms.find(
          (atom) => atom.kind === 'responsive-label'
        );
        const hiddenCount = hidden
          ? record?.template.split(hidden.textContent).length - 1
          : -1;
        const visibleContribution = hidden && visible
          ? Number(visible.textContent.includes(hidden.textContent))
          : -1;
        // Mobile labels may be protected Source Syntax. Add visible prose around the
        // preserved template so both viewports exercise a real DOM change.
        const output = record ? record.template + ' 번역' : '';
        if (record) session.settle(session.takeBatch(), {
          ok: true, results: [{ id: record.id, disposition: 'apply', template: output }],
        });
        const applied = session.progress().counts.translated === 1 && block.textContent.includes('번역');
        const preservedAfterApply = Boolean(
          hidden &&
          hidden.isConnected &&
          hidden.outerHTML === hiddenHtml
        );
        const localDiagnostics = session.outbox.slice();
        session.restore();
        const restored = session.status === 'original';
        originalParent.insertBefore(block, originalNextSibling);
        host.remove();
        const exactGraph = graph.matches();
        results.push({
          labelsFound: Boolean(hidden && visible),
          collectorOutcomeSafe:
            records.length === 1 &&
            Boolean(record) &&
            localDiagnostics.length === 0,
          noHiddenRejection: !localDiagnostics.some((item) =>
            item.localRejection?.reason === 'hidden_content' &&
            item.localRejection?.tag === 'SPAN'
          ),
          hiddenTextExcluded:
            hiddenCount === visibleContribution &&
            responsiveAtom?.preserveText === false &&
            !Object.hasOwn(responsiveAtom, 'label'),
          applied,
          preservedAfterApply,
          restored,
          exactGraph,
          exactHtml: block.outerHTML === originalHtml,
        });
      }
    return { results };
  })().catch((error) => ({ error: error.message, stack: error.stack }))`);
}

async function exerciseLocalOperation() {
  const fixture = await serveFixture(join(HERE, 'fixtures', 'inline-translation.html'));
  let context;
  try {
    context = await launchExtensionBrowser({ session: SESSION, url: fixture.url, extensionDir: EXTENSION_DIR });
    const { page, cdp } = context;
    await injectInlineTranslation(page.evaluate);
    const resize = width => cdp.send('Emulation.setDeviceMetricsOverride',
      { width, height: 800, deviceScaleFactor: 1, mobile: false }, page.sessionId);
    await resize(1200);
    await page.evaluate(`(() => {
      document.body.innerHTML = '<style>.desktop {display:none} @media(min-width:901px){' +
        '.mobile{display:none}.desktop{display:inline}}</style>' +
        '<main><p><span><span class="mobile min-[901px]:hidden">Read this guide</span>' +
        '<span class="desktop hidden min-[901px]:inline">Read the full instructions</span></span></p></main>';
      const desktop = document.querySelector('.desktop');
      const mobile = document.querySelector('.mobile');
      const requests = [];
      const operation = ChromeAiTranslatorInlineTranslationOperation.createInlineTranslationOperation({
        pickArticleRoot: () => document.querySelector('main'),
        async sendMessage(message) {
          if (message.type === 'GET_SETTINGS') return { ok: true, settings: { apiKey: 'synthetic-fixture-key' } };
          if (message.type !== 'TRANSLATE_VISIBLE_BLOCK_BATCH') return { ok: true };
          requests.push(message);
          return { ok: true, results: message.records.map(({ id, template }) => ({
            id, disposition: 'apply', attemptCount: 1,
            template: template.replace('Read the full instructions', '전체 지침 보기').replace('Read this guide', '안내 보기'),
          })) };
        },
      });
      globalThis.responsiveFixture = { operation, desktop, mobile, requests };
      operation.authorize();
      operation.start();
    })()`);
    const expectState = async (expression, description) => {
      const observed = await until(() => page.evaluate(expression), 5000, 50);
      return check(description, observed === true);
    };
    if (!await expectState('responsiveFixture.desktop.textContent === "전체 지침 보기"', 'the initial desktop label translates')) return;
    await resize(600);
    if (!await expectState('responsiveFixture.mobile.textContent === "안내 보기"', 'resizing translates the newly visible label')) return;
    const evidence = await page.evaluate(`responsiveFixture.requests.map(request => ({
      id: request.operationId, records: request.records.map(record => record.template)
    }))`);
    check('each request contains only its visible label within the same Operation',
      evidence.length === 2 && evidence[0].id === evidence[1].id &&
      evidence.every(entry => entry.records.length === 1) &&
      evidence[0].records[0].includes('Read the full instructions') && !evidence[0].records[0].includes('Read this guide') &&
      evidence[1].records[0].includes('Read this guide') && !evidence[1].records[0].includes('Read the full instructions'));
    await resize(1200);
    if (!await expectState('responsiveFixture.desktop.textContent === "전체 지침 보기" && responsiveFixture.requests.length === 2',
      'returning to desktop reuses the cached result')) return;
    await page.evaluate('responsiveFixture.desktop.setAttribute("aria-label", "Page label")');
    await resize(600);
    if (!await expectState('responsiveFixture.operation.getStatus().progress.includes("Changed 1")',
      'an unsafe label swap is excluded from completed progress')) return;
    check('the page edit and the previous translation survive the unsafe swap',
      await page.evaluate(`responsiveFixture.desktop.textContent === '전체 지침 보기' &&
        responsiveFixture.desktop.getAttribute('aria-label') === 'Page label' && responsiveFixture.requests.length === 2`));
    await page.evaluate(`(async () => {
      const { desktop, operation } = responsiveFixture;
      const node = desktop.firstChild;
      const value = node.nodeValue;
      node.nodeValue = 'Edited by the page';
      await operation.restore();
      if (node.nodeValue !== 'Edited by the page' || operation.getStatus().pendingRestoreCount !== 1) {
        throw new Error('Unsafe restoration discarded the page edit or the retained restoration record');
      }
      node.nodeValue = value;
      desktop.removeAttribute('aria-label');
      await operation.restore();
    })()`);
    await expectState(`responsiveFixture.desktop.textContent === 'Read the full instructions' &&
      responsiveFixture.mobile.textContent === 'Read this guide'`, 'Original text restores both source labels');
  } finally {
    context?.close();
    await fixture.close();
  }
}

async function main() {
  let context = null;
  let stopWatchingRequests = null;
  try {
    context = await launchExtensionBrowser({
      session: SESSION,
      url: PAGE_URL,
      extensionDir: EXTENSION_DIR,
    });
    if (!check('extension is loaded', Boolean(context.extension))) return;
    if (!check('driver opened the reported page', Boolean(context.page))) return;
    const ready = await until(
      () => context.page.evaluate(
        `Boolean(document.querySelector('a[href="/skills-implement"].min-w-0.flex-1 p:last-child'))`
      ),
      20000,
      250
    );
    if (!check('reported responsive labels rendered', ready === true)) return;
    const modelRequests = [];
    stopWatchingRequests = context.cdp.on(
      'Network.requestWillBeSent',
      (params) => {
        if (/^https:\/\/(?:api\.openai\.com|openrouter\.ai)\//.test(String(params?.request?.url || ''))) {
          modelRequests.push(params.request.url);
        }
      }
    );
    await context.cdp.send(
      'Network.enable',
      {},
      context.page.sessionId
    );
    const workerTargets = (await context.listTargets()).filter(
      (target) =>
        target.type === 'service_worker' &&
        String(target.url || '').startsWith(
          `chrome-extension://${context.extension.id}/`
        )
    );
    const workerSessions = [];
    for (const target of workerTargets) {
      const worker = await context.attach(target.targetId, target.type);
      workerSessions.push(worker.sessionId);
      await context.cdp.send('Network.enable', {}, worker.sessionId);
    }
    if (!check(
      'extension worker network is observed',
      workerSessions.length > 0
    )) return;
    await injectInlineTranslation(context.page.evaluate);

    for (const [label, width] of [['desktop', 1200], ['mobile', 600]]) {
      const result = await exerciseLabels(context.page, context, width);
      check(
        `${label}: both related-skill titles collect, apply, and restore`,
        result?.results?.length === 2 &&
          result.results.every((item) =>
            Object.values(item).every((value) => value === true)
          ),
        JSON.stringify(result)
      );
      check(
        `${label}: no model request was sent`,
        modelRequests.length === 0,
        JSON.stringify({ modelRequests: modelRequests.length })
      );
    }
  } finally {
    stopWatchingRequests?.();
    context?.close();
  }
}

try {
  if (mode === '--fixture') await exerciseLocalOperation();
  else await main();
} catch (error) {
  failures.push('harness');
  console.error(
    `FAIL ai hero responsive labels - harness threw: ${
      error?.message || error
    }`
  );
} finally {
  await browser(['--session', SESSION, 'close']).catch(() => {});
}

finish();
