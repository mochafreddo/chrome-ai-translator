const assert = require('node:assert/strict');
const { createInlineViewport } = require('../extension/inline-viewport');
const { createInlineTranslationSession } = require('../extension/inline-translation-session');
const { createTestDocument, createMiseRecipeFixture } = require('./inline-block.test');
const { createViewportProbe } = require('./viewport-harness');

function createActiveInlineTranslationState() {
  const session = createInlineTranslationSession();
  session.begin({});
  return { session };
}

function platformFor(root) {
  const document = root.ownerDocument;
  document.documentElement = { clientWidth: 0, clientHeight: 0 };
  document.createRange = () => {
    let rect;
    return {
      selectNodeContents(node) { rect = root.constructor.prototype.getBoundingClientRect.call(node.parentElement); },
      getBoundingClientRect: () => rect,
      getClientRects: () => [rect],
    };
  };
  return {
    document, HTMLElement: root.constructor,
    window: {
      innerWidth: 500, innerHeight: 300,
      getComputedStyle: document.defaultView.getComputedStyle,
      addEventListener() {}, removeEventListener() {},
    },
    MutationObserver: class { observe() {} disconnect() {} },
  };
}

function scan(root, { session }) {
  const viewport = createViewportProbe(session, platformFor(root), createInlineViewport);
  try {
    viewport.start(root);
    return viewport.records;
  } finally { viewport.stop(); }
}

function scannerFixture(root, session = createActiveInlineTranslationState().session, onScan = () => {}) {
  const platform = platformFor(root);
  const targets = new Map();
  const scrollCaptures = new Map();
  const timers = new Map();
  const observers = [];
  const admissions = [];
  let nextTimer = 0;
  let clock = 0;
  let scans = 0;
  let resets = 0;
  function target(node) {
    const listeners = new Map();
    targets.set(node, listeners);
    const captures = new Set();
    scrollCaptures.set(node, captures);
    node.addEventListener = (type, fn, options) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (type === 'scroll' && options?.capture) captures.add(fn);
    };
    node.removeEventListener = (type, fn, options) => {
      if (type === 'scroll' && captures.has(fn) !== Boolean(options?.capture)) return;
      listeners.get(type)?.delete(fn);
      captures.delete(fn);
    };
    return node;
  }
  target(platform.window);
  target(platform.document);
  target(platform.document.body);
  target(platform.document.documentElement);
  platform.document.scrollingElement = platform.document.documentElement;
  platform.setTimeout = (callback, delay) => {
    const id = nextTimer++;
    timers.set(id, { callback, delay, due: clock + delay });
    return id;
  };
  platform.clearTimeout = (id) => timers.delete(id);
  platform.MutationObserver = class {
    constructor(callback) { this.callback = callback; this.disconnected = false; this.records = []; this.targets = new Map(); observers.push(this); }
    observe(node, options) {
      this.targets.set(node, options);
      if (!this.node) { this.node = node; this.options = options; }
    }
    disconnect() { this.disconnected = true; }
    takeRecords() { return this.records.splice(0); }
  };
  const viewport = createInlineViewport({
    session: {
      get operationId() { return session.operationId; },
      get status() { return session.status; },
      isCurrent: session.isCurrent,
      resetQueue() { resets += 1; session.resetQueue(); },
      orderPending: session.orderPending,
      hasInitialRejections: session.hasInitialRejections,
      isUnsupportedBlock: session.isUnsupportedBlock,
      clearUnsupportedBlock: session.clearUnsupportedBlock,
      admit(block, revisit, candidate) { admissions.push(block); return session.admit(block, revisit, candidate); },
    },
    platform,
    onScan() { scans += 1; onScan(); },
  });
  return {
    viewport, session, platform, targets, timers, observers, admissions, target,
    get scans() { return scans; },
    get resets() { return resets; },
    event(node, type) { for (const fn of targets.get(node)?.get(type) || []) fn(); },
    nestedScroll(node) {
      for (let ancestor = node.parentNode; ancestor; ancestor = ancestor.parentNode) {
        for (const fn of scrollCaptures.get(ancestor) || []) fn();
      }
      for (const fn of scrollCaptures.get(platform.window)) fn();
    },
    attribute(node, name, value) {
      node.setAttribute(name, value);
      for (const observer of observers) {
        if (observer.disconnected || !observer.options.attributes) continue;
        let ancestor = node;
        while (ancestor && ancestor !== observer.node) ancestor = ancestor.parentNode;
        if (ancestor) observer.callback([{ type: 'attributes', target: node }]);
      }
    },
    tick(milliseconds) {
      const until = clock + milliseconds;
      for (;;) {
        const next = [...timers.entries()].filter(([, task]) => task.due <= until)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        const [id, task] = next;
        clock = task.due;
        timers.delete(id);
        task.callback();
      }
      clock = until;
    },
    advance() {
      assert.equal(timers.size, 1);
      const [id, task] = timers.entries().next().value;
      timers.delete(id);
      assert.equal(task.delay, 250);
      task.callback();
    },
  };
}

