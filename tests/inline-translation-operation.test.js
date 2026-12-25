const requestPreparation = require('../extension/inline-request.js');
const assert = require('node:assert/strict');
const { createReasoningFixture } = require('./inline-block.test');

async function flushMicrotasks(count = 256) {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
}

function translatedTemplate(record) {
  const wrapper = record.contract.entries.find(entry => entry.kind === 'wrapper');
  const atom = record.contract.entries.find(entry => entry.kind === 'atom');
  return `${atom.token}와 같은 ${wrapper.openToken}추론 모델${wrapper.closeToken}은 내부 추론 토큰을 사용합니다.`;
}

function createOperationFixture(options = {}) {
  const { createInlineTranslationOperation } = require('../extension/inline-translation-operation');
  const fixture = createReasoningFixture();
  const { document, block } = fixture;
  const timers = new Map();
  const listeners = new Map();
  const observers = new Set();
  const messages = [];
  const pending = [];
  const settingsRequests = [];
  const diagnosticRequests = [];
  const displaySettings = [];
  let nextTimer = 0;
  let clock = 1000;
  let settings = { apiKey: 'synthetic-test-key', ...(options.settings || {}) };
  let holdSettings = false;
  let holdDiagnostics = false;
  let warming = false;
  let root = document.body;
  document.documentElement = { clientWidth: 0, clientHeight: 0 };
  document.createRange = () => { throw new Error('range unavailable'); };
  const platform = {
    document, HTMLElement: block.constructor,
    window: {
      innerWidth: 500, innerHeight: 300,
      getComputedStyle: document.defaultView.getComputedStyle,
      addEventListener(type, callback) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(callback);
      },
      removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Map(); }
      observe(node, options) { this.targets.set(node, options); observers.add(this); }
      disconnect() { observers.delete(this); }
    },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  const adapters = {
    viewportPlatform: platform,
    now: () => clock,
    pickArticleRoot: () => root,
    onSettings: snapshot => displaySettings.push(snapshot),
    sendMessage(message) {
      messages.push(message);
      if (message.type === 'GET_SETTINGS') return holdSettings
        ? new Promise((resolve, reject) => settingsRequests.push({ resolve, reject }))
        : Promise.resolve({ ok: true, settings });
      if (message.type === 'TRANSLATE_VISIBLE_BLOCK_BATCH') {
        if (warming) return Promise.resolve({ ok: true, results: message.records.map(({ id }) => ({
          id, disposition: 'reject', terminalCode: 'protocol.invalid_json', attemptCount: 1,
        })) });
        return new Promise((resolve, reject) => pending.push({ message, resolve, reject }));
      }
      if (message.type === 'END_INLINE_TRANSLATION_OPERATION') return options.endOperation?.(message) ?? Promise.resolve({ ok: true });
      return holdDiagnostics
        ? new Promise((resolve, reject) => diagnosticRequests.push({ message, resolve, reject }))
        : Promise.resolve({ ok: true });
    },
  };
  const operation = createInlineTranslationOperation(adapters);
  function advance() {
    const tasks = [...timers.values()];
    timers.clear();
    for (const task of tasks) task.callback();
  }
  function paragraph(cost) {
    const node = document.createElement('p');
    const length = cost - requestPreparation.measureRecord({ template: '', atoms: [] }).actualCost;
    node.textContent = 'An article sentence with ordinary prose. '.repeat(
      Math.ceil(length / 40)
    ).slice(0, length - 1) + '.';
    return node;
  }
  return {
    ...fixture, operation, adapters,
    createAnotherOperation: () => createInlineTranslationOperation(adapters), platform, timers, listeners, observers, messages,
    pending, settingsRequests, diagnosticRequests, displaySettings, paragraph, advance,
    setSettings(value) { settings = value; },
    holdSettings() { holdSettings = true; },
    holdDiagnostics() { holdDiagnostics = true; },
    setTime(value) { clock = value; },
    setRoot(value) { root = value; },
    setWarming(value) { warming = value; },
    async control(control, target = operation) { target[control](); await flushMicrotasks(); },
    async rescan() { operation.start(); advance(); await flushMicrotasks(); },
    viewportEvent(type = 'scroll') { for (const callback of listeners.get(type) || []) callback(); },
    mutation(record) {
      for (const observer of observers) {
        const matches = [...observer.targets].some(([target, options]) => {
          if (!options[record.type]) return false;
          for (let node = record.target; node; node = options.subtree ? node.parentNode : null) {
            if (node === target) return true;
          }
          return false;
        });
        if (matches) observer.callback([record]);
      }
    },
    async settle(index = 0, result = {}) {
      const request = pending[index];
      request.resolve({ ok: true, results: request.message.records.map(record => ({
        id: record.id, disposition: 'apply', attemptCount: 1,
        template: translatedTemplate(record), ...result,
      })) });
      await flushMicrotasks();
    },
  };
}

