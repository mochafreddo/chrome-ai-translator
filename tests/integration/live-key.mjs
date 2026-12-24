import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { until, wait } from './harness.mjs';
import { repositoryGit } from './repository-git.mjs';

const PROVIDERS = {
  openai: { label: 'OpenAI', keyField: 'apiKey', names: ['OPENAI_API_KEY', 'OPENAI_KEY', 'OPENAI_SECRET_KEY'] },
  openrouter: { label: 'OpenRouter', keyField: 'openrouterApiKey', names: ['OPENROUTER_API_KEY'] },
};

// Return only the selected provider's environment variable name.
export function apiKeyName(envPath, service = 'openai') {
  return readApiKey(envPath, service).name;
}

// Git leaves the ignored key file out of a linked worktree, so look in the main checkout too.
function mainCheckoutPath(path) {
  let gitDirectory;
  try {
    gitDirectory = repositoryGit(dirname(path), 'rev-parse', '--path-format=absolute', '--git-common-dir');
  } catch {
    return null;
  }
  return basename(gitDirectory) === '.git' ? join(dirname(gitDirectory), basename(path)) : null;
}

function readKeyFile(givenPath, label) {
  const readable = (path) => {
    try {
      return { envPath: path, text: readFileSync(path, 'utf8') };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`cannot read ${path} for an ${label} key (${error.code})`, { cause: error });
    }
  };
  const given = readable(givenPath);
  if (given) return given;
  const mainPath = mainCheckoutPath(givenPath);
  const main = mainPath && readable(mainPath);
  if (main) return main;
  const looked = [...new Set([givenPath, mainPath].filter(Boolean))].join(' or ');
  throw new Error(`no ${looked} to read an ${label} key from`);
}

function readApiKey(givenPath, service) {
  const provider = PROVIDERS[service];
  if (!provider) throw new Error('Unsupported live-check service');
  const { envPath, text } = readKeyFile(givenPath, provider.label);
  const entries = new Map();
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match) entries.set(match[1], match[2].trim().replace(/^["']|["']$/g, ''));
  }
  for (const name of provider.names) {
    const value = entries.get(name);
    if (value) return { key: value, name, path: envPath };
  }
  throw new Error(
    `no ${provider.label} key in ${envPath}. A key is taken by name: one of ` +
      `${provider.names.join(', ')}, with a value. ` +
      `Names present: ${[...entries.keys()].join(', ') || '(none)'}`
  );
}

function reportKeySource(service, { name, path }) {
  console.log(`using the ${PROVIDERS[service].label} key from ${path} under ${name} (value not shown)`);
}

export async function withOpenRouterTransport({ envPath, fetchImpl = globalThis.fetch }, run) {
  const { key, ...source } = readApiKey(envPath, 'openrouter');
  reportKeySource('openrouter', source);
  let active = true;
  const transport = async ({ body, generationId } = {}) => {
    if (!active) throw new Error('OpenRouter transport is closed.');
    if ((body === undefined) === (generationId === undefined) ||
        (generationId !== undefined && (typeof generationId !== 'string' || !generationId))) {
      throw new Error('Unsupported OpenRouter transport request.');
    }
    const url = generationId === undefined ? 'https://openrouter.ai/api/v1/responses'
      : `https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(generationId)}`;
    try {
      return await fetchImpl(url, { method: generationId === undefined ? 'POST' : 'GET', redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(generationId === undefined ? 180000 : 10000) });
    } catch { throw new Error('OpenRouter transport failed.'); }
  };
  try { return await run(transport); }
  finally { active = false; }
}

async function openReadyOptions(page, url, button) {
  await page.navigate(url);
  if (!await until(() => page.evaluate(
    `document.getElementById(${JSON.stringify(button)})?.disabled === false`
  ), 10000, 100)) throw new Error('Options did not finish loading settings.');
}

// The callback receives selected settings and hasKey. Cleanup runs even if saving
// fails. onCleared reports the result, and an unsuccessful cleanup rejects the run.
export async function withApiKey({ page, extension, envPath, targetLanguage, onCleared, service = 'openai', clearTimeoutMs = 10000 }, run) {
  const { key, ...source } = readApiKey(envPath, service);
  const provider = PROVIDERS[service];
  reportKeySource(service, source);
  const optionsUrl = `chrome-extension://${extension.id}/options.html`;

  let result;
  let cleared;
  try {
    await openReadyOptions(page, optionsUrl, 'btnSave');
    const saved = await page.evaluate(`(async () => {
      const serviceChoice = document.querySelector('input[name="service"][value="${service}"]');
      serviceChoice.checked = true;
      serviceChoice.dispatchEvent(new Event('change'));
      document.getElementById('apiKey').value = ${JSON.stringify(key)};
      document.getElementById('targetLanguage').value = ${JSON.stringify(targetLanguage)};
      const choice = document.querySelector('input[name="buttonVisibility"][value="onInvocation"]');
      if (choice) choice.checked = true;
      document.getElementById('btnSave').click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const stored = (await chrome.storage.local.get(['settings'])).settings || {};
      return {
        error: document.getElementById('errorBox').textContent || '',
        hasKey: typeof stored.${provider.keyField} === 'string' && stored.${provider.keyField}.length > 0,
        targetLanguage: stored.targetLanguage || '',
        model: stored.model || '',
        buttonVisibility: stored.buttonVisibility || '',
      };
    })()`);

    result = await run(saved);
  } finally {
    cleared = await clearApiKey({ page, optionsUrl, service, keyField: provider.keyField, clearTimeoutMs });
    onCleared?.(cleared);
  }
  if (!cleared) throw new Error('Failed to clear the live-check key from the browser profile.');
  return result;
}

async function clearApiKey({ page, optionsUrl, service, keyField, clearTimeoutMs }) {
  const stopAnswering = page.answerDialogs(true);
  try {
    await openReadyOptions(page, optionsUrl, 'btnClear');
    await page.evaluate(`(() => {
      const choice = document.querySelector('input[name="service"][value="${service}"]');
      choice.checked = true;
      choice.dispatchEvent(new Event('change'));
      document.getElementById('btnClear').click();
      return true;
    })()`);
    await wait(500);
    const fields = service === 'openai' ? ['settings', 'openai_api_key'] : ['settings'];
    return await until(() => page.evaluate(`(async () => {
      const stored = await chrome.storage.local.get(${JSON.stringify(fields)});
      return !stored.settings?.${keyField} && !stored.openai_api_key;
    })()`), clearTimeoutMs, 500);
  } catch {
    return false;
  } finally {
    stopAnswering();
  }
}
