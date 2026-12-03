const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackgroundWorker } = require('../extension/background.js');

async function openPage({ previous, tabId = 90, documentId = 'test-document', beforeReady, fragment = '' } = {}) {
  const elements = new Map();
  const requests = previous?.requests || [];
  const messages = previous?.messages || [];
  const deliveries = [];
  let heldResponseType = null;
  let serial = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', hidden: true, disabled: false, lang: '',
      listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; }, focus() {} });
    return elements.get(id);
  };
  element('sourceLanguage').value = 'auto';
  const stored = { apiKey: 'sk-test-synthetic', openrouterApiKey: 'sk-router-synthetic',
    service: 'openai', model: 'test-model', reasoningEffort: 'low', targetLanguage: 'Korean', tone: 'natural' };
  const session = previous?.session || {};
  const frames = previous?.frames || new Map();
  frames.set(tabId, documentId);
  frames.set(`url:${tabId}`, 'chrome-extension://test/text-translation.html' + fragment);
  const storage = previous?.storage || { writes: [], held: [] };
  const platform = previous?.platform || { chrome: {
    runtime: { id: 'test', getURL: path => `chrome-extension://test/${path}`, async sendMessage() {},
      async getContexts({ tabIds: [tabId] }) {
      let documentId = frames.get(tabId);
      if (frames.hold) await new Promise(resolve => {
        frames.release = resolve;
        (frames.pending ||= []).push(resolve);
      });
      if (frames.observeAfterHold) documentId = frames.get(tabId);
      return documentId ? [{ tabId, frameId: 0, documentId,
        documentUrl: frames.get(`url:${tabId}`) }] : [];
    } },
    webNavigation: { async getFrame() { return null; } },
    storage: { local: { async get() { return { settings: stored }; },
      async set({ settings }) { Object.assign(stored, structuredClone(settings)); } }, session: {
      async get(key) { return { [key]: structuredClone(session[key]) }; },
      async set(value) {
        storage.writes.push(structuredClone(value));
        if (storage.hold) await new Promise(resolve => storage.held.push(resolve));
        Object.assign(session, structuredClone(value));
      },
      async remove(key) { delete session[key]; },
    } },
  }, fetch: (url, options) => new Promise(resolve => {
    requests.push({ url, body: JSON.parse(options.body), signal: options.signal,
      respond(translation, status = 'completed', sourceLanguage = 'English') {
        resolve({ ok: true, json: async () => ({ status, output: [{ type: 'message',
          content: [{ type: 'output_text', text: JSON.stringify({ translation, sourceLanguage }) }] }] }) });
      } });
  }) };
  const workerRef = previous?.workerRef || { current: createBackgroundWorker(platform) };
  const chrome = { runtime: { sendMessage(message) {
    messages.push(message);
    return new Promise(resolve => workerRef.current.handlers.onMessage(message,
      { id: 'test', tab: { id: tabId }, frameId: 0, documentId, url: 'chrome-extension://test/text-translation.html' + fragment },
      response => {
        if (message.type === heldResponseType) deliveries.push(() => resolve(response));
        else resolve(response);
      }));
  } } };
  const windowEvents = {};
  const context = vm.createContext({ chrome, document: { getElementById: element, addEventListener() {} },
    window: { addEventListener(type, callback) { windowEvents[type] = callback; } }, crypto: { randomUUID: () => `operation-${++serial}` },
    navigator: { clipboard: { async writeText() {} } } });
  const extensionDir = path.join(__dirname, '..', 'extension');
  const html = fs.readFileSync(path.join(extensionDir, 'text-translation.html'), 'utf8');
  for (const [, file] of html.matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(fs.readFileSync(path.join(extensionDir, file), 'utf8'), context, { filename: file });
  }
  await beforeReady?.({ element, event, flush });
  async function flush() { for (let i = 0; i < 64; i += 1) await Promise.resolve(); }
  function event(id, type) { element(id).listeners[type]?.({ preventDefault() {} }); }
  await flush();
  assert.equal(element('btnTranslate').disabled, false);
  return { element, event, requests, messages, flush, session, frames, storage, platform, workerRef,
    get worker() { return workerRef.current; },
    replaceWorker() { workerRef.current = createBackgroundWorker(platform); },
    send: chrome.runtime.sendMessage,
    async close() { windowEvents.pagehide?.(); frames.delete(tabId); workerRef.current.handlers.onTabRemoved(tabId); await flush(); },
    async reload(options = {}) {
      windowEvents.pagehide?.();
      return openPage({ previous: this, tabId, documentId: documentId + '-reload', ...options });
    },
    source(value) { element('sourceText').value = value; event('sourceText', 'input'); },
    async start() { event('translationForm', 'submit'); await flush(); },
    async resume() { event('btnResume', 'click'); await flush(); },
    async stop() { event('btnStop', 'click'); await flush(); },
    holdDelivery(value, type = 'TRANSLATE_TEXT') { heldResponseType = value ? type : null; },
    async releaseDelivery() { for (const deliver of deliveries.splice(0)) deliver(); await flush(); },
  };
}

