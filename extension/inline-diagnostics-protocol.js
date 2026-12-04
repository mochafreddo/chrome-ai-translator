(function initInlineDiagnosticsProtocol(globalScope) {
  const applicationCodes = new Set([
    'runtime.page_changed', 'runtime.apply_failed', 'runtime.request_failed',
    'runtime.token_missing', 'runtime.token_duplicate', 'runtime.token_unknown',
    'runtime.token_nesting_invalid', 'runtime.token_parent_changed', 'runtime.output_too_long',
    'runtime.output_parse_failed', 'runtime.source_syntax_changed',
  ]);
  const localCodes = Object.freeze([
    'runtime.unsupported_block', 'runtime.block_too_large', 'runtime.session_too_large',
  ]);
  const diagnosticCodes = new Set([
    ...applicationCodes, ...localCodes, 'runtime.repair_request_failed',
    'protocol.invalid_json', 'protocol.missing_translations', 'protocol.missing_id',
    'protocol.duplicate_id', 'protocol.unexpected_id', 'protocol.missing_template',
    'quality.english_residue', 'quality.empty_prose', 'quality.target_language_missing',
    'quality.target_language_uncertain',
    'structure.token_missing', 'structure.token_duplicate', 'structure.token_unknown',
    'structure.token_nesting_invalid', 'structure.token_parent_changed', 'structure.output_too_long',
    'structure.output_parse_failed', 'structure.source_syntax_changed', 'structure.emphasis_dropped',
    'openai.authentication', 'openai.access', 'openai.model', 'openai.rate_limit',
    'openai.unavailable', 'openai.transport', 'openai.request',
    'openrouter.authentication', 'openrouter.credits', 'openrouter.access', 'openrouter.model',
    'openrouter.rate_limit', 'openrouter.unavailable', 'openrouter.transport', 'openrouter.request',
    'response.incomplete.max_output_tokens', 'response.incomplete.other', 'response.failed',
    'response.cancelled', 'response.not_completed', 'response.output_missing', 'document.departed', 'document.unavailable',
    'inline.operation_ended', 'settings.service_unsupported',
  ]);
  const unknownCode = 'runtime.request_failed';
  const rejectionTags = new Set((
    'P LI H1 H2 H3 H4 H5 H6 BLOCKQUOTE FIGCAPTION DT DD TH TD SPAN SUMMARY ' +
    'A ABBR ARTICLE ASIDE AUDIO B BR BUTTON CANVAS CODE DEL DETAILS DIV DL EM FIGURE FORM I IFRAME IMG INPUT ' +
    'KBD LABEL MARK MATH NAV OL OPTION PRE S SAMP SECTION SELECT SMALL STRONG SUB SUP SVG TABLE TBODY ' +
    'TEXTAREA THEAD TIME TR U UL VIDEO WBR'
  ).split(' '));

  const protocol = Object.freeze({
    messages: Object.freeze({
      recordLocal: 'RECORD_INLINE_LOCAL_DIAGNOSTIC',
      recordRuntime: 'RECORD_INLINE_RUNTIME_DIAGNOSTIC',
    }),
    localCodes,
    normalizeDiagnosticCode(value) {
      return diagnosticCodes.has(value) ? value : unknownCode;
    },
    normalizeRuntimeApplicationCode(value) {
      return applicationCodes.has(value) ? value : unknownCode;
    },
    normalizeDiagnosticModel(value) {
      return typeof value === 'string' && /^[A-Za-z0-9._:/-]+$/.test(value)
        ? value.slice(0, 80) : 'unknown-model';
    },
    localRejectionReasons: Object.freeze([
      'invalid_root',
      'hidden_content',
      'editable_content',
      'interactive_content',
      'custom_element',
      // Direct edge Block Children are retained. Interior Semantic Blocks still use
      // nested_semantic_block; other interior Block Children use unsupported_descendant.
      'nested_semantic_block',
      'unsupported_descendant',
      'structure_limit_exceeded',
      'empty_content',
    ]),
    limits: Object.freeze({
      maxRecords: 500,
      maxRecordCost: 12000,
      maxSessionCost: 60000,
    }),
    uuidV4Pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    // The correlation token a Semantic Block batch hands the page, minted with the crypto
    // the caller mints it with. Per call rather than per construction, because this is a
    // frozen protocol object with no state to construct: the worker passes the crypto its
    // platform carries, and the content script passes the page's.
    //
    // A missing crypto is an error rather than something to fall back from. The token is
    // matched against the pattern above on the way back in, so a batch that cannot mint a
    // real one has nothing to offer the page and should say so here.
    createUuidV4(cryptoApi) {
      if (!cryptoApi) throw new Error('A correlation token needs the crypto that mints it');
      if (cryptoApi.randomUUID) return cryptoApi.randomUUID();
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
      return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
    },
    serializeLocalRejection(value) {
      if (!value || typeof value !== 'object') return null;
      const reason = protocol.localRejectionReasons.includes(value.reason) ? value.reason : '';
      if (!reason) return null;
      if (reason === 'custom_element') return { reason };
      return rejectionTags.has(value.tag) ? { reason, tag: value.tag } : { reason };
    },
  });

  globalScope.ChromeAiTranslatorInlineDiagnosticsProtocol = protocol;
  if (typeof module !== 'undefined' && module.exports) module.exports = protocol;
})(typeof globalThis !== 'undefined' ? globalThis : this);
