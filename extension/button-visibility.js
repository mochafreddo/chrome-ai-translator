(function initButtonVisibility(globalScope) {
  const BUTTON_VISIBILITY = Object.freeze({
    NEVER: 'never',
    ON_INVOCATION: 'onInvocation',
    ALL_PAGES: 'allPages',
  });

  const BUTTON_VISIBILITY_CHOICES = Object.freeze([
    BUTTON_VISIBILITY.NEVER,
    BUTTON_VISIBILITY.ON_INVOCATION,
    BUTTON_VISIBILITY.ALL_PAGES,
  ]);

  const ALL_SITES_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);

  function readButtonVisibility(settings) {
    const chosen = settings?.buttonVisibility;
    if (BUTTON_VISIBILITY_CHOICES.includes(chosen)) return chosen;
    return settings?.inlineAutoShow
      ? BUTTON_VISIBILITY.ALL_PAGES
      : BUTTON_VISIBILITY.NEVER;
  }

  const api = {
    ALL_SITES_ORIGINS,
    BUTTON_VISIBILITY,
    readButtonVisibility,
  };
  globalScope.ChromeAiTranslatorButtonVisibility = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
