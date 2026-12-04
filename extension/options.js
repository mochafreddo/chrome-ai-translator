const hasDocument = typeof document !== 'undefined';

const elApiKey = hasDocument ? document.getElementById('apiKey') : null;
const elTargetLanguage = hasDocument
  ? document.getElementById('targetLanguage')
  : null;
const elTone = hasDocument ? document.getElementById('tone') : null;
const elModel = hasDocument ? document.getElementById('model') : null;
const elReasoningEffort = hasDocument ? document.getElementById('reasoningEffort') : null;
const elServices = hasDocument
  ? Array.from(document.querySelectorAll('input[name="service"]')) : [];
const elButtonVisibility = hasDocument
  ? Array.from(document.querySelectorAll('input[name="buttonVisibility"]'))
  : [];

const elStatus = hasDocument ? document.getElementById('status') : null;
const elError = hasDocument ? document.getElementById('errorBox') : null;
const elInlineLogs = hasDocument ? document.getElementById('inlineDiagnostics') : null;
const btnSave = hasDocument ? document.getElementById('btnSave') : null;
const btnClear = hasDocument ? document.getElementById('btnClear') : null;
const btnCopyDiagnostics = hasDocument ? document.getElementById('btnCopyDiagnostics') : null;
const btnSaveDiagnostics = hasDocument ? document.getElementById('btnSaveDiagnostics') : null;
const diagnosticsApi = globalThis.ChromeAiTranslatorDiagnostics ||
  (typeof module !== 'undefined' && module.exports
    ? require('./translation-diagnostics.js')
    : null);
const { ALL_SITES_ORIGINS, BUTTON_VISIBILITY, readButtonVisibility } =
  globalThis.ChromeAiTranslatorButtonVisibility ||
  (typeof module !== 'undefined' && module.exports
    ? require('./button-visibility.js')
    : {});
const { DEFAULT_MODEL, OPENROUTER_MODEL } =
  globalThis.ChromeAiTranslatorDefaultModel ||
  (typeof module !== 'undefined' && module.exports
    ? require('./default-model.js')
    : {});

const { MAX_SETTING_LENGTH, normalizeBoundedSetting } =
  globalThis.ChromeAiTranslatorTranslationSettings ||
  (typeof module !== 'undefined' && module.exports ? require('./translation-settings.js') : {});

let loadedTargetLanguage;

function setStatus(text) {
  elStatus.textContent = text || '';
}

function setError(text) {
  if (!text) {
    elError.hidden = true;
    elError.textContent = '';
    return;
  }
  elError.hidden = false;
  elError.textContent = text;
}

async function load() {
  const s = await getPublicSettings();

  // We never show the existing key in plain text.
  elApiKey.value = '';
  elTargetLanguage.value = loadedTargetLanguage = s.targetLanguage ?? 'Korean';
  elTone.value = s.tone || 'technical';
  elModel.value = s.model || DEFAULT_MODEL;
  elReasoningEffort.value = s.reasoningEffort || 'none';
  checkChoice(elServices, s.service === 'openrouter' ? 'openrouter' : 'openai');
  updateService();
  checkChoice(elButtonVisibility, readButtonVisibility(s));
}

function updateService() {
  const openrouter = readCheckedChoice(elServices, 'openai') === 'openrouter';
  document.getElementById('openaiSettings').hidden = openrouter;
  document.getElementById('openrouterSettings').hidden = !openrouter;
  document.getElementById('apiKeyLabel').textContent = openrouter ? 'OpenRouter API key' : 'OpenAI API key';
  document.getElementById('openrouterModel').textContent = OPENROUTER_MODEL;
  elApiKey.value = '';
}

async function getPublicSettings() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    if (!response?.ok) throw new Error('Failed to load settings');
    return response.settings || {};
  } catch {
    throw new Error('Failed to load settings');
  }
}

function readCheckedChoice(inputs, fallback) {
  const checked = (inputs || []).find((input) => input?.checked);
  return checked ? checked.value : fallback;
}

function checkChoice(inputs, value) {
  for (const input of inputs || []) {
    input.checked = input.value === value;
  }
}

async function applyButtonVisibilityAccess(chromeApi, visibility) {
  return visibility !== BUTTON_VISIBILITY.ALL_PAGES ||
    Boolean(await chromeApi.permissions.request({ origins: ALL_SITES_ORIGINS }));
}

