// Chrome and CDP constraints for launchExtensionBrowser() and its callers.
//   The Extensions CDP domain is gated behind a launch flag. Without
//   --enable-unsafe-extension-debugging every Extensions.* command hangs, and the domain
//   still appears in /json/protocol. launchExtensionBrowser() checks that it responds.
//
//   --extension is a global agent-browser flag and is ignored after the subcommand, so it
//   goes before `open`.
//
//   `page` and `tab` are different CDP target types and are needed for different things: a
//   tab target has no execution context, so Runtime.evaluate against it returns undefined
//   for everything -- including `1 + 1` -- while Extensions.triggerAction rejects anything
//   that is not a tab. launchExtensionBrowser() returns both tab and pageTarget.
//
//   A side panel is hosted as a `page` target, so a tab-filtered listing never contains it.
//   waitForTarget() lists unfiltered for that reason.
//
//   MV3 service workers idle out in roughly 30 seconds, so probes installed in the worker
//   are unreliable. Observe from the page side.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

export const createBrowserSessionId = prefix => `${prefix}-${randomUUID().slice(0, 12)}`;

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls until the predicate returns something truthy, and returns that. Returns false on
// timeout rather than throwing, so a caller can report the state it settled in instead of a
// stack trace. Use the returned target instead of looking it up again: Chrome can report an
// empty URL for a moment while a new tab opens.
export async function until(predicate, timeoutMs, stepMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await predicate();
    if (found) return found;
    if (Date.now() >= deadline) return false;
    await wait(stepMs);
  }
}

// Asynchronous on purpose. Driving the browser synchronously blocks this process's event
// loop for the whole call, so anything the browser needs from us while it works -- a check
// serving its own fixture page, most obviously -- cannot answer, and the driver hangs until
// its timeout on a page that would have loaded instantly.
const run = promisify(execFile);

export const browser = async (args, timeout = 120000) =>
  (await run('agent-browser', args, { encoding: 'utf8', timeout })).stdout;

// Serves one file, at every path, on a loopback port the OS picks. http and not file:, because
// the extension's content scripts match http://*/* and https://*/* and a file:// page is
// outside that. The body is read once, so the page a run sees cannot change under it.
export function serveFixture(fixturePath) {
  const body = readFileSync(fixturePath);
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }));
  });
}

export const closeSessionBrowser = async (session) => {
  try {
    await browser(['--session', session, 'close'], 30000);
  } catch {
  }
};

