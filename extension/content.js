// content.js

var inlineBlockCodec =
  globalThis.ChromeAiTranslatorInlineBlock ||
  (typeof module !== 'undefined' && module.exports
    ? require('./inline-block.js')
    : null);
var inlineTranslationControls =
  globalThis.ChromeAiTranslatorInlineTranslationControls ||
  (typeof module !== 'undefined' && module.exports
    ? require('./inline-translation-controls.js')
    : null);
var inlineTranslationSession =
  globalThis.ChromeAiTranslatorInlineTranslationSession ||
  (typeof module !== 'undefined' && module.exports
    ? require('./inline-translation-session.js')
    : null);

var inlineTranslationOperation =
  globalThis.ChromeAiTranslatorInlineTranslationOperation ||
  (typeof module !== 'undefined' && module.exports
    ? require('./inline-translation-operation.js')
    : null);

var INLINE_TRANSLATOR_ID = 'chrome-ai-translator-inline';
var INLINE_TRANSLATION_SETTINGS_DEFAULTS = inlineTranslationSession.SETTINGS_DEFAULTS;
var createInlineTranslationSettingsSnapshot = inlineTranslationSession.createSettingsSnapshot;

// The background worker decides what should happen on this page; this script carries the
// decision out. It deliberately does not read settings to work out whether the Floating
// Translate Button belongs here — that judgment lives in the worker's planning function so
// that injecting this script and granting Inline Translation Authorization can happen
// without the button being mounted.
function getDefaultInlineInstructionHandlers(state = inlineState, confirmStart) {
  return {
    grantInlineTranslationAuthorization: () => state.operation.authorize(),
    mountFloatingTranslateButton: () => ensureInlineTranslatorUi(state),
    startInlineTranslation: () => state.operation.start(confirmStart),
    stopInlineTranslation: () => state.operation.stop(),
    restoreInlineOriginal: () => state.operation.restore(),
  };
}

function runInlineInstruction(
  instruction,
  handlers = getDefaultInlineInstructionHandlers()
) {
  const handler = handlers?.[instruction];
  if (!handler) return false;
  const result = handler();
  return result instanceof Promise ? result.then(() => true) : true;
}

// Instructions are independent of one another, as the worker's own plan steps are: one
// that cannot be carried out must not cost the page the rest of them.
function runInlineInstructions(instructions = [], handlers) {
  for (const instruction of instructions) {
    try {
      Promise.resolve(runInlineInstruction(instruction, handlers)).catch(() => {});
    } catch {}
  }
}

// Closing the Floating Translate Button is a "move this out of my way now" gesture, not a
// preference. Nothing records it, and nothing needs to: the button is gone exactly while
// its UI is detached, which is the same state the page is in before the reader ever
// invokes the extension, and the same instruction ends both. Every render path runs
// through updateInlineTranslatorUi, which does nothing without a UI, so page activity
// cannot bring it back — only a mount instruction can.
//
// What does survive the gesture is the menu: leaving it open would re-mount the button
// with its menu already down, which is not what the reader asked for.
function closeFloatingTranslateButton(state = inlineState) {
  state.menuOpen = false;
  return state;
}

async function requestInlineStartupInstructions(chromeApi = globalThis.chrome) {
  if (!chromeApi?.runtime?.sendMessage) return [];
  const response = await chromeApi.runtime.sendMessage({
    type: 'GET_INLINE_STARTUP_INSTRUCTIONS',
  });
  if (!response?.ok || !Array.isArray(response.instructions)) return [];
  return response.instructions;
}

function createInlineContentState() {
  const state = { menuOpen: false, sendMessage: message => chrome.runtime.sendMessage(message) };
  state.operation = inlineTranslationOperation.createInlineTranslationOperation({
    sendMessage: state.sendMessage,
    pickArticleRoot,
    onChange: () => updateInlineTranslatorUi(state),
    onSettings(settings) { state.translationSettings = settings; },
  });
  return state;
}

var inlineState =
  globalThis.__chromeAiTranslatorInlineState || createInlineContentState();
globalThis.__chromeAiTranslatorInlineState = inlineState;
var inlineUiRoot = globalThis.__chromeAiTranslatorInlineUiRoot || null;

async function refreshInlineTranslatorSettings(
  chromeApi = globalThis.chrome,
  state = inlineState
) {
  if (!chromeApi?.runtime?.sendMessage) return null;
  const response = await chromeApi.runtime.sendMessage({ type: 'GET_SETTINGS' });
  if (!response?.ok) return null;
  const snapshot = createInlineTranslationSettingsSnapshot(response.settings);
  state.translationSettings = snapshot;
  return snapshot;
}

