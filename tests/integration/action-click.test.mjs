// It guards ADR-0001. `setPanelBehavior({ openPanelOnActionClick: true })` and a
// `chrome.action.onClicked` listener are mutually exclusive: with the former set,
// Chrome consumes the click and the listener never runs, so no content script is
// injected and no Inline Translation Authorization is granted. Restoring that setting
// looks like a simplification, so this check exists to turn it back into a red test.
//
// The Floating Translate Button appearing is the page-side proof that the click arrived,
// and Button Visibility defaults to never, so the check chooses on-invocation from the real
// options page first. Note that the panel opening proves nothing on its own: under the
// broken configuration Chrome opens it without the extension being involved at all.

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createBrowserSessionId,
  closeSessionBrowser,
  createChecks,
  launchExtensionBrowser,
  until,
} from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIR = join(HERE, '..', '..', 'extension');
const SESSION = createBrowserSessionId('integration');
const PAGE_URL = 'https://example.com/';

const { check, failures, finish } = createChecks('action click');
let diagnosticContext = null;
let failureTargetSnapshot = null;

async function targetDiagnostics(ctx) {
  const response = await ctx.cdp.send('Target.getTargets', {}, undefined, 1000);
  if (response.__error || response.__timeout || !Array.isArray(response.targetInfos)) {
    return { targetTypes: null, sidePanelFound: null };
  }
  const targetTypes = {};
  for (const target of response.targetInfos) {
    const type = ['page', 'tab', 'service_worker', 'worker', 'iframe', 'browser'].includes(target.type)
      ? target.type : 'other';
    targetTypes[type] = (targetTypes[type] || 0) + 1;
  }
  const sidePanelFound = ctx.extension ? response.targetInfos.some(
    (target) => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`) : null;
  return { targetTypes, sidePanelFound };
}

async function main() {
  const ctx = await launchExtensionBrowser({
    session: SESSION,
    url: PAGE_URL,
    extensionDir: EXTENSION_DIR,
  });
  diagnosticContext = ctx;

  if (!ctx.extensionsDomainResponded) {
    check('CDP Extensions domain responds', false,
      'every command hung — is --enable-unsafe-extension-debugging set?');
    return;
  }
  check('extension is loaded', Boolean(ctx.extension));
  if (!ctx.extension) return;

  check('driver opened a page to act on', Boolean(ctx.tab) && Boolean(ctx.pageTarget));
  if (!ctx.tab || !ctx.pageTarget) return;

  const { evaluate, navigate } = ctx.page;
  // A tab target has no page execution context, so guard against silently evaluating
  // into nothing — that would turn every DOM assertion below into a false negative.
  check('page execution context is reachable', (await evaluate('1 + 1')) === 2);
  const buttonPresent = async () => {
    const value = await evaluate("Boolean(document.getElementById('chrome-ai-translator-inline'))", 500);
    return typeof value === 'boolean' ? value : null;
  };
  const sidePanelOpen = async () => {
    const response = await ctx.cdp.send('Target.getTargets', {}, undefined, 500);
    if (response.__error || response.__timeout || !Array.isArray(response.targetInfos)) return null;
    return response.targetInfos.some(
      (target) => target.url === `chrome-extension://${ctx.extension.id}/sidepanel.html`);
  };
  const triggerAction = async (name) => {
    const triggered = await ctx.cdp.send('Extensions.triggerAction',
      { id: ctx.extension.id, targetId: ctx.tab.targetId });
    check(`action can be triggered ${name}`, !triggered.__timeout && !triggered.__error,
      triggered.__timeout ? 'no response' : triggered.__error ? 'CDP request failed' : '');
  };

  check('Floating Translate Button is absent before the click', (await buttonPresent()) === false);
  if (!check('side panel is closed before the click', (await sidePanelOpen()) === false,
    'a leftover session would make the check below pass on its own')) return;

  await triggerAction('on a fresh install');
  const panelOpened = await until(sidePanelOpen, 10000, 250);
  if (!panelOpened) failureTargetSnapshot = await targetDiagnostics(ctx);

  check('Floating Translate Button stays absent on a fresh install', (await buttonPresent()) === false,
    'Button Visibility defaults to never, so an invocation must mount nothing');

  check('side panel opens after the click', panelOpened);

  await navigate(`chrome-extension://${ctx.extension.id}/options.html`);
  const chosen = await evaluate(`(async () => {
    const choice = document.querySelector('input[name="buttonVisibility"][value="onInvocation"]');
    if (!choice) return 'options page has no on-invocation choice';
    choice.checked = true;
    document.getElementById('btnSave').click();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const stored = await chrome.storage.local.get(['settings']);
    return document.getElementById('errorBox').textContent ||
      stored.settings?.buttonVisibility || 'nothing saved';
  })()`);
  check('options page saves the on-invocation choice', chosen === 'onInvocation');

  await navigate(PAGE_URL);
  check('page execution context survives the options round trip', (await evaluate('1 + 1')) === 2);
  check('Floating Translate Button is absent on a fresh page load', (await buttonPresent()) === false);

  await triggerAction('with on-invocation chosen');

  check('Floating Translate Button appears after the click', await until(buttonPresent, 10000, 250),
    'the click never reached the extension — see ADR-0001');
}

try {
  await main();
} catch {
  failures.push('harness');
  console.error('FAIL action click - harness failed');
} finally {
  if (failures.length) {
    const ctx = diagnosticContext;
    const targets = failureTargetSnapshot || (ctx ? await targetDiagnostics(ctx) : {
      targetTypes: null, sidePanelFound: null,
    });
    const protocol = ctx ? ctx.cdp.getDiagnostics() : {
      protocolErrorCodes: [], timeouts: null, runtimeExceptionPresent: null,
    };
    const phase = failureTargetSnapshot ? 'side panel readiness' : ctx ? 'final state' : 'launch';
    console.error(`DIAGNOSTIC action click - ${phase} ${JSON.stringify({
      browserVersion: ctx?.browserVersion ?? null,
      ...targets,
      ...protocol,
    })}`);
  }
  diagnosticContext?.close();
  await closeSessionBrowser(SESSION);
}

finish();
