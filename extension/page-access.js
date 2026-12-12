(function initPageAccess(globalScope) {
  const MISSING_PAGE_ACCESS_REQUEST =
    'The extension does not have access to this tab. Click the extension icon on this tab';

  const MISSING_PAGE_ACCESS_MESSAGES = Object.freeze({
    afterFailedAttempt: `${MISSING_PAGE_ACCESS_REQUEST}, then try again.`,
    beforeAnyAttempt: `${MISSING_PAGE_ACCESS_REQUEST} to use these controls.`,
  });

  const api = { MISSING_PAGE_ACCESS_MESSAGES };
  globalScope.ChromeAiTranslatorPageAccess = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