function isTrustedInlineUiEvent(event) {
  return event?.isTrusted === true;
}

function getInlineShadowMode() {
  return 'closed';
}

function getInlineHostStyleText() {
  return [
    'all: initial !important',
    'position: fixed !important',
    'right: 18px !important',
    'bottom: 18px !important',
    'z-index: 2147483647 !important',
    'display: block !important',
    'width: auto !important',
    'height: auto !important',
    'margin: 0 !important',
    'padding: 0 !important',
    'border: 0 !important',
    'background: transparent !important',
    'pointer-events: auto !important',
  ].join('; ');
}

// What the Floating Translate Button shows. Progress and errors are deliberately absent:
// they are single-sourced in the Inline Translation Section, so the button carries the
// controls alone and there is no two-way synchronisation to maintain.
function getInlineTranslatorUiModel(
  state = inlineState,
  settings = state?.translationSettings || INLINE_TRANSLATION_SETTINGS_DEFAULTS
) {
  const { status = 'original', endUnconfirmed, pendingRestoreCount, preparing } = state?.operation?.getStatus() || {};
  const targetLanguage =
    settings?.targetLanguage || INLINE_TRANSLATION_SETTINGS_DEFAULTS.targetLanguage;
  const menuOpen = Boolean(state?.menuOpen);
  const { isActive, canStop, canRestore } =
    inlineTranslationControls.getInlineTranslationControlAvailability(status, endUnconfirmed, pendingRestoreCount, preparing);

  return {
    toggleText: preparing ? 'Preparing…' : isActive
      ? 'Translated'
      : status === 'stopped'
      ? 'Stopped'
      : 'Translate',
    menuOpen,
    translateText: isActive ? 'Open translation controls' : `Open controls for ${targetLanguage}`,
    stopDisabled: !canStop,
    restoreDisabled: !canRestore,
    expanded: String(menuOpen),
  };
}

async function toggleInlineTranslatorMenu(
  chromeApi = globalThis.chrome,
  state = inlineState,
  renderUi = () => updateInlineTranslatorUi(state)
) {
  state.menuOpen = !state.menuOpen;
  renderUi?.();
  if (!state.menuOpen) return state.menuOpen;
  try {
    await refreshInlineTranslatorSettings(chromeApi, state);
  } catch {}
  renderUi?.();
  return state.menuOpen;
}

function getTagName(node) {
  return String(node?.tagName || '').toUpperCase();
}

var EXCLUDED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'SVG',
  'CANVAS',
  'IFRAME',
  'NAV',
  'HEADER',
  'ASIDE',
  'FOOTER',
  'FORM',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
]);
var EXCLUDED_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'form',
  'search',
  'button',
  'menu',
  'menubar',
  'tablist',
  'toolbar',
]);
function hasAttribute(node, name) {
  return Boolean(node?.hasAttribute?.(name));
}

function getAttribute(node, name) {
  return String(node?.getAttribute?.(name) || '');
}

function isEffectivelyEditable(node) {
  if (node?.isContentEditable === true) return true;
  for (let current = node; current?.nodeType === 1; current = current.parentElement) {
    if (!hasAttribute(current, 'contenteditable')) continue;
    return getAttribute(current, 'contenteditable').toLowerCase() !== 'false';
  }
  return false;
}

function hasHiddenComputedStyle(node) {
  const view = node?.ownerDocument?.defaultView;
  if (typeof view?.getComputedStyle !== 'function') return false;
  try {
    const style = view.getComputedStyle(node);
    const display = String(style?.display || '').toLowerCase();
    const visibility = String(style?.visibility || '').toLowerCase();
    const contentVisibility = String(
      style?.contentVisibility ||
        style?.getPropertyValue?.('content-visibility') ||
        ''
    ).toLowerCase();
    return (
      display === 'none' ||
      visibility === 'hidden' ||
      visibility === 'collapse' ||
      contentVisibility === 'hidden' ||
      Number.parseFloat(style?.opacity) === 0
    );
  } catch {
    return true;
  }
}

function isFocusable(node) {
  return hasAttribute(node, 'tabindex') && Number(getAttribute(node, 'tabindex')) >= 0;
}

function isExcludedElement(node) {
  if (!node || node.nodeType !== 1) return false;
  if (EXCLUDED_TAGS.has(getTagName(node))) return true;
  if (node.hidden === true || hasAttribute(node, 'hidden')) return true;
  if (getAttribute(node, 'aria-hidden').toLowerCase() === 'true') return true;
  if (EXCLUDED_ROLES.has(getAttribute(node, 'role').toLowerCase())) return true;
  if (isEffectivelyEditable(node)) return true;
  if (hasAttribute(node, 'onclick')) return true;
  return hasHiddenComputedStyle(node);
}

