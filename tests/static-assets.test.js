const requestPreparation = require('../extension/inline-request.js');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION_DIR = path.join(__dirname, '..', 'extension');

function loadClassicScript(scope, name) {
  return vm.runInContext(
    fs.readFileSync(path.join(EXTENSION_DIR, name), 'utf8'),
    scope,
    { filename: name }
  );
}

exports.name = 'static assets';
exports.tests = [
  {
    name: 'offers the reasoning efforts Text Translation accepts on both settings pages',
    fn() {
      const { prepare } = require('../extension/text-translation-request.js');
      const accepts = reasoningEffort => {
        try {
          return prepare('Hello.', { service: 'openai', model: 'm', reasoningEffort,
            sourceLanguage: 'auto', targetLanguage: 'Korean', tone: 'natural' }).reasoningEffort === reasoningEffort;
        } catch { return false; }
      };
      for (const page of ['options.html', 'text-translation.html']) {
        const html = fs.readFileSync(path.join(EXTENSION_DIR, page), 'utf8');
        const select = html.match(/<select id="reasoningEffort"[^>]*>([\s\S]*?)<\/select>/)[1];
        const offered = [...select.matchAll(/<option(?: value="([^"]*)")?>([^<]+)</g)].map(match => match[1] ?? match[2]);
        assert.deepEqual(offered, ['none', 'low', 'medium', 'high', 'xhigh', 'max'], page);
        assert.deepEqual(offered.filter(effort => !accepts(effort)), [], page);
      }
      assert.equal(accepts('minimal'), false);
    },
  },
  {
    name: 'validates inline records in the classic worker without loading the page DOM codec',
    fn() {
      const scope = vm.createContext({ TextEncoder, Buffer, crypto: webcrypto });
      scope.importScripts = (...files) => files.forEach((file) => {
        assert.notEqual(file, 'inline-block.js', 'worker requires the page DOM codec');
        loadClassicScript(scope, file);
      });
      loadClassicScript(scope, 'background.js');
      const [source] = scope.ChromeAiTranslatorInlineRequest.normalizeSourceBatch([{
        id: 'p1', template: 'Read this.', atoms: [], contract: { namespace: 'TEST', entries: [] },
      }]);
      assert.equal(source.template, 'Read this.');
    },
  },
  {
    name: 'loads the settings lifecycle after its dependencies in the classic worker',
    async fn() {
      const loaded = [];
      const scope = vm.createContext({ TextEncoder, Buffer, crypto: webcrypto });
      scope.importScripts = (...names) => names.forEach((name) => {
        loaded.push(name);
        loadClassicScript(scope, name);
      });
      loadClassicScript(scope, 'background.js');
      assert.ok(loaded.indexOf('button-visibility.js') < loaded.indexOf('settings-lifecycle.js'));
      assert.ok(loaded.indexOf('default-model.js') < loaded.indexOf('settings-lifecycle.js'));
      let settings = { apiKey: 'sk-classic-synthetic', model: 'retained-model' };
      let legacyKey = 'sk-legacy-synthetic';
      const registrations = [];
      const chrome = {
        storage: { local: {
          async get() { return { settings, openai_api_key: legacyKey }; },
          async set(value) { settings = value.settings; },
          async remove(key) { assert.equal(key, 'openai_api_key'); legacyKey = undefined; },
        } },
        permissions: { contains: async () => true },
        scripting: { registerContentScripts: async (scripts) => registrations.push(...scripts) },
      };
      scope.chrome = chrome;
      await assert.rejects(
        () => scope.ChromeAiTranslatorSettingsLifecycle.createSettingsLifecycle().read(),
        /built without chrome/
      );
      const worker = scope.createBackgroundWorker({ chrome });
      const send = (message) => new Promise((resolve) =>
        worker.handlers.onMessage(message, {}, resolve)
      );
      assert.equal((await send({ type: 'SAVE_SETTINGS', settings: {
        buttonVisibility: 'allPages', tone: 'formal',
      } })).ok, true);
      assert.equal(registrations.at(-1).id, 'inline-translator-auto-show');
      assert.equal(JSON.stringify(registrations.at(-1).js),
        JSON.stringify(scope.getInlineContentScriptFiles()));
      assert.equal((await send({ type: 'GET_SETTINGS' })).settings.apiKey, '***');
      assert.equal((await send({ type: 'CLEAR_API_KEY' })).ok, true);
      const publicSettings = (await send({ type: 'GET_SETTINGS' })).settings;
      assert.equal(publicSettings.apiKey, '');
      assert.equal(publicSettings.model, 'retained-model');
      assert.equal(publicSettings.tone, 'formal');
      assert.equal(legacyKey, undefined);
    },
  },
  {
    name: 'provides explicit diagnostic focus and a heading-based region name',
    fn() {
      const html = fs.readFileSync(path.join(EXTENSION_DIR, 'options.html'), 'utf8');
      const region = html.match(/<pre\b[^>]*id="inlineDiagnostics"[^>]*>/)?.[0];
      assert.ok(region, 'The diagnostics output exists');
      assert.match(region, /\btabindex="0"/);
      assert.match(region, /\brole="region"/);
      const heading = region.match(/\baria-labelledby="([^"]+)"/)?.[1];
      assert.ok(heading && html.includes(`<h2 id="${heading}">`), 'The diagnostic region names its visible heading');
    },
  },
  {
    name: 'loads worker diagnostics as classic scripts and Options diagnostics independently',
    async fn() {
      const workerScope = vm.createContext({ TextEncoder, Buffer, crypto: webcrypto });
      workerScope.importScripts = (...names) =>
        names.forEach((name) => loadClassicScript(workerScope, name));
      loadClassicScript(workerScope, 'background.js');
      const chrome = { storage: { local: { async get() { return {}; } } } };
      const worker = workerScope.createBackgroundWorker({ chrome });
      const startup = await new Promise((resolve) => worker.handlers.onMessage(
        { type: 'GET_INLINE_STARTUP_INSTRUCTIONS' }, {}, resolve
      ));
      assert.equal(JSON.stringify(startup), '{"ok":true,"instructions":[]}');
      assert.equal((await worker.translateVisibleBlockBatch([])).length, 0);
      const optionsScope = vm.createContext({});
      const optionsHtml = fs.readFileSync(path.join(EXTENSION_DIR, 'options.html'), 'utf8');
      for (const [, file] of optionsHtml.matchAll(/<script src="([^"]+)"/g)) {
        if (file === 'options.js') break;
        loadClassicScript(optionsScope, file);
      }
      const payload = await optionsScope.ChromeAiTranslatorDiagnostics.loadDiagnostics(chrome);
      assert.equal(payload.schemaVersion, 3);
      assert.equal(payload.runs.length, 0);
      const stored = {
        'inlineDiagnostics:v3:index': ['local-run'],
        'inlineDiagnostics:v3:run:local-run': {
          schemaVersion: 3,
          runId: 'local-run',
          blocks: [{
            localRejection: { reason: 'custom_element', tag: 'MY-WIDGET', source: 'private prose' },
          }],
        },
      };
      const exported = await optionsScope.ChromeAiTranslatorDiagnostics.loadDiagnostics({
        storage: { local: { async get() { return stored; } } },
      });
      assert.equal(JSON.stringify(exported.runs[0].blocks[0].localRejection),
        JSON.stringify({ reason: 'custom_element' }));
      assert.equal(JSON.stringify(exported).includes('private prose'), false);
    },
  },
  {
    name: 'characterizes incomplete classic-script injection as unready until complete reinjection',
    async fn() {
      const { createOperationFixture, flushMicrotasks } = require('./inline-translation-operation.test');
      const { createContentPage } = require('./content-harness');
      const { getInlineContentScriptFiles } = require('../extension/background');
      const page = createContentPage(createOperationFixture());
      let injectionFailed = false;
      try {
        page.inject(getInlineContentScriptFiles().filter(file => file !== 'inline-translation-operation.js'));
      } catch {
        injectionFailed = true;
      }
      assert.equal(injectionFailed, true);
      assert.equal(page.message({ type: 'GET_INLINE_TRANSLATION_STATE' }), undefined);
      assert.equal(page.listenerCount(), 0);

      page.inject();
      await flushMicrotasks();

      assert.deepEqual(page.message({ type: 'GET_INLINE_TRANSLATION_STATE' }), {
        ok: true, snapshot: { status: 'original', progress: '', error: '' },
      });
      assert.equal(page.listenerCount(), 1);
    },
  },
  {
    name: 'reinjection preserves admitted work, cache and the page visit budget',
    async fn() {
      const { createOperationFixture, flushMicrotasks } = require('./inline-translation-operation.test');
      const { createContentPage } = require('./content-harness');
      const f = createOperationFixture();
      const cost = requestPreparation.measureRecord(f.serialized).actualCost;
      f.document.body.replaceChildren();
      let remaining = 150000 - 2 * cost;
      while (remaining > 0) {
        const charge = Math.min(4000, remaining);
        f.document.body.appendChild(f.paragraph(charge));
        remaining -= charge;
      }
      f.setWarming(true);
      const page = createContentPage(f);
      page.inject();
      page.instruct('grantInlineTranslationAuthorization');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.equal(page.snapshot().counts.pending, 0);
      f.setWarming(false);
      f.document.body.replaceChildren(f.block);
      page.instruct('startInlineTranslation');
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1);
      page.inject();
      await flushMicrotasks();
      assert.equal(page.listenerCount(), 1);
      assert.equal(page.startupCount(), 1);
      await f.settle(0, { attemptCount: 2 });
      assert.match(f.block.textContent, /추론 모델/);
      page.instruct('restoreInlineOriginal');
      page.instruct('startInlineTranslation');
      await flushMicrotasks();
      assert.match(f.block.textContent, /추론 모델/);
      assert.equal(f.pending.length, 1, 'cached output sends no request after reinjection');
      f.document.body.appendChild(f.paragraph(cost));
      page.instruct('startInlineTranslation');
      f.advance();
      await flushMicrotasks();
      assert.equal(f.pending.length, 1, 'the original visit budget refuses the next admission');
      assert.match(page.snapshot().error, /reached this page visit's limit/);
      page.instruct('stopInlineTranslation');
    },
  },
  {
    name: 'keeps extension controls usable on narrow panels',
    fn() {
      const css = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'styles.css'),
        'utf8'
      );

      assert.match(css, /min-height:\s*4[04]px/);
      assert.match(css, /@media\s*\(max-width:\s*460px\)/);
      assert.match(css, /grid-template-columns:\s*1fr/);
    },
  },
  {
    name: 'sets each interactive control family to touch-sized height',
    fn() {
      const css = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'styles.css'),
        'utf8'
      );
      const contentJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'content.js'),
        'utf8'
      );

      assert.match(css, /input,\nselect\s*\{[^}]*min-height:\s*44px/s);
      assert.match(css, /\.btn\s*\{[^}]*min-height:\s*44px/s);
      assert.match(contentJs, /button\s*\{[^}]*min-height:\s*44px/s);
    },
  },
  {
    name: 'ships a close control on the Floating Translate Button',
    fn() {
      const contentJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'content.js'),
        'utf8'
      );

      assert.match(contentJs, /<button[^>]*data-action="close"[^>]*>[^<]+</);
    },
  },
  {
    name: 'ships an Inline translation section of its own in the side panel',
    fn() {
      const html = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'sidepanel.html'),
        'utf8'
      );

      assert.match(html, /<section id="inlineTranslation"[^>]*>/);
      assert.match(html, />\s*Inline translation\s*</);
      for (const id of ['btnInlineTranslate', 'btnInlineStop', 'btnInlineRestore']) {
        assert.match(html, new RegExp(`<button[^>]*id="${id}"`));
      }
      assert.match(html, /id="inlineStatus"[^>]*role="status"[^>]*aria-live="polite"/);
      assert.match(html, /id="inlineError"[^>]*role="alert"[^>]*hidden/);

      const inlineSection = html.slice(html.indexOf('id="inlineTranslation"'));
      assert.equal(inlineSection.includes('id="btnTranslate"'), false);
      assert.equal(inlineSection.includes('id="viewMode"'), false);
    },
  },
  {
    name: 'loads the shared Inline Translation control rules into both of their homes',
    fn() {
      const backgroundJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'background.js'),
        'utf8'
      );
      const sidepanelHtml = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'sidepanel.html'),
        'utf8'
      );
      const filesMatch = backgroundJs.match(
        /function getInlineContentScriptFiles\(\) \{\s*return \[([^\]]+)\]/s
      );

      assert.equal(
        fs.existsSync(
          path.join(
            __dirname,
            '..',
            'extension',
            'inline-translation-controls.js'
          )
        ),
        true
      );
      assert.ok(filesMatch);
      assert.equal(
        filesMatch[1].indexOf("'inline-translation-controls.js'") <
          filesMatch[1].indexOf("'content.js'"),
        true
      );
      assert.equal(
        sidepanelHtml.indexOf('src="inline-translation-controls.js"') <
          sidepanelHtml.indexOf('src="sidepanel.js"'),
        true
      );
    },
  },
  {
    name: 'loads the one home of the default model into all four contexts that fall back to it',
    fn() {
      const backgroundJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'background.js'),
        'utf8'
      );
      const filesMatch = backgroundJs.match(
        /function getInlineContentScriptFiles\(\) \{\s*return \[([^\]]+)\]/s
      );

      assert.equal(
        fs.existsSync(path.join(__dirname, '..', 'extension', 'default-model.js')),
        true
      );
      assert.match(backgroundJs, /importScripts\('default-model\.js'\)/);
      assert.ok(filesMatch);
      assert.equal(
        filesMatch[1].indexOf("'default-model.js'") <
          filesMatch[1].indexOf("'content.js'"),
        true
      );

      for (const [page, pageScript] of [
        ['options.html', 'options.js'],
        ['text-translation.html', 'text-translation.js'],
      ]) {
        const html = fs.readFileSync(
          path.join(__dirname, '..', 'extension', page),
          'utf8'
        );

        assert.notEqual(html.indexOf('src="default-model.js"'), -1);
        assert.equal(
          html.indexOf('src="default-model.js"') <
            html.indexOf(`src="${pageScript}"`),
          true
        );
      }
    },
  },
  {
    name: 'loads the shared missing-access wording into both places that say it',
    fn() {
      const backgroundJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'background.js'),
        'utf8'
      );
      const sidepanelHtml = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'sidepanel.html'),
        'utf8'
      );

      assert.equal(
        fs.existsSync(path.join(__dirname, '..', 'extension', 'page-access.js')),
        true
      );
      assert.match(backgroundJs, /importScripts\('page-access\.js'\)/);
      assert.notEqual(sidepanelHtml.indexOf('src="page-access.js"'), -1);
      assert.equal(
        sidepanelHtml.indexOf('src="page-access.js"') <
          sidepanelHtml.indexOf('src="sidepanel.js"'),
        true
      );
    },
  },
  {
    name: 'keeps Inline Translation progress and errors out of the Floating Translate Button',
    fn() {
      const contentJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'content.js'),
        'utf8'
      );

      assert.equal(/data-role="message"/.test(contentJs), false);
    },
  },
  {
    name: 'ships the three exclusive Button Visibility choices on the options page',
    fn() {
      const optionsHtml = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'options.html'),
        'utf8'
      );
      const choices = Array.from(
        optionsHtml.matchAll(
          /<input type="radio" name="buttonVisibility" value="([a-zA-Z]+)"/g
        )
      ).map((match) => match[1]);

      assert.deepEqual(choices, ['never', 'onInvocation', 'allPages']);
      assert.equal(optionsHtml.includes('inlineAutoShow'), false);
      assert.match(optionsHtml, /<script src="button-visibility\.js"><\/script>/);
    },
  },
  {
    name: 'keeps choice labels visually attached to their control',
    fn() {
      const optionsHtml = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'options.html'),
        'utf8'
      );
      const css = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'styles.css'),
        'utf8'
      );

      assert.match(
        optionsHtml,
        /<label class="choice-label">\s*<input type="radio"/
      );
      assert.match(css, /\.choice-label\s*\{[^}]*display:\s*flex/s);
      assert.match(
        css,
        /\.choice-label\s*\{[^}]*min-height:\s*44px/s
      );
    },
  },
  {
    name: 'keeps tracked files outside ignored paths',
    fn() {
      const repoRoot = path.join(__dirname, '..');
      const trackedFiles = execFileSync('git', ['ls-files'], {
        cwd: repoRoot,
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .filter((file) => file && fs.existsSync(path.join(repoRoot, file)));
      const ignoredTrackedFiles = trackedFiles.filter((file) => {
        try {
          execFileSync('git', ['check-ignore', '--no-index', '-q', file], {
            cwd: repoRoot,
          });
          return true;
        } catch {
          return false;
        }
      });

      assert.deepEqual(ignoredTrackedFiles, []);
    },
  },
  {
    name: 'routes extension syntax checks through the directory scanner',
    fn() {
      const packageJson = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
      );

      assert.equal(packageJson.scripts['check:syntax'], 'node scripts/check-syntax.js');
    },
  },
  {
    name: 'loads every shared module ahead of the modules that read it as they load',
    fn() {
      const backgroundJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'background.js'),
        'utf8'
      );
      const filesMatch = backgroundJs.match(
        /function getInlineContentScriptFiles\(\) \{\s*return \[([^\]]+)\]/s
      );
      assert.ok(filesMatch);

      const inWorker = (file) => backgroundJs.indexOf(`importScripts('${file}')`);
      const inPage = (file) => filesMatch[1].indexOf(`'${file}'`);
      const dependencies = [
        ['button-visibility.js', 'worker-invocation.js', ['worker']],
        ['placeholder-tokens.js', 'inline-template.js', ['worker', 'page']],
        ['inline-template.js', 'inline-block.js', ['page']],
        ['inline-template.js', 'inline-request.js', ['worker', 'page']],
        ['inline-request.js', 'inline-translation-session.js', ['page']],
        ['inline-request.js', 'inline-model-execution.js', ['worker']],
        ['default-model.js', 'inline-model-execution.js', ['worker']],
        ['inline-diagnostics-protocol.js', 'inline-translation-session.js', ['page']],
        ['inline-translation-session.js', 'inline-translation-operation.js', ['page']],
        ['inline-viewport.js', 'inline-translation-operation.js', ['page']],
        ['inline-local-diagnostic-transport.js', 'inline-translation-operation.js', ['page']],
        ['inline-translation-operation.js', 'content.js', ['page']],
        ['inline-block.js', 'inline-viewport.js', ['page']],
        ['inline-viewport.js', 'content.js', ['page']],
      ];

      for (const [shared, reader, runtimes] of dependencies) {
        assert.equal(
          fs.existsSync(path.join(__dirname, '..', 'extension', shared)),
          true,
          shared
        );
        for (const runtime of runtimes) {
          const position = runtime === 'worker' ? inWorker : inPage;
          assert.notEqual(position(reader), -1, `${runtime}: ${reader}`);
          assert.equal(
            position(shared) < position(reader),
            true,
            `${runtime}: ${shared} after ${reader}`
          );
        }
      }
    },
  },
  {
    name: 'declares the Inline Translation Shortcut the worker listens for',
    fn() {
      const manifest = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, '..', 'extension', 'manifest.json'),
          'utf8'
        )
      );
      const backgroundJs = fs.readFileSync(
        path.join(__dirname, '..', 'extension', 'background.js'),
        'utf8'
      );
      const { createBackgroundWorker, INLINE_TRANSLATION_SHORTCUT_COMMAND } = require('../extension/background.js');

      assert.equal(INLINE_TRANSLATION_SHORTCUT_COMMAND, 'translate-inline');
      assert.deepEqual(Object.keys(manifest.commands), [
        INLINE_TRANSLATION_SHORTCUT_COMMAND,
      ]);
      assert.match(
        manifest.commands[INLINE_TRANSLATION_SHORTCUT_COMMAND].description,
        /inline/i
      );
      assert.match(
        backgroundJs,
        /^\s*chrome\.commands\.onCommand\.addListener\(backgroundWorker\.handlers\.onCommand\);/m
      );
      assert.match(
        createBackgroundWorker().handlers.onCommand.toString(),
        /if \(command !== INLINE_TRANSLATION_SHORTCUT_COMMAND\) return;/
      );
    },
  },
];
