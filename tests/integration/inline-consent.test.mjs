import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { browser, launchExtensionBrowser, serveFixture, until, wait } from './harness.mjs';

import { interceptInlineOpenAI } from './mock-inline-openai.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSION = `inline-consent-${randomUUID().slice(0, 8)}`;
let ctx;
let fixture;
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
  const { requests, failures } = await interceptInlineOpenAI(ctx, worker, record => `모의 응답입니다. ${record.template}`);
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
  const panelTarget = await until(() => ctx.findTarget(target => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`), 5000, 100);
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
    const hiddenStates = document.createElement('section');
    hiddenStates.style.cssText = 'position:absolute;top:0';
    article.prepend(hiddenStates);
    for (const html of [
      '<section style="content-visibility:hidden"><p>Concealed prose in a skipped section.</p></section>',
      '<p style="content-visibility:hidden">Concealed prose in a skipped paragraph.</p>',
      '<table><caption style="content-visibility:hidden"><p>Concealed prose in a skipped caption.</p></caption></table>',
      '<fieldset style="display:inline;content-visibility:hidden"><p>Concealed prose in a skipped fieldset.</p></fieldset>',
      '<p style="visibility:collapse">Concealed prose in a collapsed paragraph.</p>',
      '<p style="font-size:0">Concealed prose in a zero-size paragraph.</p>',
      '<table><tr style="visibility:collapse"><td><p style="visibility:visible">Concealed prose in a collapsed table row.</p></td></tr></table>',
      '<div style="visibility:collapse"><p style="visibility:visible">Shown prose under a collapsed ancestor.</p></div>',
      '<div style="visibility:hidden"><p>Concealed prose beside prose shown again.</p>' +
        '<p style="visibility:visible">Shown prose under a hidden ancestor.</p></div>',
      '<div style="visibility:hidden"><div style="clip-path:circle(0)"><p style="visibility:visible">Concealed prose clipped to a point.</p></div></div>',
      '<div style="clip-path:polygon(0 0)"><div style="visibility:hidden"><p style="visibility:visible">Concealed prose in an empty polygon.</p></div></div>',
      '<p style="width:600px;clip-path:inset(0 0 0 90%)">Concealed prose clipped past its end.</p>',
      '<section style="width:600px;clip-path:inset(0 0 0 90%)"><p>Concealed prose beside a partial clip.</p></section>',
      '<div style="clip-path:polygon(0 0,100% 0,100% 100%,0 100%)"><p>Shown prose in a decorative polygon.</p></div>',
      '<p style="visibility:hidden">Concealed prose around <span style="visibility:visible">a reset child</span>.</p>',
      '<div style="font-size:0"><p style="font-size:16px">Shown prose under a zero-size ancestor.</p></div>',
      '<table><tr style="content-visibility:hidden"><td>Shown prose in an unaffected table row.</td></tr></table>',
      '<p>Shown prose with <em style="content-visibility:hidden">unaffected inline words</em>.</p>',
    ]) hiddenStates.insertAdjacentHTML('beforeend', html);
    for (const [text, clip] of [
      ['A rounded paragraph remains visible.', 'inset(0 round 8px)'],
      ['A trimmed paragraph remains visible.', 'inset(0 5% 0 0)'],
      ['A paragraph clipped to nothing must remain private.', 'inset(50%)'],
      ['A paragraph clipped to a point must remain private.', 'circle(0)'],
      ['A paragraph clipped to an empty polygon must remain private.', 'polygon(0 0)'],
      ['A paragraph clipped by a length must remain private.', 'inset(500px)'],
    ]) {
      const p = document.createElement('p');
      p.style.clipPath = clip;
      p.textContent = text;
      article.prepend(p);
    }
    const mixed = document.createElement('p');
    mixed.innerHTML = 'A paragraph with a trimmed word <em style="clip-path: inset(0 5% 0 0)">inside</em> stays whole.';
    article.prepend(mixed);
  })()`);
  const scrollports = await ctx.page.evaluate(`(() => {
    const article = document.querySelector('main');
    return ['auto', 'scroll'].map(overflow => {
      const box = document.createElement('div');
      box.id = 'nested-' + overflow;
      box.style.cssText = 'height:32px; overflow:' + overflow;
      const partlyVisible = document.createElement('p');
      partlyVisible.style.cssText = 'margin:0; line-height:24px';
      partlyVisible.textContent = 'Partly visible prose in ' + overflow + ' scrollport.';
      const hidden = document.createElement('p');
      hidden.style.margin = '0';
      hidden.textContent = 'Initially hidden prose in ' + overflow + ' scrollport.';
      box.append(partlyVisible, hidden);
      article.prepend(box);
      partlyVisible.style.paddingTop = (box.clientHeight - 12) + 'px';
      const range = document.createRange();
      range.selectNodeContents(partlyVisible);
      const clip = box.getBoundingClientRect().top + box.clientHeight;
      const text = range.getBoundingClientRect();
      return { overflow, partial: text.top < clip && text.bottom > clip,
        hidden: hidden.getBoundingClientRect().top >= clip };
    });
  })()`);
  assert.deepEqual(scrollports, ['auto', 'scroll'].map(overflow => ({ overflow, partial: true, hidden: true })),
    'Each scrollport must partially expose the first line and hide the next paragraph');
  initial = await ctx.page.evaluate('document.querySelector("main").textContent');
  const initialHtml = await ctx.page.evaluate('document.querySelector("main").innerHTML');
  const currentPanel = await ctx.findTarget(target => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`);
  const panel = await ctx.attach(currentPanel.id);
  assert.ok(await until(() => panel.evaluate("!document.getElementById('btnInlineTranslate').disabled"), 10000, 100),
    'Panel can reach the current page');
  await worker.evaluate(`(() => {
    const storage = chrome.storage.local;
    const get = storage.get.bind(storage);
    storage.get = async keys => {
      if (!globalThis.releaseInlinePreparation && Array.isArray(keys) && keys.includes('settings')) {
        await new Promise(resolve => { globalThis.releaseInlinePreparation = resolve; });
      }
      return get(keys);
    };
  })()`);
  await panel.evaluate("document.getElementById('btnInlineTranslate').click()");
  assert.ok(await until(() => worker.evaluate("typeof globalThis.releaseInlinePreparation === 'function'"), 5000, 100),
    'The preparation settings read is waiting');
  assert.ok(await until(() => panel.evaluate(`document.getElementById('inlineStatus').textContent.includes('Preparing') &&
    !document.getElementById('btnInlineStop').disabled`), 5000, 100), 'Preparing is visible and cancellable in the panel');
  const togglePoint = await ctx.page.evaluate(`(() => {
    const { x, y, width, height } = document.getElementById('chrome-ai-translator-inline').getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await click(ctx.page, togglePoint);
  assert.ok(await until(async () => {
    const { nodes } = await ctx.cdp.send('Accessibility.getFullAXTree', {}, ctx.page.sessionId);
    return nodes?.some(node => node.role?.value === 'button' && node.name?.value === 'Preparing…') &&
      nodes.some(node => node.role?.value === 'button' && node.name?.value === 'Stop' &&
        !node.properties?.some(property => property.name === 'disabled' && property.value?.value));
  }, 5000, 100), 'Preparing is visible and cancellable in the floating control');
  await panel.evaluate("document.getElementById('btnInlineStop').click()");
  assert.ok(await until(() => panel.evaluate("document.getElementById('inlineStatus').textContent.includes('stopped')"), 5000, 100));
  await worker.evaluate('globalThis.releaseInlinePreparation()');
  await wait(400);
  assert.equal(requests.length, before, 'Late settings cannot start a canceled batch');
  console.log('PASS inline consent - both controls offer Stop before the first model request');
  await panel.evaluate("document.getElementById('btnInlineTranslate').click()");
  assert.ok(await until(() => requests.length > before, 10000, 100), 'Panel button starts a model request');
  assert.ok(await until(() => ctx.page.evaluate('/[가-힣]/.test(document.querySelector("main").textContent)'), 10000, 100),
    'Legitimate panel start applies mock translation');
  const submitted = requests.slice(before).flat().map(record => record.template);
  assert.ok(submitted.some(text => text.includes('A plain control paragraph')), 'Plain visibility control was submitted');
  assert.ok(submitted.some(text => text.includes('A partly clipped control paragraph')), 'Visible clipped control was submitted');
  assert.ok(!submitted.some(text => text.includes('A fully clipped paragraph')), 'Fully clipped prose was not submitted');
  console.log('PASS inline consent - fully clipped prose stays out of requests');
  assert.deepEqual(submitted.filter(text => text.includes('Concealed prose')), [], 'Hidden prose was not submitted');
  for (const text of ['under a hidden ancestor', 'under a collapsed ancestor', 'under a zero-size ancestor', 'in an unaffected table row',
    'in a decorative polygon', 'with ']) {
    assert.ok(submitted.some(template => template.includes('Shown prose ' + text)), 'Submitted: Shown prose ' + text);
  }
  console.log('PASS inline consent - each hidden state stays out of requests beside prose that remains visible');
  for (const text of ['A rounded paragraph', 'A trimmed paragraph']) {
    assert.ok(submitted.some(template => template.includes(text)), `${text} was submitted`);
  }
  assert.ok(await until(() => ctx.page.evaluate(`['A rounded paragraph', 'A trimmed paragraph'].every(text =>
    [...document.querySelectorAll('main > p')].some(p => p.textContent.startsWith('모의 응답입니다. ' + text)))`), 10000, 100),
    'Decorated paragraphs show their translation');
  for (const text of ['A paragraph clipped', 'A paragraph with a trimmed word']) {
    assert.ok(!submitted.some(template => template.includes(text)), `${text} was not submitted`);
  }
  console.log('PASS inline consent - decorated paragraphs are translated and uncertain clips stay private');
  for (const overflow of ['auto', 'scroll']) {
    assert.ok(submitted.some(text => text.includes('Partly visible prose in ' + overflow)), overflow);
    assert.ok(!submitted.some(text => text.includes('Initially hidden prose in ' + overflow)), overflow);
  }
  await ctx.page.evaluate(`for (const box of document.querySelectorAll('[id^="nested-"]')) box.scrollTop = box.scrollHeight`);
  assert.ok(await until(() => {
    const sent = requests.slice(before).flat().map(record => record.template);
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
  const hiddenTranslations = await ctx.page.evaluate(`(() => {
    const styles = ['display:none', 'visibility:hidden', 'visibility:collapse', 'opacity:0', 'font-size:0',
      'content-visibility:hidden', 'clip-path:inset(50%)', 'clip-path:circle(0)'];
    const translated = [...document.querySelectorAll('main p')].filter(p => p.textContent.startsWith('모의 응답입니다.'));
    globalThis.hiddenForRestore = translated.map((p, index) => {
      const target = index % 2 || p.parentElement.matches('main') ? p : p.parentElement;
      const before = target.getAttribute('style');
      target.setAttribute('style', (before ? before + ';' : '') + styles[index % styles.length]);
      return { target, before };
    });
    return translated.length;
  })()`);
  assert.ok(hiddenTranslations >= 8, 'Every hiding style covers a translated paragraph');
  await panel.evaluate("document.getElementById('btnInlineRestore').click()");
  assert.ok(await until(() => ctx.page.evaluate('document.querySelector("main").textContent')
    .then(text => text === initial), 5000, 100), 'Original text restores the article while translated paragraphs are hidden');
  assert.equal(await panel.evaluate("document.getElementById('inlineStatus').textContent.includes('awaiting')"), false,
    'No hidden paragraph is left waiting');
  await ctx.page.evaluate(`for (const { target, before } of globalThis.hiddenForRestore.reverse()) {
    if (before === null) target.removeAttribute('style'); else target.setAttribute('style', before);
  }`);
  assert.equal(await ctx.page.evaluate('document.querySelector("main").innerHTML'), initialHtml, 'The restored HTML matches the original');
  console.log('PASS inline consent - Original text returns while translated paragraphs are hidden');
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
