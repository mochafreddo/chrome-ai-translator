import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { browser, launchExtensionBrowser, openReadyOptions, serveFixture, until } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSION = `ui-${randomUUID().slice(0, 8)}`;
let ctx;
let fixture;
const nativeScrollChecks = [];

async function resize(width) {
  const result = await ctx.cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height: 900, deviceScaleFactor: 1, mobile: false,
  }, ctx.page.sessionId);
  assert.ok(!result.__error && !result.__timeout, 'Viewport changes succeed');
}

async function press(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['rawKeyDown', 'keyUp']) {
    await ctx.cdp.sendInput('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers }, ctx.page.sessionId);
  }
}

async function main() {
  fixture = await serveFixture(join(HERE, 'fixtures', 'inline-translation.html'));
  ctx = await launchExtensionBrowser({ session: SESSION, url: fixture.url,
    extensionDir: join(HERE, '..', '..', 'extension') });
  const optionsUrl = `chrome-extension://${ctx.extension.id}/options.html`;
  const init = await ctx.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (location.pathname !== '/options.html' || !chrome.storage?.local) return;
    const get = chrome.storage.local.get.bind(chrome.storage.local);
    let held = false;
    chrome.storage.local.get = (...args) => {
      if (held) return get(...args);
      held = true;
      return new Promise(resolve => { globalThis.releaseDiagnostics = () => resolve({}); });
    };
  })();` }, ctx.page.sessionId);
  await ctx.page.navigate(optionsUrl);
  assert.ok(await until(() => ctx.page.evaluate(`document.getElementById('targetLanguage').value === 'Korean'`), 10000));
  assert.ok(await until(() => ctx.page.evaluate(`typeof globalThis.releaseDiagnostics === 'function'`), 10000));
  await ctx.page.evaluate(`document.getElementById('btnSaveDiagnostics').focus(); globalThis.releaseDiagnostics();`);
  assert.ok(await until(() => ctx.page.evaluate(`document.getElementById('inlineDiagnostics').textContent === 'No inline diagnostics yet.'`), 10000));
  assert.equal(await ctx.page.evaluate(`document.activeElement.id`), 'btnSaveDiagnostics', 'Loading diagnostics never steals focus');
  await ctx.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: init.identifier }, ctx.page.sessionId);
  for (const text of ['No inline diagnostics yet.', 'One short diagnostic.', 'Diagnostic row.\n'.repeat(100)]) {
    await ctx.page.evaluate(`(() => {
      document.getElementById('inlineDiagnostics').textContent = ${JSON.stringify(text)};
      document.getElementById('btnSaveDiagnostics').focus();
    })()`);
    await press('Tab', 'Tab', 9);
    assert.deepEqual(await ctx.page.evaluate(`(() => {
      const logs = document.getElementById('inlineDiagnostics');
      return { focused: document.activeElement === logs, tabindex: logs.getAttribute('tabindex'),
        outline: getComputedStyle(logs).outlineStyle !== 'none' };
    })()`), { focused: true, tabindex: '0', outline: true });
    if (text.startsWith('Diagnostic row.')) {
      assert.ok(await ctx.page.evaluate(`(() => {
        const logs = document.getElementById('inlineDiagnostics');
        return logs.scrollHeight > logs.clientHeight;
      })()`), 'Long diagnostics overflow their bounded region');
      await press('ArrowDown', 'ArrowDown', 40);
      nativeScrollChecks.push(['ArrowDown', await until(() => ctx.page.evaluate(`document.getElementById('inlineDiagnostics').scrollTop > 0`), 3000, 50)]);
      const top = await ctx.page.evaluate(`document.getElementById('inlineDiagnostics').scrollTop`);
      await press('PageDown', 'PageDown', 34);
      nativeScrollChecks.push(['PageDown', await until(() => ctx.page.evaluate(`document.getElementById('inlineDiagnostics').scrollTop > ${top}`), 3000, 50)]);
    }
    await press('Tab', 'Tab', 9);
    assert.notEqual(await ctx.page.evaluate(`document.activeElement.id`), 'inlineDiagnostics', 'Tab exits diagnostics');
    await ctx.page.evaluate(`document.getElementById('inlineDiagnostics').focus()`);
    await press('Tab', 'Tab', 9, 8);
    assert.equal(await ctx.page.evaluate(`document.activeElement.id`), 'btnSaveDiagnostics', 'Shift+Tab exits diagnostics');
  }
  const documentNode = await ctx.cdp.send('DOM.getDocument', {}, ctx.page.sessionId);
  const logsNode = await ctx.cdp.send('DOM.querySelector', { nodeId: documentNode.root.nodeId, selector: '#inlineDiagnostics' }, ctx.page.sessionId);
  const accessible = await ctx.cdp.send('Accessibility.getPartialAXTree', { nodeId: logsNode.nodeId, fetchRelatives: false }, ctx.page.sessionId);
  assert.ok(accessible.nodes.some(node => node.role?.value === 'region' && node.name?.value === 'Inline diagnostics'), 'Diagnostics have an accessible name');
  console.log('PASS UI polish - diagnostic name keyboard focus and asynchronous focus preservation');
  for (const width of [240, 320, 460, 768, 1280]) {
    await resize(width);
    const layout = await ctx.page.evaluate(`(() => {
      document.getElementById('inlineDiagnostics').textContent = 'diagnostic'.repeat(500);
      const model = document.getElementById('model').getBoundingClientRect();
      const reasoning = document.getElementById('reasoningEffort').getBoundingClientRect();
      return { overflow: document.documentElement.scrollWidth > innerWidth,
        sameRow: Math.abs(model.top - reasoning.top) < 1,
        hiddenService: document.getElementById('openrouterSettings').getBoundingClientRect().height === 0,
        choices: Array.from(document.querySelectorAll('.choice-label')).every(label =>
          label.getBoundingClientRect().height >= 44 && label.querySelector('input').getBoundingClientRect().width <= 20),
        measure: document.querySelector('.options').getBoundingClientRect().width };
    })()`);
    assert.equal(layout.overflow, false, `Options fit at ${width}px with long diagnostics`);
    assert.equal(layout.sameRow, width > 460, 'Model settings follow the responsive form grid');
    assert.equal(layout.hiddenService, true, 'Inactive service stays hidden');
    assert.equal(layout.choices, true, 'Compact radio indicators retain touch-sized labels');
    assert.ok(layout.measure <= 760, 'Options remain a readable width');
  }
  await ctx.page.evaluate(`(() => {
    const radio = document.querySelector('input[name="service"][value="openrouter"]');
    radio.click();
  })()`);
  assert.equal(await ctx.page.evaluate(`getComputedStyle(document.getElementById('openaiSettings')).display`), 'none');
  assert.notEqual(await ctx.page.evaluate(`getComputedStyle(document.getElementById('openrouterSettings')).display`), 'none');
  console.log('PASS UI polish - responsive Options and service switching');

  const panelInit = await ctx.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.pathname === '/sidepanel.html') {
      chrome.windows.getCurrent = () => new Promise(() => {});
    }` }, ctx.page.sessionId);
  await ctx.page.navigate(`chrome-extension://${ctx.extension.id}/sidepanel.html`);
  await ctx.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: panelInit.identifier }, ctx.page.sessionId);
  const showPanel = snapshot => ctx.page.evaluate(`renderInlineTranslation({ snapshot: ${JSON.stringify(snapshot)} })`);
  const active = {
    status: 'active', progress: 'Visible translation on\nTranslated 12',
    counts: { translated: 12, unsupported: 2 }, details: 'Original text kept.', error: '',
  };
  await showPanel(active);
  assert.deepEqual(await ctx.page.evaluate(`(() => {
    const summary = document.getElementById('inlineSummary');
    summary.focus();
    return [summary.innerText, summary.parentElement.open, document.getElementById('inlineError').hidden];
  })()`), ['Unsupported 2', false, true]);
  await browser(['--session', SESSION, 'press', 'Enter']);
  assert.ok(await until(() => ctx.page.evaluate("document.getElementById('inlineDetails').open"), 3000));
  await showPanel({ ...active, warning: 'Partial translation', error: 'Request failed' });
  assert.ok(await until(() => ctx.page.evaluate(`
    document.getElementById('inlineDetails').open &&
    document.getElementById('inlineWarning').innerText === 'Partial translation' &&
    document.getElementById('inlineError').innerText === 'Request failed'`), 5000));
  await showPanel({ status: 'original', progress: '', error: '' });
  assert.ok(await until(() => ctx.page.evaluate(`
    document.getElementById('inlineDetails').hidden && !document.getElementById('inlineDetails').open &&
    document.getElementById('inlineWarning').hidden && document.getElementById('inlineError').hidden &&
    document.activeElement.id === 'btnInlineTranslate'`), 5000));
  assert.deepEqual(await ctx.page.evaluate(`(() => {
    const link = document.getElementById('openTextTranslation');
    return { target: link.target, path: new URL(link.href).pathname,
      retired: ['btnTranslate', 'viewMode', 'original', 'translated'].some(id => document.getElementById(id)) };
  })()`), { target: '_blank', path: '/text-translation.html', retired: false });
  for (const width of [240, 320, 460, 768]) {
    await resize(width);
    await showPanel(active);
    const point = await ctx.page.evaluate(`(() => {
      const rect = document.getElementById('btnInlineStop').getBoundingClientRect();
      return [rect.x + rect.width / 2, rect.y + rect.height / 2];
    })()`);
    await showPanel({ ...active, status: 'stopped', progress: 'Visible translation stopped\nTranslated 12' });
    const secondTarget = await ctx.page.evaluate(`document.elementFromPoint(${point.join(',')}).id`);
    await ctx.page.evaluate('renderInlineTranslation({ hasPageAccess: false })');
    const weights = await ctx.page.evaluate(`(() => {
      const status = document.getElementById('inlineStatus');
      return [getComputedStyle(status, '::first-line').fontWeight, getComputedStyle(status).fontWeight];
    })()`);
    assert.deepEqual({ secondTarget, weights }, {
      secondTarget: 'btnInlineStop', weights: ['400', '400'],
    }, `Stop keeps its position and access instructions keep their weight at ${width}px`);
    assert.equal(await ctx.page.evaluate(`(() => {
      const error = document.getElementById('inlineError');
      error.hidden = false;
      error.textContent = 'error'.repeat(200);
      return document.documentElement.scrollWidth > innerWidth;
    })()`), false, `Inline panel fits at ${width}px with a long error`);
  }
  console.log('PASS UI polish - Inline panel layout and Text Translation entry');
  await openReadyOptions(ctx.page, optionsUrl);
  await ctx.page.evaluate(`(() => {
    document.querySelector('input[name="buttonVisibility"][value="onInvocation"]').click();
    document.getElementById('btnSave').click();
  })()`);
  assert.ok(await until(() => ctx.page.evaluate(`document.getElementById('status').textContent === 'Saved.'`), 10000));
  await ctx.page.navigate(fixture.url);
  const invoked = await ctx.cdp.send('Extensions.triggerAction', { id: ctx.extension.id, targetId: ctx.tab.targetId });
  assert.ok(!invoked.__error && !invoked.__timeout, 'Toolbar action succeeds');
  assert.ok(await until(() => ctx.page.evaluate(`Boolean(document.getElementById('chrome-ai-translator-inline'))`), 10000));
  await resize(320);
  const tree = await ctx.cdp.send('DOM.getDocument', { depth: -1, pierce: true }, ctx.page.sessionId);
  const findHost = (node) => node.attributes?.some((value, index, attributes) =>
    value === 'id' && attributes[index + 1] === 'chrome-ai-translator-inline')
    ? node : (node.children || []).map(findHost).find(Boolean);
  const host = findHost(tree.root);
  assert.ok(host?.shadowRoots?.[0], 'Floating controls keep their closed shadow root');
  const resolved = await ctx.cdp.send('DOM.resolveNode', { nodeId: host.shadowRoots[0].nodeId }, ctx.page.sessionId);
  const objectId = resolved.object.objectId;
  const inspect = async (functionDeclaration) => {
    const result = await ctx.cdp.send('Runtime.callFunctionOn', {
      objectId, functionDeclaration, returnByValue: true,
    }, ctx.page.sessionId);
    assert.ok(!result.exceptionDetails && !result.__error && !result.__timeout, 'Shadow inspection succeeds');
    return result.result.value;
  };
  const toggle = await inspect(`function() {
    const box = this.querySelector('[data-role="toggle"]').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ctx.cdp.sendInput('Input.dispatchMouseEvent', { type, ...toggle, button: 'left', clickCount: 1 }, ctx.page.sessionId);
  }
  assert.ok(await until(() => inspect(`function() { return !this.querySelector('[data-role="menu"]').hidden; }`), 10000));
  const floating = await inspect(`function() {
    const menu = this.querySelector('[data-role="menu"]');
    const button = menu.querySelector('button');
    button.textContent = 'Translate a page in a language with a longer name';
    const box = this.host.getBoundingClientRect();
    return { inside: box.left >= 0 && box.right <= innerWidth,
      target: button.getBoundingClientRect().height >= 44,
      font: getComputedStyle(button).fontFamily === getComputedStyle(this.querySelector('[data-role="container"]')).fontFamily,
      flat: getComputedStyle(button).boxShadow === 'none' };
  }`);
  assert.deepEqual(floating, { inside: true, target: true, font: true, flat: true });
  console.log('PASS UI polish - floating controls fit with consistent typography');
  for (const [key, scrolled] of nativeScrollChecks) {
    assert.ok(scrolled, `${key} scrolls long diagnostics through native browser behavior`);
  }
  console.log('PASS UI polish - native diagnostic keyboard scrolling');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  ctx?.close();
  fixture?.close();
  await browser(['--session', SESSION, 'close']);
}