exports.name = 'inline translation operation';
exports.tests = [...['same', 'changed', 'page edit'].map(mode => ({
  name: `restart after hiding keeps the correct source with ${mode} settings or content`,
  async fn() {
    const f = createOperationFixture();
    const original = f.block.textContent;
    try {
      await f.control('authorize');
      await f.control('start');
      const originalTemplate = f.pending[0].message.records[0].template;
      await f.settle();
      const translated = f.block.textContent;
      assert.notEqual(translated, original);
      await f.control('stop');
      f.block.hidden = true;
      if (mode === 'changed') f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
      const pageEdit = 'The page published a new paragraph.';
      if (mode === 'page edit') f.block.textContent = pageEdit;
      await f.control('start');
      assert.equal(f.pending.length, 1);
      f.block.hidden = false;
      await f.rescan();
      if (mode === 'same') {
        assert.equal(f.pending.length, 1);
        assert.equal(f.block.textContent, translated);
      } else {
        assert.equal(f.pending.length, 2);
        assert.equal(f.pending[1].message.records[0].template, mode === 'changed' ? originalTemplate : pageEdit);
        if (mode === 'changed') await f.settle(1, { template: originalTemplate.replace('Reasoning models', '推論モデル') });
      }
      await f.control('restore');
      assert.equal(f.block.textContent, mode === 'page edit' ? pageEdit : original);
    } finally { f.operation.stop(); }
  },
})), {
  name: 'reattached translated paragraphs keep the original through another Start',
  async fn() {
    for (const mode of ['same', 'changed', 'page edit', 'replacement']) {
      const f = createOperationFixture();
      try {
        const original = f.block.textContent;
        await f.control('authorize');
        await f.control('start');
        const originalTemplate = f.pending[0].message.records[0].template;
        await f.settle();
        const translated = f.block.textContent;
        assert.notEqual(translated, original);
        await f.control('stop');
        const parent = f.block.parentNode;
        parent.removeChild(f.block);
        if (mode === 'changed') f.setSettings({ apiKey: 'synthetic-test-key', targetLanguage: 'Japanese' });
        await f.control('start');
        assert.equal(f.pending.length, 1);
        const paragraph = mode === 'replacement' ? f.document.createElement('p') : f.block;
        const pageEdit = 'The page published a new paragraph.';
        if (mode === 'page edit' || mode === 'replacement') paragraph.textContent = pageEdit;
        parent.appendChild(paragraph);
        await f.rescan();
        if (mode === 'same') {
          assert.equal(f.pending.length, 1);
          assert.equal(paragraph.textContent, translated);
        } else {
          assert.equal(f.pending.length, 2);
          assert.equal(f.pending[1].message.records[0].template, mode === 'changed' ? originalTemplate : pageEdit);
          if (mode === 'changed') await f.settle(1, { template: originalTemplate.replace('Reasoning models', '推論モデル') });
        }
        await f.control('restore');
        assert.equal(paragraph.textContent, mode === 'replacement' || mode === 'page edit' ? pageEdit : original);
      } finally {
        f.operation.stop();
      }
    }
  },
}, {
  name: 'Original text can be retried after a temporarily detached node returns',
  async fn() {
    const f = createOperationFixture();
    const original = f.block.textContent;
    try {
      await f.control('authorize');
      await f.control('start');
      await f.settle();
      const parent = f.block.parentNode;
      parent.removeChild(f.block);
      await f.control('restore');
      const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
      const pending = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
      assert.equal(pending.restoreDisabled, false);
      assert.match(pending.statusText, /awaiting original text restoration/);
      assert.notEqual(f.block.textContent, original);
      parent.appendChild(f.block);
      await f.control('restore');
      assert.equal(f.block.textContent, original);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'departure leaves an original page without a stopped Operation',
  async fn() {
    const f = createOperationFixture();
    f.operation.authorize();
    await f.operation.depart();
    assert.deepEqual(f.operation.getStatus(), { status: 'original', progress: '', error: '' });
    assert.equal(f.pending.length, 0);
  },
}, {
  name: 'returning from departure restores owned prose and starts without the old cached answers',
  async fn() {
    const f = createOperationFixture();
    const original = f.block.textContent;
    const sibling = createReasoningFixture().block;
    try {
      await f.control('authorize');
      await f.control('start');
      const template = f.pending[0].message.records[0].template;
      await f.settle();
      await f.operation.depart();
      assert.equal(f.block.textContent, original);
      f.document.body.appendChild(sibling);
      await f.control('authorize');
      await f.control('start');
      assert.deepEqual(f.pending[1].message.records.map(record => record.template), [template, template]);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'restart does not count a translated block whose page button became unsupported',
  async fn() {
    const f = createOperationFixture();
    const button = f.document.createElement('button');
    button.setAttribute('type', 'button');
    button.textContent = 'Details';
    f.block.appendChild(button);
    try {
      await f.control('authorize');
      await f.control('start');
      const record = f.pending[0].message.records[0];
      await f.settle(0, { template: translatedTemplate(record) + record.atoms.at(-1).token });
      const translated = f.block.textContent;
      assert.match(translated, /추론 모델/);
      await f.control('stop');
      button.setAttribute('type', 'submit');
      await f.control('start');
      assert.doesNotMatch(f.operation.getStatus().progress, /Translated 1/);
      assert.equal(f.pending.length, 1);
      assert.equal(button.getAttribute('type'), 'submit');
      assert.equal(f.block.textContent, translated);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'a queued paragraph can be submitted once after detachment and rediscovery',
  async fn() {
    const f = createOperationFixture();
    await f.control('authorize');
    await f.control('start');
    const root = f.document.body;
    root.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    root.appendChild(waiting);
    await f.rescan();
    assert.equal(f.pending.length, 2);

    root.removeChild(waiting);
    f.mutation({ type: 'childList', target: root, removedNodes: [waiting] });
    await f.settle();
    assert.equal(f.pending.length, 2);
    waiting.textContent = 'The reader can now see this revised paragraph.';
    root.appendChild(waiting);
    f.mutation({ type: 'childList', target: root, addedNodes: [waiting] });
    await f.rescan();
    await f.rescan();
    assert.deepEqual(f.pending.slice(2).flatMap(({ message }) => message.records.map(record => record.template)),
      ['The reader can now see this revised paragraph.']);
    await f.operation.stop();
  },
}, {
  name: 'a rescan refreshes a visible queued paragraph before a batch slot opens',
  async fn() {
    const f = createOperationFixture();
    await f.control('authorize');
    await f.control('start');
    const root = f.document.body;
    root.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    root.appendChild(waiting);
    await f.rescan();
    assert.equal(f.pending.length, 2);

    const text = waiting.childNodes[0];
    text.nodeValue = 'The article now uses this sentence.';
    f.mutation({ type: 'characterData', target: text });
    await f.rescan();
    assert.equal(f.pending.length, 2);
    await f.settle();
    assert.deepEqual(f.pending.slice(2).flatMap(({ message }) => message.records.map(record => record.template)),
      ['The article now uses this sentence.']);
    await f.operation.stop();
  },
}, {
  name: 'a briefly unsupported queued paragraph can recover before its first submission',
  async fn() {
    const f = createOperationFixture();
    await f.control('authorize');
    await f.control('start');
    const root = f.document.body;
    root.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    root.appendChild(waiting);
    await f.rescan();
    const nested = f.document.createElement('custom-card');
    nested.textContent = 'Unsupported formatting.';
    waiting.appendChild(nested);
    waiting.appendChild(f.document.createTextNode(' Closing sentence.'));
    f.mutation({ type: 'childList', target: waiting, addedNodes: [nested] });
    await f.settle();
    await f.rescan();
    assert.equal(f.pending.length, 2);

    waiting.removeChild(nested);
    f.mutation({ type: 'childList', target: waiting, removedNodes: [nested] });
    await f.rescan();
    assert.deepEqual(f.pending.slice(2).flatMap(({ message }) => message.records.map(record => record.template)),
      [waiting.textContent]);
    await f.operation.stop();
  },
}, {
  name: 'a free slot waits for newly revealed prose across an attribute rescan',
  async fn() {
    const f = createOperationFixture();
    const root = f.document.body;
    const section = f.document.createElement('section');
    section.computedStyle = { display: 'none' };
    for (let index = 0; index < 1200; index += 1) section.appendChild(f.document.createTextNode('!'));
    const earlier = f.document.createElement('p');
    earlier.textContent = 'This newly visible paragraph comes first.';
    section.appendChild(earlier);
    root.insertBefore(section, f.block);
    await f.control('authorize');
    await f.control('start');
    root.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    root.appendChild(waiting);
    await f.rescan();
    assert.equal(f.pending.length, 2);

    section.computedStyle = {};
    f.mutation({ type: 'attributes', target: section });
    await f.settle();
    assert.equal(f.pending.length, 2);
    f.advance();
    await flushMicrotasks();
    assert.equal(f.pending.length, 2);
    f.advance();
    await flushMicrotasks();
    assert.deepEqual(f.pending[2]?.message.records.map(record => record.template),
      [earlier.textContent, waiting.textContent]);
    await f.operation.stop();
  },
}, {
  name: 'an attribute sweep dispatches its ordered blocks even when another sweep is queued',
  async fn() {
    const f = createOperationFixture();
    const root = f.document.body;
    const section = f.document.createElement('section');
    section.computedStyle = { display: 'none' };
    for (let i = 0; i < 1200; i++) section.appendChild(f.document.createTextNode('!'));
    const earlier = f.paragraph(200);
    earlier.textContent = 'Earlier newly visible paragraph in the article.';
    section.appendChild(earlier);
    root.insertBefore(section, f.block);
    await f.control('authorize');
    await f.control('start');
    root.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    root.appendChild(waiting);
    await f.rescan();
    assert.equal(f.pending.length, 2);
    section.computedStyle = {};
    f.mutation({ type: 'attributes', target: section });
    await f.settle();
    f.advance();
    await flushMicrotasks();
    assert.equal(f.pending.length, 2);
    f.mutation({ type: 'attributes', target: section });
    f.advance();
    await flushMicrotasks();
    assert.deepEqual(f.pending[2]?.message.records.map(record => record.template),
      [earlier.textContent, waiting.textContent]);
    await f.operation.stop();
  },
}, {
  name: 'a partial translation stays visible as a warning without an error alert',
  async fn() {
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const f = createOperationFixture();
    await f.control('authorize');
    await f.control('start');
    await f.settle(0, {
      disposition: 'apply_with_warning', terminalCode: 'quality.english_residue', attemptCount: 2,
    });
    const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    assert.equal(panel.errorText, '');
    assert.match(panel.warningText, /Partial translation.*1 block/i);
    await f.operation.restore();
    assert.ok(!getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() }).warningText);
  },
}, {
  name: 'unsupported text alone explains why nothing translated without a request or error alert',
  async fn() {
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const f = createOperationFixture();
    const widget = f.document.createElement('custom-card');
    widget.textContent = 'Unsupported formatting.';
    f.block.appendChild(widget);
    await f.control('authorize');
    await f.control('start');
    const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    assert.equal(f.pending.length, 0);
    assert.equal(panel.errorText, '');
    assert.doesNotMatch(panel.statusText, /\b0\b/);
    assert.match(panel.statusText, /no blocks|none|could not translate|nothing|all .*unsupported/i);
    await f.operation.stop();
  },
}, {
  name: 'Inline Translation Section separates unsupported prose from a failed request across rescans',
  async fn() {
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const f = createOperationFixture();
    const panel = () => getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    const paragraph = f.paragraph(350);
    const widget = f.document.createElement('custom-card');
    widget.textContent = 'Unsupported formatting.';
    paragraph.appendChild(widget);
    f.document.body.appendChild(paragraph);
    await f.control('authorize');
    await f.control('start');
    assert.equal(f.pending[0].message.records.length, 1);
    await f.settle();
    f.document.body.appendChild(f.paragraph(400));
    await f.rescan();
    f.pending[1].resolve({ ok: false, error: { code: 'openai.rate_limit' } });
    await flushMicrotasks();
    await f.rescan();
    assert.equal(f.pending.length, 2);
    assert.equal(panel().statusText, 'Visible translation on\nTranslated 1');
    assert.equal(panel().summaryText, 'Unsupported 1');
    assert.doesNotMatch(panel().errorText, /Unsupported/);
    assert.match(panel().detailsText, /Unsupported \(1 block\).*original text was kept.*no translation request was sent for this content/);
    assert.match(panel().errorText, /Translation failed \(1 block\).*request could not be completed/);
    assert.match(panel().errorText, /rate limit or usage limit reached/);
    assert.equal(f.messages.flatMap(message => message.diagnostics || []).length, 1);

    paragraph.removeChild(widget);
    await f.rescan();
    const [record] = f.pending[2].message.records;
    assert.equal(record.template, paragraph.textContent);
    f.pending[2].resolve({ ok: true, results: [
      { id: record.id, disposition: 'apply', attemptCount: 1, template: '복구된 문단입니다.' },
    ] });
    await flushMicrotasks();
    assert.equal(paragraph.textContent, '복구된 문단입니다.');
    assert.equal(panel().statusText, 'Visible translation on\nTranslated 2');
    assert.equal(panel().detailsText, '');
    assert.equal(panel().summaryText, '');
    assert.doesNotMatch(panel().errorText, /Unsupported/);
    assert.match(panel().errorText, /Translation failed \(1 block\)/);
    await f.operation.stop();
  },
}, {
  name: 'an initially unsupported paragraph recovers after a relevant edit or explicit scan',
  async fn() {
    for (const explicit of [true, false]) {
      const f = createOperationFixture();
      const paragraph = f.paragraph(350);
      const unsupported = f.document.createElement('custom-card');
      unsupported.textContent = 'Unsupported formatting.';
      paragraph.appendChild(unsupported);
      paragraph.appendChild(f.document.createTextNode(' Closing sentence.'));
      f.document.body.appendChild(paragraph);
      await f.control('authorize');
      await f.control('start');
      assert.equal(f.operation.getStatus().error, '');
      assert.match(f.operation.getStatus().details, /Unsupported/);
      paragraph.removeChild(unsupported);
      if (explicit) await f.rescan();
      else {
        f.mutation({ type: 'childList', target: paragraph, removedNodes: [unsupported] });
        f.advance();
        await flushMicrotasks();
      }
      assert.ok(f.pending.flatMap(entry => entry.message.records).some(record => record.template === paragraph.textContent));
      assert.equal(f.operation.getStatus().error, '');
      await f.operation.stop();
    }
  },
}, {
  name: 'an admitted paragraph survives scroll and translation of a different block',
  async fn() {
    const f = createOperationFixture();
    await f.control('authorize');
    await f.control('start');
    f.document.body.appendChild(f.paragraph(300));
    await f.rescan();
    const waiting = f.paragraph(400);
    f.document.body.appendChild(waiting);
    await f.rescan();
    assert.equal(f.pending.length, 2);
    waiting.rect = { top: 2000, bottom: 2024, left: 10, right: 300, width: 290, height: 24 };
    f.viewportEvent('scroll');
    f.advance();
    const source = f.block.textContent;
    const settlement = f.settle();
    for (let step = 0; step < 12 && f.block.textContent === source; step += 1) await Promise.resolve();
    assert.notEqual(f.block.textContent, source);
    f.mutation({ type: 'childList', target: f.block, removedNodes: [], addedNodes: f.block.childNodes });
    await settlement;
    assert.deepEqual(f.pending.slice(2).flatMap(({ message }) => message.records.map(r => r.template)),
      [waiting.textContent]);
    await f.operation.stop();
  },
}, {
  name: 'submission rechecks ancestor eligibility and keeps eligible offscreen prose in the batch',
  async fn() {
    const f = createOperationFixture();
    const section = f.document.createElement('section');
    section.appendChild(f.block);
    f.document.body.appendChild(section);
    const other = f.paragraph(300);
    f.document.body.appendChild(other);
    try {
      f.operation.authorize();
      f.operation.start();
      await Promise.resolve();
      section.setAttribute('role', 'navigation');
      other.rect = { top: 2000, bottom: 2024, left: 10, right: 300, width: 290, height: 24 };
      await flushMicrotasks();
      assert.deepEqual(f.pending.flatMap(request => request.message.records.map(r => r.template)),
        [other.textContent]);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'a changed block under an excluded ancestor retains its text even with a cached translation',
  async fn() {
    const f = createOperationFixture();
    const section = f.document.createElement('section');
    f.block.textContent = 'Earlier notes.';
    const other = f.document.createElement('p');
    other.textContent = 'Current notes.';
    section.appendChild(other);
    f.document.body.appendChild(section);
    try {
      f.operation.authorize();
      await f.control('start');
      const [earlier, current] = f.pending[0].message.records;
      other.textContent = 'Earlier notes.';
      section.hidden = true;
      f.pending[0].resolve({ ok: true, results: [earlier, current].map(record => ({
        id: record.id, disposition: 'apply', template: '번역된 메모.',
      })) });
      await flushMicrotasks();
      assert.equal(f.block.textContent, '번역된 메모.');
      assert.equal(other.textContent, 'Earlier notes.');
      assert.equal(f.pending.length, 1);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'submission skips a block once its containing section becomes an editing region',
  async fn() {
    const f = createOperationFixture();
    const section = f.document.createElement('section');
    section.appendChild(f.block);
    f.block.setAttribute('contenteditable', 'false');
    f.document.body.appendChild(section);
    try {
      f.operation.authorize();
      f.operation.start();
      await Promise.resolve();
      section.setAttribute('contenteditable', 'true');
      await flushMicrotasks();
      assert.equal(f.pending.length, 0);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'root removal and reattachment in one mutation delivery still requires explicit rescan',
  async fn() {
    const f = createOperationFixture();
    const root = f.document.createElement('article');
    root.appendChild(f.block);
    f.document.body.appendChild(root);
    f.setRoot(root);
    try {
      await f.control('authorize');
      await f.control('start');
      await f.settle();
      f.document.body.removeChild(root);
      f.document.body.appendChild(root);
      const next = f.paragraph(300);
      root.appendChild(next);
      f.mutation({
        type: 'childList', target: f.document.body, removedNodes: [root],
      });
      f.mutation({ type: 'childList', target: root, removedNodes: [], addedNodes: [next] });
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      await f.rescan();
      assert.equal(f.pending.length, 2);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'active Scan visible text selects the current article without rereading settings',
  async fn() {
    const f = createOperationFixture();
    const root = f.document.createElement('article');
    root.appendChild(f.block);
    f.document.body.appendChild(root);
    f.setRoot(root);
    try {
      await f.control('authorize');
      await f.control('start');
      await f.settle();
      f.document.body.removeChild(root);
      const replacement = f.document.createElement('article');
      const next = f.paragraph(300);
      replacement.appendChild(next);
      f.document.body.appendChild(replacement);
      f.setRoot(replacement);
      f.viewportEvent();
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1, 'replacement articles require an explicit rescan');
      await f.rescan();
      assert.equal(f.pending.length, 2);
      assert.equal(f.pending[1].message.records[0].template, next.textContent);
      assert.equal(f.messages.filter(message => message.type === 'GET_SETTINGS').length, 1);
      assert.match(f.operation.getStatus().progress, /Translated 1/);
    } finally { f.operation.stop(); }
  },
}, {
  name: 'detached article pauses responses and page-change retries even when its block is reused elsewhere',
  async fn() {
    const f = createOperationFixture();
    const original = f.block.textContent;
    const root = f.document.createElement('article');
    root.appendChild(f.block);
    f.document.body.appendChild(root);
    f.setRoot(root);
    try {
      await f.control('authorize');
      await f.control('start');
      f.document.body.removeChild(root);
      f.document.body.appendChild(f.block);
      f.block.appendChild(f.document.createTextNode(' Page update.'));
      await f.settle();
      f.viewportEvent();
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1, 'a changed reused block cannot enqueue an automatic retry');
      assert.equal(f.block.textContent, `${original} Page update.`);
      f.document.body.appendChild(root);
      root.appendChild(f.paragraph(300));
      f.viewportEvent();
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1, 'reattaching a root does not lift its pause');
      await f.rescan();
      assert.equal(f.pending.length, 2, 'explicit rescan resumes the reattached article');
    } finally { f.operation.stop(); }
  },
}, {
  name: 'an OpenAI Operation carries its service in the worker request snapshot',
  async fn() {
    const f = createOperationFixture({ settings: { service: 'openai', apiKey: '***' } });
    f.operation.authorize();
    await f.control('start');
    assert.equal(f.pending[0].message.settingsSnapshot.service, 'openai');
  },
}, {
  name: 'OpenRouter Inline Start applies and restores page nodes through its service snapshot',
  async fn() {
    const f = createOperationFixture({ settings: { service: 'openrouter', apiKey: '', openrouterApiKey: '***', model: 'custom-openai', reasoningEffort: 'high' } });
    const original = f.block.textContent;
    const nodes = [...f.block.childNodes];
    f.operation.authorize();
    await f.control('start');
    assert.equal(f.operation.getStatus().status, 'active');
    assert.deepEqual(f.pending[0].message.settingsSnapshot, { service: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017', reasoningEffort: 'none', targetLanguage: 'Korean', tone: 'technical' });
    await f.settle();
    assert.match(f.block.textContent, /추론 모델/);
    assert.match(f.operation.getStatus().progress, /Translated 1/);
    await f.control('restore');
    assert.equal(f.block.textContent, original);
    assert.deepEqual([...f.block.childNodes], nodes);
    await f.control('start');
    assert.equal(f.pending.length, 1);
    assert.match(f.block.textContent, /추론 모델/);
  },
}, {
  name: 'Stop invalidates a pending Start without waiting for settings',
  async fn() {
    const f = createOperationFixture();
    f.holdSettings();
    f.operation.authorize();
    f.operation.start();
    assert.equal(f.settingsRequests.length, 1);
    const { getInlineTranslatorUiModel } = require('../extension/content');
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const floating = getInlineTranslatorUiModel({ operation: f.operation });
    const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    assert.equal(floating.toggleText, 'Preparing…');
    assert.equal(floating.stopDisabled, false);
    assert.match(panel.statusText, /Preparing/);
    assert.equal(panel.stopDisabled, false);
    f.operation.stop();
    const stopped = f.operation.getStatus();
    f.settingsRequests[0].resolve({ ok: true, settings: { apiKey: 'synthetic-test-key' } });
    await flushMicrotasks();
    assert.deepEqual(f.operation.getStatus(), stopped);
    assert.equal(stopped.status, 'stopped');
    assert.equal(f.pending.length, 0);
    assert.equal(f.observers.size, 0);
  },
}];

exports.tests.push({
  name: 'Stop during document confirmation keeps earlier translation restorable and rejects the late Start',
  async fn() {
    const f = createOperationFixture();
    f.operation.authorize();
    await f.control('start');
    const original = f.block.textContent;
    await f.settle();
    await f.control('stop');
    let confirm;
    f.operation.start(() => new Promise(resolve => { confirm = resolve; }));
    await flushMicrotasks();
    assert.equal(f.operation.getStatus().preparing, true);
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    assert.equal(panel.stopDisabled, false);
    assert.equal(panel.restoreDisabled, false);
    await f.control('stop');
    const fresh = f.document.createElement('p');
    fresh.textContent = 'A new visible paragraph.';
    f.document.body.appendChild(fresh);
    await f.control('start');
    assert.equal(f.pending.length, 2);
    assert.equal(f.pending[1].message.records[0].template, fresh.textContent);
    confirm(true);
    await flushMicrotasks();
    assert.equal(f.pending.length, 2);
    await f.control('restore');
    assert.equal(f.block.textContent, original);
  },
}, {
  name: 'Start sends admitted Semantic Blocks and applies the current response',
  async fn() {
    const f = createOperationFixture();
    try {
      await f.control('authorize');
      await f.control('start');
      assert.equal(f.pending.length, 1);
      assert.match(f.operation.getStatus().progress, /Pending 1/);
      await f.settle();
      assert.equal(f.block.textContent, 'GPT-5.5와 같은 추론 모델은 내부 추론 토큰을 사용합니다.');
      assert.match(f.operation.getStatus().progress, /Translated 1/);
    } finally { f.operation.stop(); }
  },
});

exports.tests.push({
  name: 'a departed Inline Operation stays stopped until a fresh Start and budget',
  async fn() {
    await withInlineRequestLifecycle(async ({ operation, block, strong, link, document, pending, paragraph, recordCost, viewportEvent, advance, setWarming, rescan }) => {
      const oldRequest = pending[0];
      const source = block.textContent;
      block.rect = { top: 2000, bottom: 2024, left: 10, right: 300, width: 290, height: 24 };
      strong.rect = link.rect = block.rect;
      await operation.depart();
      const next = paragraph(3 * recordCost);
      document.body.appendChild(next);
      viewportEvent();
      advance();
      await flushMicrotasks();
      assert.equal(operation.getStatus().status, 'stopped');
      assert.equal(pending.length, 1);

      operation.authorize();
      operation.start();
      await flushMicrotasks();
      assert.equal(pending.length, 2);
      assert.equal(pending[1].message.records[0].template, next.textContent);
      pending[1].resolve({ ok: true, results: [{
        id: pending[1].message.records[0].id, disposition: 'apply',
        template: '복귀 후 시작한 문단의 번역입니다.', attemptCount: 1,
      }] });
      await flushMicrotasks();

      setWarming(true);
      let remaining = 150000 - 4 * recordCost - Math.floor(recordCost / 2);
      while (remaining > 0) {
        const cost = Math.min(4000, remaining);
        document.body.appendChild(paragraph(cost));
        remaining -= cost;
      }
      await rescan();
      await flushMicrotasks(1024);
      assert.equal(operation.getStatus().counts.pending, 0);
      setWarming(false);

      oldRequest.resolve({ ok: true, results: [{
        id: oldRequest.message.records[0].id, disposition: 'apply',
        template: translatedTemplate(oldRequest.message.records[0]), attemptCount: 2,
      }] });
      await flushMicrotasks();
      assert.equal(block.textContent, source);
      const final = paragraph(recordCost);
      document.body.appendChild(final);
      await rescan();
      assert.equal(pending[2]?.message.records[0].template, final.textContent);
    }, { headroom: 2 });
  },
});

exports.tests.push({
  name: 'Original text restores eligible DOM and retains cache on the next Start',
  async fn() {
    const f = createOperationFixture();
    const original = f.block.textContent;
    try {
      await f.control('authorize');
      await f.control('start');
      await f.settle();
      f.operation.restore();
      assert.equal(f.block.textContent, original);
      assert.deepEqual(f.operation.getStatus(), { status: 'original', progress: '', error: '' });
      await f.control('start');
      assert.equal(f.pending.length, 1);
      assert.match(f.block.textContent, /추론 모델/);
    } finally { f.operation.stop(); }
  },
});

async function withInlineRequestLifecycle(fn, { headroom = null } = {}) {
  const f = createOperationFixture();
  const operation = f.operation;
  const recordCost = requestPreparation.measureRecord(f.serialized).actualCost;
  async function instruct(instruction, target = operation) {
    const control = {
      grantInlineTranslationAuthorization: 'authorize', startInlineTranslation: 'start',
      stopInlineTranslation: 'stop', restoreInlineOriginal: 'restore',
    }[instruction];
    await f.control(control, target);
  }
  try {
    f.setWarming(true);
    f.document.body.replaceChildren();
    let remaining = headroom === null ? 0 : 150000 - headroom * recordCost;
    while (remaining > 0) {
      const cost = Math.min(4000, remaining);
      f.document.body.appendChild(f.paragraph(cost));
      remaining -= cost;
    }
    await instruct('grantInlineTranslationAuthorization');
    await instruct('startInlineTranslation');
    assert.equal(operation.getStatus().status, 'active', operation.getStatus().error);
    assert.equal(operation.getStatus().counts.pending, 0);
    if (headroom !== null) assert.match(operation.getStatus().error, /malformed or incomplete/);
    f.setWarming(false);
    f.document.body.replaceChildren(f.block);
    await f.rescan();
    assert.equal(f.pending.length, 1, 'the original Semantic Block request is admitted');
    await fn({ ...f, instruct, recordCost,
      viewportListeners: f.listeners, advanceScans: f.advance,
      holdSettings() { f.holdSettings(); return f.settingsRequests; },
    });
  } finally { operation.stop(); }
}

exports.tests.push({
  name: 'selecting a replacement article retains the spent Session Budget',
  async fn() {
    await withInlineRequestLifecycle(async f => {
      const oldBody = f.document.body;
      const newBody = f.document.createElement('body');
      const root = f.document.createElement('article');
      root.appendChild(f.paragraph(f.recordCost * 2));
      newBody.appendChild(root);
      f.document.removeChild(oldBody);
      f.document.body = newBody;
      f.document.appendChild(newBody);
      f.setRoot(root);
      await f.rescan();
      assert.equal(f.pending.length, 1);
      assert.match(f.operation.getStatus().error, /reached this page visit's limit/);
    }, { headroom: 2 });
  },
});

exports.tests.push(
  ...['stopInlineTranslation', 'restoreInlineOriginal', 'startInlineTranslation'].flatMap((control) =>
    ['failure', 'rejection'].map((outcome) => ({
      name: `discards superseded Start settings ${outcome} after ${control}`,
      async fn() {
        await withInlineRequestLifecycle(async ({ operation, pending, instruct, holdSettings }) => {
          await instruct('restoreInlineOriginal');
          const settings = holdSettings();
          await instruct('startInlineTranslation');
          await instruct(control);
          if (control === 'startInlineTranslation') {
            settings[1].resolve({ ok: false, error: { message: 'latest preparation failed' } });
            await flushMicrotasks(256);
            assert.equal(operation.getStatus().error, 'latest preparation failed');
          }
          const before = operation.getStatus();
          if (outcome === 'rejection') settings[0].reject(new Error('old preparation failed'));
          else settings[0].resolve({ ok: false, error: { message: 'old preparation failed' } });
          await flushMicrotasks(256);
          assert.deepEqual(operation.getStatus(), before);
          assert.equal(pending.length, 1);
        });
      },
    }))),
  ...['stopInlineTranslation', 'restoreInlineOriginal'].map((control) => ({
    name: `discards pending Start settings after ${control}`,
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, pending, instruct, holdSettings, listeners }) => {
        await instruct('restoreInlineOriginal');
        const settings = holdSettings();
        await instruct('startInlineTranslation');
        assert.equal(settings.length, 1);
        await instruct(control);
        const before = operation.getStatus();
        settings[0].resolve({ ok: true, settings: { apiKey: 'synthetic-test-key' } });
        await flushMicrotasks(256);
        assert.deepEqual(operation.getStatus(), before);
        for (const registered of listeners.values()) assert.equal(registered.size, 0);
        assert.equal(pending.length, 1, 'superseded preparation cannot send another model request');
      });
    },
  })),
  {
    name: 'only the latest pending Start settings may begin an Inline Translation Operation',
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, pending, instruct, holdSettings }) => {
        await instruct('restoreInlineOriginal');
        const settings = holdSettings();
        await instruct('startInlineTranslation');
        await instruct('startInlineTranslation');
        assert.equal(settings.length, 2);
        const before = operation.getStatus();
        settings[0].resolve({ ok: true, settings: { apiKey: 'synthetic-test-key' } });
        await flushMicrotasks(256);
        assert.deepEqual(operation.getStatus(), before);
        assert.equal(pending.length, 1);
        settings[1].resolve({ ok: true, settings: {
          apiKey: 'synthetic-test-key', targetLanguage: 'Japanese',
        } });
        await flushMicrotasks(256);
        assert.equal(operation.getStatus().status, 'active');
        assert.equal(pending.length, 2);
        assert.equal(pending[1].message.settingsSnapshot.targetLanguage, 'Japanese');
      });
    },
  },
  ...['success', 'missing key'].map((outcome) => ({
    name: `superseded Start settings ${outcome} preserves the latest preparation error`,
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, pending, instruct, holdSettings }) => {
        await instruct('restoreInlineOriginal');
        const settings = holdSettings();
        await instruct('startInlineTranslation');
        await instruct('startInlineTranslation');
        settings[1].resolve({ ok: false, error: { message: 'latest preparation failed' } });
        await flushMicrotasks(256);
        const before = operation.getStatus();
        assert.equal(before.error, 'latest preparation failed');
        settings[0].resolve({ ok: true, settings: outcome === 'success'
          ? { apiKey: 'synthetic-test-key' } : {} });
        await flushMicrotasks(256);
        assert.deepEqual(operation.getStatus(), before);
        assert.equal(pending.length, 1);
      });
    },
  })),
  ...['failure', 'rejection', 'missing key'].map((outcome) => ({
    name: `latest Start settings ${outcome} remains visible`,
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, pending, instruct, holdSettings }) => {
        await instruct('restoreInlineOriginal');
        const settings = holdSettings();
        await instruct('startInlineTranslation');
        if (outcome === 'rejection') settings[0].reject(new Error('latest preparation failed'));
        else settings[0].resolve(outcome === 'missing key' ? { ok: true, settings: {} }
          : { ok: false, error: { message: 'latest preparation failed' } });
        await flushMicrotasks(256);
        const snapshot = operation.getStatus();
        assert.equal(snapshot.status, 'original');
        assert.equal(snapshot.error, outcome === 'missing key'
          ? 'Open Options and paste your OpenAI API key.' : 'latest preparation failed');
        assert.equal(pending.length, 1);
      });
    },
  })),
  {
    name: 'an active Start rescans and keeps its submitted Semantic Block response eligible',
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, block, pending, instruct, document, paragraph, recordCost, advanceScans, timers, holdSettings }) => {
        const settings = holdSettings();
        document.body.appendChild(paragraph(recordCost));
        await instruct('startInlineTranslation');
        assert.equal(settings.length, 0);
        assert.equal(timers.size, 1);
        assert.equal(pending.length, 1);
        advanceScans();
        await flushMicrotasks();
        assert.equal(pending.length, 2);
        const request = pending[0];
        request.resolve({ ok: true, results: [{
          id: request.message.records[0].id, disposition: 'apply', attemptCount: 1,
          template: translatedTemplate(request.message.records[0]),
        }] });
        await flushMicrotasks(256);
        assert.equal(block.textContent, 'GPT-5.5와 같은 추론 모델은 내부 추론 토큰을 사용합니다.');
        assert.equal(operation.getStatus().progress.includes('Translated 1'), true);
        assert.equal(pending.length, 2);
      });
    },
  },
  ...['stopInlineTranslation', 'restoreInlineOriginal'].map((control) => ({
    name: `content ${control} closes the scanner before the next operation`,
    async fn() {
      await withInlineRequestLifecycle(async ({ operation, instruct, timers, observers, viewportListeners, pending }) => {
        assert.equal(observers.size, 1);
        for (const listeners of viewportListeners.values()) assert.equal(listeners.size, 1);
        await instruct('startInlineTranslation');
        assert.equal(timers.size, 1);
        const lateScan = [...timers.values()][0].callback;
        const lateChange = [...viewportListeners.get('scroll')][0];
        await instruct(control);
        assert.equal(timers.size, 0);
        assert.equal(observers.size, 0);
        for (const listeners of viewportListeners.values()) assert.equal(listeners.size, 0);
        const progress = operation.getStatus();
        lateScan(); lateChange();
        await flushMicrotasks();
        assert.equal(pending.length, 1);
        assert.deepEqual(operation.getStatus(), progress);
        if (control !== 'replace') {
          await instruct('startInlineTranslation');
          assert.equal(observers.size, 1);
          for (const listeners of viewportListeners.values()) assert.equal(listeners.size, 1);
        }
      });
    },
  })),
  ...[
    { name: 'current one-attempt response', attemptCount: 1, controls: [] },
    { name: 'current repaired response', attemptCount: 2, controls: [] },
    { name: 'current repair charged exactly once', attemptCount: 2, controls: [], headroom: 3 },
    { name: 'reported contextual repair cost consumes the remaining budget', attemptCount: 2, controls: [], headroom: 3, repairRecordCost: 12000 },
    { name: 'repair exceeds the submitted budget', attemptCount: 2, controls: [], headroom: 1 },
    { name: 'Original text then one-attempt response', attemptCount: 1, controls: ['restoreInlineOriginal'] },
    { name: 'Original text then repaired response', attemptCount: 2, controls: ['restoreInlineOriginal'] },
    { name: 'Stop then repaired response', attemptCount: 2, controls: ['stopInlineTranslation'] },
    { name: 'Stop and Start then repaired response', attemptCount: 2, controls: ['stopInlineTranslation', 'startInlineTranslation'] },
    { name: 'Original text and Start then repaired response', attemptCount: 2, controls: ['restoreInlineOriginal', 'startInlineTranslation'] },
    { name: 'repeated replacements then repaired response', attemptCount: 2, controls: ['restoreInlineOriginal', 'startInlineTranslation', 'stopInlineTranslation', 'startInlineTranslation', 'restoreInlineOriginal', 'startInlineTranslation'] },
  ].map(({ name, attemptCount, controls, headroom = 2, repairRecordCost }) => ({
    name: `settles Session Budget through controls: ${name}`,
    async fn() {
      await withInlineRequestLifecycle(async ({ block, strong, link, document, operation, messages, pending, instruct, paragraph, recordCost, rescan }) => {
        const originalText = block.textContent;
        const originalChildren = [...block.childNodes];
        const request = pending[0];
        const record = request.message.records[0];
        block.rect = { top: 2000, bottom: 2024, left: 10, right: 300, width: 290, height: 24 };
        strong.rect = link.rect = block.rect;
        for (const control of controls) await instruct(control);
        const before = operation.getStatus();
        request.resolve({ ok: true, results: [{
          id: record.id,
          disposition: 'apply',
          template: translatedTemplate(record),
          attemptCount,
          ...(repairRecordCost === undefined ? {} : { repairRecordCost }),
          correlationToken: 'lifecycle-token',
        }] });
        await flushMicrotasks(32);

        if (controls.length) {
          assert.equal(block.textContent, originalText);
          assert.deepEqual(block.childNodes, originalChildren);
          assert.deepEqual(operation.getStatus(), before);
          assert.equal(pending.length, 1, 'obsolete work cannot re-enter the queue');
        } else {
          assert.equal(block.textContent, 'GPT-5.5와 같은 추론 모델은 내부 추론 토큰을 사용합니다.');
          assert.equal(operation.getStatus().progress.includes('Translated 1'), true);
          assert.equal(strong.parentElement, block);
          assert.equal(link.parentElement, block);
          assert.equal(link.getAttribute('href'), '/api/docs/models/gpt-5.5');
        }
        assert.deepEqual(messages.filter((message) => message.releaseTokens?.includes('lifecycle-token')), [{
          type: 'RECORD_INLINE_RUNTIME_DIAGNOSTIC',
          operationId: request.message.operationId,
          outcomes: [],
          releaseTokens: ['lifecycle-token'],
        }]);

        if (operation.getStatus().status !== 'active') await instruct('startInlineTranslation');
        const next = paragraph(recordCost);
        document.body.appendChild(next);
        rescan(operation);
        await flushMicrotasks(32);
        const reportedSpend = recordCost + (attemptCount === 2 ? repairRecordCost ?? recordCost : 0);
        if (headroom * recordCost <= reportedSpend) {
          assert.equal(pending.length, 1, 'reported repair must refuse the next request');
          assert.match(operation.getStatus().error, /reached this page visit's limit/);
        } else {
          assert.equal(pending.length, 2, 'only reported attempts consume the remaining room');
          document.body.appendChild(paragraph(recordCost));
          rescan(operation);
          await flushMicrotasks();
          assert.equal(pending.length, 2, 'initial requests are charged at assembly');
        }
      }, { headroom });
    },
  })),
  {
    name: 'settles only originating records once despite duplicate and unrelated repair results',
    async fn() {
      await withInlineRequestLifecycle(async ({ document, operation, pending, paragraph, recordCost, rescan }) => {
        const request = pending[0];
        const { id } = request.message.records[0];
        const repaired = { id, disposition: 'reject', terminalCode: 'protocol.invalid_json', attemptCount: 2 };
        request.resolve({ ok: true, results: [
          { ...repaired, id: 'unrelated-record' }, repaired, repaired,
        ] });
        await flushMicrotasks(32);
        document.body.appendChild(paragraph(recordCost));
        rescan(operation);
        await flushMicrotasks();
        assert.equal(pending.length, 2, 'one reported repair leaves room for one more record');
        document.body.appendChild(paragraph(recordCost));
        rescan(operation);
        await flushMicrotasks();
        assert.equal(pending.length, 2, 'the matching rejected repair still costs one attempt');
      }, { headroom: 3 });
    },
  },
  ...['request error', 'unsuccessful batch', 'missing results'].map((failure) => ({
    name: `retains initial Session Budget through the request caller after ${failure}`,
    async fn() {
      await withInlineRequestLifecycle(async ({ block, document, operation, pending, instruct, paragraph, recordCost, rescan }) => {
        if (failure === 'request error') pending[0].reject(new Error('synthetic transport failure'));
        else pending[0].resolve(failure === 'unsuccessful batch'
          ? { ok: false, results: [{ id: pending[0].message.records[0].id, attemptCount: 2 }] }
          : { ok: true });
        await flushMicrotasks(32);
        assert.match(operation.getStatus().error, /translation request could not be completed/);
        assert.equal(operation.getStatus().counts.pending, 0);
        block.rect = { top: 2000, bottom: 2024, left: 10, right: 300, width: 290, height: 24 };
        await instruct('restoreInlineOriginal');
        await instruct('startInlineTranslation');
        document.body.appendChild(paragraph(recordCost));
        rescan(operation);
        await flushMicrotasks();
        assert.equal(pending.length, 2, 'failure retains the initial cost without guessing a repair');
        document.body.appendChild(paragraph(recordCost));
        rescan(operation);
        await flushMicrotasks();
        assert.equal(pending.length, 2, 'the failed request is not refunded');
      }, { headroom: 2 });
    },
  })),
  ...[
    {
      name: 'an application failure',
      result: () => ({ disposition: 'apply', template: 'no tokens survive', attemptCount: 1 }),
      sent: [{ outcomes: [{ code: 'runtime.token_missing', correlationToken: 'outcome-token' }], releaseTokens: [] }],
    },
    {
      name: 'a worker verdict',
      result: () => ({ disposition: 'reject', terminalCode: 'structure.token_missing', attemptCount: 2 }),
      sent: [{ outcomes: [], releaseTokens: ['outcome-token'] }],
    },
    {
      name: 'a missing result',
      result: null,
      sent: [],
    },
    {
      name: 'a changed block a retry supersedes',
      change: ({ block, document }) => block.appendChild(document.createTextNode(' Edited.')),
      result: (record) => ({ disposition: 'apply', template: translatedTemplate(record), attemptCount: 1 }),
      sent: [{ outcomes: [], releaseTokens: ['outcome-token'] }],
    },
    {
      name: 'a changed block no retry supersedes',
      change: ({ document }) => document.body.replaceChildren(),
      result: (record) => ({ disposition: 'apply', template: translatedTemplate(record), attemptCount: 1 }),
      sent: [{ outcomes: [{ code: 'runtime.page_changed', correlationToken: 'outcome-token' }], releaseTokens: [] }],
    },
  ].map(({ name, change, result, sent }) => ({
    name: `files runtime outcomes through the request caller after ${name}`,
    async fn() {
      await withInlineRequestLifecycle(async (context) => {
        const { messages, pending } = context;
        const request = pending[0];
        const record = request.message.records[0];
        change?.(context);
        request.resolve({ ok: true, results: result
          ? [{ id: record.id, correlationToken: 'outcome-token', ...result(record) }]
          : [] });
        await flushMicrotasks(32);
        assert.deepEqual(
          messages.filter((message) => message.type === 'RECORD_INLINE_RUNTIME_DIAGNOSTIC'),
          sent.map((expected) => ({
            type: 'RECORD_INLINE_RUNTIME_DIAGNOSTIC',
            operationId: request.message.operationId,
            ...expected,
          }))
        );
      });
    },
  })),
  {
    name: 'reuses repaired cache output at an exhausted budget and gives a fresh content instance its own budget',
    async fn() {
      await withInlineRequestLifecycle(async ({ block, pending, instruct, createAnotherOperation }) => {
        const record = pending[0].message.records[0];
        pending[0].resolve({ ok: true, results: [{
          id: record.id, disposition: 'apply', attemptCount: 2,
          template: translatedTemplate(record),
        }] });
        await flushMicrotasks(32);
        const translated = block.textContent;
        assert.match(translated, /추론 모델/);
        await instruct('restoreInlineOriginal');
        await instruct('startInlineTranslation');
        assert.equal(pending.length, 1, 'historical repair metadata sends no new request');
        assert.equal(block.textContent, translated);
        await instruct('restoreInlineOriginal');
        const fresh = createAnotherOperation();
        try {
          await instruct('grantInlineTranslationAuthorization', fresh);
          await instruct('startInlineTranslation', fresh);
          assert.equal(pending.length, 2, 'a fresh content-side lifetime admits the same page');
        } finally {
          fresh.stop();
        }
      }, { headroom: 2 });
    },
  },
);

