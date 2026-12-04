const assert = require('node:assert/strict');
const helpers = require('../extension/options.js');
const { readButtonVisibility } = require('../extension/button-visibility.js');

const ALL_SITES = ['http://*/*', 'https://*/*'];

function createPermissionsChrome({ granted = true } = {}) {
  const calls = [];
  return {
    calls,
    permissions: {
      async request(filter) {
        calls.push(['request', filter.origins]);
        return granted;
      },
      async remove(filter) {
        calls.push(['remove', filter.origins]);
        return true;
      },
    },
  };
}

function createChoiceInputs(checkedValue = null) {
  return ['never', 'onInvocation', 'allPages'].map((value) => ({
    value,
    checked: value === checkedValue,
    addEventListener() {},
  }));
}

async function withOptionsScreen(check, { granted = true, confirmed = true, readSettings, sendSettings, response = { ok: true } } = {}) {
  const modulePath = require.resolve('../extension/options.js');
  const originalModule = require.cache[modulePath];
  const originals = { document: global.document, chrome: global.chrome, window: global.window,
    diagnostics: global.ChromeAiTranslatorDiagnostics, setTimeout: global.setTimeout };
  const elements = new Map();
  const inputs = createChoiceInputs();
  const services = ['openai', 'openrouter'].map(value => ({ value, checked: false,
    listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener; } }));
  const messages = [];
  const events = [];
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', hidden: true,
      listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener; } });
    return elements.get(id);
  };
  global.document = { getElementById: element, querySelectorAll: selector =>
    selector.includes('service') ? services : inputs };
  global.window = { confirm: () => confirmed };
  global.setTimeout = () => {};
  global.ChromeAiTranslatorDiagnostics = { loadDiagnostics: async () => ({ runs: [] }) };
  global.chrome = {
    permissions: {
      request() { events.push('permission'); return Promise.resolve(granted); },
      remove() { events.push('permission'); return Promise.resolve(true); },
    },
    storage: { local: { async get() {
      events.push('storage');
      return { settings: { viewMode: 'translation', apiKey: 'sk-stale', model: 'stale-model' } };
    }, async set() { events.push('storage'); }, async remove() { events.push('storage'); } } },
    runtime: { async sendMessage(message) {
      messages.push(message);
      events.push(message.type);
      if (sendSettings) return sendSettings(message);
      if (message.type === 'GET_SETTINGS' && readSettings) return readSettings();
      if (message.type === 'GET_SETTINGS') return { ok: true, settings: {
        apiKey: '***', openrouterApiKey: '***', model: 'current-model', reasoningEffort: 'low',
        viewMode: 'bilingual', buttonVisibility: 'onInvocation',
      } };
      return typeof response === 'function' ? response() : response;
    } },
  };
  const flush = async () => { for (let i = 0; i < 32; i += 1) await Promise.resolve(); };
  try {
    delete require.cache[modulePath];
    require('../extension/options.js');
    await flush();
    await check({ element, inputs, services, messages, events, flush });
  } finally {
    global.document = originals.document;
    global.window = originals.window;
    global.chrome = originals.chrome;
    global.ChromeAiTranslatorDiagnostics = originals.diagnostics;
    global.setTimeout = originals.setTimeout;
    require.cache[modulePath] = originalModule;
  }
}