exports.name = 'Text Translation page';
exports.tests = [{
  name: 'the newer document becomes ready when an earlier native GET finishes first',
  async fn() {
    const old = await openPage();
    old.source('Draft before ordered native completion');
    await old.flush();
    old.replaceWorker();
    old.frames.hold = true;
    const oldProof = old.send({ type: 'GET_TEXT_TRANSLATION_STATE' });
    await old.flush();
    const current = await old.reload({ beforeReady: async ({ element }) => {
      await old.flush();
      const [releaseOld, releaseCurrent] = old.frames.pending.splice(0);
      old.frames.hold = false;
      releaseOld();
      await old.flush();
      releaseCurrent?.();
      await old.flush();
      assert.equal(element('btnTranslate').disabled, false, 'newer document must become ready');
    } });
    await oldProof;
    assert.equal(current.element('sourceText').value, 'Draft before ordered native completion');
    current.source('Current edit after earlier proof');
    await current.start();
    assert.equal(current.requests.length, 1);
    assert.equal(current.requests[0].body.input, 'Current edit after earlier proof');
  },
}, {
  name: 'queued native GETs preserve the newer page after navigation while an old proof is delayed',
  async fn() {
    const old = await openPage();
    old.source('Draft retained through out-of-order native proofs');
    await old.flush();
    const stale = structuredClone(old.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
    stale.revision += 100;
    old.replaceWorker();
    old.frames.hold = true;
    const oldProof = old.send({ type: 'GET_TEXT_TRANSLATION_STATE' });
    await old.flush();
    const current = await old.reload({ beforeReady: async () => {
      await old.flush();
      const [releaseOld, releaseCurrent] = old.frames.pending.splice(0);
      old.worker.handlers.onNavigationCommitted({ tabId: 90, frameId: 0, documentId: 'test-document-reload' });
      old.frames.hold = false;
      releaseCurrent?.();
      await old.flush();
      releaseOld();
      await old.flush();
      assert.equal((await oldProof).ok, false);
    } });
    assert.equal(current.element('sourceText').value, 'Draft retained through out-of-order native proofs');
    assert.equal((await old.send(stale)).ok, false);
    assert.equal((await old.send({ type: 'TRANSLATE_TEXT', operationId: 'late-old', source: 'Old source',
      settings: stale.state.settings })).ok, false);
    assert.equal(current.requests.length, 0);
    current.source('Current draft after newer native proof');
    await current.start();
    assert.equal(current.requests.length, 1);
    assert.equal(current.requests[0].body.input, 'Current draft after newer native proof');
  },
}, {
  name: 'GET completion cannot roll back a native navigation observed during its storage write',
  async fn() {
    const page = await openPage();
    page.source('Draft before GET write');
    await page.flush();
    const stale = structuredClone(page.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
    stale.revision += 100;
    page.storage.hold = true;
    const pending = page.send({ type: 'GET_TEXT_TRANSLATION_STATE' });
    await page.flush();
    page.frames.set(90, 'test-document-reload');
    page.worker.handlers.onNavigationCommitted({ tabId: 90, frameId: 0, documentId: 'test-document-reload' });
    page.storage.hold = false;
    page.storage.held.splice(0).forEach(release => release());
    assert.equal((await pending).ok, false);
    assert.equal((await page.send(stale)).ok, false);
    assert.equal((await page.reload()).element('sourceText').value, 'Draft before GET write');
  },
}, {
  name: 'accepted drafts survive navigation while later old-document writes are refused',
  async fn() {
    for (const observeAfterHold of [false, true]) {
      const page = await openPage();
      page.source('Earlier retained draft');
      await page.flush();
      page.frames.hold = true;
      page.frames.observeAfterHold = observeAfterHold;
      page.storage.hold = true;
      page.source('Accepted draft before navigation');
      await page.flush();
      page.frames.set(90, 'test-document-reload');
      page.worker.handlers.onNavigationCommitted({ tabId: 90, frameId: 0, documentId: 'test-document-reload' });
      page.frames.hold = false;
      page.frames.pending?.splice(0).forEach(release => release());
      page.storage.hold = false;
      page.storage.held.splice(0).forEach(release => release());
      await page.flush();
      const stale = structuredClone(page.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
      stale.revision += 100;
      assert.equal((await page.send(stale)).ok, false);
      const restored = await page.reload();
      assert.equal(restored.element('sourceText').value, 'Accepted draft before navigation', String(observeAfterHold));
      restored.replaceWorker();
      assert.equal((await page.send(stale)).ok, false);
      assert.equal((await restored.reload()).element('sourceText').value, 'Accepted draft before navigation');
    }
  },
}, {
  name: 'a removed tab record cannot be recreated by a stale save after worker replacement',
  async fn() {
    const page = await openPage();
    page.source('Closed draft must stay absent');
    await page.flush();
    const stale = structuredClone(page.messages.find(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE'));
    await page.close();
    page.replaceWorker();
    assert.equal((await page.send(stale)).ok, false);
    assert.equal(JSON.stringify(page.session).includes('Closed draft must stay absent'), false);
  },
}, {
  name: 'an uncertain completed result cannot swap with an invalid manual source language',
  async fn() {
    const page = await openPage();
    page.source('Unknown source');
    await page.start();
    page.requests[0].respond('완료한 결과', 'completed', null);
    await page.flush();
    for (const language of ['   ', 'x'.repeat(201)]) {
      page.element('sourceLanguage').value = language;
      page.event('btnSwap', 'click');
      assert.equal(page.element('sourceText').value, 'Unknown source');
      assert.equal(page.element('targetLanguage').value, 'Korean');
      assert.equal(page.element('translatedText').value, '완료한 결과');
      assert.equal(page.element('errorBox').hidden, false);
      assert.equal(page.requests.length, 1);
    }
  },
}, {
  name: 'tab closure retries one transient cleanup failure without deleting another tab or unrelated storage',
  async fn() {
    const page = await openPage();
    page.source('Unique closed-tab source');
    await page.start();
    page.requests[0].respond('고유한 닫힌 탭 결과');
    await page.flush();
    const second = await openPage({ previous: page, tabId: 91, documentId: 'other-document' });
    second.source('Unique surviving-tab draft');
    await second.flush();
    page.session.unrelated = { sentinel: 'Keep nonfeature state' };
    const removed = [];
    const remove = page.platform.chrome.storage.session.remove;
    page.platform.chrome.storage.session.remove = async key => {
      removed.push(key);
      if (removed.length === 1) throw new Error('Transient storage failure');
      return remove(key);
    };
    await page.close();
    assert.deepEqual(removed, ['text-translation:90', 'text-translation:90']);
    assert.equal(JSON.stringify(page.session).includes('Unique closed-tab source'), false);
    assert.equal(JSON.stringify(page.session).includes('고유한 닫힌 탭 결과'), false);
    assert.deepEqual(page.session.unrelated, { sentinel: 'Keep nonfeature state' });
    second.replaceWorker();
    const restored = await second.reload();
    assert.equal(restored.element('sourceText').value, 'Unique surviving-tab draft');
    const reopened = await openPage({ previous: restored, tabId: 90, documentId: 'newly-opened' });
    assert.equal(reopened.element('sourceText').value, '');
    assert.equal(reopened.element('translatedText').value, '');
  },
}, {
  name: 'restoring a replacement document aborts the previous request before reading retained state',
  async fn() {
    const page = await openPage();
    page.source('Draft with an outstanding request');
    await page.start();
    const [{ signal }] = page.requests;
    assert.equal(signal.aborted, false);

    const read = page.platform.chrome.storage.session.get;
    let release;
    page.platform.chrome.storage.session.get = async key => {
      await new Promise(resolve => { release = resolve; });
      return read(key);
    };
    await openPage({ previous: page, documentId: 'replacement-document', beforeReady: async ({ flush }) => {
      await flush();
      assert.equal(typeof release, 'function');
      const abortedWhileWaiting = signal.aborted;
      release();
      assert.equal(abortedWhileWaiting, true);
    } });
  },
}, {
  name: 'document replacement during a settings read prevents provider dispatch',
  async fn() {
    const page = await openPage();
    const read = page.platform.chrome.storage.local.get;
    let release;
    page.platform.chrome.storage.local.get = async (...args) => {
      await new Promise(resolve => { release = resolve; });
      return read(...args);
    };
    page.source('Must never leave the departed document');
    await page.start();
    assert.equal(typeof release, 'function');
    page.frames.set(90, 'replacement-document');
    release();
    await page.flush();
    assert.equal(page.requests.length, 0);
    assert.equal(page.element('translatedText').value, '');
    assert.equal(page.element('errorBox').hidden, false);
  },
}, {
  name: 'immediate reload preserves the latest draft accepted at message ingress',
  async fn() {
    const page = await openPage();
    page.source('Earlier accepted draft');
    await page.flush();
    page.source('Newest accepted draft');
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, 'Newest accepted draft');
    const stale = structuredClone(page.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
    stale.revision += 100;
    assert.equal((await page.send(stale)).ok, false);
    assert.equal((await restored.reload()).element('sourceText').value, 'Newest accepted draft');
    assert.equal(page.requests.length, 0);
  },
}, {
  name: 'a populated line cannot replace an empty paragraph in a completed response',
  async fn() {
    const page = await openPage();
    page.source('A\n\nB');
    await page.start();
    page.requests[0].respond('가\n나\n다');
    await page.flush();
    assert.equal(page.element('translatedText').value, '');
    assert.equal(page.element('errorBox').hidden, false);
    assert.equal(page.element('btnResume').disabled, false);
    await page.resume();
    assert.deepEqual(page.requests.map(request => request.body.input), ['A\n\nB', 'A\n\nB']);
    page.requests[1].respond('가\n\n나');
    await page.flush();
    assert.equal(page.element('translatedText').value, '가\n\n나');
  },
}, {
  name: 'Clear stays disabled until restoration finishes and stays available during an active job',
  async fn() {
    const page = await openPage({ beforeReady: async ({ element, event }) => {
      assert.equal(element('btnClear').disabled, true);
      event('btnClear', 'click');
    } });
    assert.equal(page.messages.some(message => message.type === 'CLEAR_TEXT_TRANSLATION_STATE'), false);
    page.source('Original');
    await page.start();
    assert.equal(page.element('btnClear').disabled, false);
  },
}, {
  name: 'uncertain language requires a manual choice and incomplete work cannot be swapped',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    await page.start();
    assert.equal(page.element('btnSwap').disabled, true);
    page.event('btnSwap', 'click');
    assert.equal(page.element('sourceText').value, 'Hello');
    page.requests[0].respond('안녕', 'completed', null);
    await page.flush();
    page.event('btnSwap', 'click');
    assert.equal(page.element('sourceText').value, 'Hello');
    assert.equal(page.element('errorBox').hidden, false);
    page.element('sourceLanguage').value = 'English';
    page.event('translationSettings', 'change');
    page.event('btnSwap', 'click');
    await page.flush();
    assert.equal(page.element('sourceText').value, '안녕');
    assert.equal(page.element('sourceLanguage').value, 'Korean');
    assert.equal(page.element('targetLanguage').value, 'English');
    assert.equal(page.requests.length, 1);
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, '안녕');
    assert.ok(restored.element('resultRelationship').textContent);
    assert.equal(restored.requests.length, 1);
  },
}, {
  name: 'previous result remains associated with its old input until a valid new run',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    await page.start();
    page.requests[0].respond('안녕');
    await page.flush();
    assert.equal(page.element('resultRelationship').textContent, '');
    page.source('');
    assert.ok(page.element('resultRelationship').textContent);
    page.source('Hello');
    assert.equal(page.element('resultRelationship').textContent, '');
    page.source('');
    await page.start();
    assert.equal(page.element('translatedText').value, '안녕');
    assert.equal(page.requests.length, 1);
    page.source('Next');
    await page.start();
    assert.equal(page.element('translatedText').value, '');
    assert.equal(page.element('resultRelationship').textContent, '');
    assert.equal(page.requests[1].body.input, 'Next');
  },
}, {
  name: 'completed result swaps using its original language snapshot without a request',
  async fn() {
    const page = await openPage();
    page.element('sourceLanguage').value = 'English';
    page.source('Hello');
    await page.start();
    page.requests[0].respond('안녕');
    await page.flush();
    page.element('targetLanguage').value = 'Japanese';
    page.element('sourceLanguage').value = 'French';
    page.event('translationSettings', 'input');
    page.event('btnSwap', 'click');
    await page.flush();
    assert.equal(page.element('sourceText').value, '안녕');
    assert.equal(page.element('sourceLanguage').value, 'Korean');
    assert.equal(page.element('targetLanguage').value, 'English');
    assert.equal(page.element('translatedText').value, '안녕');
    assert.equal(page.requests.length, 1);
  },
}, {
  name: 'reload restores idle input and page settings without requesting a translation',
  async fn() {
    const page = await openPage();
    page.source('Retained draft');
    page.element('targetLanguage').value = 'Japanese';
    page.event('translationSettings', 'input');
    await page.flush();
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, 'Retained draft');
    assert.equal(restored.element('targetLanguage').value, 'Japanese');
    assert.equal(restored.requests.length, 0);
  },
}, {
  name: 'worker replacement cannot let immediate reload overtake Clear or replay an older save',
  async fn() {
    const page = await openPage();
    page.source('Delete after worker replacement');
    await page.flush();
    const oldSave = structuredClone(page.messages.find(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE'));
    page.replaceWorker();
    page.storage.hold = true;
    page.event('btnClear', 'click');
    await page.flush();
    const restored = await page.reload({ beforeReady: async () => {
      await page.flush();
      page.storage.hold = false;
      page.storage.held.splice(0).forEach(release => release());
    } });
    assert.equal(restored.element('sourceText').value, '');
    assert.equal(restored.element('translatedText').value, '');
    restored.replaceWorker();
    await page.send(oldSave);
    const again = await restored.reload();
    assert.equal(again.element('sourceText').value, '');
  },
}, {
  name: 'old document Clear cannot delete a new document draft after ownership changes',
  async fn() {
    const page = await openPage();
    page.source('Old draft');
    page.event('btnClear', 'click');
    await page.flush();
    const oldClear = structuredClone(page.messages.find(message => message.type === 'CLEAR_TEXT_TRANSLATION_STATE'));
    const restored = await page.reload();
    restored.source('New document draft');
    await restored.flush();
    restored.replaceWorker();
    assert.equal((await page.send({ ...oldClear, revision: oldClear.revision + 100 })).ok, false);
    const again = await restored.reload();
    assert.equal(again.element('sourceText').value, 'New document draft');
  },
}, {
  name: 'Clear revision survives worker replacement and refuses an older save from the same document',
  async fn() {
    const page = await openPage();
    page.source('Deleted old draft');
    await page.flush();
    const oldSave = structuredClone(page.messages.find(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE'));
    page.event('btnClear', 'click');
    await page.flush();
    page.replaceWorker();
    await page.send(oldSave);
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, '');
    assert.equal(restored.element('translatedText').value, '');
  },
}, {
  name: 'Clear accepted behind a delayed native restore still deletes the draft before reload',
  async fn() {
    const page = await openPage();
    page.source('Delete before immediate reload');
    await page.flush();
    page.frames.hold = true;
    const lookup = page.send({ type: 'GET_TEXT_TRANSLATION_STATE' });
    await page.flush();
    page.event('btnClear', 'click');
    await page.flush();
    page.frames.hold = false;
    const pending = page.reload({ beforeReady: async () => {
      await page.flush();
      page.frames.pending.splice(0).forEach(release => release());
    } });
    const restored = await pending;
    await lookup;
    assert.equal(restored.element('sourceText').value, '');
    assert.equal(restored.element('translatedText').value, '');
  },
}, {
  name: 'reload preserves the newest accepted draft queued behind an earlier storage write',
  async fn() {
    const page = await openPage();
    page.storage.hold = true;
    page.source('Earlier draft');
    await page.flush();
    page.source('Newest draft');
    await page.flush();
    const restored = await page.reload({ beforeReady: async () => {
      await page.flush();
      page.storage.hold = false;
      page.storage.held.splice(0).forEach(release => release());
    } });
    assert.equal(restored.element('sourceText').value, 'Newest draft');
    assert.equal(restored.requests.length, 0);
  },
}, {
  name: 'tab closure during deferred frame lookup cannot recreate deleted retained state',
  async fn() {
    const page = await openPage();
    page.source('Late draft');
    await page.flush();
    page.frames.hold = true;
    const lookup = page.send({ type: 'GET_TEXT_TRANSLATION_STATE' });
    await page.flush();
    await page.close();
    page.frames.hold = false;
    page.frames.release();
    assert.equal((await lookup).ok, false);
    await page.flush();
    assert.equal(Object.hasOwn(page.session, 'text-translation:90'), false);
  },
}, {
  name: 'reload waits for already-issued storage and refuses old document writes and changed-setting resume',
  async fn() {
    const page = await openPage();
    page.source('Original');
    await page.start();
    await page.stop();
    page.storage.hold = true;
    page.element('model').value = 'new-model';
    page.event('translationSettings', 'input');
    await page.flush();
    const oldSave = structuredClone(page.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
    const pending = page.reload();
    page.storage.hold = false;
    page.storage.held.splice(0).forEach(release => release());
    const restored = await pending;
    assert.equal(restored.element('model').value, 'new-model');
    assert.equal(restored.element('btnResume').disabled, true);
    await restored.resume();
    assert.equal(restored.requests.length, 1);
    oldSave.revision += 100;
    assert.equal((await page.send(oldSave)).ok, false);
    const again = await restored.reload();
    assert.equal(again.element('model').value, 'new-model');
    assert.equal(again.requests.length, 1);
    assert.equal(JSON.stringify(page.storage.writes).includes('sk-test-synthetic'), false);
    assert.equal(JSON.stringify(page.storage.writes).includes('sk-router-synthetic'), false);
  },
}, {
  name: 'tabs own separate drafts, completed results and cancellation while duplicated pages start empty',
  async fn() {
    const first = await openPage();
    first.source('First tab');
    await first.start();
    const second = await openPage({ previous: first, tabId: 91, documentId: 'second' });
    assert.equal(second.element('sourceText').value, '');
    second.source('Second tab');
    await second.start();
    await first.close();
    assert.equal(first.requests[0].signal.aborted, true);
    assert.equal(first.requests[1].signal.aborted, false);
    first.requests[0].respond('닫힌 탭');
    first.requests[1].respond('둘째 결과');
    await second.flush();
    const restored = await second.reload();
    assert.equal(restored.element('sourceText').value, 'Second tab');
    assert.equal(restored.element('translatedText').value, '둘째 결과');
    const reopened = await openPage({ previous: restored, tabId: 92, documentId: 'reopened' });
    assert.equal(reopened.element('sourceText').value, '');
    assert.equal(reopened.element('translatedText').value, '');
    assert.equal(Object.hasOwn(first.session, 'text-translation:90'), false);
  },
}, {
  name: 'Clear hides an older save failure and persists only the deletion',
  async fn() {
    const page = await openPage();
    const storage = page.platform.chrome.storage.session;
    const set = storage.set;
    const draft = 'Draft with a pending save';
    const write = Promise.withResolvers();
    let saveStarted = false;
    storage.set = async items => {
      if (Object.values(items)[0].state?.source === draft && !saveStarted) {
        saveStarted = true;
        await write.promise;
      }
      await set(items);
    };
    page.source(draft);
    await page.flush();
    assert.equal(saveStarted, true);

    const beforeClear = page.messages.length;
    page.event('btnClear', 'click');
    write.reject(new Error('Earlier save failed'));
    assert.deepEqual(await page.send({ type: 'GET_TEXT_TRANSLATION_STATE' }), { ok: true, state: null });
    await page.flush();

    assert.equal(page.element('sourceText').value, '');
    assert.equal(page.element('errorBox').hidden, true);
    assert.deepEqual(page.messages.slice(beforeClear, -1).map(message => message.type),
      ['CLEAR_TEXT_TRANSLATION_STATE']);
  },
}, {
  name: 'Clear reports its own storage failure and the prior draft remains recoverable',
  async fn() {
    const page = await openPage();
    const draft = 'Previously saved draft';
    page.source(draft);
    await page.flush();
    const storage = page.platform.chrome.storage.session;
    const set = storage.set;
    storage.set = async items => {
      if (Object.values(items)[0].state === null) throw new Error('Clear failed');
      await set(items);
    };

    page.event('btnClear', 'click');
    await page.flush();
    assert.equal(page.element('sourceText').value, '');
    assert.equal(page.element('errorBox').hidden, false);
    assert.match(page.element('errorBox').textContent, /previous draft.*still saved/i);
    assert.match(page.element('errorBox').textContent, /Clear all again/i);
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, draft);
    storage.set = set;
    restored.event('btnClear', 'click');
    await restored.flush();
    assert.equal((await restored.reload()).element('sourceText').value, '');
  },
}, {
  name: 'a pending save failure stays hidden after the Text Translation page closes',
  async fn() {
    const page = await openPage();
    const write = Promise.withResolvers();
    let saveStarted = false;
    page.platform.chrome.storage.session.set = () => {
      saveStarted = true;
      return write.promise;
    };
    page.source('Draft with a pending save');
    await page.flush();
    assert.equal(saveStarted, true);

    await page.close();
    write.reject(new Error('Pending save failed'));
    await page.flush();
    assert.equal(page.element('errorBox').hidden, true);
  },
}, {
  name: 'translation waits for a successful initial save before requesting the provider',
  async fn() {
    const page = await openPage();
    page.source('Draft that cannot be saved at start');
    await page.flush();
    const storage = page.platform.chrome.storage.session;
    const set = storage.set;
    storage.set = async items => {
      if (Object.values(items)[0].state.job?.status === 'running') throw new Error('Initial save failed');
      await set(items);
    };

    await page.start();
    assert.equal(page.requests.length, 0);
    assert.equal(page.element('status').textContent, 'Translation failed.');
    assert.equal(page.element('errorBox').hidden, false);
    assert.match(page.element('errorBox').textContent, /Could not retain this translation/);
  },
}, {
  name: 'Clear and tab closure follow pending writes and reject stale document saves',
  async fn() {
    for (const action of ['clear', 'close']) {
      const page = await openPage();
      page.source('Unique source to delete');
      await page.start();
      page.requests[0].respond('고유한 삭제 대상 결과');
      await page.flush();
      page.storage.hold = true;
      page.source('Delete this draft');
      await page.flush();
      assert.equal(page.storage.held.length, 1);
      const oldSave = structuredClone(page.messages.filter(message => message.type === 'SAVE_TEXT_TRANSLATION_STATE').at(-1));
      if (action === 'clear') page.event('btnClear', 'click');
      else await page.close();
      page.storage.hold = false;
      page.storage.held.splice(0).forEach(release => release());
      await page.flush();
      for (const value of ['Unique source to delete', '고유한 삭제 대상 결과', 'Delete this draft']) {
        assert.equal(JSON.stringify(page.session).includes(value), false, action);
      }
      const stale = await page.send(oldSave);
      if (action === 'close') assert.equal(stale.ok, false);
      await page.flush();
      for (const value of ['Unique source to delete', '고유한 삭제 대상 결과', 'Delete this draft']) {
        assert.equal(JSON.stringify(page.session).includes(value), false, action);
      }
      const restored = action === 'clear' ? await page.reload() :
        await openPage({ previous: page, tabId: 91, documentId: 'new-tab' });
      assert.equal(restored.element('sourceText').value, '', action);
      assert.equal(restored.element('translatedText').value, '', action);
    }
  },
}, {
  name: 'reload interrupts running work and restores completed portions for explicit resume only',
  async fn() {
    for (const status of ['running', 'stopped', 'failed', 'complete']) {
      const page = await openPage();
      const first = 'A'.repeat(8000) + '\n\n';
      const second = 'B'.repeat(8000);
      page.source(first + second);
      await page.start();
      page.requests[0].respond('앞부분');
      await page.flush();
      if (status === 'stopped') await page.stop();
      if (status === 'failed') {
        page.requests[1].respond('실패', 'incomplete');
        await page.flush();
      }
      if (status === 'complete') {
        page.requests[1].respond('끝부분');
        await page.flush();
      }
      const restored = await page.reload();
      assert.equal(restored.element('sourceText').value, first + second, status);
      assert.equal(restored.element('translatedText').value, status === 'complete' ? '앞부분\n\n끝부분' : '앞부분\n\n', status);
      assert.equal(restored.requests.length, 2, status);
      assert.equal(restored.element('btnResume').disabled, status === 'complete', status);
      page.requests[1].respond('오래된 응답');
      await page.flush();
      if (status !== 'complete') {
        await restored.resume();
        assert.deepEqual(restored.requests.map(request => request.body.input), [first, second, second]);
        restored.requests[2].respond('새 끝부분');
        await restored.flush();
        assert.equal(restored.element('translatedText').value, '앞부분\n\n새 끝부분');
      }
      const again = await restored.reload();
      assert.equal(again.element('translatedText').value, status === 'complete' ? '앞부분\n\n끝부분' : '앞부분\n\n새 끝부분');
    }
  },
}, {
  name: 'the final result completes translation while its save is pending and survives reload',
  async fn() {
    const page = await openPage();
    const first = 'A'.repeat(8000) + '\n\n';
    const second = 'B'.repeat(8000);
    page.source(first + second);
    await page.start();
    page.requests[0].respond('앞부분');
    await page.flush();

    page.storage.hold = true;
    page.requests[1].respond('끝부분');
    await page.flush();
    assert.equal(page.element('translatedText').value, '앞부분\n\n끝부분');
    assert.equal(page.element('status').textContent, 'Translation complete.');
    assert.equal(page.element('btnStop').disabled, true);
    assert.equal(page.element('btnSwap').disabled, false);
    assert.equal(page.storage.held.length, 1);

    const restored = await page.reload({ beforeReady: () => {
      page.storage.hold = false;
      page.storage.held.shift()();
    } });
    assert.equal(restored.element('translatedText').value, '앞부분\n\n끝부분');
    assert.equal(restored.element('progressStatus').textContent, '2 of 2 parts complete.');
    assert.equal(restored.element('btnResume').disabled, true);
    assert.equal(restored.element('btnSwap').disabled, false);
    assert.deepEqual(restored.requests.map(request => request.body.input), [first, second]);
  },
}, {
  name: '60,000 Unicode code points run once in bounded sequential units and invalid input preserves results',
  async fn() {
    const page = await openPage();
    page.source('😀'.repeat(60000));
    assert.deepEqual(page.element('inputHint').textContent.match(/\d[\d,]*/g), ['60,000', '60,000']);
    await page.start();
    for (let index = 0; index < 5; index += 1) {
      assert.equal(page.requests.length, index + 1);
      assert.equal(page.requests[index].body.input, '😀'.repeat(12000));
      page.requests[index].respond(['하나', '둘', '셋', '넷', '다섯'][index]);
      await page.flush();
    }
    assert.equal(page.element('translatedText').value, '하나둘셋넷다섯');
    assert.equal(page.element('btnResume').disabled, true);
    for (const invalid of ['', ' \n ', '😀'.repeat(60001)]) {
      page.source(invalid);
      await page.start();
      assert.equal(page.requests.length, 5);
      assert.equal(page.element('sourceText').value, invalid);
      assert.equal(page.element('translatedText').value, '하나둘셋넷다섯');
      assert.equal(page.element('errorBox').hidden, false);
    }
  },
}, {
  name: 'paragraph boundaries survive partial completion, Stop and resume without re-requesting completed source',
  async fn() {
    const page = await openPage();
    const first = 'A'.repeat(8000) + '\n\n';
    const second = 'B'.repeat(8000);
    page.source(first + second);
    await page.start();
    assert.equal(page.requests[0].body.input, first);
    page.requests[0].respond('첫 문단');
    await page.flush();
    assert.equal(page.requests.length, 2);
    assert.equal(page.element('translatedText').value, '첫 문단\n\n');
    await page.stop();
    assert.equal(page.requests[1].signal.aborted, true);
    assert.equal(page.element('btnResume').disabled, false);
    assert.equal(page.element('btnSwap').disabled, true);
    page.event('btnSwap', 'click');
    assert.equal(page.element('sourceText').value, first + second);
    page.requests[1].respond('오래된 응답');
    await page.flush();
    assert.equal(page.element('translatedText').value, '첫 문단\n\n');
    await page.resume();
    assert.equal(page.requests.length, 3);
    assert.deepEqual(page.requests.map(request => request.body.input), [first, second, second]);
    page.requests[2].respond('나머지');
    await page.flush();
    assert.equal(page.element('translatedText').value, '첫 문단\n\n나머지');
  },
}, {
  name: 'incomplete or malformed units retain the completed prefix until explicit resume',
  async fn() {
    for (const status of ['incomplete', 'failed', 'in_progress']) {
      const page = await openPage();
      page.source('A'.repeat(8000) + '\n\n' + 'B'.repeat(8000));
      await page.start();
      page.requests[0].respond('앞부분');
      await page.flush();
      page.requests[1].respond('잘린 응답', status);
      await page.flush();
      assert.equal(page.requests.length, 2);
      assert.equal(page.element('translatedText').value, '앞부분\n\n');
      assert.equal(page.element('btnResume').disabled, false);
      assert.equal(page.element('errorBox').hidden, false);
      await page.resume();
      assert.equal(page.requests.length, 3);
      assert.equal(page.requests[2].body.input, 'B'.repeat(8000));
      page.requests[2].respond('뒷부분');
      await page.flush();
      assert.equal(page.element('translatedText').value, '앞부분\n\n뒷부분');
    }
  },
}, {
  name: 'every effective source and translation setting must match before resume',
  async fn() {
    for (const [field, value] of [['sourceText', 'changed'], ['sourceLanguage', 'French'],
      ['targetLanguage', 'Japanese'], ['tone', 'formal'], ['service', 'openrouter'],
      ['model', 'another-model'], ['reasoningEffort', 'high']]) {
      const page = await openPage();
      page.source('Original');
      await page.start();
      await page.stop();
      page.element(field).value = value;
      if (field === 'service') page.event(field, 'change');
      page.event(field === 'sourceText' ? field : 'translationSettings', 'input');
      assert.equal(page.element('btnResume').disabled, true, field);
      await page.resume();
      assert.equal(page.requests.length, 1, field);
    }
  },
}, {
  name: 'late Chrome delivery from a completed old request cannot overwrite a resumed generation',
  async fn() {
    const page = await openPage();
    const first = 'A'.repeat(8000) + '\n\n';
    const second = 'B'.repeat(8000);
    page.source(first + second);
    await page.start();
    page.requests[0].respond('앞부분');
    await page.flush();
    page.holdDelivery(true);
    page.requests[1].respond('오래된 뒷부분');
    await page.flush();
    await page.stop();
    await page.resume();
    assert.deepEqual(page.requests.map(request => request.body.input), [first, second, second]);
    page.holdDelivery(false);
    page.requests[2].respond('새 뒷부분');
    await page.flush();
    await page.releaseDelivery();
    assert.equal(page.element('translatedText').value, '앞부분\n\n새 뒷부분');
    assert.equal(page.element('btnResume').disabled, true);
    assert.equal(page.requests.length, 3);
  },
}, {
  name: 'paragraph splitting prefers a blank line over a later single CRLF',
  async fn() {
    const page = await openPage();
    const first = 'A'.repeat(4000) + '\n\n';
    const rest = 'B'.repeat(4000) + '\r\n' + 'C'.repeat(8000);
    page.source(first + rest);
    await page.start();
    assert.equal(page.requests[0].body.input, first);
    page.requests[0].respond('문단');
    await page.flush();
    assert.equal(page.requests[1].body.input, 'B'.repeat(4000) + '\r\n' + 'C'.repeat(7998));
    page.requests[1].respond('첫 줄\r\n둘째 줄');
    await page.flush();
    assert.equal(page.requests[2].body.input, 'CC');
    page.requests[2].respond('끝');
    await page.flush();
    assert.equal(page.element('translatedText').value, '문단\n\n첫 줄\r\n둘째 줄끝');
    assert.equal(page.requests.map(request => request.body.input).join(''), first + rest);
  },
}, {
  name: 'a CRLF at a request boundary and whitespace-only units remain lossless',
  async fn() {
    const page = await openPage();
    page.source('A'.repeat(11999) + '\r\n' + 'B');
    await page.start();
    assert.equal(page.requests[0].body.input, 'A'.repeat(11999));
    page.requests[0].respond('앞');
    await page.flush();
    assert.equal(page.requests[1].body.input, '\r\nB');
    page.requests[1].respond('뒤');
    await page.flush();
    assert.equal(page.element('translatedText').value, '앞\r\n뒤');
    assert.equal(page.requests.map(request => request.body.input).join(''), 'A'.repeat(11999) + '\r\nB');
  },
}, {
  name: 'oversized whitespace is preserved locally and internal line loss cannot complete a unit',
  async fn() {
    const page = await openPage();
    page.source(' '.repeat(12000) + 'Hello\n\nWorld\n');
    await page.start();
    assert.equal(page.requests.length, 1);
    assert.equal(page.requests[0].body.input, 'Hello\n\nWorld\n');
    page.requests[0].respond('줄이 사라진 응답');
    await page.flush();
    assert.equal(page.element('translatedText').value, ' '.repeat(12000));
    assert.equal(page.element('btnResume').disabled, false);
    await page.resume();
    page.requests[1].respond('안녕\n\n세상');
    await page.flush();
    assert.equal(page.element('translatedText').value, ' '.repeat(12000) + '안녕\n\n세상\n');
  },
}, {
  name: 'source and translation text declare their own language instead of inheriting English',
  async fn() {
    const page = await openPage();
    assert.equal(page.element('sourceText').lang, '');
    assert.equal(page.element('translatedText').lang, '');
    page.element('sourceLanguage').value = 'English';
    page.source('Hello');
    assert.equal(page.element('sourceText').lang, 'en');
    page.element('sourceLanguage').value = 'Korean';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, 'ko');
    page.element('sourceLanguage').value = 'ko';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, 'ko');
    page.element('sourceLanguage').value = 'en';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, 'en');
    page.element('sourceLanguage').value = 'Japanese';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, '');
    page.element('sourceLanguage').value = 'Korean';
    page.element('targetLanguage').value = 'English';
    page.source('안녕');
    await page.start();
    assert.equal(page.element('translatedText').value, '');
    assert.equal(page.element('translatedText').lang, '');
    page.requests[0].respond('Hello', 'completed', 'Korean');
    await page.flush();
    assert.equal(page.element('sourceText').lang, 'ko');
    assert.equal(page.element('translatedText').lang, 'en');
    page.element('targetLanguage').value = 'Korean';
    page.element('sourceLanguage').value = 'French';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, '');
    assert.equal(page.element('translatedText').value, 'Hello');
    assert.equal(page.element('translatedText').lang, 'en');
    page.source('Next');
    await page.start();
    assert.equal(page.element('translatedText').value, '');
    assert.equal(page.element('translatedText').lang, '');
  },
}, {
  name: 'source and translation fields declare an unknown language in the page markup',
  fn() {
    const html = fs.readFileSync(require.resolve('../extension/text-translation.html'), 'utf8');
    for (const id of ['sourceText', 'translatedText']) {
      const tag = html.match(new RegExp(`<textarea\\b[^>]*\\bid="${id}"[^>]*>`));
      assert.equal(tag?.[0].match(/\blang="([^"]*)"/)?.[1], '');
    }
  },
}, {
  name: 'detected source language belongs only to that same unchanged source',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    assert.equal(page.element('sourceText').lang, '');
    await page.start();
    page.requests[0].respond('안녕', 'completed', 'English');
    await page.flush();
    assert.equal(page.element('sourceText').lang, 'en');
    assert.equal(page.element('translatedText').lang, 'ko');
    page.element('targetLanguage').value = 'English';
    page.event('translationSettings', 'input');
    assert.equal(page.element('sourceText').lang, 'en');
    assert.equal(page.element('translatedText').value, '안녕');
    assert.equal(page.element('translatedText').lang, 'ko');
    page.source('Hello!');
    assert.equal(page.element('sourceText').lang, '');
    assert.equal(page.element('translatedText').lang, 'ko');
    page.source('Hello');
    assert.equal(page.element('sourceText').lang, 'en');
    await page.flush();
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, 'Hello');
    assert.equal(restored.element('translatedText').value, '안녕');
    assert.equal(restored.element('targetLanguage').value, 'English');
    assert.equal(restored.element('sourceText').lang, 'en');
    assert.equal(restored.element('translatedText').lang, 'ko');
    restored.element('sourceLanguage').value = ' auto ';
    restored.event('translationSettings', 'input');
    assert.equal(restored.element('sourceText').lang, 'en');
  },
}, {
  name: 'unknown and uncertain source languages do not inherit English',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    await page.start();
    page.requests[0].respond('안녕', 'completed', null);
    await page.flush();
    assert.equal(page.element('sourceText').lang, '');
    assert.equal(page.element('translatedText').lang, 'ko');
    page.element('targetLanguage').value = 'Japanese';
    page.source('Next');
    await page.start();
    page.requests[1].respond('結果', 'completed', 'Japanese');
    await page.flush();
    assert.equal(page.element('sourceText').lang, '');
    assert.equal(page.element('translatedText').lang, '');
  },
}, {
  name: 'swap, reload, and clear declare the language of the text left visible',
  async fn() {
    const page = await openPage();
    page.element('sourceLanguage').value = 'English';
    page.source('Hello');
    await page.start();
    page.requests[0].respond('안녕', 'completed', 'English');
    await page.flush();
    page.event('btnSwap', 'click');
    await page.flush();
    assert.equal(page.element('sourceText').value, '안녕');
    assert.equal(page.element('sourceLanguage').value, 'Korean');
    assert.equal(page.element('targetLanguage').value, 'English');
    assert.equal(page.element('translatedText').value, '안녕');
    assert.equal(page.element('sourceText').lang, 'ko');
    assert.equal(page.element('translatedText').lang, 'ko');
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, '안녕');
    assert.equal(restored.element('translatedText').value, '안녕');
    assert.equal(restored.element('sourceLanguage').value, 'Korean');
    assert.equal(restored.element('targetLanguage').value, 'English');
    assert.equal(restored.element('sourceText').lang, 'ko');
    assert.equal(restored.element('translatedText').lang, 'ko');
    restored.event('btnClear', 'click');
    await restored.flush();
    assert.equal(restored.element('sourceText').value, '');
    assert.equal(restored.element('translatedText').value, '');
    assert.equal(restored.element('sourceText').lang, '');
    assert.equal(restored.element('translatedText').lang, '');
  },
}];