exports.createOperationFixture = createOperationFixture;
exports.flushMicrotasks = flushMicrotasks;

exports.tests.push(
  {
    name: 'expired Authorization rejects a new Start but permits an active rescan',
    async fn() {
      const f = createOperationFixture();
      try {
        f.operation.start();
        assert.match(f.operation.getStatus().error, /authorize inline translation/);
        assert.equal(f.messages.length, 0);
        f.operation.authorize();
        f.setTime(1000 + 5 * 60 * 1000);
        f.operation.start();
        assert.equal(f.messages.length, 0, 'the grant is expired at its exact boundary');
        await f.control('authorize');
        await f.control('start');
        f.setTime(1000 + 10 * 60 * 1000);
        f.holdSettings();
        f.document.body.appendChild(f.paragraph(300));
        await f.rescan();
        assert.equal(f.settingsRequests.length, 0);
        assert.equal(f.pending.length, 2);
        await f.settle();
        assert.match(f.block.textContent, /추론 모델/);
        f.operation.stop();
        f.operation.start();
        assert.match(f.operation.getStatus().error, /authorize inline translation/);
        assert.equal(f.settingsRequests.length, 0);
      } finally { f.operation.stop(); }
    },
  },
  {
    name: 'a missing article root reports startup failure before admitting work',
    async fn() {
      const f = createOperationFixture();
      f.setRoot(null);
      await f.control('authorize');
      await f.control('start');
      assert.deepEqual(f.operation.getStatus(), {
        status: 'original', progress: '', error: 'No article content found.',
      });
      assert.equal(f.pending.length, 0);
      assert.equal(f.observers.size, 0);
    },
  },
  ...['success', 'failure', 'rejection'].map(outcome => ({
    name: `an older settings ${outcome} cannot replace an already active latest Start`,
    async fn() {
      const f = createOperationFixture();
      try {
        f.holdSettings();
        f.operation.authorize();
        f.operation.start();
        f.operation.start();
        f.settingsRequests[1].resolve({ ok: true, settings: {
          apiKey: 'synthetic-test-key', targetLanguage: 'Japanese',
        } });
        await flushMicrotasks();
        const before = f.operation.getStatus();
        if (outcome === 'rejection') f.settingsRequests[0].reject(new Error('obsolete settings failed'));
        else f.settingsRequests[0].resolve(outcome === 'failure'
          ? { ok: false, error: { message: 'obsolete settings failed' } }
          : { ok: true, settings: { apiKey: 'synthetic-test-key', targetLanguage: 'Korean' } });
        await flushMicrotasks();
        assert.deepEqual(f.operation.getStatus(), before);
        assert.equal(f.pending.length, 1);
        assert.equal(f.pending[0].message.settingsSnapshot.targetLanguage, 'Japanese');
        assert.equal(f.observers.size, 1);
        assert.equal(f.displaySettings.length, 1);
      } finally { f.operation.stop(); }
    },
  })),
  ...['local', 'runtime'].flatMap(kind => ['success', 'failure', 'rejection'].map(outcome => ({
    name: `late ${kind} diagnostic ${outcome} leaves the latest Operation feedback intact`,
    async fn() {
      const f = createOperationFixture();
      f.holdDiagnostics();
      try {
        if (kind === 'local') {
          const button = f.document.createElement('button');
          button.textContent = 'Action';
          f.block.appendChild(button);
        }
        await f.control('authorize');
        await f.control('start');
        if (kind === 'runtime') await f.settle(0, { correlationToken: 'runtime-test-token' });
        assert.equal(f.diagnosticRequests.length, 1);
        await f.control('stop');
        await f.control('start');
        const before = f.operation.getStatus();
        const old = f.diagnosticRequests[0];
        if (outcome === 'rejection') old.reject(new Error('old diagnostics failed'));
        else old.resolve({ ok: outcome === 'success' });
        await flushMicrotasks();
        assert.deepEqual(f.operation.getStatus(), before);
        assert.equal(f.timers.size, 0);
        if (kind === 'runtime') {
          assert.equal(f.pending.length, 1, 'diagnostic failure cannot requeue settled work');
          assert.match(f.block.textContent, /추론 모델/);
        }
      } finally { f.operation.stop(); }
    },
  }))),
  {
    name: 'Stop cancels a diagnostic retry timer and sends its final attempt',
    async fn() {
      const f = createOperationFixture();
      f.holdDiagnostics();
      const button = f.document.createElement('button');
      button.textContent = 'Action';
      f.block.appendChild(button);
      await f.control('authorize');
      await f.control('start');
      f.diagnosticRequests[0].resolve({ ok: false });
      await flushMicrotasks();
      assert.equal(f.timers.size, 1);
      const scanCallbacks = [...f.observers].map(observer => observer.callback);
      f.operation.stop();
      const before = f.operation.getStatus();
      assert.equal(f.timers.size, 0);
      assert.equal(f.observers.size, 0);
      assert.deepEqual(f.diagnosticRequests[1].message, f.diagnosticRequests[0].message);
      for (const callback of scanCallbacks) callback();
      f.diagnosticRequests[1].reject(new Error('final diagnostic attempt failed'));
      await flushMicrotasks();
      assert.deepEqual(f.operation.getStatus(), before);
      assert.equal(f.pending.length, 0);
      assert.equal(f.timers.size, 0);
    },
  },
  {
    name: 'current runtime diagnostic failure reports feedback without retrying settled work',
    async fn() {
      const f = createOperationFixture();
      f.holdDiagnostics();
      try {
        await f.control('authorize');
        await f.control('start');
        await f.settle(0, { correlationToken: 'current-runtime-token' });
        f.diagnosticRequests[0].resolve({ ok: false });
        await flushMicrotasks();
        assert.match(f.operation.getStatus().error, /Diagnostics could not be saved/);
        assert.equal(f.operation.getStatus().counts.translated, 1);
        assert.equal(f.operation.getStatus().counts.pending, 0);
        assert.equal(f.pending.length, 1);
        assert.match(f.block.textContent, /추론 모델/);
      } finally { f.operation.stop(); }
    },
  },
);

