(function initInlineTranslationControls(globalScope) {
  const INLINE_TRANSLATION_CONTROLS = Object.freeze({
    START: 'start',
    STOP: 'stop',
    RESTORE: 'restore',
  });

  const INLINE_TRANSLATION_CONTROL_STEPS = Object.freeze({
    [INLINE_TRANSLATION_CONTROLS.START]: 'startInlineTranslation',
    [INLINE_TRANSLATION_CONTROLS.STOP]: 'stopInlineTranslation',
    [INLINE_TRANSLATION_CONTROLS.RESTORE]: 'restoreInlineOriginal',
  });

  const INLINE_RESTORABLE_STATUSES = Object.freeze([
    'active',
    'translated',
    'stopped',
  ]);

  function getInlineTranslationControlAvailability(status, endUnconfirmed = false, pendingRestoreCount = 0, preparing = false) {
    const current = status || 'original';
    const isActive = current === 'active';

    return Object.freeze({
      isActive,
      canStop: preparing || isActive || (current === 'stopped' && endUnconfirmed),
      canRestore: pendingRestoreCount > 0 || INLINE_RESTORABLE_STATUSES.includes(current) ||
        (current === 'original' && endUnconfirmed),
    });
  }

  function getInlineTranslationControlStep(control) {
    return INLINE_TRANSLATION_CONTROL_STEPS[control] || '';
  }

  const api = {
    INLINE_TRANSLATION_CONTROLS,
    getInlineTranslationControlAvailability,
    getInlineTranslationControlStep,
  };
  globalScope.ChromeAiTranslatorInlineTranslationControls = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