function isEligibleRoot(node) {
  if (!node || isFocusable(node)) return false;
  for (let current = node; current; current = current.parentElement) {
    if (isExcludedElement(current)) return false;
  }
  return true;
}

function pickArticleRoot() {
  const candidateArticle = document.querySelector('article');
  const article = isEligibleRoot(candidateArticle) ? candidateArticle : null;
  if (article && (article.innerText || '').trim().length > 400) return article;

  const candidates = [
    article,
    document.querySelector('main'),
    document.querySelector('[role="main"]'),
    document.body,
  ].filter(isEligibleRoot);

  // Choose the candidate with the most text, but prefer article/main
  let best = candidates[0];
  let bestLen = (best?.innerText || '').trim().length;
  for (const el of candidates) {
    const len = (el.innerText || '').trim().length;
    if (len > bestLen) {
      best = el;
      bestLen = len;
    }
  }

  return best;
}

function getInlineTranslationStatusSnapshot(state = inlineState) {
  return state.operation.getStatus();
}

function detachInlineTranslatorUi() {
  inlineUiRoot?.host?.remove();
  inlineUiRoot = null;
  globalThis.__chromeAiTranslatorInlineUiRoot = null;
}

function ensureInlineTranslatorUi(state = inlineState) {
  let host = inlineUiRoot?.host;
  if (host?.isConnected) {
    refreshInlineTranslatorSettings(globalThis.chrome, state)
      .then(() => updateInlineTranslatorUi(state))
      .catch(() => {});
    return host;
  }
  host = document.createElement('div');
  host.id = INLINE_TRANSLATOR_ID;
  host.style.cssText = getInlineHostStyleText();
  (document.body || document.documentElement).appendChild(host);

  inlineUiRoot = host.attachShadow({ mode: getInlineShadowMode() });
  globalThis.__chromeAiTranslatorInlineUiRoot = inlineUiRoot;
  inlineUiRoot.innerHTML = `
    <style>
    :host {
      all: initial;
    }
    * {
      box-sizing: border-box;
    }
    [data-role="container"] {
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #111827;
    }
    button {
      font: inherit;
      max-width: 100%;
      border: 1px solid #818b9b;
      border-radius: 6px;
      background: #fff;
      color: #111827;
      cursor: pointer;
      min-height: 44px;
      padding: 7px 10px;
    }
    button:hover:not(:disabled) {
      border-color: #6b7280;
      background: #f9fafb;
    }
    button:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    [data-role="toggle"] {
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.16);
    }
    button:disabled {
      cursor: not-allowed;
      opacity: 0.55;
    }
    [data-role="menu"] {
      display: grid;
      gap: 6px;
      margin-bottom: 8px;
      padding: 8px;
      border-radius: 8px;
      background: #fff;
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.18);
    }
    [data-role="menu"] button {
      text-align: left;
      overflow-wrap: anywhere;
    }
    [data-role="container"] {
      max-width: calc(100vw - 36px);
    }
    [hidden] {
      display: none !important;
    }
    </style>
    <div data-role="container">
      <button type="button" data-role="toggle" aria-expanded="false">Translate</button>
      <div data-role="menu" hidden>
        <button type="button" data-action="translate">Open translation controls</button>
        <button type="button" data-action="stop">Stop</button>
        <button type="button" data-action="restore">Original text</button>
        <button type="button" data-action="close">Hide this button</button>
      </div>
    </div>
  `;

  inlineUiRoot.querySelector('[data-role="toggle"]').addEventListener('click', (event) => {
    if (!isTrustedInlineUiEvent(event)) return;
    toggleInlineTranslatorMenu(globalThis.chrome, state).catch(() =>
      updateInlineTranslatorUi(state)
    );
  });
  inlineUiRoot
    .querySelector('[data-action="translate"]')
    .addEventListener('click', (event) => {
      if (!isTrustedInlineUiEvent(event)) return;
      chrome.runtime.sendMessage({ type: 'OPEN_INLINE_TRANSLATION_CONTROLS' }).catch(() => {});
    });
  inlineUiRoot
    .querySelector('[data-action="stop"]')
    .addEventListener('click', (event) => {
      if (!isTrustedInlineUiEvent(event)) return;
      runFloatingInlineEnd(state, 'stop').catch(() => {});
    });
  inlineUiRoot
    .querySelector('[data-action="restore"]')
    .addEventListener('click', (event) => {
      if (!isTrustedInlineUiEvent(event)) return;
      runFloatingInlineEnd(state, 'restore').catch(() => {});
    });
  inlineUiRoot
    .querySelector('[data-action="close"]')
    .addEventListener('click', (event) => {
      if (!isTrustedInlineUiEvent(event)) return;
      // Only the UI goes. A translation already under way keeps running and keeps its
      // records, so the reader can bring the button back and pick it up where it is.
      closeFloatingTranslateButton(state);
      detachInlineTranslatorUi();
    });

  updateInlineTranslatorUi(state);
  refreshInlineTranslatorSettings(globalThis.chrome, state)
    .then(() => updateInlineTranslatorUi(state))
    .catch(() => {});
  return host;
}