exports.tests.push({
  name: 'Original text preserves an existing diagnostic retry without restoring its feedback ownership',
  async fn() {
    const f = createOperationFixture();
    f.holdDiagnostics();
    const button = f.document.createElement('button');
    button.textContent = 'Action';
    f.block.appendChild(button);
    await f.control('authorize');
    await f.control('start');
    f.diagnosticRequests[0].resolve({ ok: false });
    await flushMicrotasks();
    f.operation.restore();
    const original = f.operation.getStatus();
    assert.equal(f.diagnosticRequests.length, 1, 'Original text does not send a Stop-time final attempt');
    f.advance();
    await flushMicrotasks();
    assert.equal(f.diagnosticRequests.length, 2, 'the existing diagnostic retry still executes');
    assert.deepEqual(f.diagnosticRequests[1].message, f.diagnosticRequests[0].message);
    f.diagnosticRequests[1].reject(new Error('old diagnostic retry failed'));
    await flushMicrotasks();
    assert.deepEqual(f.operation.getStatus(), original);
    assert.deepEqual(original, { status: 'original', progress: '', error: '' });
    assert.equal(f.pending.length, 0);
  },
});

exports.tests.push({
  name: 'shows diagnostic detail failure alongside the original provider error',
  async fn() {
    const f = createOperationFixture();
    f.operation.authorize();
    await f.control('start');
    f.pending[0].resolve({ ok: false, error: { code: 'openai.rate_limit', diagnosticsUnavailable: true } });
    await flushMicrotasks();
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
    assert.match(panel.errorText, /OpenAI.*rate limit/i);
    assert.match(panel.errorText, /Diagnostics could not be saved/);
  },
}, {
  name: 'a stopped Operation ignores a late provider and diagnostic failure',
  async fn() {
    const f = createOperationFixture();
    f.operation.authorize();
    await f.control('start');
    await f.control('stop');
    const stopped = f.operation.getStatus();
    f.pending[0].resolve({ ok: false, error: { code: 'openai.rate_limit', diagnosticsUnavailable: true } });
    await flushMicrotasks();
    assert.deepEqual(f.operation.getStatus(), stopped);
  },
}, {
  name: 'service switches preserve active snapshots and Stop excludes an obsolete OpenRouter result',
  async fn() {
    const f = createOperationFixture({ settings: { service: 'openrouter', apiKey: '', openrouterApiKey: '***' } });
    const original = f.block.textContent;
    const nodes = [...f.block.childNodes];
    f.operation.authorize();
    await f.control('start');
    f.setSettings({ service: 'openai', apiKey: '***', model: 'custom-openai', reasoningEffort: 'high' });
    await f.rescan();
    assert.equal(f.messages.filter(message => message.type === 'GET_SETTINGS').length, 1);
    assert.equal(f.pending[0].message.settingsSnapshot.service, 'openrouter');
    await f.control('stop');
    await f.control('start');
    assert.equal(f.pending[1].message.settingsSnapshot.service, 'openai');
    assert.equal(f.pending[1].message.settingsSnapshot.model, 'custom-openai');
    await f.settle(0, { attemptCount: 2 });
    assert.equal(f.block.textContent, original);
    assert.match(f.operation.getStatus().progress, /Pending 1/);
    await f.settle(1);
    await f.control('stop');
    f.setSettings({ service: 'openrouter', apiKey: '', openrouterApiKey: '***' });
    await f.control('start');
    assert.equal(f.block.textContent, original);
    assert.equal(f.pending.length, 3);
    await f.settle(2);
    await f.control('restore');
    assert.equal(f.block.textContent, original);
    assert.deepEqual([...f.block.childNodes], nodes);
    await f.control('start');
    assert.equal(f.pending.length, 3);
    assert.match(f.block.textContent, /추론 모델/);
    f.operation.stop();
  },
}, {
  name: 'OpenRouter Start requires its own key even when OpenAI is configured',
  async fn() {
    const f = createOperationFixture({ settings: { service: 'openrouter', apiKey: '***', openrouterApiKey: '' } });
    f.operation.authorize();
    await f.control('start');
    assert.match(f.operation.getStatus().error, /OpenRouter API key/);
    assert.equal(f.pending.length, 0);
    assert.equal(f.operation.getStatus().status, 'original');
  },
});

