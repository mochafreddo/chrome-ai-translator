const assert = require('node:assert/strict');
const helpers = require('../extension/content');
const inlineBlockCodec = require('../extension/inline-block');
const { createOperationFixture, flushMicrotasks } = require('./inline-translation-operation.test');
const { createContentPage } = require('./content-harness');
const sidepanel = require('../extension/sidepanel');
const background = require('../extension/background');
function makeState(overrides = {}) {
  return { operation: createOperationFixture().operation, menuOpen: false, ...overrides };
}
exports.name = 'content helpers';
exports.tests = [
  {
    name: 'retired article extraction message does not read the page or alter inline state',
    fn() {
      const f = createOperationFixture();
      Object.defineProperty(f.document, 'title', { get() {
        throw new Error('Retired extraction must not read page metadata.');
      } });
      const page = createContentPage(f);
      page.inject();
      const before = page.snapshot();

      assert.equal(page.message({ type: 'EXTRACT_ARTICLE' }), undefined);
      assert.deepEqual(page.snapshot(), before);
      assert.equal(f.pending.length, 0);
    },
  },
  {
    name: 'Inline Start selects the same preferred article through content instructions',
    async fn() {
      const f = createOperationFixture();
      const article = f.document.createElement('article');
      const prose = f.document.createElement('p');
      prose.textContent = 'Article source sentence. '.repeat(20).trim();
      article.appendChild(prose);
      Object.defineProperty(article, 'innerText', { get: () => article.textContent });
      const outside = f.document.createElement('p');
      outside.textContent = 'Outside article sentence. '.repeat(40);
      f.document.body.replaceChildren(article, outside);
      Object.defineProperty(f.document.body, 'innerText', { get: () => f.document.body.textContent });
      const page = createContentPage(f, { article });
      page.inject();
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();

      assert.equal(f.pending.length, 1);
      assert.equal(f.pending[0].message.records.length, 1);
      assert.equal(f.pending[0].message.records[0].template, prose.textContent);
      page.instruct('stopInlineTranslation');
    },
  },
  {
    name: 'detects code-like text conservatively',
    fn() {
      assert.equal(
        helpers.isCodeLikeInlineText,
        inlineBlockCodec.isCodeLikeInlineText
      );
      assert.equal(helpers.isCodeLikeInlineText('npm run build'), true);
      assert.equal(helpers.isCodeLikeInlineText('README.md'), true);
      assert.equal(helpers.isCodeLikeInlineText('https://example.com'), true);
      assert.equal(
        helpers.isCodeLikeInlineText(
          'This article explains browser translation.'
        ),
        false
      );
    },
  },
  {
    name: 'rejects synthetic inline UI events',
    fn() {
      assert.equal(helpers.isTrustedInlineUiEvent({ isTrusted: true }), true);
      assert.equal(helpers.isTrustedInlineUiEvent({ isTrusted: false }), false);
      assert.equal(helpers.isTrustedInlineUiEvent({}), false);
    },
  },
  {
    name: 'asks the background worker what to do on startup instead of reading settings',
    async fn() {
      let message = null;
      const fakeChrome = {
        runtime: {
          async sendMessage(value) {
            message = value;
            if (value?.type === 'GET_SETTINGS') {
              throw new Error('the mount decision is not the content script to make');
            }
            return { ok: true, instructions: ['mountFloatingTranslateButton'] };
          },
        },
        storage: {
          local: {
            async get() {
              throw new Error('content script must not read raw settings');
            },
          },
        },
      };

      assert.deepEqual(await helpers.requestInlineStartupInstructions(fakeChrome), [
        'mountFloatingTranslateButton',
      ]);
      assert.deepEqual(message, { type: 'GET_INLINE_STARTUP_INSTRUCTIONS' });
    },
  },
  {
    name: 'treats an unusable startup answer as no instructions',
    async fn() {
      const answers = [
        { ok: false, error: { message: 'Unknown message' } },
        { ok: true },
        undefined,
      ];
      for (const answer of answers) {
        const fakeChrome = {
          runtime: {
            async sendMessage() {
              return answer;
            },
          },
        };
        assert.deepEqual(
          await helpers.requestInlineStartupInstructions(fakeChrome),
          []
        );
      }
      assert.deepEqual(await helpers.requestInlineStartupInstructions({}), []);
    },
  },
  {
    name: 'runs inline instructions in order and ignores ones it does not know',
    fn() {
      const calls = [];
      const handlers = {
        grantInlineTranslationAuthorization: () =>
          calls.push('grantInlineTranslationAuthorization'),
        mountFloatingTranslateButton: () => calls.push('mountFloatingTranslateButton'),
      };

      helpers.runInlineInstructions(
        [
          'grantInlineTranslationAuthorization',
          'startSidePanelTranslation',
          'mountFloatingTranslateButton',
        ],
        handlers
      );
      assert.deepEqual(calls, [
        'grantInlineTranslationAuthorization',
        'mountFloatingTranslateButton',
      ]);
      assert.equal(helpers.runInlineInstruction('openSidePanel', handlers), false);
    },
  },
  {
    name: 'carries out the panel Inline Translation controls as instructions',
    fn() {
      const handlers = helpers.getDefaultInlineInstructionHandlers();

      for (const control of [
        'startInlineTranslation',
        'stopInlineTranslation',
        'restoreInlineOriginal',
      ]) {
        assert.equal(typeof handlers[control], 'function', control);
      }
    },
  },
  {
    name: 'brings the Floating Translate Button back with its menu down, not open',
    fn() {
      const state = makeState({ menuOpen: true });
      helpers.closeFloatingTranslateButton(state);
      const remounted = helpers.getInlineTranslatorUiModel(state);
      assert.equal(remounted.menuOpen, false);
      assert.equal(remounted.expanded, 'false');
    },
  },
  {
    name: 'carries out the remaining inline instructions when one of them fails',
    fn() {
      const calls = [];
      helpers.runInlineInstructions(
        ['grantInlineTranslationAuthorization', 'mountFloatingTranslateButton'],
        {
          grantInlineTranslationAuthorization: () => {
            throw new Error('no page to authorize');
          },
          mountFloatingTranslateButton: () => calls.push('mountFloatingTranslateButton'),
        }
      );
      assert.deepEqual(calls, ['mountFloatingTranslateButton']);
    },
  },
  {
    name: 'loads inline menu target language through masked runtime settings',
    async fn() {
      const messages = [];
      const state = makeState({ menuOpen: true });
      const fakeChrome = {
        runtime: {
          async sendMessage(value) {
            messages.push(value);
            return {
              ok: true,
              settings: {
                targetLanguage: 'Japanese',
                tone: 'technical',
                model: 'gpt-5.4-mini',
                apiKey: '***',
              },
            };
          },
        },
      };

      const snapshot = await helpers.refreshInlineTranslatorSettings(
        fakeChrome,
        state
      );

      assert.deepEqual(messages, [{ type: 'GET_SETTINGS' }]);
      assert.equal(snapshot.targetLanguage, 'Japanese');
      assert.equal(
        helpers.getInlineTranslatorUiModel(state).translateText,
        'Open controls for Japanese'
      );
    },
  },
  {
    name: 'requires closed shadow UI isolation',
    fn() {
      assert.equal(helpers.getInlineShadowMode(), 'closed');
      assert.match(helpers.getInlineHostStyleText(), /all: initial !important/);
      assert.match(
        helpers.getInlineHostStyleText(),
        /position: fixed !important/
      );
      assert.match(
        helpers.getInlineHostStyleText(),
        /pointer-events: auto !important/
      );
    },
  },
  {
    name: 'refreshes inline menu target language when opening menu',
    async fn() {
      const messages = [];
      const state = makeState({
        translationSettings: {
          targetLanguage: 'Korean',
          tone: 'technical',
          model: 'gpt-5.4-mini',
          reasoningEffort: 'none',
        },
      });
      const fakeChrome = {
        runtime: {
          async sendMessage(value) {
            messages.push(value);
            return {
              ok: true,
              settings: {
                targetLanguage: 'Japanese',
                tone: 'technical',
                model: 'gpt-5.4-mini',
                apiKey: '***',
              },
            };
          },
        },
      };

      await helpers.toggleInlineTranslatorMenu(fakeChrome, state);

      assert.equal(state.menuOpen, true);
      assert.deepEqual(messages, [{ type: 'GET_SETTINGS' }]);
      assert.equal(
        helpers.getInlineTranslatorUiModel(state).translateText,
        'Open controls for Japanese'
      );
    },
  },
  {
    name: 'opens inline menu before target language refresh completes',
    async fn() {
      let resolveSettings;
      const state = makeState({
        translationSettings: {
          targetLanguage: 'Korean',
          tone: 'technical',
          model: 'gpt-5.4-mini',
          reasoningEffort: 'none',
        },
      });
      const updates = [];
      const fakeChrome = {
        runtime: {
          async sendMessage() {
            return new Promise((resolve) => {
              resolveSettings = resolve;
            });
          },
        },
      };

      const toggle = helpers.toggleInlineTranslatorMenu(
        fakeChrome,
        state,
        () => updates.push(helpers.getInlineTranslatorUiModel(state))
      );

      assert.equal(state.menuOpen, true);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].menuOpen, true);
      assert.equal(updates[0].translateText, 'Open controls for Korean');

      resolveSettings({
        ok: true,
        settings: {
          targetLanguage: 'Japanese',
          tone: 'technical',
          model: 'gpt-5.4-mini',
          apiKey: '***',
        },
      });
      await toggle;

      assert.equal(updates.length, 2);
      assert.equal(updates[1].translateText, 'Open controls for Japanese');
    },
  },
];