exports.tests.push(...['SAVE_TEXT_TRANSLATION_STATE', 'CLEAR_TEXT_TRANSLATION_STATE'].map(type => ({
  name: `a cold worker refuses stale ${type} without poisoning the current document`,
  async fn() {
    const old = await openPage();
    old.source('Old document draft');
    old.event('btnClear', 'click');
    await old.flush();
    old.source('Old document draft');
    await old.flush();
    const stale = structuredClone(old.messages.filter(message => message.type === type).at(-1));
    stale.revision += 100;
    const current = await old.reload();
    current.source('Current document draft');
    await current.flush();
    current.replaceWorker();
    assert.equal((await old.send(stale)).ok, false);
    current.source('Current edit after stale refusal');
    await current.start();
    assert.equal(current.requests.length, 1);
    assert.equal(current.requests[0].body.input, 'Current edit after stale refusal');
    current.requests[0].respond('현재 문서의 결과');
    await current.flush();
    const restored = await current.reload();
    assert.equal(restored.element('sourceText').value, 'Current edit after stale refusal');
    assert.equal(restored.element('translatedText').value, '현재 문서의 결과');
  },
})));

exports.tests.push(...['auto', 'Swahili'].map(language => ({
  name: `padded ${language} source language has one request, resume and swap meaning`,
  async fn() {
    const page = await openPage();
    const first = 'A'.repeat(8000) + '\n\n';
    const second = 'B'.repeat(8000);
    page.element('sourceLanguage').value = ` ${language} `;
    page.source(first + second);
    await page.start();
    const instruction = language === 'auto' ? 'Detect the source language in this same request.' :
      'The source language is Swahili.';
    assert.ok(page.requests[0].body.instructions.includes(instruction));
    page.requests[0].respond('앞부분');
    await page.flush();
    await page.stop();
    page.element('sourceLanguage').value = language;
    page.event('translationSettings', 'input');
    assert.equal(page.element('btnResume').disabled, false);
    await page.resume();
    assert.deepEqual(page.requests.map(request => request.body.input), [first, second, second]);
    assert.ok(page.requests[2].body.instructions.includes(instruction));
    page.requests[2].respond('뒷부분');
    await page.flush();
    page.event('btnSwap', 'click');
    assert.equal(page.element('sourceText').value, '앞부분\n\n뒷부분');
    assert.equal(page.element('targetLanguage').value, language === 'auto' ? 'English' : 'Swahili');
    assert.equal(page.requests.length, 3);
  },
})));