exports.tests.push({
  name: 'OpenRouter failures show fixed service advice while stale failures cannot own feedback',
  async fn() {
    const f = createOperationFixture({ settings: { service: 'openrouter', openrouterApiKey: '***' } });
    f.operation.authorize();
    await f.control('start');
    f.pending[0].resolve({ ok: false, error: { code: 'openrouter.credits', message: 'secret-key private source translation' } });
    await flushMicrotasks();
    assert.match(f.operation.getStatus().error, /OpenRouter has insufficient credits/);
    assert.doesNotMatch(f.operation.getStatus().error, /secret-key|private source translation/);
    await f.control('restore');
    await f.control('start');
    await f.control('stop');
    const stopped = f.operation.getStatus();
    f.pending[1].resolve({ ok: false, error: { code: 'openrouter.authentication', message: 'secret-key' } });
    await flushMicrotasks();
    assert.deepEqual(f.operation.getStatus(), stopped);
    await f.control('stop');
    assert.deepEqual(f.operation.getStatus(), stopped);
    await f.control('start');
    await f.settle(2);
    assert.equal(f.operation.getStatus().error, '');
    f.operation.stop();
  },
});

exports.tests.push({
  name: 'Inline Translation Section displays fixed guidance for classified OpenAI failures',
  async fn() {
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    for (const [failure, guidance] of [
      ['authentication', 'OpenAI authentication failed. Check its API key in Options.'],
      ['access', 'OpenAI refused access to this request.'],
      ['model', 'OpenAI could not serve the selected model.'],
      ['rate_limit', 'OpenAI rate limit or usage limit reached. Check your account or try again later.'],
      ['unavailable', 'OpenAI is temporarily unavailable. Try again later.'],
      ['transport', 'OpenAI request could not reach the service.'],
      ['request', 'OpenAI request failed. Try again later.'],
    ]) {
      const f = createOperationFixture({ settings: { service: 'openai', apiKey: '***' } });
      f.operation.authorize();
      await f.control('start');
      f.pending[0].resolve({ ok: false, error: { code: 'openai.' + failure, message: 'raw provider error' } });
      await flushMicrotasks();
      const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
      assert.ok(panel.errorText.includes(guidance), failure);
      assert.doesNotMatch(panel.errorText, /raw provider error/);
      f.operation.stop();
    }
  },
});