exports.withOptionsScreen = withOptionsScreen;
exports.name = 'options helpers';
exports.tests = [
  {
    name: 'Options refuses writes until a failed settings read is retried successfully',
    async fn() {
      let reads = 0;
      await withOptionsScreen(async ({ element, messages, events, flush }) => {
        assert.equal(element('btnSave').disabled, true);
        assert.equal(element('btnClear').disabled, true);
        assert.equal(element('apiKey').disabled, true);
        element('btnSave').listeners.click();
        element('btnClear').listeners.click();
        await flush();
        assert.deepEqual(messages.map(message => message.type), ['GET_SETTINGS']);
        assert.equal(events.includes('permission'), false);
        element('btnRetrySettings').listeners.click();
        await flush();
        assert.equal(element('targetLanguage').value, 'French');
        assert.equal(element('btnSave').disabled, false);
        assert.equal(element('btnClear').disabled, false);
        assert.equal(element('apiKey').disabled, false);
      }, { readSettings: () => ++reads === 1 ? { ok: false } : { ok: true, settings: { targetLanguage: 'French' } } });
    },
  },
  {
    name: 'Options switches services with independent keys and preserves OpenAI model and reasoning',
    async fn() {
      await withOptionsScreen(async ({ element, services, messages, flush }) => {
        assert.equal(services.find(input => input.checked)?.value, 'openai');
        assert.equal(element('reasoningEffort').value, 'low');
        element('model').value = 'custom-openai';
        element('reasoningEffort').value = 'high';
        element('model').listeners.input?.();
        element('reasoningEffort').listeners.change?.();
        element('apiKey').value = 'do-not-carry-between-services';
        helpers.checkChoice(services, 'openrouter');
        services[1].listeners.change();
        assert.equal(element('apiKey').value, '');
        assert.equal(element('openaiSettings').hidden, true);
        assert.equal(element('openrouterSettings').hidden, false);
        element('apiKey').value = 'sk-or-synthetic';
        element('btnSave').listeners.click();
        await flush();
        assert.deepEqual(messages.at(-1), { type: 'SAVE_SETTINGS', settings: {
          service: 'openrouter', openrouterApiKey: 'sk-or-synthetic', targetLanguage: 'Korean',
          tone: 'technical', model: 'custom-openai', reasoningEffort: 'high',
            buttonVisibility: 'onInvocation',
        } });
        assert.equal(element('apiKey').value, '');
        element('tone').value = 'formal';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.at(-1).settings.tone, 'formal');
        assert.equal('openrouterApiKey' in messages.at(-1).settings, false);
        element('btnClear').listeners.click();
        await flush();
        assert.deepEqual(messages.at(-1), { type: 'CLEAR_API_KEY', service: 'openrouter' });
        helpers.checkChoice(services, 'openai');
        services[0].listeners.change();
        assert.equal(element('apiKey').value, '');
        assert.equal(element('model').value, 'custom-openai');
        assert.equal(element('reasoningEffort').value, 'high');
        assert.equal(messages.filter(message => !['GET_SETTINGS', 'SAVE_SETTINGS', 'CLEAR_API_KEY'].includes(message.type)).length, 0);
      });
    },
  },
  {
    name: 'Options cancellation leaves the key and storage untouched',
    async fn() {
      await withOptionsScreen(async ({ element, messages, events, flush }) => {
        element('apiKey').value = 'sk-input-synthetic';
        element('btnClear').listeners.click();
        await flush();
        assert.deepEqual(messages, [{ type: 'GET_SETTINGS' }]);
        assert.equal(events.includes('storage'), false);
        assert.equal(element('apiKey').value, 'sk-input-synthetic');
        assert.equal(element('status').textContent, 'Key not changed.');
      }, { confirmed: false });
    },
  },
  ...['rejected', 'unanswered', 'disconnected'].map((failure) => ({
    name: `Options catches ${failure} key removal and permits another attempt`,
    async fn() {
      let attempts = 0;
      await withOptionsScreen(async ({ element, messages, flush }) => {
        element('apiKey').value = 'sk-input-synthetic';
        element('btnClear').listeners.click();
        await flush();
        assert.equal(element('apiKey').value, 'sk-input-synthetic');
        assert.equal(element('status').textContent, '');
        assert.equal(element('errorBox').textContent, 'Failed to clear stored API key');
        assert.equal(element('errorBox').hidden, false);
        element('btnClear').listeners.click();
        await flush();
        assert.equal(messages.filter((message) => message.type === 'CLEAR_API_KEY').length, 2);
        assert.equal(element('status').textContent, 'Key cleared.');
        assert.equal(element('errorBox').hidden, true);
      }, { response() {
        if (++attempts > 1) return { ok: true };
        if (failure === 'disconnected') throw new Error('sk-current-synthetic disconnected');
        if (failure === 'unanswered') return undefined;
        return { ok: false, error: { message: 'sk-current-synthetic rejected' } };
      } });
    },
  })),
  {
    name: 'Options confirms key removal through the worker and waits for its reply',
    async fn() {
      let resolveClear;
      const response = new Promise((resolve) => { resolveClear = resolve; });
      await withOptionsScreen(async ({ element, messages, events, flush }) => {
        element('apiKey').value = 'sk-input-synthetic';
        element('btnClear').listeners.click();
        await flush();
        assert.deepEqual(messages, [{ type: 'GET_SETTINGS' }, { type: 'CLEAR_API_KEY', service: 'openai' }]);
        assert.equal(events.includes('storage'), false);
        assert.notEqual(element('status').textContent, 'Key cleared.');
        resolveClear({ ok: true });
        await flush();
        assert.equal(element('apiKey').value, '');
        assert.equal(element('status').textContent, 'Key cleared.');
      }, { response: () => response });
    },
  },
  {
    name: 'Options keeps Save and Clear ordered and preserves edits made while clearing',
    async fn() {
      let grant, acknowledgeClear;
      const granted = new Promise(resolve => { grant = resolve; });
      const clearing = new Promise(resolve => { acknowledgeClear = resolve; });
      let writes = 0;
      await withOptionsScreen(async ({ element, inputs, events, messages, flush }) => {
        helpers.checkChoice(inputs, 'allPages');
        const key = element('apiKey');
        key.value = 'submitted';
        element('btnSave').listeners.click();
        assert.equal(events.at(-1), 'permission');
        element('btnClear').listeners.click();
        assert.equal(element('btnClear').disabled, true);
        grant(true);
        await flush();
        assert.deepEqual(messages.map(m => m.type), ['GET_SETTINGS', 'SAVE_SETTINGS']);
        element('btnClear').listeners.click();
        key.value = 'later edit';
        key.listeners.input();
        element('btnSave').listeners.click();
        assert.equal(element('btnSave').disabled, true);
        acknowledgeClear({ ok: true });
        await flush();
        assert.equal(key.value, 'later edit');
        assert.deepEqual(messages.map(m => m.type), ['GET_SETTINGS', 'SAVE_SETTINGS', 'CLEAR_API_KEY']);
        assert.equal(element('btnSave').disabled, false);
        assert.equal(element('btnClear').disabled, false);
      }, { granted, response: () => ++writes === 1 ? { ok: true } : clearing });
    },
  },
  {
    name: 'Options requests all-sites permission before awaiting and restores the public choice after denial',
    async fn() {
      await withOptionsScreen(async ({ element, inputs, messages, events, flush }) => {
        helpers.checkChoice(inputs, 'allPages');
        events.length = 0;
        element('btnSave').listeners.click();
        assert.deepEqual(events, ['permission']);
        await flush();
        assert.equal(messages.some((message) => message.type === 'SAVE_SETTINGS'), false);
        assert.equal(inputs.find((input) => input.checked).value, 'onInvocation');
        assert.equal(element('status').textContent, '');
        assert.match(element('errorBox').textContent, /Nothing was saved/);
      }, { granted: false });
    },
  },
  {
    name: 'Options submits the service and key from the save gesture while permission is pending',
    async fn() {
      let grant;
      const granted = new Promise(resolve => { grant = resolve; });
      await withOptionsScreen(async ({ element, inputs, services, events, messages, flush }) => {
        helpers.checkChoice(inputs, 'allPages');
        element('apiKey').value = 'first-synthetic';
        element('btnSave').listeners.click();
        assert.equal(events.at(-1), 'permission');
        helpers.checkChoice(services, 'openrouter');
        services[1].listeners.change();
        element('apiKey').value = 'second-synthetic';
        grant(true);
        await flush();
        const { settings } = messages.at(-1);
        assert.equal(settings.service, 'openai');
        assert.equal(settings.apiKey, 'first-synthetic');
        assert.equal('openrouterApiKey' in settings, false);
        assert.equal(element('apiKey').value, 'second-synthetic');
      }, { granted });
    },
  },
  ...[undefined, { ok: false, error: { message: 'sk-synthetic' } }].map((response) => ({
    name: `Options reports ${response ? 'a rejected' : 'an unanswered'} settings save without success`,
    async fn() {
      await withOptionsScreen(async ({ element, flush }) => {
        element('btnSave').listeners.click();
        await flush();
        assert.equal(element('status').textContent, '');
        assert.equal(element('errorBox').textContent, 'Failed to save settings');
        assert.equal(element('btnSave').disabled, false);
      }, { response: () => response });
    },
  })),
  {
    name: 'Options preserves a new edit with identical text while awaiting save confirmation',
    async fn() {
      let confirmSave;
      const response = new Promise(resolve => { confirmSave = resolve; });
      await withOptionsScreen(async ({ element, flush }) => {
        const key = element('apiKey');
        key.value = 'synthetic';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(key.value, 'synthetic');
        key.value = '';
        key.listeners.input?.();
        key.value = 'synthetic';
        key.listeners.input?.();
        confirmSave({ ok: true });
        await flush();
        assert.equal(key.value, 'synthetic');
      }, { response });
    },
  },
  {
    name: 'Options saves a new key once and reports a lost worker response without exposing the key',
    async fn() {
      let rejectSave;
      const pending = new Promise((_resolve, reject) => { rejectSave = reject; });
      await withOptionsScreen(async ({ element, messages, flush }) => {
        element('apiKey').value = 'sk-new-synthetic';
        const click = element('btnSave').listeners.click;
        click();
        click();
        await flush();
        const saves = messages.filter((message) => message.type === 'SAVE_SETTINGS');
        assert.equal(saves.length, 1);
        assert.equal(saves[0].settings.apiKey, 'sk-new-synthetic');
        assert.equal(element('status').textContent, 'Saving...');
        rejectSave(new Error('Worker disconnected sk-new-synthetic'));
        await flush();
        assert.equal(element('status').textContent, '');
        assert.equal(element('btnSave').disabled, false);
        assert.equal(element('errorBox').textContent, 'Failed to save settings');
        click();
        await flush();
        assert.equal(messages.filter((message) => message.type === 'SAVE_SETTINGS').length, 2);
        assert.equal(messages.at(-1).settings.apiKey, 'sk-new-synthetic');
      }, { response: () => pending });
    },
  },
  {
    name: 'loads public settings and saves only Options fields while a blank key keeps the existing key',
    async fn() {
      await withOptionsScreen(async ({ element, messages, events, flush }) => {
        assert.equal(element('model').value, 'current-model');
        assert.equal(element('model').placeholder, require('../extension/default-model.js').DEFAULT_MODEL);
        assert.equal(element('apiKey').value, '');
        element('targetLanguage').value = 'Japanese';
        element('tone').value = 'formal';
        element('btnSave').listeners.click();
        await flush();
        assert.deepEqual(messages, [
          { type: 'GET_SETTINGS' },
          { type: 'SAVE_SETTINGS', settings: {
            service: 'openai', targetLanguage: 'Japanese', tone: 'formal',
            buttonVisibility: 'onInvocation',
          } },
        ]);
        assert.equal(events.includes('storage'), false);
        assert.equal(element('status').textContent, 'Saved.');
      });
    },
  },
  {
    name: 'Options validates normalized model and target before requesting permission',
    async fn() {
      await withOptionsScreen(async ({ element, inputs, messages, events, flush }) => {
        helpers.checkChoice(inputs, 'allPages');
        const boundary = 'a'.repeat(200);
        for (const field of ['model', 'targetLanguage']) {
          element(field).value = boundary + 'b';
          if (field === 'model') element(field).listeners.input();
          element('btnSave').listeners.click();
          await flush();
          assert.deepEqual(events, ['GET_SETTINGS']);
          assert.match(element('errorBox').textContent, /200/);
          element(field).value = '  ' + boundary + '  ';
        }
        element('btnSave').listeners.click();
        await flush();
        assert.deepEqual(events, ['GET_SETTINGS', 'permission', 'SAVE_SETTINGS']);
        assert.equal(messages.at(-1).settings.model, boundary);
        assert.equal(messages.at(-1).settings.targetLanguage, boundary);
      });
    },
  },
  {
    name: 'Options keeps a stored blank target until the reader selects a language',
    async fn() {
      await withOptionsScreen(async ({ element, messages, flush }) => {
        assert.equal(element('targetLanguage').value, '');
        element('tone').value = 'formal';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.at(-1).settings.tone, 'formal');
        assert.equal(Object.hasOwn(messages.at(-1).settings, 'targetLanguage'), false);
        element('targetLanguage').value = 'Korean';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.at(-1).settings.targetLanguage, 'Korean');
      }, { readSettings: async () => ({ ok: true, settings: { targetLanguage: '' } }) });
    },
  },
  {
    name: 'Options can save an unrelated edit with a legacy invalid target',
    async fn() {
      const legacy = 'a'.repeat(201);
      await withOptionsScreen(async ({ element, messages, flush }) => {
        assert.equal(element('targetLanguage').value, legacy);
        element('tone').value = 'formal';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.at(-1).settings.tone, 'formal');
        assert.equal(Object.hasOwn(messages.at(-1).settings, 'targetLanguage'), false);
        element('targetLanguage').value = ' French ';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.at(-1).settings.targetLanguage, 'French');
        const submitted = messages.length;
        element('targetLanguage').value = legacy;
        element('btnSave').listeners.click();
        await flush();
        assert.equal(messages.length, submitted);
        assert.match(element('errorBox').textContent, /200/);
      }, { readSettings: async () => ({ ok: true, settings: { targetLanguage: legacy } }) });
    },
  },
  {
    name: 'asks for access to all sites only for the all-pages choice',
    async fn() {
      const fakeChrome = createPermissionsChrome();

      assert.equal(
        await helpers.applyButtonVisibilityAccess(fakeChrome, 'allPages'),
        true
      );
      assert.deepEqual(fakeChrome.calls, [['request', ALL_SITES]]);
    },
  },
  {
    name: 'leaves access reconciliation to the worker for the other two choices',
    async fn() {
      const fakeChrome = createPermissionsChrome();

      for (const visibility of ['never', 'onInvocation']) {
        assert.equal(
          await helpers.applyButtonVisibilityAccess(fakeChrome, visibility),
          true
        );
      }
      assert.deepEqual(fakeChrome.calls, []);
    },
  },
  {
    name: 'reports a refused request for access to all sites',
    async fn() {
      const fakeChrome = createPermissionsChrome({ granted: false });

      assert.equal(
        await helpers.applyButtonVisibilityAccess(fakeChrome, 'allPages'),
        false
      );
    },
  },
  {
    name: 'reads the chosen Button Visibility from the three controls',
    fn() {
      assert.equal(
        helpers.readCheckedChoice(createChoiceInputs('onInvocation'), 'never'),
        'onInvocation'
      );
      assert.equal(
        helpers.readCheckedChoice(createChoiceInputs(), 'never'),
        'never'
      );
      assert.equal(helpers.readCheckedChoice(undefined, 'never'), 'never');
    },
  },
  {
    name: 'shows a migrated install its all-pages choice',
    fn() {
      // A migrated choice must stay visible so the next save preserves the reader's access.
      const inputs = createChoiceInputs();
      helpers.checkChoice(inputs, readButtonVisibility({ inlineAutoShow: true }));

      assert.deepEqual(
        inputs.filter((input) => input.checked).map((input) => input.value),
        ['allPages']
      );
    },
  },
  {
    name: 'leaves exactly one Button Visibility choice checked',
    fn() {
      const inputs = createChoiceInputs('allPages');
      helpers.checkChoice(inputs, 'never');

      assert.deepEqual(
        inputs.filter((input) => input.checked).map((input) => input.value),
        ['never']
      );
    },
  },
  {
    name: 'requires confirmation before clearing stored API key',
    fn() {
      assert.equal(helpers.shouldClearStoredApiKey(() => false), false);
      assert.equal(helpers.shouldClearStoredApiKey(() => true), true);
    },
  },
  {
    name: 'formats schema-2 partial diagnostics with stable codes',
    fn() {
      const formatted = helpers.formatDiagnosticRun({
        startedAt: '2026-07-11T00:00:00.000Z',
        outcome: 'partial',
        model: 'gpt-5.4-mini',
        summary: {
          attemptedBlocks: 1,
          translatedBlocks: 0,
          translatedWithWarningBlocks: 1,
          failedBlocks: 0,
          repairAttemptedBlocks: 1,
          modelRequestAttempts: null,
        },
        blocks: [{ terminalCode: 'quality.english_residue' }],
      });
      assert.match(formatted, /Partial 1/);
      assert.match(formatted, /quality\.english_residue/);
    },
  },
  {
    name: 'formats native v3 diagnostics without display failure',
    fn() {
      const native = helpers.formatDiagnosticRun({
        startedAt: '2026-08-28T00:00:00.000Z',
        outcome: 'failed',
        model: 'gpt-5.4-mini',
        summary: {
          attemptedBlocks: 4,
          translatedBlocks: 1,
          translatedWithWarningBlocks: 1,
          changedBlocks: 1,
          failedBlocks: 1,
          repairAttemptedBlocks: 2,
          modelRequestAttempts: 3,
        },
        blocks: [{ terminalCode: 'runtime.request_failed' }],
      });
      assert.match(native, /Translated 1/);
      assert.match(native, /Partial 1/);
      assert.match(native, /Changed 1/);
      assert.match(native, /Failed 1/);
      assert.match(native, /Repairs 2/);
      assert.match(native, /runtime\.request_failed/);
    },
  },
];