exports.tests.push(...['SAVE_TEXT_TRANSLATION_STATE', 'CLEAR_TEXT_TRANSLATION_STATE'].map(type => ({
  name: `a cold worker records navigation before refusing old ${type} without a new GET`,
  async fn() {
    const old = await openPage();
    old.event('btnClear', 'click');
    await old.flush();
    old.source('Preserve draft across cold navigation');
    await old.flush();
    const stale = structuredClone(old.messages.filter(message => message.type === type).at(-1));
    stale.revision += 100;
    old.replaceWorker();
    old.frames.set(90, 'test-document-reload');
    old.worker.handlers.onNavigationCommitted({ tabId: 90, frameId: 0, documentId: 'test-document-reload' });
    assert.equal((await old.send(stale)).ok, false);
    const current = await old.reload();
    assert.equal(current.element('sourceText').value, 'Preserve draft across cold navigation');
  },
})));

exports.tests.push({
  name: 'a failed final save leaves the completed translation available to copy or swap',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    await page.start();
    page.platform.chrome.storage.session.set = async () => { throw new Error('Storage unavailable'); };
    page.requests[0].respond('안녕');
    await page.flush();
    assert.equal(page.element('status').textContent, 'Translation complete.');
    assert.equal(page.element('translatedText').value, '안녕');
    assert.equal(page.element('btnSwap').disabled, false);
    assert.equal(page.element('errorBox').hidden, false);
    assert.match(page.element('errorBox').textContent, /Could not retain/);
  },
}, {
  name: 'older drafts with every result restore as complete regardless of their saved status',
  async fn() {
    const page = await openPage();
    page.source('Hello');
    await page.start();
    page.requests[0].respond('안녕');
    await page.flush();
    let current = page;
    for (const status of ['running', 'stopped', 'failed']) {
      page.session['text-translation:90'].state.job.status = status;
      current = await current.reload();
      assert.equal(current.element('btnSwap').disabled, false, status);
      assert.equal(current.element('btnResume').disabled, true, status);
      assert.equal(current.element('translatedText').value, '안녕');
    }
  },
});