exports.name = 'inline viewport';
exports.tests = [
  {
    name: 'preserves an inline button and protected account link while translating adjacent prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const button = element('button', text('Details'));
      button.setAttribute('type', 'button');
      button.setAttribute('aria-expanded', 'false');
      const account = element('a', text('@dev_1-name'));
      account.setAttribute('href', '/profile');
      const paragraph = element('p', text('See '), button, text(' for '), account);
      document.body.appendChild(paragraph);
      const state = createActiveInlineTranslationState();
      scan(paragraph, state);
      const batch = state.session.takeBatch();
      assert.equal(batch.length, 1);
      const [record] = batch;
      const [action, author] = record.atoms;
      assert.equal(record.template, `See ${action.token} for ${author.token}`);
      state.session.settle(batch, { ok: true, results: [{ id: record.id, disposition: 'apply',
        template: `${author.token}의 ${action.token} 보기` }] });
      assert.equal(paragraph.textContent, '@dev_1-name의 Details 보기');
      assert.equal(paragraph.childNodes[0], account);
      assert.equal(paragraph.childNodes[2], button);
      button.setAttribute('aria-expanded', 'true');
      state.session.restore();
      assert.equal(paragraph.textContent, 'See Details for @dev_1-name');
      assert.equal(paragraph.childNodes[1], button);
      assert.equal(button.getAttribute('aria-expanded'), 'true');
      assert.equal(paragraph.childNodes[3], account);
      assert.equal(account.getAttribute('href'), '/profile');
    },
  },
  {
    name: 'disclosure links alone are controls but adjacent prose and focusable text stay visible to preflight',
    fn() {
      const { document, element, text } = createTestDocument();
      const toggle = element('a', text('Show details'));
      toggle.setAttribute('aria-expanded', 'false');
      const expanded = element('a', text('Hide details'));
      expanded.setAttribute('aria-expanded', 'true');
      const mixed = element('p', text('Check the following details. '), expanded);
      const focusable = element('a', text('The full article is available here.'));
      focusable.setAttribute('href', '/article');
      focusable.setAttribute('tabindex', '0');
      const root = element('div', element('p', toggle), mixed, element('p', focusable));
      document.body.appendChild(root);
      const state = createActiveInlineTranslationState();
      scan(root, state);
      scan(root, state);
      assert.deepEqual(state.session.takeBatch().map(record => record.template), []);
      assert.deepEqual(state.session.outbox.map(item => item.localRejection), [
        { reason: 'interactive_content', tag: 'A' },
        { reason: 'interactive_content', tag: 'A' },
      ]);
      assert.equal(mixed.textContent, 'Check the following details. Hide details');
      assert.equal(focusable.textContent, 'The full article is available here.');
    },
  },
  {
    name: 'submission and rescans skip a link while it controls a popup and readmit its prose once',
    fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('Read the project notes'));
      link.setAttribute('href', '/notes');
      const root = element('div', element('p', link));
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      const idle = f.session.progress();
      try {
        f.viewport.start(root);
        assert.equal(f.session.progress().counts.pending, 1);
        link.setAttribute('aria-haspopup', 'dialog');
        assert.deepEqual(f.session.takeBatch().map(record => record.template), []);
        f.viewport.rescan();
        f.advance();
        assert.deepEqual(f.session.progress(), idle);
        assert.deepEqual(f.session.outbox, []);
        f.attribute(link, 'aria-haspopup', 'false');
        f.advance();
        f.viewport.rescan();
        f.advance();
        assert.equal(f.session.progress().counts.pending, 1);
        const batch = f.session.takeBatch();
        assert.equal(batch.length, 1);
        assert.match(batch[0].template, /Read the project notes/);
        assert.deepEqual(f.session.takeBatch(), []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'control-only UI contributes no work while a lone article link translates and restores',
    fn() {
      const { document, element, text } = createTestDocument();
      const tab = element('a', element('span', text('Recent activity')));
      tab.setAttribute('role', 'tab');
      tab.setAttribute('href', '#activity');
      tab.setAttribute('tabindex', '0');
      const menuItem = element('a', text('Edit preferences'));
      menuItem.setAttribute('role', 'menuitem');
      const controls = element('li', tab, text(' | '), menuItem, element('button', text('Close')));
      const link = element('a', text('Read the installation guide'));
      link.setAttribute('href', '/guide');
      const paragraph = element('p', link);
      const actionLinks = [
        ...['switch', 'checkbox', 'radio', 'menuitemcheckbox', 'menuitemradio'].map(role =>
          ({ role, 'aria-checked': 'false' })),
        { role: 'switch', 'aria-checked': 'false', tabindex: '0' },
        ...['true', 'menu', 'listbox', 'tree', 'grid', 'dialog'].map(value => ({ 'aria-haspopup': value })),
      ].map(attributes => {
        const action = element('a', text('Change preferences'));
        action.setAttribute('href', '#preferences');
        for (const [name, value] of Object.entries(attributes)) action.setAttribute(name, value);
        return element('p', action);
      });
      const root = element('div', controls, ...actionLinks, paragraph);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.session.outbox, []);
        assert.equal(f.session.progress().counts.pending, 1);
        const batch = f.session.takeBatch();
        assert.equal(batch.length, 1);
        const [record] = batch;
        const [anchor] = record.contract.entries;
        assert.equal(record.template, `${anchor.openToken}Read the installation guide${anchor.closeToken}`);
        f.session.settle(batch, { ok: true, results: [{ id: record.id, disposition: 'apply',
          template: `${anchor.openToken}설치 안내서 읽기${anchor.closeToken}` }] });
        assert.equal(paragraph.childNodes[0], link);
        assert.equal(link.textContent, '설치 안내서 읽기');
        assert.equal(link.getAttribute('href'), '/guide');
        f.session.restore();
        assert.equal(paragraph.childNodes[0], link);
        assert.equal(link.textContent, 'Read the installation guide');
        assert.equal(link.getAttribute('href'), '/guide');
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'prunes an SVG outside the HTMLElement hierarchy before reading its children',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('article');
      const svg = { nodeType: 1, tagName: 'svg', isConnected: true };
      let childReads = 0;
      Object.defineProperty(svg, 'childNodes', { get() { childReads++; return []; } });
      root.appendChild(svg);
      const prose = element('p', text('Article notes.'));
      root.appendChild(prose);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, [prose]);
        assert.equal(childReads, 0);
      } finally { f.viewport.stop(); }
    },
  },
  ...['detached', 'moved outside the article'].map(change => ({
    name: `retained continuation skips a pending subtree ${change}`,
    fn() {
      const { document, element, text } = createTestDocument();
      const filler = element('p', ...Array.from({ length: 1201 }, () => text('Hi ')));
      const stale = element('p', text('No longer in the selected article.'));
      const tail = element('p', text('The remaining visible tail.'));
      const root = element('article', filler, stale, tail);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      let outsideReads = 0;
      const getRect = stale.getBoundingClientRect.bind(stale);
      stale.getBoundingClientRect = () => { outsideReads += 1; return getRect(); };
      try {
        f.viewport.start(root);
        f.attribute(root, 'data-updated', 'first invalidation');
        f.advance();
        root.removeChild(stale);
        if (change === 'moved outside the article') document.body.appendChild(stale);
        f.attribute(root, 'data-updated', 'second invalidation');
        f.advance();
        assert.equal(f.admissions.includes(tail), true);
        assert.equal(f.admissions.includes(stale), false);
        assert.equal(outsideReads, 0);
      } finally { f.viewport.stop(); }
    },
  })),
  {
    name: 'admits page prose inside an element whose ID collides with the floating host',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('Page prose with a colliding host ID.'));
      const collision = element('div', paragraph);
      collision.id = 'chrome-ai-translator-inline';
      for (const node of [collision, paragraph]) {
        node.closest = selector => selector === '#chrome-ai-translator-inline' ? collision : null;
      }
      const root = element('article', collision);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.session.takeBatch().map(record => record.template), [
          'Page prose with a colliding host ID.',
        ]);
        assert.equal(collision.parentNode, root);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'finishes a long visible sweep and then finds earlier new prose during continuous mutations',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraphs = Array.from({ length: 3 }, () =>
        element('p', ...Array.from({ length: 1000 }, () => text('Hi '))));
      const tail = element('p', text('The final visible paragraph.'));
      const root = element('article', ...paragraphs, tail);
      document.body.appendChild(root);
      const sent = [];
      const f = scannerFixture(root, undefined, () => {
        const batch = f.session.takeBatch();
        sent.push(...batch.map(record => record.template));
        f.session.settle(batch, { ok: true, results: batch.map(record => ({
          id: record.id, disposition: 'reject', terminalCode: 'protocol.invalid_json',
        })) });
      });
      try {
        f.viewport.start(root);
        let earlier;
        for (let count = 0; count < 20; count += 1) {
          f.attribute(root, 'data-updated', count);
          f.tick(100);
          if (count === 3) {
            earlier = element('p', text('New prose before the existing sweep cursor.'));
            root.insertBefore(earlier, paragraphs[0]);
          }
        }
        assert.equal(sent.includes('The final visible paragraph.'), true);
        assert.equal(sent.includes('New prose before the existing sweep cursor.'), true);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'discovers new prose within the scheduled scan deadline during continuous mutations',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('article', element('p', text('Initial paragraph.')));
      document.body.appendChild(root);
      const sent = [];
      const f = scannerFixture(root, undefined, () => sent.push(...f.session.takeBatch()));
      try {
        f.viewport.start(root);
        const next = element('p', text('New visible paragraph.'));
        root.appendChild(next);
        for (let count = 0; count < 4; count += 1) {
          f.attribute(root, 'data-updated', count);
          f.tick(100);
        }
        assert.equal(f.admissions.includes(next), true);
        assert.deepEqual(sent.map(record => record.template), [
          'Initial paragraph.', 'New visible paragraph.',
        ]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'admits visible Unicode prose while excluding code and punctuation-only blocks',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraphs = [
        '日本語の文章を翻訳します。', 'Русский текст для перевода.',
        'مرحبا بالعالم', '한글 문단을 번역합니다.', 'English prose.',
      ].map(value => element('p', text(value)));
      const code = element('pre', text('日本語のコード'));
      const punctuation = element('p', text('12345 — !!!'));
      const root = element('article', ...paragraphs, code, punctuation);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.session.takeBatch().map(record => record.template), [
          '日本語の文章を翻訳します。', 'Русский текст для перевода.',
          'مرحبا بالعالم', '한글 문단을 번역합니다.', 'English prose.',
        ]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'GitHub issue event and action rows leave nested prose to its own blocks',
    fn() {
      const { document, element, text } = createTestDocument();
      document.location = new URL('https://github.com/org/repo/issues/186#event-1');
      const paragraph = element('p', text('Commit summary.'));
      const event = element('li', element('div', element('svg')),
        element('div', text('added a commit'), paragraph));
      event.setAttribute('data-timeline-event-id', 'event-1');
      const timeline = element('ol', event);
      timeline.setAttribute('id', 'issue-timeline');
      const link = element('a', text('Linked pull request'));
      link.setAttribute('tabindex', '0');
      const action = element('li', link);
      action.setAttribute('data-component', 'ActionList.Item');
      const actions = element('ul', action);
      actions.setAttribute('data-component', 'ActionList');
      const sidebar = element('div', actions);
      sidebar.setAttribute('data-testid', 'issue-viewer-metadata-container');
      const item = element('li', text('Read this step.'));
      item.setAttribute('data-component', 'ActionList.Item');
      const articleList = element('ul', item);
      articleList.setAttribute('data-component', 'ActionList');
      const root = element('main', timeline, sidebar, articleList);
      document.body.appendChild(root);
      const state = createActiveInlineTranslationState();
      scan(root, state);
      assert.deepEqual(state.session.takeBatch().map(record => record.template), ['Commit summary.', 'Read this step.']);
      assert.equal(state.session.outbox.length, 0);

      for (const url of ['https://example.org/org/repo/issues/186', 'https://github.com/org/repo/wiki']) {
        document.location = new URL(url);
        const other = createActiveInlineTranslationState();
        scan(root, other);
        assert.deepEqual(other.session.outbox.map(item => item.localRejection.tag), ['DIV', 'A']);
      }
    },
  },
  {
    name: 'GitHub issue rows changing into events before submission stay out of the batch',
    fn() {
      const { document, element, text } = createTestDocument();
      document.location = new URL('https://github.com/org/repo/issues/42');
      const row = element('li', text('An ordinary item.'));
      const timeline = element('ol', row);
      timeline.setAttribute('id', 'issue-timeline');
      document.body.appendChild(timeline);
      const f = scannerFixture(timeline);
      f.session.selectRoot(timeline, f.viewport.isEligibleElement);
      try {
        f.viewport.start(timeline);
        assert.equal(f.session.progress().counts.pending, 1);
        row.setAttribute('data-timeline-event-id', 'event-2');
        assert.equal(f.session.takeBatch().length, 0);
        assert.equal(f.session.outbox.length, 0);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'admits only own prose through nested DIVs and keeps ambiguous siblings unsupported',
    fn() {
      for (const layout of ['paragraph', 'introduction', 'siblings']) {
        const { document, element, text } = createTestDocument();
        const paragraph = element('p', text('Independent reply.'));
        const inner = element('div', paragraph);
        if (layout !== 'paragraph') inner.insertBefore(text('Introduction.'), paragraph);
        const outer = element('div', text(' '), inner);
        if (layout === 'siblings') outer.appendChild(element('div', text('Other prose.')));
        const block = element('li', outer);
        document.body.appendChild(block);
        const f = scannerFixture(block);
        try {
          f.viewport.start(block);
          const expected = layout === 'introduction' ? ['Introduction.', 'Independent reply.'] : ['Independent reply.'];
          const batch = f.session.takeBatch();
          assert.deepEqual(batch.map(record => record.template), expected, layout);
          assert.equal(f.session.outbox.length, layout === 'siblings' ? 1 : 0);
          if (layout === 'siblings') assert.equal(f.session.outbox[0].code, 'runtime.unsupported_block');
          f.session.settle(batch, { ok: true, results: batch.map(record => ({
            id: record.id, disposition: 'apply', template: record.blockElement === block ? '도입부.' : '답글.',
          })) });
          assert.equal(f.session.progress().counts.translated, expected.length);
          assert.equal(block.textContent, { paragraph: ' 답글.', introduction: ' 도입부.답글.',
            siblings: ' Introduction.답글.Other prose.' }[layout]);
        } finally { f.viewport.stop(); }
      }
    },
  },
  {
    name: 'temporarily hiding an unsupported paragraph or its only prose does not repeat its diagnostic',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', element('custom-layout', text('First unsupported paragraph.')));
      const wrapper = element('span', element('custom-layout', text('Second unsupported paragraph.')));
      const root = element('article', paragraph, element('p', wrapper));
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      try {
        f.viewport.start(root);
        const rejected = f.session.progress();
        assert.equal(rejected.counts.unsupported, 2);
        assert.equal(f.session.outbox.splice(0).length, 2);
        for (const computedStyle of [{ display: 'none' }, { display: 'block' }, { visibility: 'hidden' }, {}]) {
          for (const node of [paragraph, wrapper]) {
            node.computedStyle = computedStyle;
            f.attribute(node, 'class', 'changed');
          }
          f.advance();
          assert.deepEqual(f.session.progress(), rejected);
        }
        assert.deepEqual(f.session.outbox, []);
        assert.deepEqual(f.session.progress(), rejected);
        assert.deepEqual(f.session.takeBatch(), []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'hidden empty markers, controls and Block Children do not keep obsolete rejections alive',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', element('custom-layout', text('Initially unsupported.')));
      const layout = element('li', element('custom-layout', text('Another rejected block.')));
      const root = element('article', paragraph, layout);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      const idle = f.session.progress();
      try {
        f.viewport.start(root);
        assert.equal(f.session.outbox.splice(0).length, 2);
        const marker = element('span');
        marker.hidden = true;
        paragraph.replaceChildren(element('button', text('Close')), marker);
        const wide = element('span', ...Array.from({ length: 4096 }, () => text(' ')), text('Still possible prose.'));
        wide.hidden = true;
        layout.replaceChildren(wide);
        f.viewport.rescan();
        f.advance();
        assert.equal(f.session.progress().counts.unsupported, 1);
        layout.hidden = true;
        layout.replaceChildren(element('div', element('p', text('Independent paragraph.')),
          element('button', text('Cancel'))));
        f.viewport.rescan();
        f.advance();
        assert.deepEqual(f.session.progress(), idle);
        assert.deepEqual(f.session.outbox, []);
        assert.deepEqual(f.session.takeBatch(), []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'rescans clear unsupported layout and control records while retaining offscreen prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const layout = element('li', element('div', text('First part.')), element('div', text('Other part.')));
      const action = element('a', text('Toggle notifications'));
      action.setAttribute('href', '#notifications');
      action.setAttribute('tabindex', '0');
      const offscreen = element('custom-layout', text('Still unsupported.'));
      const root = element('article', layout, element('p', action), element('p', offscreen));
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      const idle = f.session.progress();
      try {
        f.viewport.start(root);
        assert.equal(f.session.progress().counts.unsupported, 3);
        assert.equal(f.session.outbox.splice(0).length, 3);
        layout.replaceChildren(element('div', element('div', element('p', text('Independent reply.')))));
        offscreen.rect = { top: 900, bottom: 940, left: 0, right: 100, width: 100, height: 40 };
        f.viewport.rescan();
        f.advance();
        assert.equal(f.session.progress().counts.unsupported, 2);
        f.attribute(action, 'role', 'switch');
        f.advance();
        assert.deepEqual(f.session.progress().counts, { ...idle.counts, unsupported: 1, pending: 1 });
        assert.deepEqual(f.session.takeBatch().map(record => record.template), ['Independent reply.']);
        offscreen.textContent = 'npm install';
        f.viewport.rescan();
        f.advance();
        assert.deepEqual(f.session.progress(), { counts: { ...idle.counts, pending: 1 }, reason: '' });
        assert.deepEqual(f.session.outbox, []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'discovers mise recipe step prose with independent heading and paragraph admission',
    fn() {
      const { block, heading, paragraph, code } = createMiseRecipeFixture();
      const f = scannerFixture(block);
      try {
        f.viewport.start(block);
        assert.deepEqual(f.admissions, [block, heading, paragraph]);
        const records = f.session.takeBatch();
        assert.deepEqual(records.map((record) => record.blockElement), [block, heading, paragraph]);
        assert.match(records[0].template, /Step 1/);
        assert.deepEqual(records.slice(1).map((record) => record.template), [
          'Install mise', 'On macOS or Linux, install mise.',
        ]);
        for (const record of records) assert.doesNotMatch(record.template, /mise use node@24|v24\.x\.x/);
        assert.equal(code.textContent, '$ mise use node@24v24.x.x');
        assert.equal(f.session.progress().counts.unsupported, 0);
        assert.equal(f.session.progress().counts.failed, 0);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'invalidates continuation when an attribute reveals earlier prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const revealed = element('p', text('Revealed paragraph.'));
      revealed.computedStyle = { display: 'none' };
      const filler = element('p', ...Array.from({ length: 1200 }, () => text('Hi ')));
      const tail = element('p', text('Final paragraph.'));
      const root = element('div', revealed, filler, tail);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.equal(f.admissions.includes(revealed), false);
        revealed.computedStyle = {};
        f.attribute(revealed, 'class', 'visible');
        f.advance();
        assert.equal(f.admissions.includes(revealed), true);
        f.advance();
        assert.deepEqual(f.session.takeBatch().map(record => record.template), [
          'Revealed paragraph.', 'Hi '.repeat(1200), 'Final paragraph.',
        ]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'a newly revealed block precedes a pending later block beyond the scan boundary',
    fn() {
      const { document, element, text } = createTestDocument();
      const revealed = element('p', ...Array.from({ length: 1201 }, () => text('Hi ')));
      revealed.computedStyle = { display: 'none' };
      const later = element('p', text('Already pending.'));
      const root = element('div', revealed, later);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, [later]);
        revealed.computedStyle = {};
        f.attribute(revealed, 'class', 'visible');
        f.advance();
        assert.equal(f.admissions.at(-1) === revealed, true);
        assert.equal(f.timers.size, 1);
        assert.deepEqual(f.session.takeBatch().map(record => record.blockElement === revealed), [true, false]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'applies the collected cache batch before restarting invalidated traversal',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraphs = ['First paragraph.', 'Second paragraph.', 'Third paragraph.']
        .map(value => element('p', text(value)));
      const originals = paragraphs.map(block => [...block.childNodes]);
      const root = element('div', ...paragraphs);
      document.body.appendChild(root);
      const session = createActiveInlineTranslationState().session;
      const records = paragraphs.map(block => session.admit(block));
      session.settle(session.takeBatch(), { ok: true, results: records.map(record => ({
        id: record.id, disposition: 'apply', template: '저장된 문단.',
      })) });
      session.restore();
      session.begin({});
      const f = scannerFixture(root, session);
      for (const block of paragraphs) {
        const replaceChildren = block.replaceChildren.bind(block);
        block.replaceChildren = (...nodes) => {
          replaceChildren(...nodes);
          f.observers[0].records.push({ type: 'childList', target: block });
        };
      }
      try {
        f.viewport.start(root);
        assert.equal(session.progress().counts.translated, 3);
        assert.equal(f.timers.size, 1);
        f.advance();
        assert.equal(f.timers.size, 0);
        assert.deepEqual(session.takeBatch(), []);
        session.restore();
        paragraphs.forEach((block, index) => assert.deepEqual(block.childNodes, originals[index]));
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'rediscovers newly visible prose after a descendant scroll without bubbling',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('Newly visible nested prose.'));
      const scroller = element('div', paragraph);
      const root = element('div', scroller);
      paragraph.rect = { top: 1000, bottom: 1024, left: 10, right: 300, width: 290, height: 24 };
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, []);
        paragraph.rect = { top: 20, bottom: 44, left: 10, right: 300, width: 290, height: 24 };
        f.nestedScroll(scroller);
        f.advance();
        assert.deepEqual(f.session.takeBatch().map(record => record.template), ['Newly visible nested prose.']);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'stops stale candidate application when an earlier cache hit moves prose outside the root',
    fn() {
      const { document, element, text } = createTestDocument();
      const cached = element('p', text('Cached paragraph.'));
      const moved = element('p', text('Moved paragraph.'));
      const root = element('div', cached, moved);
      document.body.appendChild(root);
      const session = createActiveInlineTranslationState().session;
      const first = session.admit(cached);
      const second = session.admit(moved);
      session.settle(session.takeBatch(), { ok: true, results: [
        { id: first.id, disposition: 'apply', template: '저장된 문단.' },
        { id: second.id, disposition: 'apply', template: '이동한 문단.' },
      ] });
      session.restore();
      session.begin({});
      const f = scannerFixture(root, session);
      const replaceChildren = cached.replaceChildren.bind(cached);
      cached.replaceChildren = (...nodes) => {
        replaceChildren(...nodes);
        document.body.appendChild(moved);
        f.observers[0].records.push({ type: 'childList', target: root });
      };
      try {
        f.viewport.start(root);
        while (f.timers.size) f.advance();
        assert.equal(cached.textContent, '저장된 문단.');
        assert.equal(moved.textContent, 'Moved paragraph.');
        assert.equal(session.progress().counts.translated, 1);
        assert.deepEqual(session.takeBatch(), []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'retains the pending scan deadline when nested scroll invalidates continuation',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('p', ...Array.from({ length: 1201 }, () => text('Hi ')));
      const parent = element('div', root);
      parent.clientHeight = 100;
      parent.scrollHeight = 400;
      parent.computedStyle = { overflowY: 'auto' };
      document.body.appendChild(parent);
      const f = scannerFixture(root);
      document.createRange = () => ({
        selectNodeContents() {},
        getBoundingClientRect: () => root.getBoundingClientRect(),
        getClientRects: () => [root.getBoundingClientRect()],
      });
      f.target(parent);
      try {
        f.viewport.start(root);
        const pending = [...f.timers.entries()];
        f.event(parent, 'scroll');
        assert.equal(f.scans, 1);
        assert.deepEqual([...f.timers.entries()], pending);
        f.advance();
        f.advance();
        assert.equal(f.scans, 3);
        assert.equal(f.session.progress().counts.pending, 1);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'invalidates continuation when cache application replaces pending DOM',
    fn() {
      const { document, element, text } = createTestDocument();
      const cached = element('p', text('Cached paragraph.'));
      const filler = element('p', ...Array.from({ length: 1200 }, () => text('Hi ')));
      const oldTail = element('p', text('Removed paragraph.'));
      const replacement = element('p', text('New paragraph before the continuation.'));
      const root = element('div', cached, filler, oldTail);
      document.body.appendChild(root);
      const original = [...cached.childNodes];
      const session = createActiveInlineTranslationState().session;
      const record = session.admit(cached);
      session.settle(session.takeBatch(), { ok: true,
        results: [{ id: record.id, disposition: 'apply', template: '저장된 문단.' }] });
      session.restore();
      session.begin({});
      const f = scannerFixture(root, session);
      const replaceChildren = cached.replaceChildren.bind(cached);
      let replaced = false;
      cached.replaceChildren = (...nodes) => {
        replaceChildren(...nodes);
        if (replaced) return;
        replaced = true;
        root.removeChild(filler);
        root.removeChild(oldTail);
        root.insertBefore(replacement, cached);
        f.observers[0].records.push({ type: 'childList', target: root });
      };
      try {
        f.viewport.start(root);
        while (f.timers.size) f.advance();
        assert.deepEqual(session.takeBatch().map(item => item.template), [
          'New paragraph before the continuation.',
        ]);
        assert.equal(session.progress().counts.translated, 1);
        session.restore();
        assert.deepEqual(cached.childNodes, original);
        assert.equal(replacement.textContent, 'New paragraph before the continuation.');
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'collects the synchronous viewport before applying cached translations',
    fn() {
      const { document, element, text } = createTestDocument();
      const cached = element('p', text('Cached paragraph.'));
      const fresh = element('p', text('Fresh paragraph.'));
      const root = element('div', cached, fresh);
      document.body.appendChild(root);
      const original = [...cached.childNodes];
      const session = createActiveInlineTranslationState().session;
      const record = session.admit(cached);
      session.settle(session.takeBatch(), { ok: true,
        results: [{ id: record.id, disposition: 'apply', template: '저장된 문단.' }] });
      session.restore();
      session.begin({});
      const f = scannerFixture(root, session);
      const seenDuringDiscovery = [];
      document.createRange = () => {
        let node;
        return {
          selectNodeContents(value) { node = value; },
          getBoundingClientRect() {
            if (node === fresh.childNodes[0]) seenDuringDiscovery.push(cached.textContent);
            return node.parentElement.getBoundingClientRect();
          },
          detach() {},
        };
      };
      try {
        f.viewport.start(root);
        assert.deepEqual(seenDuringDiscovery, ['Cached paragraph.']);
        assert.equal(cached.textContent, '저장된 문단.');
        assert.deepEqual(session.takeBatch().map(item => item.template), ['Fresh paragraph.']);
        session.restore();
        assert.deepEqual(cached.childNodes, original);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'shares style reads within one scan and refreshes them when the viewport changes',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('Read '), element('em', text('these notes')), text(' carefully.'));
      const root = element('div', paragraph);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      const reads = new Map();
      let rectReads = 0;
      const getRect = paragraph.getBoundingClientRect.bind(paragraph);
      paragraph.getBoundingClientRect = () => { rectReads += 1; return getRect(); };
      const getStyle = f.platform.window.getComputedStyle;
      f.platform.window.getComputedStyle = node => {
        reads.set(node, (reads.get(node) || 0) + 1);
        return getStyle(node);
      };
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, [paragraph]);
        assert.equal(reads.get(paragraph), 2, 'discovery and Session eligibility each share their style reads');
        assert.equal(rectReads, 3, 'discovery, Session eligibility and serialization each read the rectangle');
        reads.clear();
        paragraph.computedStyle = { display: 'none' };
        f.event(f.platform.window, 'scroll');
        f.advance();
        assert.equal(reads.get(paragraph), 1);
        assert.deepEqual(f.admissions, [paragraph], 'the later scan must skip the newly hidden paragraph');
        assert.deepEqual(f.session.takeBatch(), [], 'submission rechecks the admitted paragraph');
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'continues a long DOM without re-reading its already visited prefix',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraphs = Array.from({ length: 4800 }, () => element('p', text('Visible prose.')));
      const root = element('div', ...paragraphs);
      document.body.appendChild(root);
      let childReads = 0;
      const children = new Proxy(root.childNodes, { get(list, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) childReads += 1;
        return Reflect.get(list, key);
      } });
      let expansions = 0;
      Object.defineProperty(root, 'childNodes', { get() { expansions += 1; return children; } });
      const f = scannerFixture(root);
      let styles = 0;
      let rects = 0;
      const getStyle = f.platform.window.getComputedStyle;
      f.platform.window.getComputedStyle = node => { styles += 1; return getStyle(node); };
      for (const node of [document.body, root, ...paragraphs]) {
        const getRect = node.getBoundingClientRect.bind(node);
        node.getBoundingClientRect = () => { rects += 1; return getRect(); };
      }
      try {
        f.viewport.start(root);
        assert.ok(childReads <= 1200, 'the first scan must not enumerate all siblings');
        for (let index = 0; f.timers.size && index < 9; index += 1) f.advance();
        assert.equal(f.timers.size, 0, 'the long DOM must finish within the expected number of scans');
        console.log('VIEWPORT_WORK ' + JSON.stringify({ fixture: '4800-visible-paragraphs',
          viewport: [500, 300], scans: f.scans, expansions, styles, rects }));
        assert.equal(f.admissions.length, paragraphs.length);
        assert.ok(f.admissions.every((block, index) => block === paragraphs[index]));
        assert.equal(f.scans, 9);
        assert.equal(expansions, 1, 'continuation must retain its pending traversal');
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'skips CSS-hidden headings and ancestors before admission and discovers revealed prose',
    fn() {
      const { document, element, text } = createTestDocument();
      const heading = element('h2', text('Repository navigation'));
      heading.computedStyle = { clip: 'rect(0px, 0px, 0px, 0px)', overflow: 'hidden' };
      heading.rect = { top: 20, bottom: 21, left: 10, right: 11, width: 1, height: 1 };
      const hiddenParent = element('div', element('p', text('Hidden navigation prose.')));
      hiddenParent.computedStyle = { clipPath: 'inset(50%)', overflow: 'hidden' };
      hiddenParent.rect = { ...heading.rect };
      const visible = element('p', text('Visible release notes.'));
      const root = element('div', heading, hiddenParent, visible);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, [visible]);
        assert.equal(f.session.progress().counts.unsupported, 0);
        assert.equal(f.session.progress().counts.failed, 0);
        heading.computedStyle = {};
        hiddenParent.computedStyle = {};
        f.viewport.rescan();
        f.advance();
        assert.ok(f.admissions.includes(heading));
        assert.ok(f.admissions.includes(hiddenParent.childNodes[0]));
        assert.equal(f.session.progress().counts.unsupported, 0);
        assert.equal(f.session.progress().counts.failed, 0);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'wholly hidden prose is neither sent nor counted whichever way it is hidden',
    fn() {
      const style = computedStyle => node => { node.computedStyle = computedStyle; };
      const outcome = (place, hide, reshow) => {
        const { document, element, text } = createTestDocument();
        const paragraph = element('p', text('Paragraph under test.'));
        const section = element('section', paragraph);
        const root = element('div', section, element('p', text('Visible control.')));
        document.body.appendChild(root);
        hide(place === 'self' ? paragraph : section);
        if (reshow) paragraph.computedStyle = reshow;
        const { session } = createActiveInlineTranslationState();
        scan(root, { session });
        const sent = session.takeBatch().map(record => record.template);
        assert.ok(sent.includes('Visible control.'));
        sent.splice(sent.indexOf('Visible control.'), 1);
        const { unsupported } = session.progress().counts;
        assert.equal(session.outbox.length, unsupported);
        return sent.length ? 'sent' : unsupported ? 'unsupported' : 'skipped';
      };
      for (const [label, hide, self, ancestor] of [
        ['hidden', node => { node.hidden = true; }, 'skipped', 'skipped'],
        ['aria-hidden="true"', node => node.setAttribute('aria-hidden', 'true'), 'skipped', 'skipped'],
        ['aria-hidden="TRUE"', node => node.setAttribute('aria-hidden', 'TRUE'), 'skipped', 'skipped'],
        ['display', style({ display: 'none' }), 'skipped', 'skipped'],
        ['opacity', style({ opacity: '0' }), 'skipped', 'skipped'],
        ['content-visibility', style({ contentVisibility: 'hidden' }), 'skipped', 'skipped'],
        ['content-visibility on a table row', style({ contentVisibility: 'hidden', display: 'table-row' }), 'sent', 'sent'],
        ['empty inset', style({ clipPath: 'inset(50%)' }), 'skipped', 'skipped'],
        ['rounded inset', style({ clipPath: 'inset(0px round 8px)' }), 'sent', 'sent'],
        ['partial inset', style({ clipPath: 'inset(0px 5% 0px 0px)' }), 'sent', 'sent'],
        ['length inset', style({ clipPath: 'inset(5px)' }), 'unsupported', 'sent'],
        ['circle', style({ clipPath: 'circle(0px at 50% 50%)' }), 'unsupported', 'sent'],
        ['empty polygon', style({ clipPath: 'polygon(0px 0px)' }), 'unsupported', 'sent'],
        ['visibility: hidden', style({ visibility: 'hidden' }), 'skipped', 'skipped'],
        ['visibility: collapse', style({ visibility: 'collapse' }), 'skipped', 'skipped'],
        ['font-size', style({ fontSize: '0px' }), 'skipped', 'skipped'],
      ]) {
        assert.equal(outcome('self', hide), self, `${label} on the paragraph`);
        assert.equal(outcome('ancestor', hide), ancestor, `${label} on an ancestor`);
      }
      const reshow = { visibility: 'visible', fontSize: '16px' };
      assert.equal(outcome('ancestor', style({ visibility: 'hidden' }), reshow), 'sent');
      assert.equal(outcome('ancestor', style({ visibility: 'collapse' }), reshow), 'sent');
      assert.equal(outcome('ancestor', style({ fontSize: '0px' }), reshow), 'sent');
      assert.equal(outcome('ancestor', style({ visibility: 'collapse', display: 'table-row' }), reshow), 'skipped');
    },
  },
  {
    name: 'prose shown again under a hidden ancestor stays out while an ancestor clip cannot be judged',
    fn() {
      const reshow = { visibility: 'visible' };
      const unknown = ['circle(0px at 50% 50%)', 'polygon(0px 0px)', 'inset(5px)'].map(clipPath => ({ clipPath }));
      const legacy = { position: 'absolute', clip: 'rect(0px, 0px, 0px, 0px)' };
      const fixture = styles => {
        const { document, element, text } = createTestDocument();
        const paragraph = element('p', text('Paragraph under test.'));
        paragraph.computedStyle = reshow;
        const [outer, middle, inner] = ['section', 'section', 'section'].map(tag => element(tag));
        inner.appendChild(paragraph);
        middle.appendChild(inner);
        outer.appendChild(middle);
        [outer, middle, inner].forEach((node, index) => { node.computedStyle = styles[index]; });
        const root = element('div', outer, element('p', text('Visible control.')));
        document.body.appendChild(root);
        const f = scannerFixture(root);
        f.session.selectRoot(root, f.viewport.isEligibleElement);
        f.viewport.start(root);
        while (f.timers.size) f.advance();
        return { f, outer, middle, inner, paragraph };
      };
      const sent = f => f.session.takeBatch().map(record => record.template).sort();
      const control = ['Visible control.'];
      const both = ['Paragraph under test.', 'Visible control.'];
      for (const visibility of ['hidden', 'collapse']) {
        for (const clip of [...unknown, legacy]) {
          const label = `${visibility} ${JSON.stringify(clip)}`;
          for (const styles of [[clip, { visibility }, {}], [{ visibility }, clip, {}], [{ visibility }, {}, clip],
            [{ visibility, ...clip }, {}, {}]]) {
            const { f } = fixture(styles);
            assert.deepEqual(sent(f), control, `${label} ${JSON.stringify(styles)}`);
            assert.equal(f.session.progress().counts.unsupported, 0, label);
          }
          assert.deepEqual(sent(fixture([clip, {}, {}]).f), both, `${label} without a hidden ancestor`);
          const queued = fixture([{ visibility }, {}, {}]);
          assert.equal(queued.f.session.progress().counts.pending, 2, label);
          queued.inner.computedStyle = clip;
          assert.deepEqual(sent(queued.f), control, `${label} before submission`);
        }
        for (const styles of [[{ visibility }, { clipPath: 'inset(0px round 8px)' }, {}],
          [{ visibility }, { clipPath: 'circle(0px at 50% 50%)', display: 'contents' }, {}],
          [{ visibility }, { clip: 'rect(auto, auto, auto, auto)', position: 'absolute' }, {}],
          [{ visibility }, { clip: 'rect(0px, 0px, 0px, 0px)', position: 'static' }, {}]]) {
          assert.deepEqual(sent(fixture(styles).f), both, JSON.stringify(styles));
        }
      }
      assert.deepEqual(sent(fixture([{ fontSize: '0px' }, unknown[0], { fontSize: '16px' }]).f), both);
      const own = fixture([{ visibility: 'hidden' }, {}, {}]);
      own.paragraph.computedStyle = { ...reshow, ...unknown[0] };
      own.f.attribute(own.paragraph, 'class', 'clipped');
      while (own.f.timers.size) own.f.advance();
      assert.equal(own.f.session.progress().counts.unsupported, 1, 'a clip on the paragraph itself is still reported');
    },
  },
  {
    name: 'a large hidden menu is searched within the scan limit without holding back the prose after it',
    fn() {
      const { document, element, text } = createTestDocument();
      const shown = element('p', text('Shown again inside the menu.'));
      shown.computedStyle = { visibility: 'visible' };
      const menu = element('div', ...Array.from({ length: 2500 }, () => element('li', text('Menu entry.'))), shown);
      menu.computedStyle = { visibility: 'hidden' };
      const later = element('p', text('Opened later.'));
      later.computedStyle = { display: 'none' };
      const root = element('div', menu, element('p', text('After the menu.')), later);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.session.selectRoot(root, f.viewport.isEligibleElement);
      let styles = 0;
      const getStyle = f.platform.window.getComputedStyle;
      f.platform.window.getComputedStyle = node => { styles += 1; return getStyle(node); };
      const sent = () => {
        if (!f.viewport.canDispatch()) return null;
        const batch = f.session.takeBatch();
        f.session.settle(batch, null);
        return batch.map(record => record.template);
      };
      const step = () => {
        styles = 0;
        f.advance();
        assert.ok(styles <= 1250, `one scan read ${styles} styles`);
        return sent();
      };
      try {
        f.viewport.start(root);
        assert.ok(styles <= 1250);
        assert.deepEqual(sent(), ['After the menu.']);
        assert.deepEqual(step(), []);
        later.computedStyle = {};
        f.attribute(later, 'class', 'open');
        assert.deepEqual(step(), ['Opened later.'], 'a change during the menu search is not kept waiting');
        root.appendChild(element('p', text('Added during the search.')));
        f.viewport.rescan();
        assert.deepEqual(step(), ['Added during the search.'], 'a requested rescan is not kept waiting');
        assert.deepEqual([step(), step(), step(), step()], [[], [], [], ['Shown again inside the menu.']]);
        assert.equal(f.timers.size, 0);
        assert.equal(f.session.progress().counts.unsupported, 0);
        assert.deepEqual(f.session.outbox, []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'a corrected paragraph inside a hidden menu is sent however the menu search is interrupted',
    fn() {
      const interruptions = {
        scroll: f => f.event(f.platform.window, 'scroll'),
        resize: f => f.event(f.platform.window, 'resize'),
        rescan: f => f.viewport.rescan(),
        attribute: (f, other) => f.attribute(other, 'class', 'edited'),
        childList: (f, other) => f.observers[0].callback([{ type: 'childList', target: other }]),
        'change delivered during the scan': (f, other) => f.observers[0].records.push({ type: 'childList', target: other }),
      };
      for (const [name, interrupt] of Object.entries(interruptions)) {
        for (const request of ['attribute', 'rescan']) {
          for (const scansBefore of [1, 2, 3]) {
            const label = `${name} after ${scansBefore} scans, ${request} request`;
            const { document, element, text } = createTestDocument();
            const filler = count => Array.from({ length: count }, () => element('i'));
            const paragraph = element('p', text('Prose in a menu.'));
            paragraph.computedStyle = { visibility: 'visible' };
            paragraph.setAttribute('tabindex', '0');
            const menu = element('section', ...filler(2500), paragraph);
            menu.computedStyle = { visibility: 'hidden' };
            const other = element('div');
            const root = element('article', menu, other, ...filler(1200));
            document.body.appendChild(root);
            const f = scannerFixture(root);
            f.session.selectRoot(root, f.viewport.isEligibleElement);
            const settle = () => {
              for (let scans = 0; f.timers.size; scans += 1) {
                assert.ok(scans < 12, `${label} keeps scanning`);
                f.advance();
              }
            };
            try {
              f.viewport.start(root);
              settle();
              assert.equal(f.session.isUnsupportedBlock(paragraph), true, label);
              if (request === 'attribute') f.attribute(paragraph, 'tabindex', '-1');
              else {
                paragraph.setAttribute('tabindex', '-1');
                f.viewport.rescan();
              }
              for (let scans = 0; scans < scansBefore; scans += 1) f.advance();
              interrupt(f, other);
              settle();
              assert.equal(f.session.isUnsupportedBlock(paragraph), false, label);
              assert.deepEqual(f.session.takeBatch().map(record => record.template), ['Prose in a menu.'], label);
              const visits = f.admissions.length;
              f.attribute(other, 'class', 'later');
              settle();
              assert.ok(f.admissions.length <= visits + 1, `${label} returns to ordinary scans`);
            } finally { f.viewport.stop(); }
          }
        }
      }
    },
  },
  {
    name: 'prose mixed with hidden text stays rejected while text an ineffective style leaves visible is sent',
    fn() {
      for (const [label, computedStyle, unsupported] of [
        ['visibility: collapse', { visibility: 'collapse' }, 1],
        ['font-size: 0', { fontSize: '0px' }, 1],
        ['effective content-visibility', { contentVisibility: 'hidden', display: 'inline-block' }, 1],
        ['ineffective content-visibility', { contentVisibility: 'hidden', display: 'inline' }, 0],
      ]) {
        const { document, element, text } = createTestDocument();
        const styled = element('em', text('styled words'));
        styled.computedStyle = computedStyle;
        const own = element('p', element('em', text('Only styled words.')));
        own.childNodes[0].computedStyle = computedStyle;
        const root = element('div', element('p', text('Visible prose with '), styled, text('.')), own);
        document.body.appendChild(root);
        const { session } = createActiveInlineTranslationState();
        scan(root, { session });
        assert.equal(session.takeBatch().length, unsupported ? 0 : 2, label);
        assert.equal(session.progress().counts.unsupported, unsupported, label);
        assert.deepEqual(session.outbox.map(item => item.localRejection),
          unsupported ? [{ reason: 'hidden_content', tag: 'EM' }] : [], label);
      }
      for (const computedStyle of [{ visibility: 'hidden' }, { visibility: 'collapse' }, { fontSize: '0px' }]) {
        const { document, element, text } = createTestDocument();
        const shown = element('em', text('Only this child shows.'));
        shown.computedStyle = { visibility: 'visible', fontSize: '16px' };
        const paragraph = element('p', shown);
        paragraph.computedStyle = computedStyle;
        document.body.appendChild(paragraph);
        const { session } = createActiveInlineTranslationState();
        scan(paragraph, { session });
        const batch = session.takeBatch();
        assert.equal(batch.length, 1);
        const [{ openToken, closeToken }] = batch[0].contract.entries;
        assert.deepEqual(batch.map(record => record.template), [`${openToken}Only this child shows.${closeToken}`]);
        assert.equal(session.progress().counts.unsupported, 0);
        session.settle(batch, { ok: true, results: [{ id: batch[0].id, disposition: 'apply',
          template: `${openToken}이 자식만 보입니다.${closeToken}` }] });
        assert.equal(shown.textContent, '이 자식만 보입니다.');
        session.restore();
        assert.equal(shown.textContent, 'Only this child shows.');
        paragraph.appendChild(text('Hidden words.'));
        const mixed = createActiveInlineTranslationState();
        scan(paragraph, mixed);
        assert.deepEqual(mixed.session.takeBatch(), []);
        assert.equal(mixed.session.progress().counts.unsupported, 1);
      }
    },
  },
  {
    name: 'judging zero-size prose does not read the rest of a wide paragraph',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', ...Array.from({ length: 10 }, () => text('Zero-size words.')),
        ...Array.from({ length: 5000 }, () => element('span')));
      paragraph.computedStyle = { fontSize: '0px' };
      document.body.appendChild(paragraph);
      let reads = 0;
      Object.defineProperty(paragraph.childNodes.at(-1), 'textContent', { get() { reads += 1; return ''; } });
      const f = scannerFixture(paragraph);
      try {
        f.viewport.start(paragraph);
        assert.equal(reads, 0);
        assert.deepEqual(f.admissions, []);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'a queued paragraph hidden before submission is not sent and registers again once shown',
    fn() {
      for (const computedStyle of [{ contentVisibility: 'hidden' }, { visibility: 'hidden' }, { visibility: 'collapse' },
        { fontSize: '0px' }]) {
        const label = JSON.stringify(computedStyle);
        const { document, element, text } = createTestDocument();
        const section = element('section', element('p', text('Expandable prose.')));
        const root = element('div', section);
        document.body.appendChild(root);
        const f = scannerFixture(root);
        f.session.selectRoot(root, f.viewport.isEligibleElement);
        const idle = f.session.progress();
        try {
          f.viewport.start(root);
          assert.equal(f.session.progress().counts.pending, 1, label);
          section.computedStyle = computedStyle;
          assert.deepEqual(f.session.takeBatch(), [], label);
          f.viewport.rescan();
          f.advance();
          assert.deepEqual(f.session.progress(), idle, label);
          assert.deepEqual(f.session.outbox, [], label);
          section.computedStyle = {};
          f.viewport.rescan();
          f.advance();
          assert.deepEqual(f.session.takeBatch().map(record => record.template), ['Expandable prose.'], label);
        } finally { f.viewport.stop(); }
      }
    },
  },
  {
    name: 'a translation hidden through a restart waits for Original text and is reused once shown',
    fn() {
      for (const computedStyle of [{ contentVisibility: 'hidden' }, { visibility: 'hidden' }, { visibility: 'collapse' },
        { fontSize: '0px' }]) {
        const label = JSON.stringify(computedStyle);
        const { document, element, text } = createTestDocument();
        const paragraph = element('p', text('Expandable prose.'));
        const section = element('section', paragraph);
        const root = element('div', section);
        document.body.appendChild(root);
        const { session } = createActiveInlineTranslationState();
        scan(root, { session });
        const batch = session.takeBatch();
        session.settle(batch, { ok: true, results: [{ id: batch[0].id, disposition: 'apply', template: '펼치는 글입니다.' }] });
        session.stop();
        section.computedStyle = computedStyle;
        session.begin({});
        scan(root, { session });
        assert.deepEqual(session.takeBatch(), [], label);
        section.computedStyle = {};
        scan(root, { session });
        assert.deepEqual(session.takeBatch(), [], label);
        assert.equal(session.progress().counts.translated, 1, label);
        section.computedStyle = computedStyle;
        session.restore();
        assert.equal(session.pendingRestoreCount, 1, label);
        assert.equal(paragraph.textContent, '펼치는 글입니다.', label);
        section.computedStyle = {};
        session.restore();
        assert.equal(session.pendingRestoreCount, 0, label);
        assert.equal(paragraph.textContent, 'Expandable prose.', label);
      }
    },
  },
  {
    name: 'collects visible paragraphs under boxless and non-hiding styled ancestors',
    fn() {
      for (const style of [
        { display: 'contents', overflow: 'hidden' },
        { overflow: 'visible' },
        { fontSize: '0px' },
        { clipPath: 'inset(0px)' },
      ]) {
        const { document, element, text } = createTestDocument();
        const paragraph = element('p', text('Visible release notes.'));
        paragraph.computedStyle = { fontSize: '16px' };
        const root = element('div', paragraph);
        root.computedStyle = style;
        if (style.display || style.overflow === 'visible') {
          root.rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
        }
        document.body.appendChild(root);
        const f = scannerFixture(root);
        try {
          f.viewport.start(root);
          assert.deepEqual(f.admissions, [paragraph], JSON.stringify(style));
          assert.equal(f.session.progress().counts.unsupported, 0);
          assert.equal(f.session.progress().counts.failed, 0);
        } finally { f.viewport.stop(); }
      }
    },
  },
  {
    name: 'does not read ancestor textContent while discovering paragraphs',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraphs = Array.from({ length: 100 }, () => element('p', text('Visible prose.')));
      const root = element('div', ...paragraphs);
      document.body.appendChild(root);
      let reads = 0;
      for (const ancestor of [root, document.body]) {
        Object.defineProperty(ancestor, 'textContent', {
          get() { reads += 1; return paragraphs.map(p => p.textContent).join(''); },
        });
      }
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions, paragraphs);
        assert.equal(reads, 0);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'collects data-as paragraphs once and preserves inline elements through apply and restore',
    fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('the guide'));
      link.setAttribute('href', '/guide');
      const emphasis = element('em', text('carefully'));
      const code = element('code', text('/advisor'));
      const block = element('span', text('Read '), link, text(' '), emphasis, text(' before using '), code, text('.'));
      block.setAttribute('data-as', 'p');
      const root = element('div', block);
      document.body.appendChild(root);
      const original = [...block.childNodes];
      const originalText = block.textContent;
      const state = createActiveInlineTranslationState();
      const records = scan(root, state);
      assert.equal(records.length, 1);
      const [record] = records;
      assert.deepEqual(scan(root, state), []);
      assert.equal(state.session.progress().counts.pending, 1);
      const [anchor, em, atom] = record.contract.entries;
      const translated = `${atom.token} 사용 전에 ${em.openToken}주의 깊게${em.closeToken} ${anchor.openToken}안내서${anchor.closeToken}를 읽으세요.`;
      state.session.settle(state.session.takeBatch(), { ok: true, results: [{ id: record.id, disposition: 'apply', template: translated }] });
      assert.equal(state.session.progress().counts.translated, 1);
      assert.equal(block.textContent, '/advisor 사용 전에 주의 깊게 안내서를 읽으세요.');
      assert.equal(block.childNodes[0], code);
      assert.equal(link.parentNode, block);
      assert.equal(emphasis.parentNode, block);
      assert.equal(link.getAttribute('href'), '/guide');
      assert.equal(block.getAttribute('data-as'), 'p');
      state.session.restore();
      assert.deepEqual(block.childNodes, original);
      assert.equal(block.textContent, originalText);
    },
  },
  {
    name: 'keeps data-as paragraph scope and existing local preflight rejections',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = (...children) => {
        const node = element('span', ...children);
        node.setAttribute('data-as', 'p');
        return node;
      };
      const ordinary = element('p', text('An ordinary paragraph stays supported.'));
      const unsupported = [element('div', text('Not a paragraph.')), element('span', text('Not a paragraph.'))];
      for (const [tag, value] of [['div', 'p'], ['span', 'div'], ['span', 'P'], ['span', ' p ']]) {
        const node = element(tag, text('Not a supported paragraph marker.'));
        node.setAttribute('data-as', value);
        unsupported.push(node);
      }
      const hidden = element('span', text('Hidden prose must not be sent.'));
      hidden.hidden = true;
      const editor = element('span', text('Editable prose must not be sent.'));
      editor.setAttribute('contenteditable', 'true');
      const rejected = [hidden, element('button', text('Press me')), editor].map(child =>
        paragraph(text('Visible prose before the child. '), child));
      const inner = paragraph(text('Inner paragraph has its own owner.'));
      const outer = paragraph(text('Outer prose cannot absorb an interior paragraph. '), inner,
        text(' Outer prose continues after the paragraph.'));
      const root = element('div', ordinary, ...unsupported, ...rejected, outer);
      document.body.appendChild(root);
      const state = createActiveInlineTranslationState();
      scan(root, state);
      scan(root, state);
      assert.deepEqual(state.session.takeBatch().map(record => record.template), ['An ordinary paragraph stays supported.', 'Inner paragraph has its own owner.']);
      assert.deepEqual(state.session.progress().counts, { translated: 0, partial: 0, pending: 2, changed: 0, unsupported: 4, failed: 0 });
      assert.deepEqual(state.session.outbox.map(item => item.localRejection), [
        { reason: 'hidden_content', tag: 'SPAN' },
        { reason: 'interactive_content', tag: 'BUTTON' },
        { reason: 'editable_content', tag: 'SPAN' },
        { reason: 'nested_semantic_block', tag: 'SPAN' },
      ]);
    },
  },
  {
    name: 'rejects overlapping data-as paragraphs inside protected links and code atoms',
    fn() {
      for (const tag of ['a', 'code', 'kbd', 'samp']) {
        const { document, element, text } = createTestDocument();
        const inner = element('span', text('Responses API'));
        inner.setAttribute('data-as', 'p');
        const atom = element(tag, inner);
        if (tag === 'a') atom.setAttribute('href', '/docs');
        const outer = element('p', text('Read this documentation: '), atom);
        document.body.appendChild(outer);
        const original = [...outer.childNodes];
        const originalText = outer.textContent;
        const state = createActiveInlineTranslationState();
        scan(outer, state);
        scan(outer, state);
        assert.equal(state.session.progress().counts.unsupported, 1, tag);
        assert.equal(state.session.progress().counts.failed, 0);
        assert.deepEqual(state.session.outbox.map(item => item.localRejection), [
          { reason: 'nested_semantic_block', tag: 'SPAN' },
        ], tag);
        const batch = state.session.takeBatch();
        assert.deepEqual(batch.map(record => record.template), tag === 'a' ? ['Responses API'] : [], tag);
        if (tag === 'a') {
          const [record] = batch;
          state.session.settle(batch, { ok: true, results: [{ id: record.id, disposition: 'apply', template: '응답 API' }] });
          assert.equal(state.session.progress().counts.translated, 1);
          assert.equal(outer.textContent, 'Read this documentation: 응답 API');
          state.session.restore();
          assert.equal(atom.getAttribute('href'), '/docs');
        }
        assert.deepEqual(outer.childNodes, original);
        assert.equal(atom.childNodes[0], inner);
        assert.equal(outer.textContent, originalText);
      }
    },
  },
  {
    name: 'translates a mixed-direction BDI heading with its issue number and restores the original nodes',
    fn() {
      const { document, element, text } = createTestDocument();
      const title = text('Read the שלום guide');
      const bdi = element('bdi', title);
      bdi.setAttribute('dir', 'auto');
      const number = element('span', text('#187'));
      const heading = element('h1', bdi, text(' '), number);
      const original = [...heading.childNodes];
      document.body.appendChild(heading);
      const state = createActiveInlineTranslationState();
      scan(document.body, state);
      const batch = state.session.takeBatch();
      assert.equal(batch.length, 1);
      const [record] = batch;
      const [label, suffix] = record.contract.entries;
      assert.equal(record.template, `${label.openToken}Read the שלום guide${label.closeToken} ${suffix.openToken}#187${suffix.closeToken}`);
      const template = record.template.replace('Read the שלום guide', 'שלום 안내서 읽기');
      state.session.settle(batch, { ok: true, results: [{ id: record.id, disposition: 'apply', template }] });
      assert.equal(heading.childNodes[0], bdi);
      assert.equal(bdi.getAttribute('dir'), 'auto');
      assert.equal(bdi.textContent, 'שלום 안내서 읽기');
      assert.equal(heading.childNodes[2], number);
      assert.equal(number.textContent, '#187');
      state.session.restore();
      assert.deepEqual(heading.childNodes, original);
      assert.equal(bdi.childNodes[0], title);
      assert.equal(heading.textContent, 'Read the שלום guide #187');
    },
  },
  {
    name: 'queues prose beside decorative SVG and reports meaningful or active graphics before submission',
    fn() {
      const { document, element, text } = createTestDocument();
      const path = element('path');
      const icon = element('svg', path);
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('focusable', 'false');
      const paragraph = element('p', text('Read the guide '), icon);
      const reference = element('use');
      reference.setAttribute('xlink:href', '#external-symbol');
      const focused = element('path');
      focused.setAttribute('tabindex', '0');
      const labeled = element('g');
      labeled.setAttribute('aria-label', 'Status');
      const video = element('video');
      video.setAttribute('controls', '');
      const rejected = [
        element('foreignObject', video),
        focused, labeled, element('text', text('Status')), element('title', text('⚠')),
        element('desc', text('⚠')), element('set'), reference,
      ].map(child => {
        const svg = element('svg', child);
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        return element('p', text('Original prose '), svg);
      });
      for (const value of ['true', 'auto', '', 'unknown']) {
        const svg = element('svg', element('path'));
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', value);
        rejected.push(element('p', text('Original prose '), svg));
      }
      const root = element('div', paragraph, ...rejected);
      document.body.appendChild(root);
      const state = createActiveInlineTranslationState();
      scan(root, state);
      const batch = state.session.takeBatch();
      assert.equal(batch.length, 1);
      assert.equal(state.session.outbox.length, rejected.length);
      for (const item of state.session.outbox) {
        assert.equal(item.code, 'runtime.unsupported_block');
        assert.equal(item.localRejection.tag, 'SVG');
      }
      const [record] = batch;
      const template = record.template.replace('Read the guide', '안내서 읽기');
      state.session.settle(batch, { ok: true, results: [{ id: record.id, disposition: 'apply', template }] });
      assert.equal(paragraph.textContent, '안내서 읽기 ');
      assert.equal(paragraph.childNodes[1], icon);
      assert.equal(icon.childNodes[0], path);
      state.session.restore();
      assert.equal(paragraph.textContent, 'Read the guide ');
      assert.equal(paragraph.childNodes[1], icon);
      assert.equal(icon.childNodes[0], path);
      for (const block of rejected) assert.equal(block.childNodes[0].nodeValue, 'Original prose ');
    },
  },
  {
    name: 'collects a heading with a local permalink and restores its exact graph',
    fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('\u200b'), element('svg', element('path')));
      link.setAttribute('href', '#heading');
      link.setAttribute('aria-label', 'Link to this heading');
      const control = element('div', link);
      control.rect = { top: 20, bottom: 44, left: 10, right: 10, width: 0, height: 24 };
      const emphasis = element('em', text('advisor'));
      const proseLink = element('a', text('guide'));
      proseLink.setAttribute('href', '/guide');
      const block = element('h2', control, text('Use the '), emphasis, text(' '), proseLink);
      block.setAttribute('id', 'heading');
      const original = [...block.childNodes];
      const originalText = block.textContent;
      document.body.appendChild(block);
      const state = createActiveInlineTranslationState();
      const records = scan(block, state);
      assert.equal(records.length, 1);
      const [record] = records;
      const request = JSON.stringify({ template: record.template, atoms: record.atoms, contract: record.contract });
      for (const local of ['Link to this heading', '#heading', '\u200b', 'DIV', 'SVG']) {
        assert.equal(request.includes(local), false, local);
      }
      const [em, anchor] = record.contract.entries;
      assert.equal(em.tagName, 'EM');
      assert.equal(anchor.tagName, 'A');
      const translated = `${anchor.openToken}안내${anchor.closeToken}: ${em.openToken}조언자${em.closeToken} 사용`;
      state.session.settle(state.session.takeBatch(), { ok: true, results: [{ id: record.id, disposition: 'apply', template: translated }] });
      assert.equal(block.childNodes[0], control);
      assert.equal(control.childNodes[0], link);
      assert.equal(link.getAttribute('href'), '#heading');
      assert.equal(link.getAttribute('aria-label'), 'Link to this heading');
      assert.equal(block.childNodes[1], proseLink);
      state.session.restore();
      assert.deepEqual(block.childNodes, original);
      assert.equal(block.textContent, originalText);
      assert.equal(control.childNodes[0], link);
    },
  },
  {
    name: 'uses short prose around inline code to discover a block',
    fn() {
      const { document, element, text } = createTestDocument();
      const code = element('code', text('x'));
      const block = element('p', text('Run '), code, text('.'));
      document.body.appendChild(block);

      const state = createActiveInlineTranslationState();
      const queued = scan(block, state);

      assert.equal(queued.length, 1);
      assert.equal(state.session.progress().counts.pending, 1);
      assert.equal(state.session.takeBatch()[0].atoms[0].label, 'x');
    },
  },
  {
    name: 'skips a code-like block on the scan the reader actually triggers',
    fn() {
      const { document, element, text } = createTestDocument();
      const command = element('p', text('npm run build'));
      const prose = element('p', text('Then reload the extension.'));
      const root = element('div', command, prose);
      document.body.appendChild(root);

      const state = createActiveInlineTranslationState();
      const queued = scan(root, state);

      assert.equal(queued.length, 1);
      assert.equal(queued[0].template, 'Then reload the extension.');
    },
  },
  {
    name: 'does not collect blocks inside inherited editable regions',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Unpublished draft text.'));
      const editor = element('div', block);
      editor.setAttribute('contenteditable', 'true');
      document.body.appendChild(editor);

      const state = createActiveInlineTranslationState();
      const queued = scan(editor, state);

      assert.deepEqual(queued, []);
      assert.equal(state.session.progress().counts.pending, 0);
    },
  },
  {
    name: 'leaves noneditable islands inside an editor out unless the island is the root',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Published reference text.'));
      const island = element('div', block);
      island.setAttribute('contenteditable', 'false');
      const editor = element('div', island);
      editor.setAttribute('contenteditable', 'true');
      const root = element('div', editor);
      document.body.appendChild(root);
      const admitted = start => {
        const f = scannerFixture(start);
        try {
          f.viewport.start(start);
          return [f.admissions, f.viewport.isEligibleElement(block)];
        } finally { f.viewport.stop(); }
      };
      assert.deepEqual(admitted(root), [[], false]);
      assert.deepEqual(admitted(editor), [[], false]);
      assert.deepEqual(admitted(island), [[block], true]);
      island.setAttribute('contenteditable', '');
      assert.deepEqual(admitted(island), [[], false]);
    },
  },
  {
    name: 'collects a disclosure summary separately from its body paragraphs',
    fn() {
      const { document, element, text } = createTestDocument();
      const summary = element(
        'summary',
        text('Disclosure title is its own block.')
      );
      const body = element(
        'p',
        text('Body paragraph remains a separate block.')
      );
      const extra = element('p', text('Second body paragraph stays distinct.'));
      const disclosure = element('details', summary, body, extra);
      const heading = element('h2', text('Ordinary heading stays a heading.'));
      const root = element('div', heading, disclosure);
      document.body.appendChild(root);

      const state = createActiveInlineTranslationState();
      const queued = scan(root, state);

      assert.equal(queued.length, 4);
      assert.deepEqual(
        queued.map((record) => record.template),
        ['Ordinary heading stays a heading.', 'Disclosure title is its own block.', 'Body paragraph remains a separate block.', 'Second body paragraph stays distinct.']
      );
      assert.equal(queued[1].template, 'Disclosure title is its own block.');
      assert.equal(
        queued[2].template,
        'Body paragraph remains a separate block.'
      );
    },
  },
  {
    name: 'collects a wrapped disclosure as one enclosing block',
    fn() {
      const { document, element, text } = createTestDocument();
      const summary = element(
        'summary',
        text('Wrapped disclosure title.')
      );
      const block = element(
        'p',
        summary,
        text(' Body prose stays in the enclosing block.')
      );
      const extra = element('p', text('Sibling paragraph stays distinct.'));
      const disclosure = element('details', block, extra);
      const heading = element('h2', text('Ordinary heading stays a heading.'));
      const root = element('div', heading, disclosure);
      document.body.appendChild(root);

      const state = createActiveInlineTranslationState();
      const queued = scan(root, state);

      assert.equal(queued.length, 3);
      assert.equal(queued[0].template, 'Ordinary heading stays a heading.');
      assert.equal(queued[2].template, 'Sibling paragraph stays distinct.');
      assert.equal(queued[1].template.includes('Wrapped disclosure title.'), true);
      assert.equal(
        queued[1].template.includes('Body prose stays in the enclosing block.'),
        true
      );
    },
  },
  {
    name: 'continues after 1200 text nodes and active rescan retains the cursor and queue',
    fn() {
      const { document, element, text } = createTestDocument();
      const first = element('p', ...Array.from({ length: 1201 }, () => text('Hi ')));
      const tail = element('p', text('The final paragraph.'));
      const root = element('div', first, tail);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.viewport.start(root);
      assert.deepEqual(f.admissions, [first]);
      assert.equal(f.timers.size, 1);
      f.viewport.rescan();
      assert.equal(f.resets, 0);
      f.advance();
      assert.deepEqual(f.admissions, [first, first, tail]);
      assert.equal(f.timers.size, 0);
      assert.equal(f.session.progress().counts.pending, 2);
      f.viewport.stop();
    },
  },
  ...['scroll', 'resize', 'mutation'].map((event) => ({
    name: `${event} restarts traversal and preserves pending work`,
    fn() {
      const { document, element, text } = createTestDocument();
      const first = element('p', text('First visible paragraph.'));
      const filler = element('p', ...Array.from({ length: 1200 }, () => text('Hi ')));
      const tail = element('p', text('Final visible paragraph.'));
      const root = element('div', first, filler, tail);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.viewport.start(root);
      first.rect = { top: -1000, bottom: -900, left: 0, right: 100, width: 100, height: 100 };
      document.defaultView.scrollY = 1100;
      if (event === 'mutation') f.observers[0].callback();
      else f.event(f.platform.window, event);
      assert.equal(f.session.progress().counts.pending, 2);
      f.advance();
      assert.equal(f.admissions.includes(tail), false, 'the next scan restarted at the visible head');
      f.advance();
      assert.deepEqual(f.session.takeBatch().map(record => record.template), [
        'First visible paragraph.',
        'Hi '.repeat(1200), 'Final visible paragraph.',
      ]);
      f.viewport.stop();
    },
  })),
  {
    name: 'stops timers and every registered listener and ignores already queued callbacks',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('p', text('Visible paragraph.'));
      const parent = element('div', root);
      parent.clientHeight = 100; parent.scrollHeight = 400;
      document.body.appendChild(parent);
      const f = scannerFixture(root);
      f.target(parent);
      const getStyle = f.platform.window.getComputedStyle;
      f.platform.window.getComputedStyle = node => ({ ...getStyle(node), overflowY: node === parent ? 'auto' : 'visible' });
      f.viewport.start(root);
      f.viewport.start(root);
      assert.equal(f.observers.length, 1);
      assert.equal(f.observers[0].node, root);
      assert.deepEqual(f.observers[0].options, { childList: true, subtree: true, characterData: true, attributes: true });
      for (const node of [f.platform.window, document, document.body, document.documentElement, parent]) {
        assert.equal(f.targets.get(node).get('scroll').size, 1);
      }
      f.event(parent, 'scroll');
      const lateTimer = [...f.timers.values()][0].callback;
      const lateObserver = f.observers[0].callback;
      f.viewport.stop();
      f.viewport.stop();
      assert.equal(f.timers.size, 0);
      assert.equal(f.observers[0].disconnected, true);
      for (const listeners of f.targets.values()) {
        for (const handlers of listeners.values()) assert.equal(handlers.size, 0);
      }
      const before = { scans: f.scans, resets: f.resets, admissions: f.admissions.length };
      lateTimer(); lateObserver(); f.viewport.rescan(); f.viewport.start(root);
      assert.deepEqual({ scans: f.scans, resets: f.resets, admissions: f.admissions.length }, before);
      assert.equal(f.timers.size, 0);
    },
  },
  ...['stop', 'restore', 'replace'].map((transition) => ({
    name: `an obsolete scan cannot admit or reset Session work after ${transition}`,
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('p', text('Visible paragraph.'));
      document.body.appendChild(root);
      const f = scannerFixture(root);
      f.viewport.start(root);
      f.viewport.rescan();
      if (transition === 'replace') f.session.begin({});
      else f.session[transition]();
      const progress = f.session.progress();
      f.advance();
      f.observers[0].callback();
      assert.equal(f.scans, 1);
      assert.equal(f.resets, 0);
      assert.deepEqual(f.session.progress(), progress);
      f.viewport.stop();
    },
  })),
  {
    name: 'defers offscreen subtrees until after visible siblings and bounds their traversal',
    fn() {
      const { document, element, text } = createTestDocument();
      const offscreen = element('div', ...Array.from({ length: 1201 }, () => element('p', text('Far above.'))));
      offscreen.rect = { top: -1000, bottom: -900, left: 0, right: 100, width: 100, height: 100 };
      for (const paragraph of offscreen.childNodes) paragraph.rect = offscreen.rect;
      const visible = element('p', text('The paragraph the reader sees.'));
      const root = element('div', offscreen, visible);
      document.body.appendChild(root);
      const f = scannerFixture(root);
      try {
        f.viewport.start(root);
        assert.deepEqual(f.admissions.map(block => block.textContent), [visible.textContent]);
        assert.equal(f.timers.size, 1);
        for (let scan = 0; scan < 3 && f.timers.size; scan += 1) f.advance();
        assert.equal(f.timers.size, 0);
        assert.deepEqual(f.admissions.map(block => block.textContent), [visible.textContent]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'uses the viewport prefetch margin and horizontal limits through discovery',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('div');
      for (const [label, top, left] of [['Visible',20,10],['Prefetch',400,10],['Below',500,10],['Right',20,600]]) {
        const block = element('p', text(label + ' paragraph.'));
        block.rect = { top, bottom: top+24, left, right: left+100, width:100, height:24 };
        root.appendChild(block);
      }
      document.body.appendChild(root);
      assert.deepEqual(scan(root, createActiveInlineTranslationState()).map(r => r.template), ['Visible paragraph.', 'Prefetch paragraph.']);
    },
  },
  {
    name: 'does not admit enclosing list items from bare text inside Block Child containers',
    fn() {
      for (const tag of ['ul', 'ol', 'dl', 'table', 'pre', 'details', 'figure']) {
        const { document, element, text } = createTestDocument();
        const block = element('li', element(tag, text('Child content stays outside the parent prose.')));
        document.body.appendChild(block);
        const f = scannerFixture(block);
        try {
          f.viewport.start(block);
          assert.deepEqual(f.admissions, [], tag);
          assert.equal(f.session.progress().counts.unsupported, 0, tag);
          assert.equal(f.session.progress().counts.failed, 0);
        } finally { f.viewport.stop(); }
      }
    },
  },
  {
    name: 'admits list item prose outside its code Block Child',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('li', text('Run the following example.'),
        element('pre', element('code', text('Example code is not parent prose.'))));
      document.body.appendChild(block);
      const f = scannerFixture(block);
      try {
        f.viewport.start(block);
        assert.deepEqual(f.admissions, [block]);
      } finally { f.viewport.stop(); }
    },
  },
  {
    name: 'admits nested list items before reaching their Block Child container',
    fn() {
      for (const tag of ['ul', 'ol']) {
        const { document, element, text } = createTestDocument();
        const inner = element('li', text('Nested item has its own prose.'));
        const outer = element('li', element(tag, inner));
        document.body.appendChild(outer);
        const f = scannerFixture(outer);
        try {
          f.viewport.start(outer);
          assert.deepEqual(f.admissions, [inner], tag);
          assert.deepEqual(f.session.takeBatch().map(record => record.template),
            ['Nested item has its own prose.'], tag);
          assert.equal(f.session.progress().counts.unsupported, 0, tag);
          assert.equal(f.session.progress().counts.failed, 0);
        } finally { f.viewport.stop(); }
      }
    },
  },
  {
    name: 'excludes page chrome tags and roles while keeping article headings and asides',
    fn() {
      const { document, element, text } = createTestDocument();
      const root = element('div');
      for (const tag of ['code', 'nav', 'footer', 'button', 'header', 'aside']) {
        root.appendChild(element(tag, element('p', text('Paragraph in ' + tag + '.'))));
      }
      for (const role of ['navigation', 'complementary', 'main']) {
        const parent = element('div', element('p', text('Paragraph in ' + role + '.')));
        parent.setAttribute('role', role); root.appendChild(parent);
      }
      document.body.appendChild(root);
      assert.deepEqual(scan(root, createActiveInlineTranslationState()).map(r => r.template), [
        'Paragraph in header.', 'Paragraph in aside.', 'Paragraph in main.',
      ]);
    },
  }
];

exports.tests.push({
  name: 'manual scans keep a long cursor moving while an earlier local rejection waits for reconsideration',
  fn() {
    const { document, element, text } = createTestDocument();
    const custom = element('custom-layout', text('Unsupported local markup.'));
    const earlier = element('p', text('An earlier paragraph. '), custom, text(' Its final sentence.'));
    const fillers = Array.from({ length: 3 }, () => element('p', ...Array.from({ length: 1000 }, () => text('Hi '))));
    const tail = element('p', text('A visible paragraph at the far end.'));
    const root = element('article', earlier, ...fillers, tail);
    document.body.appendChild(root);
    const f = scannerFixture(root);
    try {
      f.viewport.start(root);
      assert.equal(f.session.progress().counts.unsupported, 1);
      assert.equal(f.session.progress().counts.failed, 0);
      for (let step = 0; step < 3; step++) {
        f.viewport.rescan();
        f.advance();
      }
      assert.equal(f.admissions.includes(tail), true, 'repeated Scan should still reach later prose');
      earlier.removeChild(custom);
      f.viewport.rescan();
      for (let step = 0; f.timers.size && step < 6; step++) f.advance();
      assert.equal(f.session.progress().counts.unsupported, 0, 'a follow-up sweep should reconsider the earlier rejection');
      assert.equal(f.session.progress().counts.failed, 0);
    } finally { f.viewport.stop(); }
  },
});

exports.tests.push({
  name: 'admission does not enumerate a wide Semantic Block a second time',
  fn() {
    const { document, element, text } = createTestDocument();
    const wide = element('p', text('Own prose before the empty formatting.'));
    for (let index = 0; index < 5000; index++) wide.appendChild(element('span'));
    const tail = element('p', text('Later eligible prose.'));
    const root = element('div', wide, tail);
    document.body.appendChild(root);
    let reads = 0;
    const children = new Proxy(wide.childNodes, { get(list, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(list, key);
    } });
    Object.defineProperty(wide, 'childNodes', { value: children });
    const f = scannerFixture(root);
    f.session.selectRoot(root, f.viewport.isEligibleElement);
    try {
      f.viewport.start(root);
      assert.ok(reads <= 1200, 'admission must not copy the wide paragraph’s entire child list');
      assert.equal(f.session.progress().counts.unsupported, 1);
      assert.equal(f.session.progress().counts.failed, 0);
      assert.equal(f.admissions.includes(tail), false);
      for (let index = 0; f.timers.size && index < 8; index++) f.advance();
      assert.equal(f.timers.size, 0);
      assert.deepEqual(f.session.takeBatch().map(record => record.template), ['Later eligible prose.']);
    } finally {
      f.viewport.stop();
    }
  },
});

exports.tests.push({
  name: 'a queued block that becomes too wide is refused without copying its children',
  fn() {
    const { document, element, text } = createTestDocument();
    const changed = element('p', text('Own prose before new formatting.'));
    const sibling = element('p', text('The stable sibling is still eligible.'));
    const root = element('div', changed, sibling);
    document.body.appendChild(root);
    const f = scannerFixture(root);
    f.session.selectRoot(root, f.viewport.isEligibleElement);
    try {
      f.viewport.start(root);
      assert.equal(f.session.progress().counts.pending, 2);
      for (let index = 0; index < 5000; index++) changed.appendChild(element('span'));
      let reads = 0;
      Object.defineProperty(changed, 'childNodes', { value: new Proxy(changed.childNodes, { get(list, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(list, key);
      } }) });
      assert.deepEqual(f.session.takeBatch().map(record => record.template), ['The stable sibling is still eligible.']);
      assert.ok(reads <= 10, 'a block that exceeds the structure limit must not be copied');
    } finally {
      f.viewport.stop();
    }
  },
});