function formatDiagnosticRun(run) {
  const summary = run?.summary || {};
  const codes = (run?.blocks || []).map((block) => block.terminalCode).filter(Boolean);
  const translated = summary.translatedBlocks || 0;
  const partial = summary.translatedWithWarningBlocks || 0;
  const changed = summary.changedBlocks || 0;
  const failed = summary.failedBlocks || 0;
  const repairs = summary.repairAttemptedBlocks || 0;
  return [
    `${run?.startedAt || '(unknown time)'} ${run?.outcome || 'interrupted'} model=${run?.model || '(unset)'}`,
    `  Translated ${translated} · Partial ${partial} · Changed ${changed} · Failed ${failed} · Repairs ${repairs}`,
    ...(codes.length ? [`  codes=${codes.join(',')}`] : []),
  ].join('\n');
}

async function loadInlineLogs() {
  const payload = await diagnosticsApi.loadDiagnostics(chrome);
  elInlineLogs.textContent = payload.runs.length
    ? payload.runs.map(formatDiagnosticRun).join('\n\n')
    : 'No inline diagnostics yet.';
  return payload;
}

async function copyDiagnostics() {
  const payload = await diagnosticsApi.loadDiagnostics(chrome);
  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
  setStatus('Diagnostics copied.');
}

async function saveDiagnostics() {
  const payload = await diagnosticsApi.loadDiagnostics(chrome);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `chrome-ai-translator-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

async function save() {
  setError(null);
  setStatus('Saving...');

  // Asking for access to all sites needs the reader's gesture, which the first await would
  // spend — the same constraint ADR-0001 records for opening the side panel. So the request
  // is started before anything is awaited, and its answer is collected further down.
  const buttonVisibility = readCheckedChoice(
    elButtonVisibility,
    BUTTON_VISIBILITY.NEVER
  );
  const next = {
    service: readCheckedChoice(elServices, 'openai'),
    tone: elTone.value,
    buttonVisibility,
  };

  const submittedOpenai = { ...openaiEdits };
  const targetLanguage = normalizeBoundedSetting(elTargetLanguage.value);
  const model = submittedOpenai.model ? normalizeBoundedSetting(elModel.value) : null;
  if ((submittedOpenai.model && !model) || (!targetLanguage && elTargetLanguage.value !== loadedTargetLanguage)) {
    setError(`Enter a model and target language of at most ${MAX_SETTING_LENGTH} characters.`);
    setStatus('');
    return;
  }
  if (targetLanguage) next.targetLanguage = targetLanguage;
  if (model) next.model = model;
  if (submittedOpenai.reasoningEffort) next.reasoningEffort = elReasoningEffort.value;
  const submittedVisibility = visibilityEditRevision;
  const submittedRevision = keyEditRevision;
  const key = elApiKey.value.trim();
  if (key) next[next.service === 'openrouter' ? 'openrouterApiKey' : 'apiKey'] = key;

  const accessApplied = applyButtonVisibilityAccess(chrome, buttonVisibility);

  if (!(await accessApplied)) {
    const prev = await getPublicSettings();
    if (submittedVisibility === visibilityEditRevision) checkChoice(elButtonVisibility, readButtonVisibility(prev));
    setError(
      'Showing the floating translate button on every web page needs access to all sites. Nothing was saved.'
    );
    setStatus('');
    return;
  }

  const resp = await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    settings: next,
  });
  if (!resp?.ok) {
    throw new Error('Failed to save settings');
  }
  if (targetLanguage) loadedTargetLanguage = targetLanguage;
  if (key) clearSubmittedInput(next.service, submittedRevision);
  for (const field of Object.keys(submittedOpenai)) {
    if (openaiEdits[field] === submittedOpenai[field]) delete openaiEdits[field];
  }
  if (resp.buttonVisibility?.applied === false) {
    const result = resp.buttonVisibility;
    if (!result.saved && submittedVisibility === visibilityEditRevision) {
      checkChoice(elButtonVisibility, result.value);
    }
    setStatus(result.saved ? 'Settings saved. Floating button not applied.' : 'Other settings saved.');
    const failure = buttonVisibility === BUTTON_VISIBILITY.ALL_PAGES
      ? 'The floating translate button could not be enabled on every web page.'
      : 'Could not confirm removal of automatic button registration and all-sites access.';
    setError(result.saved
      ? failure + ' Select Save to retry.'
      : 'Access to all sites was lost. The previous floating button setting was kept. Select the all-sites option and save again.');
    return;
  }
  setStatus('Saved.');
  setTimeout(() => setStatus(''), 1200);
}

function clearSubmittedInput(service, revision) {
  if (revision === keyEditRevision && service === readCheckedChoice(elServices, 'openai')) elApiKey.value = '';
}

async function clearKey() {
  setError(null);
  const service = readCheckedChoice(elServices, 'openai');
  const submittedRevision = keyEditRevision;
  if (
    !shouldClearStoredApiKey(() =>
      window.confirm(`Clear the stored ${service === 'openrouter' ? 'OpenRouter' : 'OpenAI'} API key? This cannot be undone here.`)
    )
  ) {
    setStatus('Key not changed.');
    setTimeout(() => setStatus(''), 1200);
    return;
  }
  setStatus('Clearing key...');
  await clearStoredApiKey(chrome, service);
  clearSubmittedInput(service, submittedRevision);
  setStatus('Key cleared.');
  setTimeout(() => setStatus(''), 1200);
}

function shouldClearStoredApiKey(confirmFn) {
  return Boolean(confirmFn());
}

async function clearStoredApiKey(chromeApi, service = 'openai') {
  const response = await chromeApi.runtime.sendMessage({ type: 'CLEAR_API_KEY', service });
  if (!response?.ok) throw new Error('Failed to clear stored API key');
}

function disableSettingsActions(disabled) {
  btnSave.disabled = disabled;
  btnClear.disabled = disabled;
}

let keyEditRevision = 0;
let visibilityEditRevision = 0;
const openaiEdits = {};
const settingsInputs = [elApiKey, elTargetLanguage, elTone, elModel, elReasoningEffort,
  ...elServices, ...elButtonVisibility];

async function initializeSettings() {
  const retry = document.getElementById('btnRetrySettings');
  retry.disabled = true;
  disableSettingsActions(true);
  for (const input of settingsInputs) input.disabled = true;
  try {
    await load();
  } catch {
    retry.hidden = false;
    retry.disabled = false;
    setError('Failed to load settings');
    return;
  }
  setError('');
  retry.hidden = true;
  for (const input of settingsInputs) input.disabled = false;
  disableSettingsActions(false);
  await loadInlineLogs();
}

async function runSettingsAction(action, failureMessage) {
  if (btnSave.disabled) return;
  disableSettingsActions(true);
  try {
    await action();
  } catch {
    setError(failureMessage);
    setStatus('');
  } finally {
    disableSettingsActions(false);
  }
}

if (hasDocument) {
  // The markup names no model of its own: a placeholder still naming the model the
  // extension defaulted to yesterday is the same quiet lie as a stale fallback.
  elModel.placeholder = DEFAULT_MODEL;
  elApiKey.addEventListener('input', () => { keyEditRevision += 1; });
  elModel.addEventListener('input', () => { openaiEdits.model = Symbol(); });
  elReasoningEffort.addEventListener('change', () => { openaiEdits.reasoningEffort = Symbol(); });
  for (const input of elButtonVisibility) input.addEventListener('change', () => { visibilityEditRevision += 1; });
  for (const input of elServices) input.addEventListener('change', updateService);

  btnSave.addEventListener('click', () => runSettingsAction(save, 'Failed to save settings'));
  btnClear.addEventListener('click', () => runSettingsAction(clearKey, 'Failed to clear stored API key'));
  btnCopyDiagnostics.addEventListener('click', () => copyDiagnostics().catch((error) => setError(error?.message || String(error))));
  btnSaveDiagnostics.addEventListener('click', () => saveDiagnostics().catch((error) => setError(error?.message || String(error))));

  const initialize = () => initializeSettings().catch((error) => setError(error.message));
  document.getElementById('btnRetrySettings').addEventListener('click', initialize);
  initialize();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    applyButtonVisibilityAccess,
    checkChoice,
    clearStoredApiKey,
    readCheckedChoice,
    formatDiagnosticRun,
    shouldClearStoredApiKey,
  };
}