exports.tests.push({
  name: 'overlong settings identify their fields and preserve the draft without changing the job or executing',
  async fn() {
    const page = await openPage();
    page.source('Original');
    await page.start();
    page.requests[0].respond('원문');
    await page.flush();
    for (const [key, value] of Object.entries({ sourceLanguage: 'French', targetLanguage: 'German', model: 'edited-model' })) {
      page.element(key).value = value;
      page.event('translationSettings', 'input');
      page.element(key).value = 'x'.repeat(201);
      page.event('translationSettings', 'input');
      assert.equal(page.element(key).ariaInvalid, 'true', key);
      assert.match(page.element(key + 'Error').textContent, /200/);
    }
    page.source('Edited draft');
    await page.start();
    assert.equal(page.requests.length, 1);
    const restored = await page.reload();
    assert.equal(restored.element('sourceText').value, 'Edited draft');
    assert.equal(restored.element('model').value, 'edited-model');
    assert.equal(restored.element('targetLanguage').value, 'German');
    assert.equal(restored.element('sourceLanguage').value, 'French');
    assert.equal(restored.element('translatedText').lang, 'ko');
    assert.equal(restored.element('translatedText').value, '원문');
    assert.equal(restored.requests.length, 1);
  },
});

exports.tests.push({
  name: 'Text Translation preserves internal Unicode separators and rejects loss or substitution',
  async fn() {
    for (const translation of ['번역입니다.', '첫 줄\u2029둘째 줄\u2028셋째 줄', '첫 줄\u2028둘째 줄\u2029셋째 줄']) {
      const page = await openPage();
      page.source('  First line\u2028Second line\u2029Third line  ');
      await page.start();
      page.requests[0].respond(translation);
      await page.flush();
      const retained = translation.includes('\u2028둘째');
      assert.equal(page.element('status').textContent, retained ? 'Translation complete.' : 'Translation failed.');
      assert.equal(page.element('translatedText').value, retained ? '  ' + translation + '  ' : '');
    }
  },
});