exports.tests.push(
  ...[
    ['hidden attribute', node => node.setAttribute('hidden', '')],
    ['aria-hidden', node => node.setAttribute('aria-hidden', 'true')],
    ['editable', node => node.setAttribute('contenteditable', 'true')],
    ['navigation', node => node.setAttribute('role', 'navigation')],
    ['action', node => node.setAttribute('onclick', 'pageAction()')],
    ['computed hidden', node => { node.computedStyle = { visibility: 'hidden' }; }],
    ['transparent', node => { node.computedStyle = { opacity: '0' }; }],
  ].map(([reason, exclude]) => ({
    name: `Inline Start excludes ${reason} article ancestors before reading their text`,
    async fn() {
      const f = createOperationFixture();
      const ancestor = f.document.createElement('section');
      exclude(ancestor);
      const article = f.document.createElement('article');
      article.appendChild(f.paragraph(500));
      Object.defineProperty(article, 'innerText', { get() {
        throw new Error('Excluded root text must not be read.');
      } });
      ancestor.appendChild(article);
      const main = f.document.createElement('main');
      const visible = f.paragraph(600);
      main.appendChild(visible);
      main.innerText = main.textContent;
      f.document.body.replaceChildren(ancestor, main);
      f.document.body.innerText = main.innerText;
      const page = createContentPage(f, { article, main });
      page.inject();
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      assert.deepEqual(Array.from(f.pending[0].message.records, record => record.template), [visible.textContent]);
      page.instruct('stopInlineTranslation');
    },
  })),
  {
    name: 'Inline Start judges an article by its own visibility and by ancestors that hide everything inside them',
    async fn() {
      const [hidden, collapsed, visible] = ['hidden', 'collapse', 'visible'].map(visibility => ({ visibility }));
      for (const [style, selected, own] of [[hidden, 'article', visible], [collapsed, 'article', visible],
        [{}, 'main', hidden], [{}, 'main', collapsed], [{ ...hidden, opacity: '0' }, 'main', visible],
        [{ clipPath: 'inset(50%)' }, 'main'], [{ fontSize: '0px' }, 'article'],
        [{ contentVisibility: 'hidden', display: 'contents' }, 'article']]) {
        const f = createOperationFixture();
        const ancestor = f.document.createElement('section');
        ancestor.computedStyle = style;
        const article = f.document.createElement('article');
        article.computedStyle = own;
        const prose = f.paragraph(500);
        prose.computedStyle = { fontSize: '16px' };
        article.appendChild(prose);
        article.innerText = article.textContent;
        ancestor.appendChild(article);
        const main = f.document.createElement('main');
        main.appendChild(f.paragraph(600));
        main.innerText = main.textContent;
        f.document.body.replaceChildren(ancestor, main);
        f.document.body.innerText = main.innerText;
        const page = createContentPage(f, { article, main });
        page.inject();
        page.instruct('grantInlineTranslationAuthorization');
        page.instruct('startInlineTranslation');
        await flushMicrotasks();
        assert.deepEqual(f.pending.flatMap(({ message }) => Array.from(message.records, record => record.template)),
          [(selected === 'main' ? main : article).textContent]);
        page.instruct('stopInlineTranslation');
      }
    },
  },
  ...[
    {
      name: 'Inline Start keeps an article under a focusable ancestor',
      focusable: ({ ancestor }) => ancestor,
      translated: ({ prose }) => prose,
    },
    {
      name: 'Inline Start excludes a focusable article',
      focusable: ({ article }) => article,
      translated: ({ visible }) => visible,
    },
  ].map(({ name, focusable, translated }) => ({
    name,
    async fn() {
      const f = createOperationFixture();
      const ancestor = f.document.createElement('div');
      const article = f.document.createElement('article');
      const target = focusable({ ancestor, article });
      target.setAttribute('tabindex', '0');
      const prose = f.paragraph(500);
      article.appendChild(prose);
      if (target === article) {
        Object.defineProperty(article, 'innerText', { get() {
          throw new Error('Excluded root text must not be read.');
        } });
      } else {
        article.innerText = article.textContent;
      }
      ancestor.appendChild(article);
      const main = f.document.createElement('main');
      const visible = f.paragraph(600);
      main.appendChild(visible);
      main.innerText = main.textContent;
      f.document.body.replaceChildren(ancestor, main);
      f.document.body.innerText = main.innerText;
      const page = createContentPage(f, { article, main });
      page.inject();
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      assert.deepEqual(Array.from(f.pending[0].message.records, record => record.template), [translated({ prose, visible }).textContent]);
      page.instruct('stopInlineTranslation');
    },
  })),
  ...[
    { article: 400, main: 600, roleMain: 0, body: 800, expected: ['article', 'main'] },
    { article: 401, main: 600, roleMain: 0, body: 800, expected: ['article'] },
    { article: 400, main: 400, roleMain: 0, body: 400, expected: ['article'] },
    { article: 0, main: 500, roleMain: 600, body: 550, expected: ['roleMain'] },
    { article: 0, main: 500, roleMain: 600, body: 700, expected: ['main', 'roleMain'] },
    { article: 0, main: 500, roleMain: 500, body: 500, expected: ['main'] },
  ].map((value, index) => ({
    name: `Inline Start preserves root length boundaries and ordering case ${index}`,
    async fn() {
      const f = createOperationFixture();
      const selectors = {};
      const prose = {};
      f.document.body.replaceChildren();
      for (const [key, selector, tag] of [
        ['article', 'article', 'article'], ['main', 'main', 'main'], ['roleMain', '[role="main"]', 'section'],
      ]) {
        if (!value[key]) continue;
        const root = f.document.createElement(tag);
        const paragraph = f.document.createElement('p');
        paragraph.textContent = `${key} ordinary source sentence for the reader. `.repeat(30).slice(0, value[key] - 1) + '.';
        root.appendChild(paragraph);
        root.innerText = `  ${paragraph.textContent}  `;
        selectors[selector] = root;
        prose[key] = paragraph.textContent;
        f.document.body.appendChild(root);
      }
      f.document.body.innerText = 'B'.repeat(value.body);
      const page = createContentPage(f, selectors);
      page.inject();
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      assert.deepEqual(Array.from(f.pending[0].message.records, record => record.template), value.expected.map(key => prose[key]));
      page.instruct('stopInlineTranslation');
    },
  })),
  ...['stop', 'restore'].map(control => ({
    name: `panel to worker to content ${control} acknowledges before Start settings settle`,
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      f.holdSettings();
      const worker = background.createBackgroundWorker({ chrome: { webNavigation: {
        getFrame: async () => ({ documentId: 'document-9' }),
      }, tabs: {
        sendMessage: async (tabId, message) => page.message(message),
      } } });
      const send = f.adapters.sendMessage;
      f.adapters.sendMessage = message => message.type === 'CONFIRM_INLINE_TRANSLATION_CONTROL'
        ? new Promise(resolve => worker.handlers.onMessage(message, { tab: { id: 9 }, frameId: 0,
          documentId: 'document-9' }, resolve))
        : send(message);
      let display;
      const controller = sidepanel.createTabStateController({
        queryActiveTab: async () => ({ id: 9 }),
        readDocumentId: async () => 'document-9',
        sendMessage: message => new Promise(resolve => worker.handlers.onMessage(message, {}, resolve)),
        render(value) { display = value; },
      });
      await controller.start(10);
      await controller.runInlineControl('start');
      assert.equal(f.settingsRequests.length, 1);
      await controller.runInlineControl(control);
      const before = display;
      f.settingsRequests[0].resolve({ ok: true, settings: { apiKey: 'synthetic-test-key' } });
      await flushMicrotasks();
      await controller.refresh();
      assert.deepEqual(display, before);
      assert.equal(display.inline.snapshot.status, control === 'stop' ? 'stopped' : 'original');
      assert.equal(f.pending.length, 0);
    },
  })),
  {
    name: 'the first ordered document confirmation exposes preparation on both controls and can be stopped',
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      page.instruct('grantInlineTranslationAuthorization');
      const send = f.adapters.sendMessage;
      const confirmations = [];
      f.adapters.sendMessage = message => message.type === 'CONFIRM_INLINE_TRANSLATION_CONTROL'
        ? new Promise(resolve => confirmations.push(resolve)) : send(message);
      const start = page.message({ type: 'RUN_INLINE_INSTRUCTION', instruction: 'startInlineTranslation',
        order: { epoch: 'test', sequence: 1 } });
      await flushMicrotasks();
      assert.equal(confirmations.length, 1);
      assert.equal(page.toggle().textContent, 'Preparing…');
      assert.equal(page.button('stop').disabled, false);
      const panel = sidepanel.getInlineTranslationPanelViewModel({ snapshot: page.snapshot() });
      assert.match(panel.statusText, /Preparing/);
      assert.equal(panel.stopDisabled, false);
      page.button('stop').click();
      assert.equal(page.snapshot().status, 'stopped');
      confirmations[0]({ ok: true, current: true });
      await start;
      await flushMicrotasks();
      assert.equal(page.snapshot().status, 'stopped');
      assert.equal(f.pending.length, 0);
    },
  },
  {
    name: 'floating start opens controls while panel instructions start translation',
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      await flushMicrotasks();
      page.button('translate').click(false);
      await flushMicrotasks();
      assert.equal(f.pending.length, 0);
      page.button('translate').click();
      await flushMicrotasks();
      assert.equal(f.pending.length, 0);
      assert.deepEqual(f.messages.filter(message => message.type === 'OPEN_INLINE_TRANSLATION_CONTROLS').map(message => ({ ...message })),
        [{ type: 'OPEN_INLINE_TRANSLATION_CONTROLS' }]);
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 0);
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      assert.deepEqual(Object.keys(page.snapshot()).sort(), ['counts', 'error', 'progress', 'status']);
      for (const control of ['stop', 'restore']) page.button(control).click(false);
      assert.equal(page.snapshot().status, 'active');
      page.button('close').click();
      page.instruct('mountFloatingTranslateButton');
      await flushMicrotasks();
      assert.equal(page.snapshot().status, 'active');
      assert.equal(page.toggle().getAttribute('aria-expanded'), 'false');
      await f.settle();
      assert.match(f.block.textContent, /추론 모델/);
      page.button('stop').click();
      assert.equal(page.snapshot().status, 'stopped');
      page.instruct('restoreInlineOriginal');
      assert.equal(page.snapshot().status, 'original');
      f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(f.pending.length, 2);
      assert.equal(f.pending[1].message.settingsSnapshot.targetLanguage, 'Japanese');
      page.button('restore').click();
      assert.equal(page.button('translate').textContent, 'Open controls for Japanese');
      page.instruct('stopInlineTranslation');
    },
  },
  {
    name: 'mount reinjection and close preserve a page element with the floating host ID',
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      const collision = f.document.createElement('div');
      collision.id = 'chrome-ai-translator-inline';
      collision.textContent = 'Page-owned content survives.';
      f.document.body.appendChild(collision);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      await flushMicrotasks();
      const host = f.document.body.childNodes.find(node => node !== collision && node.id === collision.id);
      assert.equal(collision.parentNode, f.document.body);
      assert.equal(collision.textContent, 'Page-owned content survives.');
      assert.ok(host);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      await flushMicrotasks();
      assert.equal(f.document.body.childNodes.filter(node => node.id === collision.id).length, 2);
      page.button('close').click();
      assert.equal(host.parentNode, null);
      assert.equal(collision.parentNode, f.document.body);
      assert.equal(collision.textContent, 'Page-owned content survives.');
    },
  },
  ...['authorized', 'active', 'stopped', 'restored'].map(status => ({
    name: `floating start only opens controls with ${status} operation`,
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      page.instruct('grantInlineTranslationAuthorization');
      if (status !== 'authorized') {
        page.instruct('startInlineTranslation');
        await flushMicrotasks();
        await f.settle();
      }
      if (status === 'stopped') page.instruct('stopInlineTranslation');
      if (status === 'restored') page.instruct('restoreInlineOriginal');
      f.document.body.appendChild(f.paragraph(300));
      const before = f.pending.length;
      const messages = f.messages.length;
      const snapshot = page.snapshot();
      page.button('translate').click(false);
      await flushMicrotasks();
      assert.equal(f.messages.length, messages);
      page.button('translate').click();
      await flushMicrotasks();
      assert.deepEqual(f.messages.slice(messages).map(message => ({ ...message })),
        [{ type: 'OPEN_INLINE_TRANSLATION_CONTROLS' }]);
      assert.equal(f.pending.length, before);
      assert.deepEqual(page.snapshot(), snapshot);
    },
  })),
  {
    name: 'menu refresh changes displayed language without changing active requests',
    async fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      page.instruct('mountFloatingTranslateButton');
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
      page.toggle().click();
      await flushMicrotasks();
      f.document.body.appendChild(f.paragraph(300));
      page.instruct('startInlineTranslation');
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 2);
      assert.equal(f.pending[1].message.settingsSnapshot.targetLanguage, 'Korean');
      page.button('restore').click();
      assert.equal(page.button('translate').textContent, 'Open controls for Japanese');
    },
  },
  {
    name: 'retired messages cannot replace the external translation snapshot',
    fn() {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      const before = page.snapshot();
      assert.equal(page.message({ type: 'INLINE_TRANSLATION_PROGRESS', progress: 'obsolete' }), undefined);
      assert.deepEqual(page.snapshot(), before);
    },
  },
);