exports.tests.push({
  name: 'Inline Translation Section displays repair-provider guidance after partial success',
  async fn() {
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    const f = createOperationFixture({ settings: { service: 'openrouter', openrouterApiKey: 'synthetic' } });
    const rejected = f.paragraph(100);
    f.document.body.appendChild(rejected);
    const original = rejected.textContent;
    try {
      await f.control('authorize');
      await f.control('start');
      const [sibling, repair] = f.pending[0].message.records;
      f.pending[0].resolve({ ok: true, results: [
        { id: sibling.id, disposition: 'apply', template: translatedTemplate(sibling), attemptCount: 1 },
        { id: repair.id, disposition: 'reject', terminalCode: 'openrouter.credits', attemptCount: 2, repairRecordCost: 100 },
      ] });
      await flushMicrotasks();
      assert.match(f.block.textContent, /추론 모델/);
      assert.equal(rejected.textContent, original);
      const panel = getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() });
      assert.match(panel.errorText, /OpenRouter has insufficient credits/);
    } finally {
      f.operation.stop();
    }
  },
});

exports.tests.push(...['stop', 'restore'].map(control => ({
  name: `both Inline controls offer ${control} again after an unconfirmed end`,
  async fn() {
    const { getInlineTranslatorUiModel } = require('../extension/content');
    const { getInlineTranslationPanelViewModel } = require('../extension/sidepanel');
    let accept = false;
    const f = createOperationFixture({ endOperation: async () => ({ ok: accept }) });
    const disabled = () => [
      getInlineTranslatorUiModel({ operation: f.operation }),
      getInlineTranslationPanelViewModel({ snapshot: f.operation.getStatus() }),
    ].map(model => model[control + 'Disabled']);
    await f.control('authorize');
    await f.control('start');
    await assert.rejects(f.operation[control]());
    assert.deepEqual(disabled(), [false, false]);
    accept = true;
    await f.operation[control]();
    assert.deepEqual(disabled(), [true, true]);
  },
})));