exports.tests.push({
  name: 'reload retries only the unconfirmed OpenAI field on the next explicit default save',
  async fn() {
    const page = await openPage();
    page.element('model').value = 'draft-model';
    page.event('model', 'input');
    page.event('translationSettings', 'input');
    await page.flush();
    page.holdDelivery(true, 'SAVE_SETTINGS');
    page.event('btnSaveDefaults', 'click');
    await page.flush();
    const restored = await page.reload();
    assert.equal(restored.element('model').value, 'draft-model');
    assert.equal(restored.messages.filter(({ type }) => type === 'SAVE_SETTINGS').length, 1);
    await page.releaseDelivery();
    const { withOptionsScreen } = require('./options-helpers.test');
    await withOptionsScreen(async ({ element, flush }) => {
      element('reasoningEffort').value = 'medium';
      element('reasoningEffort').listeners.change();
      element('btnSave').listeners.click();
      await flush();
    }, { sendSettings: restored.send });
    restored.event('btnSaveDefaults', 'click');
    await restored.flush();
    const next = restored.messages.filter(({ type }) => type === 'SAVE_SETTINGS').at(-1).settings;
    assert.equal(next.model, 'draft-model');
    assert.equal(Object.hasOwn(next, 'reasoningEffort'), false);
    const { settings } = await restored.send({ type: 'GET_SETTINGS' });
    assert.equal(settings.reasoningEffort, 'medium');
  },
}, ...['model', 'reasoningEffort'].map(field => ({
  name: `saving defaults clears only the submitted revision when ${field} is edited again`,
  async fn() {
    const page = await openPage();
    page.element('model').value = 'submitted-model';
    page.event('model', 'input');
    page.event('translationSettings', 'input');
    page.holdDelivery(true, 'SAVE_SETTINGS');
    page.event('btnSaveDefaults', 'click');
    await page.flush();
    const value = field === 'model' ? 'newer-model' : 'high';
    page.element(field).value = value;
    page.event(field, field === 'model' ? 'input' : 'change');
    page.event('translationSettings', 'input');
    await page.flush();
    await page.releaseDelivery();
    const restored = await page.reload();
    assert.equal(restored.element('status').textContent, '');
    assert.equal(restored.element(field).value, value);
    restored.event('btnSaveDefaults', 'click');
    await restored.flush();
    const next = restored.messages.filter(({ type }) => type === 'SAVE_SETTINGS').at(-1).settings;
    assert.equal(next[field], value);
    assert.equal(Object.hasOwn(next, field === 'model' ? 'reasoningEffort' : 'model'), false);
    const again = await restored.reload();
    again.event('btnSaveDefaults', 'click');
    await again.flush();
    const confirmed = again.messages.filter(({ type }) => type === 'SAVE_SETTINGS').at(-1).settings;
    assert.equal(Object.hasOwn(confirmed, field), false);
  },
})), {
  name: 'a defaults acknowledgment reports draft retention failure separately',
  async fn() {
    const page = await openPage();
    page.element('model').value = 'saved-model';
    page.event('model', 'input');
    page.event('translationSettings', 'input');
    await page.flush();
    page.platform.chrome.storage.session.set = async () => { throw new Error('Draft storage unavailable'); };
    page.event('btnSaveDefaults', 'click');
    await page.flush();
    assert.equal(page.element('status').textContent, 'Defaults saved.');
    assert.match(page.element('errorBox').textContent, /could not retain/i);
    assert.equal((await page.send({ type: 'GET_SETTINGS' })).settings.model, 'saved-model');
  },
}, {
  name: 'Options and Text Translation preserve each other’s independently edited defaults in both save orders',
  async fn() {
    const { withOptionsScreen } = require('./options-helpers.test');
    for (const textFirst of [true, false]) {
      const text = await openPage();
      await withOptionsScreen(async ({ element, flush }) => {
        assert.equal(element('model').value, 'test-model');
        text.element('reasoningEffort').value = 'high';
        text.event('reasoningEffort', 'change');
        text.element('service').value = 'openrouter';
        text.event('service', 'change');
        element('model').value = 'options-edited-model';
        element('model').listeners.input();
        const saveText = async () => { text.event('btnSaveDefaults', 'click'); await text.flush(); };
        const saveOptions = async () => { element('btnSave').listeners.click(); await flush(); };
        for (const save of textFirst ? [saveText, saveOptions] : [saveOptions, saveText]) await save();
        const { settings } = await text.send({ type: 'GET_SETTINGS' });
        assert.equal(settings.model, 'options-edited-model');
        assert.equal(settings.reasoningEffort, 'high');
        const sent = text.messages.find(message => message.type === 'SAVE_SETTINGS' && message.settings.service === 'openrouter');
        assert.equal(Object.hasOwn(sent.settings, 'model'), false);
        assert.equal(sent.settings.reasoningEffort, 'high');
        await text.send({ type: 'SAVE_SETTINGS', settings: { reasoningEffort: 'medium' } });
        await saveText();
        assert.equal((await text.send({ type: 'GET_SETTINGS' })).settings.reasoningEffort, 'medium');
      }, { sendSettings: text.send });
    }
  },
});

