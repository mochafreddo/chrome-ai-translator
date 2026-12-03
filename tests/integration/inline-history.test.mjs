import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExtensionBrowser, serveFixture, until, closeSessionBrowser, createBrowserSessionId } from './harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const session = createBrowserSessionId('inline-history');
const fixture = await serveFixture(join(here, 'fixtures/inline-translation.html'));
let ctx;
const requests = [];
const failures = [];
try {
  ctx = await launchExtensionBrowser({ session, url: fixture.url, extensionDir: join(here, '../../extension') });
  const target = await ctx.findTarget(target => target.type === 'service_worker' &&
    target.url.startsWith(`chrome-extension://${ctx.extension.id}/`));
  assert.ok(target, 'An extension worker is running');
  const worker = await ctx.attach(target.id, 'service_worker');
  ctx.cdp.on('Fetch.requestPaused', (event, sessionId) => {
    if (sessionId !== worker.sessionId) return;
    void (async () => {
      assert.equal(event.request.url, 'https://api.openai.com/v1/responses');
      const preflight = event.request.method === 'OPTIONS';
      const records = preflight ? [] : JSON.parse(JSON.parse(event.request.postData).input).records;
      requests.push(...records.map(record => record.template));
      const data = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text',
        text: JSON.stringify({ translations: records.map(({ id }) => ({ id, template: '관찰용 번역입니다.' })) }),
      }] }] };
      const result = await ctx.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId, responseCode: preflight ? 204 : 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
          { name: 'Access-Control-Allow-Methods', value: 'POST, OPTIONS' }],
        ...(preflight ? {} : { body: Buffer.from(JSON.stringify(data)).toString('base64') }),
      }, sessionId);
      assert.ok(!result.__error && !result.__timeout, 'Mock response succeeds');
    })().catch(async error => {
      failures.push(error.message);
      await ctx.cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }, sessionId);
    });
  });
  const intercepted = await ctx.cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  }, worker.sessionId);
  assert.ok(!intercepted.__error && !intercepted.__timeout, 'Intercept before storing a synthetic key');
  await ctx.page.navigate(`chrome-extension://${ctx.extension.id}/options.html`);
  await ctx.page.evaluate(`(() => {
    document.getElementById('apiKey').value = 'history-only-synthetic-key';
    document.querySelector('input[name="buttonVisibility"][value="onInvocation"]').checked = true;
    document.getElementById('btnSave').click();
  })()`);
  assert.ok(await until(() => ctx.page.evaluate("document.getElementById('status').textContent === 'Saved.'"), 5000, 100));
  const pageA = new URL('?visit=a', fixture.url).href;
  const pageB = new URL('?visit=b', fixture.url).href;
  await ctx.page.navigate(pageA);
  await ctx.page.evaluate(`(() => {
    const article = document.querySelector('main');
    article.innerHTML = '<p id="first">The first visible paragraph establishes an active translation.</p>';
    addEventListener('pageshow', event => {
      if (event.isTrusted && event.persisted) document.documentElement.dataset.cacheRestored = 'yes';
    });
  })()`);
  let notUsed = [];
  ctx.cdp.on('Page.backForwardCacheNotUsed', event => {
    notUsed = event.notRestoredExplanations.map(({ reason }) => reason);
  });
  async function start() {
    const invoked = await ctx.cdp.send('Extensions.triggerAction', { id: ctx.extension.id, targetId: ctx.tab.targetId });
    assert.ok(!invoked.__error && !invoked.__timeout, 'Toolbar prepares page');
    assert.ok(await until(() => ctx.page.evaluate("Boolean(document.getElementById('chrome-ai-translator-inline'))"), 5000, 100),
      'Inline content is initialized in the selected document');
    let panelTarget;
    assert.ok(await until(async () => {
      panelTarget = await ctx.findTarget(target => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`);
      return Boolean(panelTarget);
    }, 5000, 100), 'The extension panel is available');
    const panel = await ctx.attach(panelTarget.id);
    assert.ok(await until(() => panel.evaluate(
      "!document.getElementById('btnInlineTranslate').disabled && document.getElementById('btnInlineStop').disabled"
    ), 10000, 100), 'The panel resolved its active document');
    await panel.evaluate("document.getElementById('btnInlineTranslate').click()");
    return panel;
  }
  const initialPanel = await start();
  if (!await until(() => ctx.page.evaluate("document.querySelector('#first').textContent.includes('관찰용 번역')"), 10000, 100)) {
    const panelState = await initialPanel.evaluate("document.getElementById('inlineStatus').textContent");
    assert.fail(JSON.stringify({ stage: 'initial translation', panelState, interceptedRecords: requests.length,
      interceptionErrors: failures.length }));
  }
  async function insert(marker) {
    await ctx.page.evaluate(`(() => {
      const paragraph = document.createElement('p');
      paragraph.textContent = ${JSON.stringify(marker)};
      document.querySelector('main').prepend(paragraph);
    })()`);
  }
  const fragment = 'A fresh fragment control remains eligible.';
  await ctx.page.evaluate("location.hash = 'first'; true");
  await insert(fragment);
  assert.ok(await until(() => requests.includes(fragment), 5000, 100), 'Fragment navigation preserves an active operation');
  const backgroundTab = await ctx.cdp.send('Target.createTarget', { url: pageB });
  await ctx.cdp.send('Target.activateTarget', { targetId: backgroundTab.targetId });
  const hidden = await until(() => ctx.page.evaluate('document.hidden'), 3000, 100);
  await ctx.cdp.send('Target.activateTarget', { targetId: ctx.pageTarget.id });
  await ctx.cdp.send('Target.closeTarget', { targetId: backgroundTab.targetId });
  const tab = 'A fresh tab visibility control remains eligible.';
  await insert(tab);
  assert.ok(await until(() => requests.includes(tab), 5000, 100), 'Switching tabs preserves an active operation');
  await ctx.page.evaluate(`(() => {
    const article = document.querySelector('main');
    for (let index = 0; index < 27; index++) {
      const paragraph = document.createElement('p');
      paragraph.style.cssText = 'margin:0;line-height:18px;white-space:nowrap';
      paragraph.textContent = 'Budget fixture ' + index + ': ' + 'ordinary article text '.repeat(250) + '.';
      article.append(paragraph);
    }
  })()`);
  assert.ok(await until(() => requests.filter(template => template.startsWith('Budget fixture ')).length === 27, 15000, 100),
    'Initial visit spends enough budget that the later paragraph would exceed its remaining allowance');
  await ctx.page.navigate(pageB);
  await ctx.page.evaluate('history.back(); true');
  assert.ok(await until(() => ctx.page.evaluate("location.search === '?visit=a'"), 5000, 100));
  const persisted = await until(() => ctx.page.evaluate("document.documentElement.dataset.cacheRestored === 'yes'"), 3500, 100);
  const marker = 'The restored article can afford this short paragraph.';
  const budgetMarker = 'Restored article budget control: ' + 'more ordinary article text '.repeat(100) + '.';
  let autoRequest = null;
  let explicitStart = null;
  if (persisted) {
    await insert(marker);
    assert.ok(await ctx.page.evaluate("document.querySelector('main').firstElementChild.getBoundingClientRect().top < innerHeight"));
    autoRequest = Boolean(await until(() => requests.includes(marker), 5000, 100));
    if (!autoRequest) {
      await insert(budgetMarker);
      await start();
      explicitStart = Boolean(await until(() => requests.includes(marker) && requests.includes(budgetMarker), 5000, 100));
    }
  }
  console.log(JSON.stringify({ browser: ctx.browserVersion, persisted: Boolean(persisted), autoRequest,
    explicitStart, tabBecameHidden: Boolean(hidden), notUsed }, null, 2));
  assert.deepEqual(failures, [], 'Every provider request was fulfilled locally');
  assert.ok(hidden, 'Tab visibility control actually hid the original page');
  assert.ok(persisted, 'Unverified: Chrome did not restore the page from its back/forward cache');
  assert.equal(autoRequest, false, 'Restored page must wait for an explicit Start');
  assert.equal(explicitStart, true, 'Fresh Start submits both the short probe and the paragraph that exceeds the old budget');
} finally {
  ctx?.close();
  try { await closeSessionBrowser(session); } finally { await fixture.close(); }
}