exports.tests.push(...[true, false].map(saved => ({
  name: 'Options reports the all-pages application outcome when visibility was ' + (saved ? 'saved' : 'kept'),
  async fn() {
    await withOptionsScreen(async ({ element, inputs, flush }) => {
      helpers.checkChoice(inputs, 'allPages');
      element('btnSave').listeners.click();
      await flush();
      assert.equal(inputs.find(input => input.checked).value, saved ? 'allPages' : 'onInvocation');
      assert.equal(element('status').textContent, saved ? 'Settings saved. Floating button not applied.' : 'Other settings saved.');
      assert.match(element('errorBox').textContent, saved ? /Save to retry/ : /previous floating button setting was kept/);
      assert.equal(element('btnSave').disabled, false);
    }, { response: { ok: true, buttonVisibility: { saved, value: saved ? 'allPages' : 'onInvocation', applied: false } } });
  },
})));

exports.tests.push({
  name: 'Options reports registration and individual permission failures from the worker and retries the saved choice',
  async fn() {
    const { createBackgroundWorker } = require('../extension/background.js');
    let settings = { buttonVisibility: 'allPages' };
    let registration = true;
    let grants = new Set(ALL_SITES);
    let failure;
    const checked = [];
    const worker = createBackgroundWorker({ chrome: {
      storage: { local: { async get() { return { settings }; }, async set(value) { settings = value.settings; } } },
      scripting: {
        async unregisterContentScripts() {
          if (failure === 'registration') throw new Error('Synthetic unregister refusal');
          if (!registration) throw new Error('Already absent');
          registration = false;
        },
        async getRegisteredContentScripts() {
          return registration ? [{ id: 'inline-translator-auto-show' }] : [];
        },
      },
      permissions: {
        async remove() {
          grants = new Set(failure === 'partial' ? [ALL_SITES[0]] : []);
          return false;
        },
        async contains({ origins }) {
          checked.push(origins);
          if (failure === 'unknown') throw new Error('Synthetic verification failure');
          return origins.every(origin => grants.has(origin));
        },
      },
    } });
    await withOptionsScreen(async ({ element, inputs, flush }) => {
      for (const scenario of ['registration', 'partial', 'unknown', null]) {
        failure = scenario;
        checked.length = 0;
        if (scenario) {
          registration = true;
          grants = new Set(ALL_SITES);
        }
        for (const input of inputs) input.checked = input.value === 'never';
        element('btnSave').listeners.click();
        await flush();
        assert.equal(settings.buttonVisibility, 'never');
        assert.deepEqual(checked, ALL_SITES.map(origin => [origin]));
        if (scenario) {
          assert.match(element('status').textContent, /Settings saved/);
          assert.match(element('errorBox').textContent, /Select Save to retry/);
        } else {
          assert.equal(element('status').textContent, 'Saved.');
          assert.equal(element('errorBox').hidden, true);
        }
      }
    }, { sendSettings: message => new Promise(resolve => worker.handlers.onMessage(message, {}, resolve)) });
  },
});