exports.tests.push({
  name: 'a bookmarked Text Translation page restores its draft with a fragment',
  async fn() {
    const page = await openPage();
    page.source('A retained draft');
    await page.flush();
    const bookmarked = await page.reload({ fragment: '#sourceText' });
    assert.equal(bookmarked.element('sourceText').value, 'A retained draft');
  },
}, {
  name: 'a paragraph separator splits new work while restored work keeps older request boundaries',
  async fn() {
    const page = await openPage();
    const firstParagraph = 'a'.repeat(6000) + '\u2029';
    const following = 'b'.repeat(7000) + '😀' + '\r\nC';
    page.source(firstParagraph + following);
    await page.start();
    assert.equal(page.requests[0].body.input, firstParagraph);
    page.requests[0].respond('앞');
    await page.flush();
    await page.stop();
    const saved = page.session['text-translation:90'].state.job;
    const oldPrefix = (firstParagraph + following).slice(0, 12000);
    const oldSuffix = (firstParagraph + following).slice(12000);
    saved.units = [oldPrefix, oldSuffix];
    saved.results = [{ translation: '앞\u2029중간', sourceLanguage: 'English' }];
    const restored = await page.reload();
    assert.equal(restored.element('translatedText').value, '앞\u2029중간');
    await restored.resume();
    assert.deepEqual(restored.requests.map(request => request.body.input), [firstParagraph, following, oldSuffix]);
    restored.requests[2].respond('뒤\r\n끝');
    await restored.flush();
    assert.equal(restored.element('translatedText').value, '앞\u2029중간뒤\r\n끝');
  },
}, {
  name: 'Text Translation can save a reasoning edit with an unchanged invalid default model',
  async fn() {
    const page = await openPage();
    const legacy = 'm'.repeat(201);
    await page.platform.chrome.storage.local.set({ settings: { model: legacy } });
    const restored = await page.reload();
    assert.equal(restored.element('model').value, legacy);
    restored.element('reasoningEffort').value = 'high';
    restored.event('reasoningEffort', 'change');
    restored.event('translationSettings', 'change');
    restored.event('btnSaveDefaults', 'click');
    await restored.flush();
    const submission = restored.messages.find(({ type }) => type === 'SAVE_SETTINGS');
    assert.equal(submission?.settings.reasoningEffort, 'high');
    assert.equal(Object.hasOwn(submission.settings, 'model'), false);
    const { settings } = await restored.send({ type: 'GET_SETTINGS' });
    assert.equal(settings.model, legacy);
    assert.equal(settings.reasoningEffort, 'high');
  },
}, {
  name: 'Text Translation saves unrelated defaults without promoting an inherited invalid language',
  async fn() {
    const original = await openPage();
    const legacy = 'L'.repeat(201);
    await original.platform.chrome.storage.local.set({ settings: { targetLanguage: legacy } });
    let page = await original.reload();
    assert.equal(page.element('targetLanguage').value, legacy);

    async function saveReasoning(value) {
      page.element('reasoningEffort').value = value;
      page.event('reasoningEffort', 'change');
      page.event('translationSettings', 'change');
      page.event('btnSaveDefaults', 'click');
      await page.flush();
      return page.messages.filter(({ type }) => type === 'SAVE_SETTINGS').at(-1)?.settings;
    }

    const initial = await saveReasoning('high');
    assert.equal(initial?.reasoningEffort, 'high');
    assert.equal(Object.hasOwn(initial, 'targetLanguage'), false);
    assert.equal((await page.send({ type: 'GET_SETTINGS' })).settings.targetLanguage, legacy);
    page = await page.reload();
    assert.equal(page.element('targetLanguage').value, 'Korean');
    const fallback = await saveReasoning('medium');
    assert.equal(Object.hasOwn(fallback, 'targetLanguage'), false);

    delete page.session['text-translation:90'].state.canSaveTargetLanguage;
    page = await page.reload();
    const oldDraft = await saveReasoning('low');
    assert.equal(Object.hasOwn(oldDraft, 'targetLanguage'), false);

    page.element('targetLanguage').value = 'Korean';
    page.event('targetLanguage', 'input');
    page.event('translationSettings', 'input');
    await page.flush();
    page = await page.reload();
    const selected = await saveReasoning('high');
    assert.equal(selected.targetLanguage, 'Korean');
    assert.equal((await page.send({ type: 'GET_SETTINGS' })).settings.targetLanguage, 'Korean');
  },
}, {
  name: 'Text Translation old drafts can inherit a blank shared language',
  async fn() {
    const initial = await openPage();
    await initial.platform.chrome.storage.local.set({ settings: { targetLanguage: '' } });
    const page = await initial.reload();
    page.source('Previously retained source text.');
    await page.flush();
    delete page.session['text-translation:90'].state.canSaveTargetLanguage;
    const restored = await page.reload();
    restored.element('reasoningEffort').value = 'high';
    restored.event('reasoningEffort', 'change');
    restored.event('btnSaveDefaults', 'click');
    await restored.flush();
    const submitted = restored.messages.find(({ type }) => type === 'SAVE_SETTINGS');
    assert.equal(submitted?.settings.reasoningEffort, 'high');
    assert.equal(Object.hasOwn(submitted.settings, 'targetLanguage'), false);
    assert.equal((await restored.send({ type: 'GET_SETTINGS' })).settings.targetLanguage, '');
  },
}, {
  name: 'Text Translation validates the same normalized model and target lengths as Options',
  async fn() {
    const page = await openPage();
    const boundary = 'z'.repeat(200);
    for (const field of ['model', 'targetLanguage']) {
      page.element(field).value = boundary + 'z';
      page.event(field, 'input');
      page.event('translationSettings', 'input');
      page.event('btnSaveDefaults', 'click');
      await page.flush();
      assert.equal(page.element(field).ariaInvalid, 'true');
      assert.equal(page.messages.some(({ type }) => type === 'SAVE_SETTINGS'), false);
      page.element(field).value = ' ' + boundary + ' ';
      page.event(field, 'input');
      page.event('translationSettings', 'input');
      assert.equal(page.element(field).ariaInvalid, 'false');
    }
    page.event('btnSaveDefaults', 'click');
    await page.flush();
    const { settings } = await page.send({ type: 'GET_SETTINGS' });
    assert.equal(settings.model, boundary);
    assert.equal(settings.targetLanguage, boundary);
  },
}, {
  name: 'padded OpenAI models have the same saved default, dispatch and resume meaning',
  async fn() {
    const page = await openPage();
    page.element('model').value = '  selected-model  ';
    page.event('model', 'input');
    page.event('translationSettings', 'input');
    page.event('btnSaveDefaults', 'click');
    await page.flush();
    assert.equal((await page.send({ type: 'GET_SETTINGS' })).settings.model, 'selected-model');
    page.source('a'.repeat(8000) + '\n\n' + 'b'.repeat(8000));
    await page.start();
    assert.equal(page.requests[0].body.model, 'selected-model');
    page.requests[0].respond('앞');
    await page.flush();
    await page.stop();
    page.element('model').value = 'selected-model';
    page.event('translationSettings', 'input');
    assert.equal(page.element('btnResume').disabled, false);
    await page.resume();
    assert.equal(page.requests[2].body.model, 'selected-model');
    await page.stop();
    page.element('service').value = 'openrouter';
    page.event('service', 'change');
    await page.start();
    assert.equal(page.requests[3].body.model, require('../extension/default-model.js').OPENROUTER_MODEL);
    await page.stop();
    page.element('service').value = 'openai';
    page.event('service', 'change');
    assert.equal(page.element('model').value, 'selected-model');
  },
});

