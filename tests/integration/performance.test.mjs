import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { browser, launchExtensionBrowser, serveFixture } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--extension-dir')) {
  throw new Error('Use --extension-dir <directory> for a comparison revision');
}
const extensionDir = args.length ? resolve(args[1]) : join(HERE, '..', '..', 'extension');
const session = `perf-${randomUUID().slice(0, 8)}`;
let fixture;
let ctx;
try {
  fixture = await serveFixture(join(HERE, 'fixtures', 'inline-translation.html'));
  ctx = await launchExtensionBrowser({ session, url: fixture.url, extensionDir });
  const metrics = await ctx.cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
  }, ctx.page.sessionId);
  assert.ok(metrics && !Object.hasOwn(metrics, '__error') && !metrics.__timeout,
    'Chrome refused the performance viewport override');
  const viewport = await ctx.page.evaluate('[innerWidth, innerHeight]');
  assert.deepEqual(viewport, [1280, 900], 'Performance page has an unexpected CSS viewport');
  for (const name of ['default-model.js', 'placeholder-tokens.js', 'inline-template.js', 'inline-block.js', 'inline-request.js',
    'inline-diagnostics-protocol.js', 'inline-translation-session.js', 'inline-viewport.js']) {
    await ctx.page.evaluate(readFileSync(join(extensionDir, name), 'utf8'));
  }
  const result = await ctx.page.evaluate(`(() => {
    document.body.innerHTML = '<main style="position:relative;width:1000px;height:600px"></main>';
    const root = document.querySelector('main');
    const paragraph = (parent, label, positioning) => {
      const p = document.createElement('p');
      p.style.cssText = positioning;
      p.textContent = label;
      parent.appendChild(p);
      return p;
    };
    paragraph(root, 'First visible paragraph.', 'position:absolute;top:10px;left:10px');
    const clip = document.createElement('div');
    clip.style.cssText = 'position:absolute;top:1800px;width:1px;height:1px;overflow:hidden';
    root.appendChild(clip);
    paragraph(root, 'Ordinary visible sibling.', 'position:absolute;top:40px;left:10px');
    for (let index = 0; index < 4800; index++) {
      (index < 2400 ? clip : root).appendChild(document.createElement('div'));
    }
    paragraph(clip, 'Clipped paragraph.', '');
    paragraph(clip, 'Fixed visible paragraph.', 'position:fixed;top:10px;left:10px');
    const ordinaryClip = document.createElement('div');
    ordinaryClip.style.cssText = 'width:500px;height:36px;overflow:hidden';
    root.appendChild(ordinaryClip);
    paragraph(ordinaryClip, 'First sample within the overflow box.', 'margin:0;line-height:24px');
    paragraph(ordinaryClip, 'Partly visible sample within the overflow box.', 'margin:0;line-height:24px');
    paragraph(ordinaryClip, 'Last sample within the overflow box.', 'margin:0;line-height:24px');
    paragraph(root, 'Last visible paragraph.', 'position:absolute;top:10px;left:10px');
    const wide = paragraph(root, 'Wide paragraph with own prose.', 'position:absolute;top:10px;left:10px');
    for (let index = 0; index < 5000; index++) wide.appendChild(document.createElement('span'));
    let styles = 0, rectangles = 0, fragmentReads = 0, fragments = 0;
    const scans = [];
    const getStyle = window.getComputedStyle.bind(window);
    const elementRect = Element.prototype.getBoundingClientRect;
    const rangeRect = Range.prototype.getBoundingClientRect;
    const rangeFragments = Range.prototype.getClientRects;
    window.getComputedStyle = (...args) => { styles++; return getStyle(...args); };
    Element.prototype.getBoundingClientRect = function() { rectangles++; return elementRect.call(this); };
    Range.prototype.getBoundingClientRect = function() { rectangles++; return rangeRect.call(this); };
    Range.prototype.getClientRects = function() {
      const rects = rangeFragments.call(this);
      fragmentReads++;
      fragments += rects.length;
      return rects;
    };
    const timers = new Map();
    let next = 0;
    const admissions = [];
    const visit = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
    visit.begin({ targetLanguage: 'Korean' });
    const viewport = ChromeAiTranslatorInlineViewport.createInlineViewport({
      session: { ...visit, admit(block, revisit, candidate) {
        const record = visit.admit(block, revisit, candidate);
        if (record) admissions.push(record.state === 'failed' ? record.code : record.template);
      } }, onScan() {
        scans.push({ styles, rectangles, fragmentReads, fragments, admitted: admissions.length });
        styles = 0;
        rectangles = 0;
        fragmentReads = 0;
        fragments = 0;
      },
      platform: { window, document, HTMLElement, MutationObserver,
        setTimeout(fn) { const id = ++next; timers.set(id, fn); return id; },
        clearTimeout(id) { timers.delete(id); } },
    });
    try {
      visit.selectRoot(root, viewport.isEligibleElement);
      viewport.start(root);
      while (timers.size) {
        if (scans.length > 20) throw new Error('Continuation did not finish');
        const [id, fn] = timers.entries().next().value;
        timers.delete(id); fn();
      }
      return { scans, admissions, sent: visit.takeBatch().map(record => record.template) };
    } finally {
      viewport.stop();
      window.getComputedStyle = getStyle;
      Element.prototype.getBoundingClientRect = elementRect;
      Range.prototype.getBoundingClientRect = rangeRect;
      Range.prototype.getClientRects = rangeFragments;
    }
  })()`);
  console.log(JSON.stringify({ browser: ctx.browserVersion, viewport,
    fixture: '4800 empty elements across a clipped and an unclipped subtree', scans: result?.scans }));
  assert.ok(result?.scans.length > 1, 'The initial scan must yield before reaching the tail');
  assert.equal(result.scans[0].admitted, 2, 'Visible siblings are available before continuation');
  assert.ok(result.scans.some(scan => scan.fragmentReads > 0 && scan.fragments > 0),
    'The scan exercises overflow fragment measurements');
  assert.ok(result.scans.every(scan => scan.styles <= 1250 && scan.rectangles + scan.fragmentReads <= 1250 &&
    scan.fragments <= 1250), 'Per-scan layout reads and measured fragments stay bounded');
  const visible = ['First visible paragraph.', 'Ordinary visible sibling.', 'First sample within the overflow box.',
    'Partly visible sample within the overflow box.', 'Last visible paragraph.', 'Fixed visible paragraph.'];
  assert.deepEqual(result.admissions, [...visible.slice(0, -1), 'runtime.unsupported_block', visible.at(-1)]);
  assert.deepEqual(result.sent, visible, 'The wide candidate is refused without stopping later scan work');
  console.log('PASS performance - bounded DOM continuation and synchronous layout reads');
  const clipping = await ctx.page.evaluate(`(() => {
    document.body.innerHTML = '<main><section style="overflow:hidden;height:36px;width:240px">' +
      '<p id="visible" style="margin:0;line-height:24px">Visible sample for this layout.</p>' +
      '<p id="partial" style="margin:0;line-height:24px">Partly visible sample for this layout.</p>' +
      '<p id="clipped" style="margin:0;line-height:24px">Third sample for this layout.</p></section></main>';
    const session = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
    session.begin({});
    const viewport = ChromeAiTranslatorInlineViewport.createInlineViewport({ session });
    try {
      return ['visible', 'partial', 'clipped'].map(id => viewport.isEligibleElement(document.getElementById(id)));
    } finally { viewport.stop(); }
  })()`);
  assert.deepEqual(clipping, [true, true, false], 'Only fully clipped own prose is ineligible');
  console.log('PASS performance - local clipped layout keeps visible and partially visible prose eligible');
  const cached = await ctx.page.evaluate(`(() => {
    document.body.innerHTML = '<main></main>';
    const root = document.querySelector('main');
    const source = 'This is a visible paragraph with ordinary article prose.';
    const create = () => {
      const p = document.createElement('p');
      p.style.cssText = 'position:absolute;top:10px;left:10px';
      p.textContent = source; root.appendChild(p); return p;
    };
    const seed = create();
    const visit = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
    visit.begin({ targetLanguage: 'Korean', tone: 'technical' });
    visit.admit(seed);
    const batch = visit.takeBatch();
    visit.settle(batch, { ok: true, results: batch.map(record => ({
      id: record.id, disposition: 'apply', template: '캐시에 보관한 번역입니다.', attemptCount: 1,
    })) });
    visit.restore();
    root.replaceChildren();
    const paragraphs = Array.from({ length: 1300 }, create);
    const textNodes = paragraphs.map(p => p.firstChild);
    const html = root.innerHTML;
    visit.begin({ targetLanguage: 'Korean', tone: 'technical' });
    const timers = new Map();
    let next = 0, scans = 0;
    const viewport = ChromeAiTranslatorInlineViewport.createInlineViewport({ session: visit,
      onScan() { scans++; }, platform: { window, document, HTMLElement, MutationObserver,
        setTimeout(fn) { const id = ++next; timers.set(id, fn); return id; },
        clearTimeout(id) { timers.delete(id); } },
    });
    try {
      viewport.start(root);
      while (timers.size) {
        if (scans > 20) throw new Error('Cached continuation did not finish');
        const [id, fn] = timers.entries().next().value;
        timers.delete(id); fn();
      }
      const translated = paragraphs.filter(p => p.textContent === '캐시에 보관한 번역입니다.').length;
      const pending = visit.progress().counts.pending;
      const requests = visit.takeBatch().length;
      viewport.stop();
      visit.restore();
      return { translated, pending, requests, restored: root.innerHTML === html &&
        paragraphs.every((p, i) => p.parentNode === root && p.firstChild === textNodes[i]), scans };
    } finally { viewport.stop(); }
  })()`);
  console.log(JSON.stringify({ cachedContinuation: cached }));
  assert.equal(cached?.translated, 1300);
  assert.equal(cached.pending, 0);
  assert.equal(cached.requests, 0);
  assert.equal(cached.restored, true);
  console.log('PASS performance - real cache mutations invalidate continuation and restore exact nodes');
  const responsive = await ctx.page.evaluate(`(() => {
    document.body.innerHTML = '<main style="height:300px">' +
      '<p style="position:absolute;top:40px">Visible sibling after translated labels.</p></main>';
    const root = document.querySelector('main');
    const makeLabel = () => {
      const block = document.createElement('p');
      block.style.cssText = 'position:absolute;top:0;width:400px';
      block.innerHTML = '<span><span class="min-[901px]:hidden" style="display:none">Short label</span>' +
        '<span class="hidden min-[901px]:inline">Read the full instructions</span></span>';
      root.insertBefore(block, root.lastChild);
      return block;
    };
    const visit = ChromeAiTranslatorInlineTranslationSession.createInlineTranslationSession();
    visit.begin({ targetLanguage: 'Korean' });
    visit.admit(makeLabel());
    const batch = visit.takeBatch();
    visit.settle(batch, { ok: true, results: batch.map(record => ({
      id: record.id, disposition: 'apply', attemptCount: 1,
      template: record.template.replace('Read the full instructions', '전체 지침 보기'),
    })) });
    for (let index = 1; index < 800; index++) visit.admit(makeLabel());
    const translated = visit.progress().counts.translated;
    for (const block of root.children) if (block !== root.lastChild) block.style.top = '3000px';
    const getStyle = window.getComputedStyle;
    let styles = 0;
    window.getComputedStyle = function(...args) { styles++; return getStyle.apply(this, args); };
    const viewport = ChromeAiTranslatorInlineViewport.createInlineViewport({ session: visit });
    try {
      viewport.start(root);
      return { translated, styles, sent: visit.takeBatch().map(record => record.template) };
    } finally {
      viewport.stop();
      window.getComputedStyle = getStyle;
    }
  })()`);
  assert.equal(responsive.translated, 800, 'Responsive label blocks were seeded through the Session cache');
  assert.deepEqual(responsive.sent, ['Visible sibling after translated labels.']);
  assert.ok(responsive.styles <= 1250, 'Previously translated responsive blocks share the scan layout limit');
  console.log('PASS performance - previously translated responsive labels share the scan limit');
} finally {
  ctx?.close();
  await browser(['close', '--session', session], 30000).catch(() => {});
  fixture?.close();
}