exports.tests.push({
  name: 'both surfaces can retry Original text after a temporarily detached paragraph returns',
  async fn() {
    for (const finishing of ['panel', 'page-edit', 'restart', 'detached-restart']) {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      await page.instruct('mountFloatingTranslateButton');
      await page.instruct('grantInlineTranslationAuthorization');
      await page.instruct('startInlineTranslation');
      await flushMicrotasks();
      const original = f.block.textContent;
      await f.settle();
      const translation = f.block.textContent;
      assert.notEqual(original, translation);
      const parent = f.block.parentNode;
      parent.removeChild(f.block);
      page.button('restore').click();
      await flushMicrotasks();
      assert.equal(f.block.textContent, translation);
      const snapshot = page.snapshot();
      const panel = sidepanel.getInlineTranslationPanelViewModel({ snapshot });
      assert.match(panel.statusText, /1 block awaiting original text restoration/i);
      assert.equal(panel.restoreDisabled, false);
      assert.equal(page.button('restore').disabled, false);
      const replacement = f.document.createTextNode(translation);
      if (finishing === 'page-edit') f.block.replaceChildren(replacement);
      if (finishing === 'detached-restart') {
        f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
        await page.instruct('startInlineTranslation');
        await flushMicrotasks();
        parent.appendChild(f.block);
        await page.instruct('startInlineTranslation');
        f.advance();
        await flushMicrotasks();
        assert.equal(f.pending.length, 1, 'the first translation must not be sent as new source');
      } else {
        parent.appendChild(f.block);
      }
      if (finishing === 'restart') {
        f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
        await page.instruct('startInlineTranslation');
        await flushMicrotasks();
        assert.equal(Object.hasOwn(page.snapshot(), 'pendingRestoreCount'), false);
      } else {
        await page.instruct('restoreInlineOriginal');
        assert.equal(sidepanel.getInlineTranslationPanelViewModel({ snapshot: page.snapshot() }).restoreDisabled, true);
      }
      assert.equal(f.block.textContent, finishing === 'page-edit' ? translation : original);
      if (finishing === 'page-edit') assert.equal(f.block.childNodes[0], replacement);
    }
  },
}, {
  name: 'Original text returns at once while the paragraph or a part of it is hidden',
  async fn() {
    for (const part of ['block', 'strong', 'link']) {
      const f = createOperationFixture();
      const page = createContentPage(f);
      page.inject();
      await page.instruct('mountFloatingTranslateButton');
      await page.instruct('grantInlineTranslationAuthorization');
      await page.instruct('startInlineTranslation');
      await flushMicrotasks();
      const original = f.block.textContent;
      await f.settle();
      assert.notEqual(f.block.textContent, original);
      f[part].hidden = true;
      page.button('restore').click();
      await flushMicrotasks();
      assert.equal(f.block.textContent, original, part);
      assert.equal(Object.hasOwn(page.snapshot(), 'pendingRestoreCount'), false, part);
      assert.equal(sidepanel.getInlineTranslationPanelViewModel({ snapshot: page.snapshot() }).restoreDisabled, true, part);
    }
  },
});