exports.tests.push({
  name: 'the bookmarked page still checks extension, exact path, top frame and native tab ownership',
  async fn() {
    const page = await openPage();
    const sender = { id: 'test', tab: { id: 90 }, frameId: 0, documentId: 'test-document',
      url: 'chrome-extension://test/text-translation.html#sourceText' };
    const send = from => new Promise(resolve => page.worker.handlers.onMessage(
      { type: 'GET_TEXT_TRANSLATION_STATE' }, from, resolve));
    for (const invalid of [
      { id: 'different-extension' }, { frameId: 1 }, { documentId: 'departed-document' },
      { tab: { id: 91 } }, { url: 'chrome-extension://test/options.html#sourceText' },
      { url: 'chrome-extension://test/text-translation.html?mode=other#sourceText' },
    ]) assert.equal((await send({ ...sender, ...invalid })).ok, false);
    page.frames.set('url:90', 'chrome-extension://test/options.html#sourceText');
    assert.equal((await send(sender)).ok, false);
    page.frames.set('url:90', sender.url);
    assert.equal((await send(sender)).ok, true);
  },
});

exports.tests.push({
  name: 'retained completed portions must still preserve their source line-break shape',
  async fn() {
    const page = await openPage();
    const first = 'a'.repeat(4000) + '\n' + 'b'.repeat(4000) + '\u2029';
    page.source(first + 'c'.repeat(6000));
    await page.start();
    page.requests[0].respond('앞\n뒤');
    await page.flush();
    await page.stop();
    const state = page.session['text-translation:90'].state;
    state.job.results[0].translation = '앞뒤';
    assert.equal((await page.send({ type: 'GET_TEXT_TRANSLATION_STATE' })).ok, false);
    assert.equal(page.requests.length, 2);
    assert.equal(state.job.results[0].translation, '앞뒤');
  },
});
