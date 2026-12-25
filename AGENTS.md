## Project scale

This extension serves one user, who maintains it and loads it unpacked; it has no releases. Size designs and repository settings to that: keep Dependabot on alerts only, without update pull requests, and reconsider private vulnerability reporting, CodeQL and Actions restrictions when distributing to other people (user decision, 2026-12-25).

## Tests

Use `npm test` for "run the tests": it is the browser-free unit suite. `npm run test:integration` runs only the toolbar-action browser check. `npm run test:integration:local` runs every unbilled browser check that needs neither a public page nor a person, as CI does; each check also has its own `test:integration:*` script in `package.json`. Before choosing or adding a browser check, read `tests/README.md` for its scope and prerequisites.

`npm run verify:live` runs the billed Inline browser check; `verify:live:inline` names the same check directly. These commands need `agent-browser`, network access, and an OpenAI key in `.env.local`. Keep all `verify:live*` checks separate from unit and unbilled integration checks.

Before running checks on a fresh checkout, install the locked development tools with `npm ci --ignore-scripts --no-audit --no-fund`. `npm run lint` checks JavaScript without modifying files; its runtime boundaries and rule exceptions are described in `tests/README.md`. `npm run check:syntax` parses every extension script outside a browser. There is no formatter or type checker. Documentation check commands and their scope are described in `tests/README.md`.

The runner prints one `PASS`/`FAIL` line per check and no summary at all, so the exit code is the only verdict. Several check names contain the word "failed", so grepping the output for failure matches passing checks.

Before final local verification or reusing results for a later commit or push, follow [local verification records](tests/README.md#local-verification-records).

## Layout

No bundler and no build step: `extension/` is loaded unpacked as-is and every file there is a classic script. `background.js` is the MV3 service worker and pulls its dependencies in with `importScripts`. `content.js` runs in the page and is injected programmatically by the worker from `getInlineContentScriptFiles()`; the manifest declares no `content_scripts`. The side panel, Options and Text Translation pages load their dependencies through their HTML `<script>` tags.

For shared modules in `extension/`, keep both the `ChromeAiTranslator*` browser API on `globalThis` and the guarded `module.exports` export used by the unit suite. Entry scripts need not expose a named browser API: `background.js`, `content.js`, and `options.js` export helpers only for CommonJS tests; `sidepanel.js` also exposes a browser API. Keep scripts compatible with their classic-script loaders and the CommonJS test harness.

## Adding an extension file

`npm run check:syntax` discovers regular `.js` files immediately inside `extension/`; it does not recurse into subdirectories. Four hand-maintained lists decide whether a new extension script is loaded, and none of them is derived from the directory:

- The `importScripts` calls at the top of `extension/background.js`, if it runs in the worker. Order matters — a module that resolves a dependency as it loads has to come in after that dependency.
- `getInlineContentScriptFiles()` in `extension/background.js`, if it runs in the page. Order matters — dependencies come before `content.js`.
- The `<script>` tags in `extension/sidepanel.html`, `options.html` or `text-translation.html`, if it runs in an extension page.
- The suite list in `tests/run.js`, for its test file. See `tests/README.md`.

A module both runtimes reach is in two of those lists at once and has to be ordered correctly in each. The worker imports `extension/placeholder-tokens.js` ahead of the modules that read it there, and the page gets it from the injected list ahead of its consumers.

`tests/static-assets.test.js` guards loader order and wiring. `tests/syntax-check.test.js` exercises syntax discovery, syntax failures, and the empty-input error through the command's filesystem seam.

## Adding a browser-driven check

`tests/integration/harness.mjs` holds the CDP wiring and the gotchas that come with driving this extension from outside a browser — import it rather than rebuilding it from a header comment. A new check under `tests/integration/` needs its own `package.json` script and an entry in `run-local-checks.mjs`, either to run in `test:integration:local` and CI or as an exclusion with a reason. One that needs a real API key reads it through `tests/integration/live-key.mjs`, which never returns the value to a caller, and belongs behind `verify:live` rather than `test:integration`.

## Version

For personal unpacked use, keep the extension version only in `extension/manifest.json` and identify development revisions by Git commit SHA. Leave the manifest version unchanged for routine edits; revisit version increments when distributing releases.

## Git

Use an `issue-<n>-<slug>` branch for work that resolves a GitHub issue, and merge it into `main` with a merge commit. Commit standalone changes directly to `main`.

Use `type(scope): imperative` subjects. Explain why the change was needed in the body, and wrap it manually at about 78 columns; commit bodies are the exception to the soft-wrap default. Include `Closes #<n>` for a ticket the commit finishes or `Refs #<n>` for one it advances, following `docs/agents/issue-tracker.md`.

## Agent skills

### Issue tracker

Before implementing a ticket or operating on GitHub issues, read `docs/agents/issue-tracker.md`, including its check for work already satisfied by `main`. Manage this repo's GitHub Issues with the `gh` CLI.

### Triage labels

Before assigning triage labels, read `docs/agents/triage-labels.md` for the canonical roles and their label strings.

### Domain docs

Before exploring code or proposing domain or architecture changes, read `docs/agents/domain.md` and follow its guidance for loading `GLOSSARY.md` and relevant ADRs.
