(function initInlineTemplate(globalScope) {
  'use strict';

  const placeholderTokens = globalScope.ChromeAiTranslatorPlaceholderTokens ||
    (typeof module !== 'undefined' && module.exports ? require('./placeholder-tokens.js') : null);

  function hasSourcePathFileExtension(value) {
    const text = String(value || '');
    return !/^(?:e\.g|i\.e)\.?$/i.test(text) &&
      /\.[\p{L}][\p{L}\p{N}]{0,9}$/u.test(text);
  }

  function getTokenLikeLiterals(value) {
    const text = String(value || '');
    return [
      ...Array.from(text.matchAll(/⟦[^⟦⟧]*:[^⟦⟧]*⟧/g), (match) => match[0]),
      ...Array.from(
        text.matchAll(/⟦[^⟦⟧]*:[^⟦⟧]*(?=⟦|$)/g),
        (match) => match[0]
      ),
    ];
  }

  function getSourceSyntaxLiterals(value, contextualLiterals = [], entries = []) {
    const counts = new Map();
    const add = (literal) => {
      const normalized = String(literal || '');
      if (!normalized || counts.has(normalized)) return;
      const count = sourceSyntaxOccurrences(text, normalized).length;
      if (count > 0) counts.set(normalized, count);
    };
    const text = String(value || '');
    let commandText = text;
    for (const entry of entries) {
      if (entry.kind === 'wrapper') {
        commandText = commandText.split(entry.openToken).join('').split(entry.closeToken).join('');
      } else {
        commandText = commandText.split(entry.token).join(entry.tagName === 'BR' ? '\n' : '');
      }
    }
    if (/^\$ [a-z]/.test(commandText) && !/[\r\n\u2028\u2029]/.test(commandText)) add(text);
    for (const match of text.matchAll(/\[[^\]\r\n|]+\|[^\]\r\n]+\]/g)) {
      add(match[0]);
    }
    for (const match of text.matchAll(
      /(^|[\s([{"'`])((?:~\/|\.{1,2}\/|\/)[\p{L}\p{N}._~+@%-]+(?:\/[\p{L}\p{N}._~+@%-]+)*)/gu
    )) {
      add(match[2].replace(/[.,;:!?]+$/u, ''));
    }
    for (const match of text.matchAll(
      /(^|[^\p{L}\p{N}_.~+@%/-])([\p{L}\p{N}_.~+@%-]+(?:\/[\p{L}\p{N}_.~+@%-]+)*)(?=$|[^\p{L}\p{N}_.~+@%/-])/gu
    )) {
      const literal = match[2].replace(/[.,;:!?]+$/u, '');
      if (hasSourcePathFileExtension(literal)) {
        add(literal);
      }
    }
    for (const literal of contextualLiterals || []) add(literal);
    return counts;
  }

  function stripSourceSyntax(value, contextualLiterals = []) {
    const text = String(value || '');
    const spans = [...getSourceSyntaxLiterals(text, contextualLiterals).keys()]
      .flatMap(literal => sourceSyntaxOccurrences(text, literal))
      .sort((left, right) => left.start - right.start);
    let result = '';
    let consumed = 0;
    for (const { start, end } of spans) {
      if (start >= consumed) result += text.slice(consumed, start) + ' ';
      consumed = Math.max(consumed, end);
    }
    return result + text.slice(consumed);
  }

  function isSourceSyntaxContinuation(text, index, direction) {
    const character = text[index] || '';
    if (/[A-Za-z0-9_~+@%/-]/.test(character)) return true;
    if (character !== '.') return false;
    const adjacent = text[index + direction] || '';
    return /[\p{L}\p{N}]/u.test(adjacent);
  }

  function sourceSyntaxOccurrences(text, expected) {
    const spans = [];
    let from = 0;
    while (from <= text.length - expected.length) {
      const start = text.indexOf(expected, from);
      if (start < 0) break;
      const end = start + expected.length;
      if (!isSourceSyntaxContinuation(text, start - 1, -1) &&
          !isSourceSyntaxContinuation(text, end, 1)) {
        spans.push({ start, end });
        from = end;
      } else {
        from = start + 1;
      }
    }
    return spans;
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function classifyContractEntry(entry) {
    if (entry.kind === 'wrapper') return placeholderTokens.PAIR;
    if (entry.kind === 'atom') return placeholderTokens.ATOM;
    return null;
  }

  function validationError(errorCode) {
    return { ok: false, errorCode };
  }

  function validateTranslatedTemplate(template, contract) {
    if (
      typeof template !== 'string' ||
      !contract ||
      typeof contract.namespace !== 'string' ||
      !Array.isArray(contract.entries)
    ) {
      return validationError('output_parse_failed');
    }
    if (
      Number.isFinite(contract.maxOutputChars) &&
      template.length > contract.maxOutputChars
    ) {
      return validationError('output_too_long');
    }
    for (const item of contract.sourceSyntax || []) {
      if (
        typeof item?.value !== 'string' ||
        !item.value ||
        !Number.isInteger(item.count) ||
        item.count < 1 ||
        sourceSyntaxOccurrences(template, item.value).length !== item.count
      ) {
        return validationError('source_syntax_changed');
      }
    }

    const droppedWrappers = contract.entries
      .filter(
        (entry) =>
          entry.droppable === true &&
          !template.includes(entry.openToken) &&
          !template.includes(entry.closeToken)
      )
      .map((entry) => entry.id);
    const expectedTokens = placeholderTokens.enumerateExpectedTokens(
      contract.entries.filter((entry) => !droppedWrappers.includes(entry.id)),
      classifyContractEntry
    );
    const expected = new Set(expectedTokens.map((token) => token.value));
    const literalTokenLimits = new Map();
    for (const item of contract.literalTokens || []) {
      if (
        typeof item?.value !== 'string' ||
        !item.value ||
        !Number.isInteger(item.count) ||
        item.count < 1
      ) {
        return validationError('output_parse_failed');
      }
      literalTokenLimits.set(item.value, item.count);
    }
    const literalTokenCounts = new Map();
    for (const token of getTokenLikeLiterals(template)) {
      if (expected.has(token)) continue;
      const count = (literalTokenCounts.get(token) || 0) + 1;
      if (count > (literalTokenLimits.get(token) || 0)) {
        return validationError('token_unknown');
      }
      literalTokenCounts.set(token, count);
    }
    const closedNamespaceTokenPattern = new RegExp(
      `⟦${escapeRegExp(contract.namespace)}:[^⟧]+⟧`,
      'g'
    );
    for (const [token] of template.matchAll(closedNamespaceTokenPattern)) {
      if (!expected.has(token)) return validationError('token_unknown');
    }
    const countFailure = placeholderTokens.findCountFailure(
      template,
      expectedTokens
    );
    if (countFailure) return validationError(countFailure);
    if (
      placeholderTokens.hasUnexpectedNamespaceResidue(
        template,
        contract.namespace,
        expectedTokens
      )
    ) {
      return validationError('token_unknown');
    }
    if (
      contract.requiresText === true &&
      !/[\p{L}\p{N}]/u.test(template.replace(closedNamespaceTokenPattern, ''))
    ) {
      return validationError('output_parse_failed');
    }

    const walked = placeholderTokens.walkExpectedTokens(
      template,
      expectedTokens,
      { trackParents: true }
    );
    if (!walked.ok) return validationError(walked.reason);
    if (
      contract.entries.some((entry) => entry.kind === 'wrapper' &&
        entry.tagName === 'DIV' && entry.parentId === 'ROOT') &&
      walked.tree.children.some((child) => child.type === 'text' && child.value.trim())
    ) {
      return validationError('token_parent_changed');
    }

    const requiredLabels = new Set(contract.entries.filter(entry => entry.requiresText === true).map(entry => entry.id));
    if (requiredLabels.size) {
      function checkLabelText(node) {
        if (node.type === 'text') return /[\p{L}\p{N}]/u.test(node.value);
        let hasText = false;
        for (const child of node.children || []) {
          if (checkLabelText(child)) hasText = true;
        }
        if (hasText) requiredLabels.delete(node.id);
        return hasText;
      }
      checkLabelText(walked.tree);
      if (requiredLabels.size) return validationError('output_parse_failed');
    }

    return { ok: true, tree: walked.tree, template, droppedWrappers };
  }

  function validateSourceTemplate(template, contract) {
    const result = validateTranslatedTemplate(template, contract);
    return result.ok && result.droppedWrappers.length ? validationError('output_parse_failed') : result;
  }

  function createTemplateAnalysis(contract) {
    const entries = contract?.entries || [];
    const sourceSyntax = contract?.sourceSyntax || [];

    function removeTokens(value) {
      let text = String(value || '');
      for (const entry of entries) {
        for (const token of [entry.token, entry.openToken, entry.closeToken]) {
          if (typeof token === 'string' && token) {
            text = text.split(token).join(entry.tagName === 'BR' ? '\n' : ' ');
          }
        }
      }
      return text;
    }

    function withoutSourceSyntax(value) {
      const literals = Array.isArray(sourceSyntax)
        ? sourceSyntax.map(item => removeTokens(item?.value))
        : [];
      return stripSourceSyntax(value, literals);
    }

    function preservedExpressionStructure(source, output, outputValidation) {
      const wrapperTokens = entries.filter(entry => entry.kind === 'wrapper')
        .flatMap(entry => [entry.openToken, entry.closeToken]).filter(value => typeof value === 'string' && value);
      if (wrapperTokens.length && (!validateSourceTemplate(source, contract).ok ||
          !(outputValidation ?? validateTranslatedTemplate(output, contract)).ok)) return null;

      const protectedValues = [...new Set(entries.flatMap(entry =>
        entry.kind === 'wrapper' ? [] : [entry.token, entry.openToken, entry.closeToken]).concat(
        (contract?.literalTokens || []).map(item => item.value),
        [...getTokenLikeLiterals(source), ...getTokenLikeLiterals(output)]
          .filter(value => !wrapperTokens.includes(value))
      ).filter(value => typeof value === 'string' && value))];

      function allowsSpan(text, start, end) {
        for (const token of wrapperTokens) {
          const index = text.indexOf(token);
          if (index !== -1 && start < index + token.length && index < end &&
              (start > index || end < index + token.length)) return false;
        }
        if (sourceSyntax.some(item => sourceSyntaxOccurrences(text, item.value).some(span =>
          start < span.end && span.start < end))) return false;
        for (const value of protectedValues) {
          let index = text.indexOf(value);
          while (index !== -1) {
            if (start < index + value.length && index < end) return false;
            index = text.indexOf(value, index + 1);
          }
        }
        return true;
      }

      function removeWrapperTokens(text) {
        return wrapperTokens.reduce((result, token) => result.split(token).join(''), text);
      }

      return { allowsSpan, removeWrapperTokens };
    }

    return { removeTokens, withoutSourceSyntax, preservedExpressionStructure };
  }

  const api = {
    createTemplateAnalysis,
    getSourceSyntaxLiterals,
    getTokenLikeLiterals,
    hasSourcePathFileExtension,
    stripSourceSyntax,
    validateSourceTemplate,
    validateTranslatedTemplate,
  };
  globalScope.ChromeAiTranslatorInlineTemplate = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