// One checklist per check file. `label` prefixes every line so a run's output says which
// check produced it, and finish() sets the exit code.
export function createChecks(label) {
  const failures = [];
  const check = (name, ok, detail = '') => {
    if (ok) {
      console.log(`PASS ${label} - ${name}`);
      return true;
    }
    failures.push(name);
    console.error(`FAIL ${label} - ${name}${detail ? ` (${detail})` : ''}`);
    return false;
  };
  const finish = () => {
    if (failures.length) {
      console.error(`\n${failures.length} failing: ${failures.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    console.log(`\n${label}: all checks passed`);
  };
  return { check, failures, finish };
}

export function connect(endpoint, platform = globalThis) {
  const ws = new platform.WebSocket(endpoint);
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  const protocolErrorCodes = new Set();
  let timeouts = 0;
  let runtimeExceptionPresent = false;
  let closed = false;
  const settle = (id, result) => {
    const waiter = pending.get(id);
    if (!waiter) return;
    if (result?.__timeout) timeouts += 1;
    pending.delete(id);
    platform.clearTimeout(waiter.timer);
    waiter.resolve(result);
  };
  const terminate = () => {
    closed = true;
    for (const id of pending.keys()) settle(id, { __error: 'CDP connection closed' });
  };
  ws.addEventListener('close', terminate);
  ws.addEventListener('error', terminate);
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) {
      if (message.method === 'Runtime.exceptionThrown') runtimeExceptionPresent = true;
      for (const handler of listeners.get(message.method) || []) handler(message.params, message.sessionId);
      return;
    }
    if (pending.has(message.id) && message.result?.exceptionDetails) {
      runtimeExceptionPresent = true;
    }
    if (pending.has(message.id) && Number.isInteger(message.error?.code)) {
      protocolErrorCodes.add(message.error.code);
    }
    settle(message.id, message.error ? { __error: message.error.message } : message.result);
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('close', () => reject(new Error('CDP connection closed before opening')));
    ws.addEventListener('error', () => reject(new Error('CDP connection failed before opening')));
  });
  const send = (method, params = {}, sessionId, timeoutMs = 20000) =>
    new Promise((resolve) => {
      if (closed) { resolve({ __error: 'CDP connection closed' }); return; }
      const id = ++seq;
      const timer = platform.setTimeout(() => settle(id, { __timeout: true }), timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        settle(id, { __error: error.message });
      }
    });
  const sendInput = async (method, params, sessionId, timeoutMs) => {
    const result = await send(method, params, sessionId, timeoutMs);
    if (result?.__timeout) throw new Error('Input failed: timeout');
    if (result != null && Object.hasOwn(result, '__error')) throw new Error('Input failed: protocol error');
    return result;
  };
  // Events carry no id, so they are delivered by method name. Returns an unsubscribe.
  const on = (method, handler) => {
    const handlers = listeners.get(method) || [];
    handlers.push(handler);
    listeners.set(method, handlers);
    return () => listeners.set(method, (listeners.get(method) || []).filter((h) => h !== handler));
  };
  const getDiagnostics = () => ({
    protocolErrorCodes: [...protocolErrorCodes].sort((a, b) => a - b),
    timeouts,
    runtimeExceptionPresent,
  });
  return { ready, send, sendInput, on, getDiagnostics, close: () => { terminate(); ws.close(); } };
}

export async function openReadyOptions(page, url, button = 'btnSave') {
  await page.navigate(url);
  if (!await until(() => page.evaluate(
    `document.getElementById(${JSON.stringify(button)})?.disabled === false`
  ), 10000, 100)) throw new Error('Options did not finish loading settings.');
}

// Enters the settings in a ready Options page, clicks Save, and returns whether they were
// stored without an error. Throws when they were stored already.
export async function saveOptions(page, { apiKey, ...settings }) {
  const stored = { ...settings,
    ...(apiKey && { [settings.service === 'openrouter' ? 'openrouterApiKey' : 'apiKey']: apiKey }) };
  const isStored = `chrome.storage.local.get('settings').then(({ settings = {} }) =>
    Object.entries(${JSON.stringify(stored)}).every(([name, value]) => settings[name] === value))`;
  if (await page.evaluate(isStored)) throw new Error('Options already store these settings, so saving them proves nothing.');
  await page.evaluate(`(() => {
    const { service, buttonVisibility, ...fields } = ${JSON.stringify({ ...settings, apiKey })};
    for (const [name, value] of Object.entries({ service, buttonVisibility })) {
      if (value) document.querySelector(\`input[name="\${name}"][value="\${value}"]\`).click();
    }
    for (const [id, value] of Object.entries(fields)) {
      const control = document.getElementById(id);
      control.value = value;
      control.dispatchEvent(new Event('input'));
      control.dispatchEvent(new Event('change'));
    }
    document.getElementById('btnSave').click();
  })()`);
  if (!await until(() => page.evaluate("!document.getElementById('btnSave').disabled"), 10000, 100)) return false;
  return page.evaluate(`document.getElementById('errorBox').hidden && ${isStored}`);
}

function extensionManifest(extensionDir) {
  return JSON.parse(readFileSync(`${extensionDir}/manifest.json`, 'utf8'));
}

// Launches a Chrome with the unpacked extension and attaches to the page the driver opened.
// Missing launch prerequisites fail here so a caller cannot silently skip its checks.
export async function launchExtensionBrowser({ session, url, extensionDir, headless = true }) {
  let cdp;
  let browserVersion = null;
  let stage = 'browser open';
  try {
    await browser(['--session', session, '--extension', extensionDir, '--headed', String(!headless),
      '--args', '--enable-unsafe-extension-debugging' + (headless ? ',--headless=new' : ''),
      'open', url]);

    stage = 'CDP discovery';
    const cdpUrl = (await browser(['--session', session, 'get', 'cdp-url'])).trim().split('\n').pop();
    const httpBase = cdpUrl.replace(/^ws:\/\/([^/]+)\/.*$/, 'http://$1');
    const version = await (await fetch(`${httpBase}/json/version`)).json();
    browserVersion = /^(?:Chrome|HeadlessChrome)\/(\d+(?:\.\d+){0,3})$/.exec(version.Browser)?.[1] || null;
    const { webSocketDebuggerUrl } = version;
    stage = 'CDP connection';
    cdp = connect(webSocketDebuggerUrl);
    await cdp.ready;

    stage = 'extension listing';
    const listed = await cdp.send('Extensions.getExtensions');
    const extensionsDomainResponded = !listed.__timeout && !listed.__error;
    if (!extensionsDomainResponded) throw new Error();
    const extensionsSeen = (listed.extensions || []).map((candidate) => candidate.name);
    const wanted = extensionManifest(extensionDir).name;
    const extension = (listed.extensions || []).find((candidate) => candidate.name === wanted) || null;
    stage = 'extension presence';
    if (!extension) throw new Error();

    const listTargets = async () => (await cdp.send('Target.getTargets')).targetInfos || [];
    const listPages = async () => (await (await fetch(`${httpBase}/json/list`)).json());
    const waitForTarget = (predicate) => until(async () => (await listPages()).find(predicate), 10000, 100);
    const waitForWorker = () => waitForTarget((target) => target.type === 'service_worker' &&
      target.url.startsWith(`chrome-extension://${extension.id}/`));

    stage = 'initial targets';
    const tabs = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    if (!Array.isArray(tabs.targetInfos)) throw new Error();
    const pages = (await listPages()).filter((target) => target.type === 'page');
    const matchesUrl = (target) => target.url.startsWith(url);
    const tab = tabs.targetInfos.filter(matchesUrl).pop();
    const pageTarget = pages.filter(matchesUrl).pop();
    if (!tab || !pageTarget) {
      if (!tabs.targetInfos.length) stage = 'initial tab missing';
      else if (!pages.length) stage = 'initial page missing';
      else stage = 'initial target URL mismatch';
      throw new Error();
    }

    const attach = async (targetId, targetType = 'page') => {
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const sessionId = attached.sessionId;
      if (!sessionId || attached.__error || attached.__timeout) throw new Error('Page attachment failed');
      const loadTimes = new Map();
      if (targetType === 'page') {
        cdp.on('Page.lifecycleEvent', ({ name, loaderId }, from) => {
          if (from === sessionId && name === 'load') loadTimes.set(loaderId, Date.now());
        });
        for (const [method, params] of [['Page.enable', {}], ['Page.setLifecycleEventsEnabled', { enabled: true }]]) {
          const enabled = await cdp.send(method, params, sessionId);
          if (enabled.__error || enabled.__timeout) throw new Error('Page enable failed');
        }
      }
      const evaluate = async (expression, timeoutMs = 20000) => {
        const evaluated = await cdp.send('Runtime.evaluate',
          { expression, returnByValue: true, awaitPromise: true }, sessionId, timeoutMs);
        if (evaluated.__timeout) throw new Error('Page evaluation failed: timeout');
        if (Object.hasOwn(evaluated, '__error')) throw new Error('Page evaluation failed: protocol error');
        if (evaluated.exceptionDetails) throw new Error('Page evaluation failed: runtime exception');
        return evaluated.result?.value;
      };
      // Returns once the new document has loaded. Its loader ID tells its load apart from the
      // previous document's, which can share the same URL.
      const navigate = async (to, timeoutMs = 30000) => {
        const deadline = Date.now() + timeoutMs;
        const navigated = await cdp.send('Page.navigate', { url: to }, sessionId, timeoutMs);
        if (navigated.__timeout) throw new Error('Page navigation failed: timeout');
        if (Object.hasOwn(navigated, '__error')) throw new Error('Page navigation failed: protocol error');
        if (navigated.errorText) {
          const code = /^net::ERR_[A-Z0-9_]+$/.exec(navigated.errorText)?.[0] || 'navigation error';
          throw new Error(`Page navigation failed: ${code}`);
        }
        // Chrome omits the loader ID when only the fragment changes and no document loads.
        if (navigated.loaderId && !await until(() => loadTimes.get(navigated.loaderId) <= deadline, deadline - Date.now(), 50)) {
          throw new Error('Page navigation failed: loading did not finish');
        }
      };
      // window.confirm and friends block the page until something answers them, and a
      // CDP-driven page has no one to. Answering makes controls that ask before acting
      // reachable, so a check can drive the real control instead of writing past it.
      const answerDialogs = (accept = true) =>
        cdp.on('Page.javascriptDialogOpening', (_params, from) => {
          if (from === sessionId) cdp.send('Page.handleJavaScriptDialog', { accept }, sessionId);
        });
      return { sessionId, evaluate, navigate, answerDialogs };
    };

    stage = 'initial page attachment';
    const page = await attach(pageTarget.id);

    return {
      cdp,
      browserVersion,
      httpBase,
      extension,
      extensionsDomainResponded,
      extensionsSeen,
      tab,
      pageTarget,
      page,
      attach,
      listTargets,
      listPages,
      waitForTarget,
      waitForWorker,
      close: () => cdp.close(),
    };
  } catch {
    const diagnostics = { stage, browserVersion, ...(cdp?.getDiagnostics() || {
      protocolErrorCodes: [], timeouts: null, runtimeExceptionPresent: null,
    }) };
    console.error(`DIAGNOSTIC browser launch - ${JSON.stringify(diagnostics)}`);
    try { cdp?.close(); } finally {
      await closeSessionBrowser(session);
    }
    throw new Error(`Browser launch failed: ${stage}`);
  }
}
