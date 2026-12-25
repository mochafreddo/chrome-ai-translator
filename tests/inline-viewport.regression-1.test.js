const assert = require('node:assert/strict');
const { createInlineViewport } = require('../extension/inline-viewport');
const { createInlineTranslationSession } = require('../extension/inline-translation-session');
const { createTestDocument } = require('./inline-block.test');
const { createViewportProbe } = require('./viewport-harness');

exports.name = 'inline viewport clipping regression';
exports.tests = [{
  name: 'overflow eligibility uses visible own-prose fragments and rechecks changed clipping',
  fn() {
    const { document, element, text } = createTestDocument();
    const paragraph = element('p', text('Sample prose in a local layout.'));
    const box = element('div', paragraph);
    box.computedStyle = { overflow: 'hidden' };
    const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
    box.rect = rect(25, 20, 75, 50);
    paragraph.rect = rect(5, 0, 95, 90);
    let fragments = [rect(40, 26, 82, 42), rect(40, 60, 82, 75)];
    document.createRange = () => ({
      selectNodeContents() {},
      getBoundingClientRect() { return paragraph.rect; },
      getClientRects() { return fragments; },
    });
    document.documentElement = { clientWidth: 500, clientHeight: 300 };
    document.body.appendChild(box);
    const session = createInlineTranslationSession();
    session.begin({});
    const platform = {
      document, HTMLElement: box.constructor,
      window: { innerWidth: 500, innerHeight: 300, getComputedStyle: document.defaultView.getComputedStyle,
        addEventListener() {}, removeEventListener() {} },
      MutationObserver: class { observe() {} disconnect() {} },
    };
    const viewport = createInlineViewport({ session, platform });
    session.selectRoot(document.body, viewport.isEligibleElement);
    try {
      assert.equal(viewport.isEligibleElement(paragraph), true);
      viewport.start(document.body);
      assert.equal(session.progress().counts.pending, 1);
      fragments = [rect(40, 0, 82, 15), rect(40, 60, 82, 75)];
      assert.equal(viewport.isEligibleElement(paragraph, paragraph.firstChild), false);
      assert.equal(viewport.isEligibleElement(paragraph), false);
      assert.deepEqual(session.takeBatch().map(({ id }) => id), []);
      let inspected = 0;
      fragments = new Proxy(Array(5000).fill(rect(40, 60, 82, 75)), {
        get(rectangles, key) {
          if (typeof key === 'string' && /^\d+$/.test(key)) inspected += 1;
          return Reflect.get(rectangles, key);
        },
      });
      assert.equal(viewport.isEligibleElement(paragraph), false);
      assert.ok(inspected > 0 && inspected <= 4096);
    } finally { viewport.stop(); }
  },
}, {
  name: 'ordinary nested scrolling gates discovery but does not cancel admitted prose',
  fn() {
    for (const overflow of ['auto', 'scroll']) {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('A paragraph moves through a nested scrolling container.'));
      const scroller = element('div', paragraph);
      const rect = (top, bottom) => ({ left: 10, right: 300, top, bottom, width: 290, height: bottom - top });
      scroller.computedStyle = { overflow };
      scroller.rect = rect(10, 50);
      paragraph.rect = rect(75, 95);
      document.createRange = () => ({
        selectNodeContents() {},
        getBoundingClientRect: () => paragraph.rect,
        getClientRects: () => [paragraph.rect],
      });
      document.body.appendChild(scroller);
      document.documentElement = { clientWidth: 500, clientHeight: 300 };
      const session = createInlineTranslationSession();
      session.begin({});
      let rescan;
      const platform = {
        document, HTMLElement: scroller.constructor,
        window: { innerWidth: 500, innerHeight: 300, getComputedStyle: document.defaultView.getComputedStyle,
          addEventListener() {}, removeEventListener() {} },
        setTimeout(callback) { rescan = callback; return 1; },
        clearTimeout() {},
        MutationObserver: class { observe() {} disconnect() {} },
      };
      const viewport = createInlineViewport({ session, platform });
      session.selectRoot(document.body, viewport.isEligibleElement);
      try {
        viewport.start(document.body);
        assert.equal(session.progress().counts.pending, 0);
        paragraph.rect = rect(45, 65);
        viewport.rescan();
        rescan();
        assert.equal(session.progress().counts.pending, 1);
        paragraph.rect = rect(75, 95);
        assert.equal(session.takeBatch()[0]?.template, paragraph.textContent);
      } finally {
        viewport.stop();
      }
    }
  },
}, {
  name: 'collects escaped positioned prose while keeping clipped siblings excluded',
  fn() {
    for (const position of ['fixed', 'absolute']) {
      for (const contained of [false, true]) {
        const { document, element, text } = createTestDocument();
        const prose = element('p', text('Visible positioned prose.'));
        prose.computedStyle = { position };
        const hidden = element('p', text('Clipped ordinary prose.'));
        const clip = element('div', prose, hidden);
        clip.computedStyle = { overflow: 'hidden' };
        clip.rect = { top: 20, bottom: 21, left: 10, right: 11, width: 1, height: 1 };
        prose.offsetParent = contained ? clip : position === 'fixed' ? null : document.body;
        document.body.appendChild(clip);
        document.documentElement = { clientWidth: 500, clientHeight: 300 };
        document.createRange = () => { throw new Error('range unavailable'); };
        const session = createInlineTranslationSession();
        session.begin({});
        const admitted = [];
        const probe = createViewportProbe({
          operationId: session.operationId, status: 'active',
          isCurrent: session.isCurrent, resetQueue: session.resetQueue,
          admit(block) { admitted.push(block); return session.admit(block); },
        }, {
          document, HTMLElement: clip.constructor,
          window: { innerWidth: 500, innerHeight: 300,
            getComputedStyle: document.defaultView.getComputedStyle,
            addEventListener() {}, removeEventListener() {} },
          MutationObserver: class { observe() {} disconnect() {} },
        }, createInlineViewport);
        try {
          probe.start(document.body);
          assert.deepEqual(admitted, contained ? [] : [prose], `${position}, contained=${contained}`);
          assert.equal(session.progress().counts.unsupported, 0);
          assert.equal(session.progress().counts.failed, 0);
        } finally { probe.stop(); }
      }
    }
  },
}, {
  name: 'a percentage inset that hides all of a paragraph keeps it out of requests and counts',
  fn() {
    const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
    const fixture = (own, ancestor, fragments = [rect(10, 20, 60, 40)]) => {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('Short prose.'));
      paragraph.computedStyle = own;
      paragraph.rect = rect(10, 20, 410, 40);
      const box = element('section', paragraph);
      box.computedStyle = ancestor;
      box.rect = rect(10, 20, 410, 220);
      document.body.appendChild(box);
      document.documentElement = { clientWidth: 500, clientHeight: 300 };
      let rangeReads = 0;
      document.createRange = () => ({
        selectNodeContents() {},
        getBoundingClientRect: () => fragments[0],
        getClientRects() { rangeReads += 1; return fragments; },
      });
      const session = createInlineTranslationSession();
      session.begin({});
      const viewport = createInlineViewport({ session, platform: {
        document, HTMLElement: box.constructor,
        window: { innerWidth: 500, innerHeight: 300, getComputedStyle: document.defaultView.getComputedStyle,
          addEventListener() {}, removeEventListener() {} },
        MutationObserver: class { observe() {} disconnect() {} },
      } });
      session.selectRoot(document.body, viewport.isEligibleElement);
      viewport.start(document.body);
      const { pending, unsupported } = session.progress().counts;
      return { session, paragraph, box, pending, unsupported, get rangeReads() { return rangeReads; } };
    };
    for (const [own, ancestor, pending, fragments] of [
      ['inset(0px 0px 0px 90%)', 'none', 0],
      ['none', 'inset(0px 0px 0px 90%)', 0],
      ['none', 'inset(50% 0px 0px)', 0],
      ['inset(0px 90% 0px 0px)', 'inset(0px 0px 0px 11%)', 0],
      ['inset(0px round 8px)', 'none', 1],
      ['inset(0px 5% 0px 0px)', 'inset(0px round 8px)', 1],
      ['inset(0px 0px 0px 10%)', 'none', 1],
      ['inset(0px 0px 0px 90%)', 'none', 1, [rect(10, 20, 60, 30), rect(380, 30, 400, 40)]],
      ['inset(0px)', 'none', 0, [rect(420, 20, 470, 40)]],
      ['inset(0px -20%)', 'none', 1, [rect(420, 20, 470, 40)]],
    ]) {
      const label = `${own} in ${ancestor}`;
      const f = fixture({ clipPath: own }, { clipPath: ancestor }, fragments);
      assert.deepEqual([f.pending, f.unsupported], [pending, 0], label);
      if (pending) assert.deepEqual(f.session.takeBatch().map(({ template }) => template), ['Short prose.'], label);
    }
    const boxless = fixture({}, { clipPath: 'inset(0px 0px 0px 90%)', display: 'contents' });
    assert.equal(boxless.pending, 1);
    assert.equal(boxless.rangeReads, 0);
    assert.equal(fixture({}, { clipPath: 'none' }).rangeReads, 0);
    for (const place of ['paragraph', 'box']) {
      const queued = fixture({}, {});
      queued[place].computedStyle = { clipPath: 'inset(0px 0px 0px 90%)' };
      assert.deepEqual(queued.session.takeBatch(), [], `${place} clipped before submission`);
    }
    const fixed = fixture({ position: 'fixed' }, { clipPath: 'inset(0px 0px 0px 90%)' });
    assert.equal(fixed.pending, 0, 'a clip-path also covers positioned descendants');
  },
}];