function updateInlineTranslatorUi(state = inlineState) {
  if (!inlineUiRoot) return;
  const toggle = inlineUiRoot.querySelector('[data-role="toggle"]');
  const menu = inlineUiRoot.querySelector('[data-role="menu"]');
  const translate = inlineUiRoot.querySelector('[data-action="translate"]');
  const stop = inlineUiRoot.querySelector('[data-action="stop"]');
  const restore = inlineUiRoot.querySelector('[data-action="restore"]');
  const model = getInlineTranslatorUiModel(state);

  toggle.textContent = model.toggleText;
  toggle.setAttribute('aria-expanded', model.expanded);
  menu.hidden = !model.menuOpen;
  translate.textContent = model.translateText;
  stop.disabled = model.stopDisabled;
  restore.disabled = model.restoreDisabled;
}

async function initInlineTranslator(state = inlineState) {
  try {
    runInlineInstructions(
      await requestInlineStartupInstructions(),
      getDefaultInlineInstructionHandlers(state)
    );
  } catch {}
}

// Every message this script answers, in one place and against the state it is answering
// for. Returning `true` holds the response channel open until `sendResponse` has run;
// returning nothing says this script has no answer, which is how a message meant for
// another listener passes through untouched.
function runFloatingInlineEnd(state, control) {
  state.localEnd = {};
  return state.operation[control](true);
}

function handleInlineContentMessage(msg, sendResponse, state = inlineState) {
  if (msg?.type === 'RUN_INLINE_INSTRUCTION') {
    (async () => {
      let confirmStart;
      if (msg.order) {
        const localEnd = state.localEnd;
        const confirm = async () => {
          const response = await state.sendMessage({ type: 'CONFIRM_INLINE_TRANSLATION_CONTROL', order: msg.order });
          if (response?.ok !== true) throw new Error('The worker could not confirm the translation control.');
          return response.current && localEnd === state.localEnd;
        };
        const willPrepare = msg.instruction === 'startInlineTranslation' && state.operation.getStatus().status !== 'active';
        if ((!willPrepare && !(await confirm())) ||
            (state.lastControlOrder?.epoch === msg.order.epoch && state.lastControlOrder.sequence >= msg.order.sequence)) {
          sendResponse({ ok: true });
          return;
        }
        state.lastControlOrder = msg.order;
        confirmStart = async () => await confirm() && state.lastControlOrder === msg.order;
      }
      const handled = await runInlineInstruction(msg.instruction, getDefaultInlineInstructionHandlers(state, confirmStart));
      if (!handled) {
        throw new Error(`Unknown inline instruction: ${msg.instruction}`);
      }
      sendResponse({ ok: true });
    })().catch(e => {
      sendResponse({
        ok: false,
        error: { message: e?.message || String(e) },
      });
    });
    return true;
  }

  if (msg?.type === 'GET_INLINE_TRANSLATION_STATE') {
    sendResponse({
      ok: true,
      snapshot: getInlineTranslationStatusSnapshot(state),
    });
    return true;
  }

  return undefined;
}

if (
  typeof chrome !== 'undefined' &&
  chrome.runtime?.onMessage &&
  !globalThis.__chromeAiTranslatorContentInitialized
) {
  globalThis.__chromeAiTranslatorContentInitialized = true;
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) =>
    handleInlineContentMessage(msg, sendResponse)
  );

  window.addEventListener('pagehide', event => {
    if (event.isTrusted) void inlineState.operation.depart().catch(() => {});
  });

  initInlineTranslator();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isCodeLikeInlineText: inlineBlockCodec.isCodeLikeInlineText,
    isTrustedInlineUiEvent,
    getInlineShadowMode,
    getInlineHostStyleText,
    getDefaultInlineInstructionHandlers,
    closeFloatingTranslateButton,
    runInlineInstruction,
    runInlineInstructions,
    requestInlineStartupInstructions,
    refreshInlineTranslatorSettings,
    getInlineTranslationStatusSnapshot,
    handleInlineContentMessage,
    getInlineTranslatorUiModel,
    toggleInlineTranslatorMenu,
  };
}