exports.tests.push({
  name: 'Original text can retry an unconfirmed worker end until the same Operation is acknowledged',
  async fn() {
    let accept = false;
    const f = createOperationFixture({ endOperation: async () => ({ ok: accept }) });
    await f.control('authorize');
    await f.control('start');
    const id = f.pending[0].message.operationId;
    await assert.rejects(f.operation.restore());
    assert.match(f.operation.getStatus().error, /could not confirm/);
    accept = true;
    await f.operation.stop();
    assert.equal(f.operation.getStatus().error, '');
    await f.operation.restore();
    assert.deepEqual(f.messages.filter(m => m.type === 'END_INLINE_TRANSLATION_OPERATION')
      .map(m => m.operationId), [id, id]);
  },
}, {
  name: 'a late worker end cannot acknowledge the next Operation',
  async fn() {
    let acknowledge;
    const f = createOperationFixture({ endOperation: () => new Promise(resolve => { acknowledge = resolve; }) });
    await f.control('authorize');
    await f.control('start');
    const end = f.operation.restore();
    await f.control('start');
    acknowledge({ ok: true });
    await end;
    const nextId = f.pending[1].message.operationId;
    const nextEnd = f.operation.restore();
    assert.equal(f.messages.at(-1).operationId, nextId);
    acknowledge({ ok: true });
    await nextEnd;
  },
});

exports.tests.push(...['stop', 'restore'].map(control => ({
  name: `the ${control} instruction waits for worker acceptance of the submitting Operation`,
  async fn() {
    let accept;
    const f = createOperationFixture({ endOperation: () => new Promise(resolve => { accept = resolve; }) });
    await f.control('authorize');
    await f.control('start');
    const responses = [];
    const { handleInlineContentMessage } = require('../extension/content');
    handleInlineContentMessage({ type: 'RUN_INLINE_INSTRUCTION',
      instruction: control === 'stop' ? 'stopInlineTranslation' : 'restoreInlineOriginal',
    }, response => responses.push(response), { operation: f.operation });
    await flushMicrotasks();
    assert.deepEqual(responses, []);
    assert.deepEqual(f.messages.at(-1), { type: 'END_INLINE_TRANSLATION_OPERATION',
      operationId: f.pending[0].message.operationId });
    accept({ ok: true });
    await flushMicrotasks();
    assert.deepEqual(responses, [{ ok: true }]);
  },
})));

