import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { browser, launchExtensionBrowser, serveFixture, until, wait } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSION = `inline-consent-${randomUUID().slice(0, 8)}`;
let ctx;
let fixture;
const requests = [];
const failures = [];
const concealedRequests = [];

async function click(page, point) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ctx.cdp.sendInput('Input.dispatchMouseEvent', {
      type, ...point, button: 'left', clickCount: 1,
    }, page.sessionId);
  }
}

async function main() {
  fixture = await serveFixture(join(HERE, 'fixtures/inline-translation.html'));
  ctx = await launchExtensionBrowser({ session: SESSION, url: fixture.url,
    extensionDir: join(HERE, '../../extension') });
  const target = await ctx.findTarget(target => target.type === 'service_worker' &&
    target.url.startsWith(`chrome-extension://${ctx.extension.id}/`));
  assert.ok(target, 'Worker is available');
  const worker = await ctx.attach(target.id, 'service_worker');
  assert.ok(await until(() => worker.evaluate("typeof globalThis.chrome?.sidePanel?.open === 'function'"), 5000, 100),
    'Worker side panel API is ready');
  await worker.evaluate(`(() => {
    const open = chrome.sidePanel.open.bind(chrome.sidePanel);
    globalThis.consentPanelOpens = [];
    chrome.sidePanel.open = options => {
      const result = { tabId: options.tabId, opened: false };
      globalThis.consentPanelOpens.push(result);
      return open(options).then(() => { result.opened = true; });
    };
  })()`);
  ctx.cdp.on('Fetch.requestPaused', (event, sessionId) => {
    if (sessionId !== worker.sessionId) return;
    void (async () => {
      assert.equal(event.request.url, 'https://api.openai.com/v1/responses');
      const preflight = event.request.method === 'OPTIONS';
      let data;
      if (!preflight) {
        const body = JSON.parse(event.request.postData);
        requests.push(body);
        data = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text',
          text: JSON.stringify({ translations: JSON.parse(body.input).records.map(record => ({
            id: record.id, template: `모의 응답입니다. ${record.template}`,
          })) }),
        }] }] };
      }
      const result = await ctx.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId, responseCode: preflight ? 204 : 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
          { name: 'Access-Control-Allow-Methods', value: 'POST, OPTIONS' }],
        ...(data ? { body: Buffer.from(JSON.stringify(data)).toString('base64') } : {}),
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
    document.getElementById('apiKey').value = 'inline-consent-synthetic-key';
    document.querySelector('input[name="buttonVisibility"][value="onInvocation"]').checked = true;
    document.getElementById('btnSave').click();
  })()`);
  assert.ok(await until(() => ctx.page.evaluate("document.getElementById('status').textContent === 'Saved.'"), 5000, 100));
  await ctx.page.navigate(fixture.url);
  const invoked = await ctx.cdp.send('Extensions.triggerAction', { id: ctx.extension.id, targetId: ctx.tab.targetId });
  assert.ok(!invoked.__error && !invoked.__timeout, 'Toolbar prepares page');
  assert.ok(await until(() => ctx.page.evaluate("Boolean(document.getElementById('chrome-ai-translator-inline'))"), 5000, 100));
  const panelTarget = await ctx.findTarget(target => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`);
  assert.ok(panelTarget, 'Extension-owned panel is available');
  let initial = await ctx.page.evaluate('document.querySelector("main").textContent');
  assert.equal(typeof initial, 'string', 'Fixture exposes its main article text');

  for (const variant of ['host', 'ancestor']) {
    const before = requests.length;
    const opens = await worker.evaluate('globalThis.consentPanelOpens.length');
    const point = await ctx.page.evaluate(`(() => {
      const host = document.getElementById('chrome-ai-translator-inline');
      host.style.cssText = 'position:fixed!important;left:100px!important;top:100px!important;right:auto!important;bottom:auto!important;z-index:2147483647!important;pointer-events:auto!important';
      ${variant === 'host' ? "host.style.setProperty('opacity', '0', 'important');" : "const wrapper = document.createElement('div'); wrapper.style.opacity = '0'; host.before(wrapper); wrapper.append(host);"}
      return { x: 120, y: 120 };
    })()`);
    await click(ctx.page, point);
    await click(ctx.page, { x: 130, y: 174 });
    await wait(700);
    concealedRequests.push({ variant, count: requests.length - before,
      opened: await worker.evaluate(`globalThis.consentPanelOpens.slice(${opens}).some(result => result.opened)`),
      unchanged: await ctx.page.evaluate('document.querySelector("main").textContent') === initial });
    console.log(`OBSERVATION ${variant} concealed clicks requests=${requests.length - before}`);
    await ctx.page.navigate(fixture.url);
    await ctx.cdp.send('Extensions.triggerAction', { id: ctx.extension.id, targetId: ctx.tab.targetId });
    assert.ok(await until(() => ctx.page.evaluate("Boolean(document.getElementById('chrome-ai-translator-inline'))"), 5000, 100));
  }
  const before = requests.length;
  await ctx.page.evaluate(`(() => {
    const article = document.querySelector("main");
    for (const [text, clip] of [
      ['A plain control paragraph remains visible.', 'none'],
      ['A partly clipped control paragraph remains visible.', 'inset(0 5% 0 0)'],
      ['A fully clipped paragraph must remain private.', 'inset(50%)'],
    ]) {
      const section = document.createElement('section');
      section.style.clipPath = clip;
      const p = document.createElement('p');
      p.textContent = text;
      section.append(p);
      article.prepend(section);
    }
  })()`);
  await ctx.page.evaluate(`(() => {
    const article = document.querySelector('main');
    for (const overflow of ['auto', 'scroll']) {
      const box = document.createElement('div');
      box.id = 'nested-' + overflow;
      box.style.cssText = 'height:32px; overflow:' + overflow;
      const partlyVisible = document.createElement('p');
      partlyVisible.style.cssText = 'margin:0; padding-top:20px; line-height:24px';
      partlyVisible.textContent = 'Partly visible prose in ' + overflow + ' scrollport.';
      const hidden = document.createElement('p');
      hidden.style.margin = '0';
      hidden.textContent = 'Initially hidden prose in ' + overflow + ' scrollport.';
      box.append(partlyVisible, hidden);
      article.prepend(box);
    }
  })()`);
  initial = await ctx.page.evaluate('document.querySelector("main").textContent');
  const currentPanel = await ctx.findTarget(target => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`);
  const panel = await ctx.attach(currentPanel.id);
  assert.ok(await until(() => panel.evaluate("!document.getElementById('btnInlineTranslate').disabled"), 10000, 100),
    'Panel can reach the current page');
  await panel.evaluate("document.getElementById('btnInlineTranslate').click()");
  assert.ok(await until(() => requests.length > before, 10000, 100), 'Panel button starts a model request');
  assert.ok(await until(() => ctx.page.evaluate('/[가-힣]/.test(document.querySelector("main").textContent)'), 10000, 100),
    'Legitimate panel start applies mock translation');
  const submitted = requests.slice(before).flatMap(body => JSON.parse(body.input).records.map(record => record.template));
  assert.ok(submitted.some(text => text.includes('A plain control paragraph')), 'Plain visibility control was submitted');
  assert.ok(submitted.some(text => text.includes('A partly clipped control paragraph')), 'Visible clipped control was submitted');
  assert.ok(!submitted.some(text => text.includes('A fully clipped paragraph')), 'Fully clipped prose was not submitted');
  console.log('PASS inline consent - fully clipped prose stays out of requests');
  for (const overflow of ['auto', 'scroll']) {
    assert.ok(submitted.some(text => text.includes('Partly visible prose in ' + overflow)), overflow);
    assert.ok(!submitted.some(text => text.includes('Initially hidden prose in ' + overflow)), overflow);
  }
  await ctx.page.evaluate(`for (const box of document.querySelectorAll('[id^="nested-"]')) box.scrollTop = box.scrollHeight`);
  assert.ok(await until(() => {
    const sent = requests.slice(before).flatMap(body => JSON.parse(body.input).records.map(record => record.template));
    return ['auto', 'scroll'].every(overflow => sent.some(text => text.includes('Initially hidden prose in ' + overflow)));
  }, 5000, 100), 'Nested scroll admits both newly visible paragraphs');
  console.log('PASS inline consent - nested scrollports admit visible prose on first exposure');
  await worker.evaluate(`(() => {
    globalThis.endedOperations = [];
    chrome.runtime.onMessage.addListener(message => {
      if (message.type === 'END_INLINE_TRANSLATION_OPERATION') {
        globalThis.endedOperations.push(message.operationId);
      }
    });
  })()`);
  assert.ok(await until(() => panel.evaluate(`(() => {
    const button = document.getElementById('btnInlineStop');
    if (button.disabled) return false;
    button.click();
    return true;
  })()`), 5000, 100), 'Panel enables Stop for the active Operation');
  assert.ok(await until(() => panel.evaluate("document.getElementById('inlineStatus').textContent.includes('stopped')"), 5000, 100),
    'Panel displays stopped Inline Translation');
  await panel.evaluate("document.getElementById('btnInlineTranslate').click()");
  assert.ok(await until(() => panel.evaluate("document.getElementById('inlineStatus').textContent.includes('translation on')"), 5000, 100),
    'Panel starts a new Operation');
  await panel.evaluate("document.getElementById('btnInlineRestore').click()");
  assert.ok(await until(() => ctx.page.evaluate('document.querySelector("main").textContent')
    .then(text => text === initial), 5000, 100), 'Original text restores the article');
  assert.equal(await worker.evaluate(`globalThis.endedOperations.length === 2 &&
    globalThis.endedOperations.every(Number.isSafeInteger) &&
    globalThis.endedOperations[0] < globalThis.endedOperations[1]`), true,
    'Stop and Original text reach the worker for successive Operations');
  assert.deepEqual(failures, [], 'All requests stayed intercepted');
  console.log('PASS inline consent - panel button preserves translation');
  for (const { variant, count, unchanged, opened } of concealedRequests) {
    assert.equal(count, 0, `${variant} concealed clicks must not start paid translation`);
    assert.equal(unchanged, true, 'Concealed clicks leave article text unchanged');
    assert.equal(opened, true, 'Floating action opens browser-owned controls');
  }
  console.log('PASS inline consent - host and ancestor concealment cannot start translation');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  ctx?.close();
  fixture?.close();
  await browser(['close', '--session', SESSION], 30000);
}