exports.tests.push(...[false, true].map(restart => ({
  name: restart ? 'resumes a reattached responsive block with a fresh Operation record'
    : 'reuses responsive variants within an Operation and preserves page edits',
  async fn() {
    const f = createOperationFixture();
    const short = f.document.createElement('span');
    short.textContent = 'Read this guide';
    short.setAttribute('class', 'min-[901px]:hidden');
    const long = f.document.createElement('span');
    long.textContent = 'Read the full instructions';
    long.setAttribute('class', 'hidden min-[901px]:inline');
    const labels = f.document.createElement('span');
    labels.replaceChildren(short, long);
    const block = f.document.createElement('p');
    block.appendChild(labels);
    f.document.body.replaceChildren(block);
    const resize = async (mobile) => {
      short.computedStyle = { display: mobile ? 'inline' : 'none' };
      long.computedStyle = { display: mobile ? 'none' : 'inline' };
      f.viewportEvent('resize');
      f.advance();
      await flushMicrotasks();
    };
    const translate = async (index, original, translation) => {
      const request = f.pending[index];
      assert.ok(request);
      const [record] = request.message.records;
      assert.ok(record.template.includes(original));
      assert.equal(record.template.includes(original === 'Read this guide' ? 'Read the full instructions' : 'Read this guide'), false);
      request.resolve({ ok: true, results: [{ id: record.id, disposition: 'apply',
        attemptCount: 1, template: record.template.replace(original, translation) }] });
      await flushMicrotasks();
    };
    await resize(true);
    f.operation.authorize();
    await f.control('start');
    await translate(0, 'Read this guide', '안내 보기');
    assert.equal(short.textContent, '안내 보기');
    if (restart) {
      await f.control('stop');
      f.document.body.removeChild(block);
      await f.control('start');
      f.document.body.appendChild(block);
    }
    await resize(false);
    await translate(1, 'Read the full instructions', '전체 지침 보기');
    assert.equal(f.pending[0].message.operationId !== f.pending[1].message.operationId, restart);
    assert.equal(long.textContent, '전체 지침 보기');
    await resize(true);
    assert.equal(short.textContent, '안내 보기');
    assert.equal(f.pending.length, 2);
    const hiddenNode = long.childNodes[0];
    hiddenNode.nodeValue = '';
    await resize(false);
    assert.equal(f.operation.getStatus().counts.changed, 1);
    assert.equal(f.operation.getStatus().error, '');
    assert.equal(f.pending.length, 2);
    hiddenNode.nodeValue = 'Read the full instructions';
    const translatedNode = short.childNodes[0];
    translatedNode.nodeValue = 'Edited by the page';
    short.setAttribute('aria-label', 'Page label');
    f.mutation({ type: 'characterData', target: translatedNode });
    f.advance();
    await flushMicrotasks();
    await resize(false);
    assert.equal(short.textContent, 'Edited by the page');
    assert.equal(short.getAttribute('aria-label'), 'Page label');
    assert.doesNotMatch(f.operation.getStatus().progress, /Translated 1/);
    assert.equal(f.pending.length, 2);
    await f.control('restore');
    assert.equal(short.textContent, 'Edited by the page');
    assert.equal(f.operation.getStatus().pendingRestoreCount, 1);
    translatedNode.nodeValue = '안내 보기';
    short.attributes.delete('aria-label');
    await f.control('restore');
    assert.equal(short.textContent, 'Read this guide');
    assert.equal(long.textContent, 'Read the full instructions');
  },
})), {
  name: 'Original text returns when the translation itself hid part of the block',
  async fn() {
    const cases = {
      'a dropped emphasis moves a positional selector': ({ el, text }) => {
        const words = el('span', text('these instructions.'));
        const block = el('p', el('em', text('Read ')), words);
        Object.defineProperty(words, 'computedStyle', {
          get: () => ({ visibility: block.childNodes.find(node => node.nodeType === 1) === words ? 'hidden' : 'visible' }),
        });
        return { block, translate: template => template.replace(/⟦[^⟧]*⟧Read ⟦[^⟧]*⟧/, '읽으세요 ') };
      },
      'words enter an empty zero-size element': ({ el, text }) => {
        const empty = el('span');
        empty.computedStyle = { fontSize: '0px' };
        return { block: el('p', text('Read these instructions.'), empty),
          translate: template => template.replace('Read these instructions.', '읽으세요. ')
            .replace(/(⟦[^⟧]*OPEN[^⟧]*⟧)/, '$1이 안내를') };
      },
      'a dropped emphasis empties a responsive label': ({ el, text }) => {
        const shown = el('span', el('em', text('these instructions')));
        shown.setAttribute('class', 'min-[901px]:hidden');
        const alternative = el('span', text('Long alternative'));
        alternative.setAttribute('class', 'hidden min-[901px]:inline');
        alternative.computedStyle = { display: 'none' };
        return { block: el('p', text('Read '), el('span', shown, alternative)),
          translate: template => template.replace(/⟦[^⟧]*⟧these instructions⟦[^⟧]*⟧/, '').replace('Read ', '이 안내를 읽으세요 ') };
      },
    };
    for (const [name, create] of Object.entries(cases)) {
      const f = createOperationFixture();
      const el = (tag, ...children) => {
        const node = f.document.createElement(tag);
        node.replaceChildren(...children);
        return node;
      };
      const { block, translate } = create({ el, text: value => f.document.createTextNode(value) });
      f.document.body.replaceChildren(block);
      const original = block.textContent;
      await f.control('authorize');
      await f.control('start');
      const [record] = f.pending[0].message.records;
      f.pending[0].resolve({ ok: true, results: [{ id: record.id, disposition: 'apply', attemptCount: 1,
        template: translate(record.template) }] });
      await flushMicrotasks();
      assert.equal(f.operation.getStatus().counts.translated, 1, name);
      assert.notEqual(block.textContent, original, name);
      await f.control('restore');
      assert.equal(f.operation.getStatus().pendingRestoreCount || 0, 0, name);
      assert.equal(block.textContent, original, name);
    }
  },
}, ...[false, true].map(reset => ({
  name: `a responsive block hidden with its page region keeps its translation status until it shows again${
    reset ? ' when its label resets visibility' : ''}`,
  async fn() {
    const f = createOperationFixture();
    const label = (className, value) => {
      const node = f.document.createElement('span');
      node.setAttribute('class', className);
      node.textContent = value;
      return node;
    };
    const short = label('min-[901px]:hidden', 'Read this guide');
    const long = label('hidden min-[901px]:inline', 'Read the full instructions');
    const labels = f.document.createElement('span');
    labels.replaceChildren(short, long);
    const block = f.document.createElement('p');
    block.appendChild(labels);
    const region = f.document.createElement('section');
    region.appendChild(block);
    f.document.body.replaceChildren(region);
    const layout = async (visibility, mobile) => {
      region.computedStyle = { visibility };
      short.computedStyle = { display: mobile ? 'inline' : 'none', ...(reset && { visibility: 'visible' }) };
      long.computedStyle = { display: mobile ? 'none' : 'inline' };
      f.viewportEvent('resize');
      f.advance();
      await flushMicrotasks();
    };
    await layout('visible', true);
    await f.control('authorize');
    await f.control('start');
    const [record] = f.pending[0].message.records;
    f.pending[0].resolve({ ok: true, results: [{ id: record.id, disposition: 'apply', attemptCount: 1,
      template: record.template.replace('Read this guide', '안내 보기') }] });
    await flushMicrotasks();
    const { counts } = f.operation.getStatus();
    assert.equal(counts.translated, 1);
    await layout('hidden', false);
    assert.deepEqual(f.operation.getStatus().counts, counts);
    assert.equal(f.pending.length, 1);
    await layout('visible', false);
    assert.equal(f.pending.length, 2);
    assert.ok(f.pending[1].message.records[0].template.includes('Read the full instructions'));
  },
})), {
  name: 'sends displayed uppercase headings while keeping code context protected',
  async fn() {
    const f = createOperationFixture();
    const heading = f.document.createElement('h2');
    heading.textContent = 'INSTALLATION';
    const codeHeading = f.document.createElement('h2');
    const code = f.document.createElement('code');
    code.textContent = 'README';
    codeHeading.appendChild(code);
    const paragraph = f.document.createElement('p');
    paragraph.textContent = 'Read ./docs/guide.md before using this example.';
    f.document.body.replaceChildren(heading, codeHeading, paragraph);
    f.operation.authorize();
    await f.control('start');
    const records = f.pending.flatMap(request => request.message.records);
    assert.deepEqual(records.map(record => record.template), ['INSTALLATION', paragraph.textContent]);
    assert.ok(records[1].contract.sourceSyntax.some(item => item.value === './docs/guide.md'));
  },
}, {
  name: 'an eligible Semantic Block can contain prose positioned outside a clipped ancestor',
  async fn() {
    const f = createOperationFixture();
    const clipped = f.document.createElement('div');
    clipped.rect = { top: 620, bottom: 621, left: 10, right: 11, width: 1, height: 1 };
    clipped.computedStyle = { overflow: 'hidden' };
    const visible = f.document.createElement('p');
    const positioned = f.document.createElement('span');
    positioned.computedStyle = { position: 'fixed' };
    positioned.textContent = 'Visible positioned prose.';
    visible.appendChild(positioned);
    const concealed = f.document.createElement('p');
    concealed.textContent = 'Clipped adjacent prose.';
    clipped.replaceChildren(visible, concealed);
    for (let index = 0; index < 1200; index += 1) {
      clipped.insertBefore(f.document.createElement('div'), visible);
    }
    const sibling = f.document.createElement('p');
    sibling.textContent = 'Ordinary visible sibling.';
    f.document.body.replaceChildren(clipped, sibling);
    await f.control('authorize');
    await f.control('start');
    const sent = () => f.pending.flatMap(request => request.message.records.map(record => record.template));
    assert.deepEqual(sent(), ['Ordinary visible sibling.']);
    assert.ok(f.timers.size > 0);
    for (let slice = 0; f.timers.size && slice < 4; slice += 1) {
      f.advance();
      await flushMicrotasks();
    }
    assert.equal(sent().length, 2);
    assert.match(sent()[1], /Visible positioned prose\./);
    assert.equal(f.timers.size, 0);
    await f.control('stop');
  },
});

exports.tests.push({
  name: 'an older END failure is cleared when a prepared Operation starts',
  async fn() {
    let acknowledge;
    const f = createOperationFixture({ endOperation: () => new Promise(resolve => { acknowledge = resolve; }) });
    await f.control('authorize');
    await f.control('start');
    const previousEnd = f.operation.restore();
    f.holdSettings();
    await f.control('start');
    acknowledge({ ok: false });
    await assert.rejects(previousEnd);
    assert.match(f.operation.getStatus().error, /could not confirm/);
    f.settingsRequests[0].resolve({ ok: true, settings: { apiKey: 'synthetic-key' } });
    await flushMicrotasks();
    assert.equal(f.operation.getStatus().status, 'active');
    assert.equal(f.operation.getStatus().error, '');
  },
});

exports.tests.push({
  name: 'a panel Original text can acknowledge an earlier floating Original text with no Operation ID',
  async fn() {
    const endings = [];
    const f = createOperationFixture({ endOperation: async message => {
      endings.push(message.operationId);
      return { ok: endings.length !== 2 };
    } });
    await f.control('authorize');
    await f.control('start');
    await f.operation.stop();
    await assert.rejects(f.operation.restore(true));
    assert.equal(f.operation.getStatus().endUnconfirmed, true);
    await f.operation.restore();
    assert.deepEqual(endings, [1, null, null]);
    assert.equal(f.operation.getStatus().endUnconfirmed, undefined);
    assert.equal(f.operation.getStatus().status, 'original');
  },
});
