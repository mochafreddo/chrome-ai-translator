const requestPreparation = require('../extension/inline-request.js');
const assert = require('node:assert/strict');
const { execute, assessTranslationQuality } = require('../extension/inline-model-execution.js');
const codec = require('../extension/inline-block.js');
const inlineTemplate = require('../extension/inline-template.js');
const { createReasoningFixture, createTestDocument, LINGUISTIC_SLASH_PROSE } = require('./inline-block.test');
const { activeVoiceFixture } = require('./language-example-fixture.js');

const SETTINGS = { model: 'gpt-5.4-mini', reasoningEffort: 'none', targetLanguage: 'Korean', tone: 'technical' };
function plainRecord(id = 'b1', template = 'This is source prose.') {
  return {
    id, template, atoms: [], repair: null,
    contract: { codecVersion: 1, namespace: 'CAT_PLAIN', entries: [], maxOutputChars: 48000, requiresText: true, literalTokens: [] },
  };
}
function response(translations) { return JSON.stringify({ translations: translations.map(item => ({ preservedExpressions: [], ...item })) }); }
function reasoningRecord(id = 'reasoning') {
  const { serialized } = createReasoningFixture();
  return { id, template: serialized.template, atoms: serialized.atoms, contract: serialized.contract, repair: null };
}
function translatedReasoning(record) {
  return record.template.replace('Reasoning models', '추론 모델').replace(' like ', '와 같은 ').replace(' use internal reasoning tokens.', '은 내부 추론 토큰을 사용합니다.');
}

exports.name = 'inline model execution';
exports.tests = [
  {
    name: 'repairs new literal newline escapes in prose and rejects a repeated escape',
    async fn() {
      const record = plainRecord('rules', 'Run the rules, group the alerts, and suggest an action.');
      const broken = '규칙을 실행하며,\\n알림을 묶고,\\n조치를 제안합니다.';
      const fixed = '규칙을 실행하며, 알림을 묶고, 조치를 제안합니다.';
      for (const repair of [fixed, broken]) {
        const requests = [];
        const [result] = await execute([record], SETTINGS, async request => {
          requests.push(JSON.parse(request.input).records[0]);
          return response([{ id: record.id, template: requests.length === 1 ? broken : repair }]);
        });
        assert.equal(requests.length, 2);
        assert.equal(requests[1].repair.previousErrorCode, 'quality.unexpected_newline_escape');
        if (repair === fixed) {
          assert.equal(result.disposition, 'apply');
          assert.equal(result.template, fixed);
        } else {
          assert.equal(result.disposition, 'reject');
          assert.equal(result.terminalCode, 'quality.unexpected_newline_escape');
          assert.equal(result.template, undefined);
        }
      }
    },
  },
  {
    name: 'repairs an increased literal newline escape count and currently accepts a decreased count',
    async fn() {
      const single = '여기에 \\n을 입력하세요.';
      const double = '여기에 \\n\\n을 입력하세요.';
      for (const [source, first, attempts] of [
        ['Type \\n here.', double, 2],
        ['Type \\n\\n here.', single, 1],
      ]) {
        const requests = [];
        const [result] = await execute([plainRecord('text', source)], SETTINGS, async request => {
          requests.push(JSON.parse(request.input).records[0]);
          return response([{ id: 'text', template: requests.length === 1 ? first : single }]);
        });
        assert.equal(requests.length, attempts);
        if (attempts === 2) {
          assert.equal(requests[1].repair.previousErrorCode, 'quality.unexpected_newline_escape');
        }
        assert.equal(result.disposition, 'apply');
        assert.equal(result.template, single);
      }
    },
  },
  {
    name: 'keeps real newlines and source escapes in prose and paths',
    async fn() {
      for (const [source, template] of [
        ['Run the rules, then group alerts.', '규칙을 실행하고,\n알림을 묶습니다.'],
        ['Type \\n here.', '여기에 \\n을 입력하세요.'],
        ['Open C:\\new\\notes.', 'C:\\new\\notes를 여세요.'],
      ]) {
        const [result] = await execute([plainRecord('text', source)], SETTINGS,
          async () => response([{ id: 'text', template }]));
        assert.equal(result.attemptCount, 1);
        assert.equal(result.template, template);
      }
    },
  },
  {
    name: 'preserves the exact Phase A input while repairing surrounding quoted prose',
    async fn() {
      const source = 'Type "Phase A" to start. Before entering the words in the command box and submitting your answer, remember that the guide says "follow the instructions carefully".';
      const translated = '시작하려면 "Phase A"(A 단계)를 입력하세요.';
      const templates = [translated + ' 안내서에는 "follow the instructions carefully"라고 적혀 있습니다.',
        '안내서의 지시를 주의 깊게 따르세요. ' + translated];
      const requests = [];
      const [result] = await execute([plainRecord('phase', source)], SETTINGS, async request => {
        const template = templates[requests.length];
        requests.push(request);
        return response([{ id: 'phase', template, preservedExpressions: [
          { source: 'Phase A', meaning: 'A 단계' },
        ] }]);
      });
      assert.equal(requests.length, 2);
      assert.deepEqual(JSON.parse(requests[1].input).records[0].repair.untranslatedPhrases, ['follow the instructions carefully']);
      assert.equal(result.disposition, 'apply');
      assert.equal(result.template, templates[1]);
      for (const request of requests) {
        assert.match(request.instructions, /Invocation Phrase/i);
        assert.deepEqual(request.textFormat.schema.properties.translations.items.required, ['id', 'template', 'preservedExpressions', 'namesOnly']);
      }
    },
  },
  {
    name: 'keeps emphasized example metadata behind token, protected-content and meaning checks',
    async fn() {
      const { document, element, text } = createTestDocument();
      const sentence = 'The report was written by Maya.';
      const emphasis = element('em', text(sentence));
      const block = element('p', text('Before: "'), emphasis, text('"'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const source = serialized.template;
      const raw = source.slice('Before: "'.length, -1);
      const meaning = '마야가 보고서를 작성했다.';
      const output = source.replace('Before:', '이전:') + `(${meaning})`;
      for (const partial of [raw.slice(1), raw.slice(0, -1)]) {
        assert.deepEqual(assessTranslationQuality(source, output, 'ko', serialized.contract,
          [{ source: partial, meaning }]).codes, ['quality.english_residue']);
      }
      const englishMeaning = `마야가 ${sentence}`;
      const outputWithEnglish = output.replace(meaning, englishMeaning);
      assert.deepEqual(assessTranslationQuality(source, outputWithEnglish, 'ko', serialized.contract,
        [{ source: raw, meaning: englishMeaning }]).codes, ['quality.english_residue']);
      const record = { id: 'unsafe-emphasis', template: source, atoms: serialized.atoms,
        contract: serialized.contract, repair: null };
      const { openToken, closeToken } = serialized.contract.entries[0];
      for (const [template, code] of [
        [output.replace(closeToken, ''), 'structure.token_missing'],
        [output.replace(closeToken, openToken), 'structure.token_duplicate'],
        [output.replace(openToken, `${openToken}⟦UNKNOWN:OPEN:W9⟧`), 'structure.token_unknown'],
      ]) {
        assert.deepEqual(assessTranslationQuality(source, template, 'ko', serialized.contract,
          [{ source: sentence, meaning }]).codes, ['quality.english_residue']);
        const requests = [];
        const [result] = await execute([record], SETTINGS, async request => {
          requests.push(request);
          return response([{ id: record.id, template, preservedExpressions: [{ source: sentence, meaning }] }]);
        });
        assert.equal(result.disposition, 'reject');
        assert.equal(result.terminalCode, code);
        assert.equal(requests.length, 2);
      }
      for (const protectedNode of [element('code', text('literal')), text(' ./docs/guide.md'), text(' ⟦LITERAL:ATOM:A1⟧')]) {
        const protectedBlock = element('p', text('Before: "'), element('em', text(sentence), protectedNode), text('"'));
        document.body.appendChild(protectedBlock);
        const protectedRecord = codec.serializeBlock(protectedBlock);
        assert.equal(protectedRecord.ok, true);
        const protectedSource = protectedRecord.template;
        const protectedOutput = protectedSource.replace('Before:', '이전:') + `(${meaning})`;
        const original = protectedSource.slice('Before: "'.length, -1);
        assert.deepEqual(assessTranslationQuality(protectedSource, protectedOutput, 'ko', protectedRecord.contract,
          [{ source: original, meaning }]).codes, ['quality.english_residue']);
      }
    },
  },
  {
    name: 'keeps assessing English residue when a direct execution has an invalid formatted example source',
    async fn() {
      const { document, element, text } = createTestDocument();
      const sentence = 'The report was written by Maya.';
      const meaning = '마야가 보고서를 작성했다.';
      const block = element('p', text('Before: '), element('em', text(sentence)));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const { openToken, closeToken, droppable } = serialized.contract.entries[0];
      assert.equal(droppable, true);
      const source = serialized.template.replace(openToken, '').replace(closeToken, '');
      const template = serialized.template.replace('Before:', '이전:') + `(${meaning})`;
      const [result] = await execute([{ id: 'invalid-source', template: source, atoms: serialized.atoms,
        contract: serialized.contract, repair: null }], SETTINGS, async () =>
        response([{ id: 'invalid-source', template, preservedExpressions: [{ source: sentence, meaning }] }]));
      assert.equal(result.disposition, 'apply_with_warning');
      assert.equal(result.terminalCode, 'quality.english_residue');
      assert.equal(result.attemptCount, 2);
      assert.equal(result.template, template);
    },
  },
  {
    name: 'applies and restores internally emphasized bilingual examples on initial and repaired responses',
    async fn() {
      for (const placement of ['internal', 'whole', 'boundary']) {
        for (const repair of [false, true]) {
          const { document, element, text } = createTestDocument();
          const sentence = 'The report was written by Maya.';
          const emphasis = element('em', text(placement === 'internal' ? 'report' : placement === 'whole' ? sentence : 'The'));
          const children = placement === 'internal' ? [text('The '), emphasis, text(' was written by Maya.')]
            : placement === 'whole' ? [emphasis] : [emphasis, text(' report was written by Maya.')];
          const block = element('p', text('Prefer active voice. Before: "'), ...children, text('"'));
          document.body.appendChild(block);
          const originalChildren = [...block.childNodes];
          const originalEmphasisChildren = [...emphasis.childNodes];
          const serialized = codec.serializeBlock(block);
          assert.equal(serialized.ok, true);
          const source = serialized.template;
          const raw = placement === 'whole' ? sentence : source.slice(source.indexOf('The'), -1);
          const meaning = '마야가 보고서를 작성했다.';
          const corrected = source.replace('Prefer active voice. Before:', '능동태를 쓰세요. 이전:') + `(${meaning})`;
          const initial = corrected.replace('능동태를 쓰세요.', 'Prefer active voice.');
          const requests = [];
          const record = { id: 'emphasized-example', template: source, atoms: serialized.atoms,
            contract: serialized.contract, repair: null };
          const [result] = await execute([record], SETTINGS, async request => {
            requests.push(request);
            const template = repair && requests.length === 1 ? initial : corrected;
            return response([{ id: record.id, template, preservedExpressions: [{ source: raw, meaning }] }]);
          });
          assert.equal(result.disposition, 'apply', `${placement}: ${repair}`);
          assert.equal(result.attemptCount, repair ? 2 : 1);
          assert.equal(requests.length, repair ? 2 : 1);
          assert.equal(result.diagnostic.quality.status, 'complete');
          if (repair) assert.deepEqual(JSON.parse(requests[1].input).records[0].repair.untranslatedPhrases, ['Prefer active voice']);
          assert.equal(JSON.stringify(result).includes('preservedExpressions'), false);
          assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, result.template).ok, true);
          assert.equal(block.textContent, `능동태를 쓰세요. 이전: "${sentence}"(${meaning})`);
          assert.equal(emphasis.parentNode, block);
          assert.equal(emphasis.textContent, placement === 'internal' ? 'report' : placement === 'whole' ? sentence : 'The');
          assert.equal(codec.restoreBlock(serialized.snapshot).ok, true);
          assert.equal(block.childNodes.length, originalChildren.length);
          originalChildren.forEach((node, index) => assert.equal(block.childNodes[index], node));
          assert.equal(emphasis.childNodes.length, originalEmphasisChildren.length);
          originalEmphasisChildren.forEach((node, index) => assert.equal(emphasis.childNodes[index], node));
          assert.equal(block.textContent, `Prefer active voice. Before: "${sentence}"`);
        }
      }
    },
  },
  {
    name: 'rejects example spans splitting hyphenated and apostrophe words in either template',
    fn() {
      const meaning = '다시 쓴 문장.';
      for (const word of ['re-written', "author's", 'author’s']) {
        const full = `${word} prose. Use active voice.`;
        for (const [original, complete] of [
          [`${word.slice(word.search(/[-'’]/) + 1)} prose. Use active voice.`, full],
          [`Use active voice. ${word.slice(0, word.search(/[-'’]/))}`, `Use active voice. ${word}`],
        ]) {
          for (const splitSource of [true, false]) {
            const source = `Use ${splitSource ? complete : original}`;
            const output = `${splitSource ? original : complete}(${meaning})`;
            const metadata = [{ source: original, meaning }];
            assert.deepEqual(assessTranslationQuality(source, output, 'ko', null, metadata).codes,
              ['quality.english_residue'], `${word}: ${original}: ${splitSource ? 'source' : 'output'}`);
          }
        }
        const source = `Use ${full}`;
        const output = `${full}(${meaning})`;
        assert.equal(assessTranslationQuality(source, output, 'ko', null,
          [{ source: full, meaning }]).status, 'complete', word);
      }
    },
  },
  {
    name: 'repairs surrounding prose without targeting valid bilingual active-voice examples',
    async fn() {
      const fixture = activeVoiceFixture();
      const source = `${fixture.source} Put the person performing the action first, so readers can immediately identify the subject and understand the sentence without having to reconstruct the relationship between the person and the action.`;
      const initial = fixture.template.replace('능동태를 쓰세요.', 'Prefer active voice.');
      const corrected = `다음 예문을 비교하세요. ${fixture.template}`;
      const record = plainRecord('voice', source);
      const requests = [];
      const [result] = await execute([record], SETTINGS, async request => {
        requests.push(request);
        const template = requests.length === 1 ? initial : corrected;
        return response([{ id: record.id, template, preservedExpressions: fixture.preservedExpressions }]);
      });
      assert.equal(requests.length, 2);
      const repair = JSON.parse(requests[1].input).records[0];
      assert.equal(repair.template, source);
      assert.deepEqual(repair.repair, { attempt: 1, previousErrorCode: 'quality.english_residue',
        previousTemplate: initial, untranslatedPhrases: ['Prefer active voice'] });
      assert.match(requests[1].instructions, /repair.*Language Examples.*Korean meanings/i);
      assert.match(requests[1].instructions, /fresh preservedExpressions.*repaired template/i);
      assert.equal(result.disposition, 'apply');
      assert.equal(result.template, corrected);
      assert.equal(result.attemptCount, 2);
      assert.equal(result.diagnostic.quality.status, 'complete');
      assert.ok(Number.isSafeInteger(result.repairRecordCost));
      assert.ok(result.repairRecordCost > requestPreparation.measureRecord(record).actualCost);
      assert.equal(JSON.stringify(result).includes('preservedExpressions'), false);
    },
  },
  {
    name: 'revalidates each repaired example and warns once for invalid declarations or remaining prose',
    async fn() {
      const fixture = activeVoiceFixture();
      const source = fixture.source;
      const initial = fixture.template.replace('능동태를 쓰세요.', 'Prefer active voice.');
      const corrected = `수정한 예문: ${fixture.template}`;
      const declared = fixture.preservedExpressions;
      const first = declared[0];
      const overlap = { source: 'report was written', meaning: first.meaning };
      const meaningWithEnglish = corrected.replace(first.meaning, '마야가 The report was written by Maya.');
      const cases = [
        ['fresh', corrected, declared, 'apply'],
        ['wrong original', corrected, [{ ...first, source: 'The report is written by Maya.' }, declared[1]]],
        ['missing meaning', corrected.replaceAll(first.meaning, ''), declared],
        ['duplicate', corrected, [...declared, first]],
        ['overlap', corrected, [...declared, overlap]],
        ['ambiguous field', corrected, [{ ...first, outputStart: 15 }, declared[1]]],
        ['missing metadata', corrected, undefined],
        ['missing occurrence', corrected, [first]],
        ['other occurrence', `${corrected} The report was written by Maya.`, declared],
        ['remaining explanation', `${corrected} Prefer active voice.`, declared],
        ['English in meaning', meaningWithEnglish, [
          { source: first.source, meaning: '마야가 The report was written by Maya.' },
          { source: declared[1].source, meaning: declared[1].meaning },
        ]],
      ];
      for (const [label, template, preservedExpressions, expected = 'apply_with_warning'] of cases) {
        const requests = [];
        const [result] = await execute([plainRecord('voice', source)], SETTINGS, async request => {
          requests.push(request);
          return response([{ id: 'voice', template: requests.length === 1 ? initial : template,
            preservedExpressions: requests.length === 1 ? declared : preservedExpressions }]);
        });
        assert.equal(result.disposition, expected, label);
        assert.equal(result.template, template, label);
        assert.equal(result.attemptCount, 2, label);
        assert.equal(requests.length, 2, label);
        assert.equal(result.terminalCode, expected === 'apply' ? null : 'quality.english_residue', label);
        assert.equal(result.diagnostic.quality.status, expected === 'apply' ? 'complete' : 'partial', label);
        for (const request of requests) {
          assert.equal(JSON.parse(request.input).records[0].template, source);
          assert.ok(request.input.length <= 12000);
          assert.equal(request.maxOutputTokens, 4096);
        }
      }
    },
  },
  {
    name: 'rejects unsafe or non-Korean repaired examples without a third request',
    async fn() {
      const fixture = activeVoiceFixture();
      for (const unsafe of [false, true]) {
        const record = reasoningRecord('voice');
        record.template = `${fixture.source} ${record.template}`;
        const initial = record.template.replace('Prefer active voice.', '능동태를 쓰세요.');
        const template = unsafe ? fixture.template : record.template;
        const requests = [];
        const [result] = await execute([record], SETTINGS, async request => {
          requests.push(request);
          const output = requests.length === 1 ? initial : template;
          return response([{ id: record.id, template: output, preservedExpressions: fixture.preservedExpressions }]);
        });
        assert.equal(requests.length, 2);
        assert.equal(result.attemptCount, 2);
        assert.equal(result.disposition, 'reject');
        assert.equal(Object.hasOwn(result, 'template'), false);
        assert.equal(result.terminalCode, unsafe ? 'structure.token_missing' : 'quality.target_language_missing');
      }
    },
  },
  {
    name: 'keeps surrogate pairs and line breaks whole and preserves protected content and target-language rejection',
    async fn() {
      const source = '😀Use active voice.';
      const output = '😀Use active voice.(능동태를 쓰세요.)';
      const metadata = [{ source: 'Use active voice.', meaning: '능동태를 쓰세요.' }];
      assert.equal(assessTranslationQuality(source, output, 'ko', null, metadata).status, 'complete');
      for (const [original, translated, declared] of [
        ['Use active voice.\r\n', 'Use active voice.\r\n(능동태를 쓰세요.)', 'Use active voice.\r'],
        ['Use active voice.', 'Use active voice.(능동태를 쓰세요.)', 'se active voice.'],
      ]) {
        assert.deepEqual(assessTranslationQuality(original, translated, 'ko', null,
          [{ source: declared, meaning: '능동태를 쓰세요.' }]).codes, ['quality.english_residue']);
      }
      const split = { ...metadata[0], source: '\uDE00Use active voice.' };
      assert.deepEqual(assessTranslationQuality(source, output, 'ko', null, [split]).codes, ['quality.english_residue']);
      const fixture = activeVoiceFixture();
      for (const contract of [
        { sourceSyntax: [{ value: 'The report was written by Maya.' }] },
        { literalTokens: [{ value: 'The report was written by Maya.' }] },
        { entries: [{ token: 'The report was written by Maya.' }] },
      ]) {
        const quality = assessTranslationQuality(fixture.source, fixture.template, 'ko', contract, fixture.preservedExpressions);
        assert.deepEqual(quality.codes, ['quality.english_residue']);
      }
      const missingMeaning = fixture.template.replaceAll('마야가 보고서를 작성했다.', '');
      const [missing] = await execute([plainRecord('voice', fixture.source)], SETTINGS, async () =>
        response([{ id: 'voice', template: missingMeaning, preservedExpressions: fixture.preservedExpressions }]));
      assert.equal(missing.disposition, 'apply_with_warning');
      assert.equal(missing.terminalCode, 'quality.english_residue');
      const [noKorean] = await execute([plainRecord('voice', fixture.source)], SETTINGS, async () =>
        response([{ id: 'voice', template: fixture.source, preservedExpressions: fixture.preservedExpressions }]));
      assert.equal(noKorean.disposition, 'reject');
      const [undeclared] = await execute([plainRecord('voice', fixture.source)], SETTINGS, async () =>
        JSON.stringify({ translations: [{ id: 'voice', template: fixture.template }] }));
      assert.equal(undeclared.disposition, 'apply_with_warning');
      assert.equal(undeclared.terminalCode, 'quality.english_residue');
      const record = reasoningRecord();
      const [unsafe] = await execute([record], SETTINGS, async () => response([{ id: record.id,
        template: fixture.template, preservedExpressions: fixture.preservedExpressions }]));
      assert.equal(unsafe.disposition, 'reject');
      assert.match(unsafe.terminalCode, /^structure\./);
      const requests = [];
      await execute([plainRecord()], { ...SETTINGS, targetLanguage: 'Japanese' }, async request => {
        requests.push(request);
        return JSON.stringify({ translations: [{ id: 'b1', template: '翻訳です。' }] });
      });
      assert.deepEqual(requests[0].textFormat.schema.properties.translations.items.required, ['id', 'template']);
      assert.equal(Object.hasOwn(requests[0].textFormat.schema.properties.translations.items.properties, 'preservedExpressions'), false);
    },
  },
  {
    name: 'validates example ranges conservatively without exempting other English occurrences',
    fn() {
      const fixture = activeVoiceFixture();
      const assess = (metadata, output = fixture.template, source = fixture.source, target = 'ko') =>
        assessTranslationQuality(source, output, target, null, metadata);
      assert.equal(assess(fixture.preservedExpressions).status, 'complete');
      const first = fixture.preservedExpressions[0];
      for (const invalid of [
        null, {}, { ...first, source: 'A different source sentence.' },
        { source: first.source }, { ...first, meaning: '' }, { ...first, source: '' }, { ...first, source: 3 },
        { ...first, extra: 'ambiguous declaration' },
      ]) {
        assert.deepEqual(assess([invalid, fixture.preservedExpressions[1]]).codes, ['quality.english_residue']);
      }
      assert.deepEqual(assess([...fixture.preservedExpressions, first]).codes, ['quality.english_residue']);
      const overlap = { ...first, source: 'report was written' };
      assert.deepEqual(assess([...fixture.preservedExpressions, overlap]).codes, ['quality.english_residue']);
      for (const output of [
        `${fixture.template} The report was written by Maya.`,
        `${fixture.template} Prefer active voice.`,
      ]) assert.deepEqual(assess(fixture.preservedExpressions, output).codes, ['quality.english_residue']);
      const meaningWithEnglish = fixture.template.replace('마야가 보고서를 작성했다.', '마야가 The report was written by Maya.');
      const metadata = [{ source: first.source, meaning: '마야가 The report was written by Maya.' },
        { source: fixture.preservedExpressions[1].source, meaning: '마야가 보고서를 작성했다.' }];
      assert.deepEqual(assess(metadata, meaningWithEnglish).codes, ['quality.english_residue']);
      assert.deepEqual(assess(fixture.preservedExpressions, fixture.template, fixture.source, 'Japanese').codes, ['quality.english_residue']);
    },
  },
  {
    name: 'exempts a declared expression only when every occurrence in the answer has its own meaning',
    fn() {
      const arena = { source: 'arena this', meaning: '아레나에서 검토해' };
      const phrase = { source: 'throw it in the arena', meaning: '아레나에 넣어 봐' };
      const word = { source: 'arena', meaning: '아레나' };
      const same = [{ ...phrase, meaning: '대결' }, { ...arena, meaning: '대결' }];
      const both = 'Type “throw it in the arena” or “arena this”.';
      for (const [label, source, output, declared, status] of [
        ['one occurrence', 'Type “arena this”.', 'arena this(아레나에서 검토해)', [arena], 'complete'],
        ['repeated with meanings', 'Type “arena this”. Say “arena this”.',
          'arena this(아레나에서 검토해) 또는 arena this(아레나에서 검토해)', [arena, arena], 'complete'],
        ['repeated but declared once', 'Type “arena this”. Say “arena this”.',
          'arena this(아레나에서 검토해) 또는 arena this(아레나에서 검토해)', [arena], 'partial'],
        ['repeated in untranslated prose', 'Use this. Type “Use”.', '사용: Use this. 사용: Use',
          [{ source: 'Use', meaning: '사용' }], 'partial'],
        ['more occurrences than the source', 'Type “arena this”.',
          'arena this(아레나에서 검토해) 또는 arena this(아레나에서 검토해)', [arena, arena], 'partial'],
        ['contained in a longer expression', 'Type “throw it in the arena”. The word “arena” is optional.',
          'throw it in the arena(아레나에 넣어 봐)를 입력하세요. arena(아레나)는 생략할 수 있습니다.', [word, phrase], 'complete'],
        ['only inside a longer expression', 'Type “throw it in the arena”.',
          'throw it in the arena(아레나에 넣어 봐)', [word, phrase], 'partial'],
        ['neighbors with the same meaning first', both, '대결(throw it in the arena), 대결(arena this)', same, 'complete'],
        ['neighbors with the same meaning last', both, 'throw it in the arena(대결), arena this(대결)', same, 'complete'],
        ['shorter neighbor first', 'Type “arena this” or “throw it in the arena”.',
          'arena this(대결), throw it in the arena(대결)', same, 'complete'],
        ['two expressions sharing one meaning', both, 'throw it in the arena(대결) arena this', same, 'partial'],
        ['overlapping copies of one expression', 'Say "go go go go" aloud.',
          '가자 가자 가자 가자 (go go go go go) 가자 가자 가자 가자', [{ source: 'go go go go', meaning: '가자 가자 가자 가자' }], 'partial'],
        ['overlapping copies declared twice', 'Say "go go". Say "go go" again.', '가자 (go go go) 가자',
          [{ source: 'go go', meaning: '가자' }, { source: 'go go', meaning: '가자' }], 'partial'],
        ['meaning that overlaps its own repetition', '“knock knock” is the sound of knocking.', '똑똑똑(knock knock)은 노크 소리다.',
          [{ source: 'knock knock', meaning: '똑똑' }], 'complete'],
        ['shorter expression inside an undeclared longer source copy', 'Type open file now. Later type “open file now”.',
          '지금 open file(파일 열기)을 입력하세요. 나중에 “open file now”(지금 파일 열기)를 입력하세요.',
          [{ source: 'open file', meaning: '파일 열기' }, { source: 'open file now', meaning: '지금 파일 열기' }], 'complete'],
        ['part of a source expression declared again', 'Drop the first word from “please open the file” to get a direct command.',
          '“please open the file”(파일을 열어 주세요)에서 첫 단어를 빼면 직접적인 명령문 open the file(파일)이 됩니다.',
          [{ source: 'please open the file', meaning: '파일을 열어 주세요' }, { source: 'the file', meaning: '파일' }], 'partial'],
        ['expressions that partly overlap in the source', 'Compare “open file now please” with “open file now”.',
          '파일 열기 뒤의 now please(지금 부탁해요)를 open file now(지금 파일 열기)와 비교하세요.',
          [{ source: 'now please', meaning: '지금 부탁해요' }, { source: 'open file now', meaning: '지금 파일 열기' }], 'partial'],
        ['separated from a later meaning', 'Type “arena this”.', 'arena this 또는 아레나에서 검토해', [arena], 'partial'],
        ['separated from an earlier meaning', 'Type “arena this”.', '아레나에서 검토해 또는 arena this', [arena], 'partial'],
      ]) assert.equal(assessTranslationQuality(source, output, 'ko', null, declared).status, status, label);
    },
  },
  {
    name: 'accepts synthetic active-voice examples with Korean meanings on the initial response',
    async fn() {
      const fixture = activeVoiceFixture();
      const requests = [];
      const [result] = await execute([plainRecord('voice', fixture.source)], SETTINGS, async request => {
        requests.push(request);
        return response([{ id: 'voice', template: fixture.template, preservedExpressions: fixture.preservedExpressions }]);
      });
      assert.equal(result.disposition, 'apply');
      assert.equal(result.attemptCount, 1);
      assert.equal(result.template, fixture.template);
      assert.equal(result.diagnostic.quality.status, 'complete');
      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0].textFormat.schema.properties.translations.items.required, ['id', 'template', 'preservedExpressions', 'namesOnly']);
      assert.equal(requests[0].textFormat.schema.properties.translations.items.properties.preservedExpressions.type, 'array');
    },
  },
  {
    name: 'breaks shared English sequences at list punctuation in either text',
    fn() {
      for (const separator of [',', '&', '/', '·']) {
        const list = `macOS ${separator} Linux ${separator} Windows`;
        for (const [source, output] of [
          [list, 'macOS Linux Windows를 지원합니다.'],
          ['macOS Linux Windows', `${list}를 지원합니다.`],
        ]) {
          const quality = assessTranslationQuality(source, output, 'ko');
          assert.equal(quality.status, 'complete', `${source} -> ${output}`);
          assert.equal(quality.evidence.sharedEnglishSequenceCount, 0);
          assert.equal(quality.evidence.sourceProseWordCount, 3);
        }
      }
    },
  },
  {
    name: 'applies without repair when shared English words are separated by translated prose or punctuation',
    async fn() {
      for (const [source, template] of [
        ['Open Brave Browser Beta.', 'Brave Browser를 열고 Beta를 선택하세요.'],
        ['Enable Tailscale HTTPS. T3 Code adds the route.', '경로는 Tailscale HTTPS T3 Code에서 추가합니다.'],
        ['Use Alpha Beta Gamma.', 'Alpha Beta. Gamma를 사용하세요.'],
        ['Use Alpha Beta。Gamma.', 'Alpha Beta Gamma를 사용하세요.'],
      ]) {
        const record = plainRecord('separated', source);
        const [result] = await execute([record], SETTINGS, async () => response([{ id: record.id, template }]));
        assert.equal(result.disposition, 'apply', source);
        assert.equal(result.attemptCount, 1, source);
        assert.equal(result.diagnostic.quality.evidence.sharedEnglishSequenceCount, 0, source);
      }
    },
  },
  {
    name: 'repairs contiguous English prose across whitespace and inline emphasis',
    async fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('Open the browser and '), element('em', text('wait')), text('.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const { template, atoms, contract } = serialized;
      const record = { id: 'emphasis', template, atoms, contract, repair: null };
      const translated = template.replace('Open the browser and ', '브라우저를 열고 and\n');
      const requests = [];
      const [result] = await execute([record], SETTINGS, async (request) => {
        requests.push(JSON.parse(request.input).records[0]);
        return response([{ id: record.id, template: translated }]);
      });
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].repair.untranslatedPhrases, ['and wait']);
      assert.equal(result.disposition, 'apply_with_warning');
      assert.equal(result.terminalCode, 'quality.english_residue');
    },
  },
  {
    name: 'keeps prose list items and existing two-word residue rules',
    fn() {
      for (const source of ['Read the docs, run the tests', 'Read Linux', 'GitHub releases',
        'mise bootstrap', 'Alpha Beta Gamma']) {
        const quality = assessTranslationQuality(source, `${source} 번역`, 'ko');
        assert.equal(quality.status, 'partial', source);
        assert.deepEqual(quality.codes, ['quality.english_residue'], source);
      }
    },
  },
  {
    name: 'accepts punctuated technical name lists as complete translations',
    fn() {
      for (const [source, output] of [
        ['macOS, Linux & Windows', 'macOS, Linux 및 Windows'],
        ['Shell activation for bash, zsh, fish, Nushell, PowerShell, and more',
          'bash, zsh, fish, Nushell, PowerShell 등을 위한 셸 활성화'],
        ['Packages from apt, dnf, pacman, AUR, zypper, apk, nix, flatpak, snap, Homebrew formulae and casks, …',
          'apt, dnf, pacman, AUR, zypper, apk, nix, flatpak, snap, Homebrew 포뮬러와 캐스크 등의 패키지'],
        ['Sourced from packslip, aqua, GitHub releases, cargo, npm, pypi, go, gem, http, vfox, and more.',
          'packslip, aqua, GitHub 릴리스, cargo, npm, pypi, go, gem, http, vfox 등에서 가져옵니다.'],
      ]) {
        const quality = assessTranslationQuality(source, output, 'ko');
        assert.equal(quality.status, 'complete', source);
        assert.deepEqual(quality.codes, [], source);
        assert.equal(quality.evidence.sharedEnglishSequenceCount, 0, source);
      }
    },
  },
  {
    name: 'preserves whole prompt command lines as complete Source Syntax without repair',
    async fn() {
      const { document, element, text } = createTestDocument();
      for (const source of ['$ mise use node@24', '$ mise env', '$ mise run test', '$ mise bootstrap']) {
        const block = element('p', text(source));
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        const record = { id: 'command', template: serialized.template, atoms: serialized.atoms,
          contract: serialized.contract, repair: null };
        const [result] = await execute([record], SETTINGS, async () =>
          response([{ id: record.id, template: source }]));
        assert.equal(result.diagnostic.quality.evidence.sourceProseWordCount, 0, source);
        assert.equal(result.diagnostic.quality.status, 'complete', source);
        assert.equal(result.disposition, 'apply', source);
        assert.equal(result.attemptCount, 1, source);
        assert.equal(result.template, source);
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, result.template).ok, true);
        assert.equal(block.textContent, source);
        assert.deepEqual(inlineTemplate.validateTranslatedTemplate(source.replace('mise', 'other'), record.contract),
          { ok: false, errorCode: 'source_syntax_changed' });
      }
    },
  },
  {
    name: 'preserves a prompt command through inline wrappers and inert nodes',
    async fn() {
      const { document, element, text } = createTestDocument();
      for (const children of [
        [element('span', text('$ mise use node@24'))],
        [text('$ mise '), element('em', text('use')), text(' node@24')],
        [document.createComment('separator'), text('$ mise use node@24')],
        [text('$ mise '), document.createComment('separator'), text('use node@24')],
        [text('$ mise '), element('wbr'), text('use node@24')],
      ]) {
        const block = element('p', ...children);
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        const record = { id: 'wrapped-command', template: serialized.template, atoms: serialized.atoms,
          contract: serialized.contract, repair: null };
        const [result] = await execute([record], SETTINGS, async () =>
          response([{ id: record.id, template: record.template }]));
        assert.equal(result.diagnostic.quality.evidence.sourceProseWordCount, 0);
        assert.equal(result.diagnostic.quality.status, 'complete');
        assert.equal(result.disposition, 'apply');
        assert.equal(result.attemptCount, 1);
        assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, result.template).ok, true);
        assert.equal(block.textContent, '$ mise use node@24');
        assert.deepEqual(inlineTemplate.validateTranslatedTemplate(record.template.replace('mise', 'other'), record.contract),
          { ok: false, errorCode: 'source_syntax_changed' });
      }
    },
  },
  {
    name: 'repairs unchanged uppercase English headings once for Korean',
    async fn() {
      for (const [source, repaired, namesOnly, attempts, disposition] of [
        ['GETTING STARTED', '시작하기', false, 2, 'apply'],
        ['GETTING STARTED', 'GETTING STARTED', true, 2, 'reject'],
        ['QUICK START GUIDE', 'QUICK START GUIDE', false, 2, 'reject'],
        ['TROUBLESHOOTING GUIDE', 'TROUBLESHOOTING GUIDE', true, 2, 'reject'],
        ['INSTALLATION REQUIREMENTS', '설치 요구 사항', false, 2, 'apply'],
        ['HOW TO', 'HOW TO', false, 2, 'reject'],
        ['NATIONAL GEOGRAPHIC', 'NATIONAL GEOGRAPHIC', true, 1, 'apply'],
        ['TV GUIDE', 'TV GUIDE', true, 1, 'apply'],
        ['echoed', '메아리쳤습니다', false, 2, 'apply'],
        ['echoed', 'echoed', true, 2, 'reject'],
        ['dismiss', 'dismiss', false, 2, 'reject'],
        ['RELEASE NOTES', 'RELEASE NOTES', false, 2, 'reject'],
        ['RELEASE NOTES', 'RELEASE NOTES', true, 2, 'reject'],
        ['BASIC CONCEPTS', '기본 개념', false, 2, 'apply'],
        ['INSTALLATION', 'INSTALLATION', true, 2, 'reject'],
        ['WHY NOW?', 'WHY NOW?', false, 2, 'reject'],
        ['WHAT NEXT?', '다음은 무엇인가요?', false, 2, 'apply'],
        ['INSTALLATION ART COLLECTIVE', 'INSTALLATION ART COLLECTIVE', true, 1, 'apply'],
        ['NASA JPL', 'NASA JPL', true, 1, 'apply'],
        ['시작하기', '시작하기', false, 1, 'apply'],
      ]) {
        const record = { ...plainRecord(), template: source };
        const requests = [];
        const [result] = await execute([record], SETTINGS, async request => {
          requests.push(JSON.parse(request.input).records[0]);
          return response([{ id: record.id, template: requests.length === 1 ? source : repaired, namesOnly }]);
        });
        assert.equal(requests.length, attempts, source);
        assert.equal(result.attemptCount, attempts);
        assert.equal(result.disposition, disposition);
        if (attempts === 2) assert.equal(requests[1].repair.previousErrorCode, 'quality.target_language_missing');
        if (disposition === 'reject') {
          assert.equal(result.terminalCode, 'quality.target_language_missing');
          assert.equal(Object.hasOwn(result, 'template'), false);
        } else assert.equal(result.template, repaired);
      }
    },
  },
  {
    name: 'keeps prose after a line break out of command Source Syntax',
    async fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('$ mise env'), element('br'), text('More prose'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const record = { id: 'multiline', template: serialized.template, atoms: serialized.atoms,
        contract: serialized.contract, repair: null };
      const [result] = await execute([record], SETTINGS, async () =>
        response([{ id: record.id, template: record.template }]));
      assert.equal(result.diagnostic.quality.evidence.sourceProseWordCount, 4);
      assert.equal(result.disposition, 'reject');
      assert.equal(result.terminalCode, 'quality.target_language_missing');
      assert.equal(result.attemptCount, 2);
    },
  },
  {
    name: 'keeps prose and multiline prompt lookalikes subject to target-language checks',
    async fn() {
      const { document, element, text } = createTestDocument();
      for (const [source, wordCount] of [
        ['$ 5 off your first order', 4],
        ['$ Save today', 2],
        ['Run $ mise env now', 4],
        ['> mise env', 2],
        ['% mise env', 2],
        ['$  mise env', 2],
        ['$\tmise env', 2],
        ['$ mise env\nMore prose', 4],
        ['$ mise env\rMore prose', 4],
        ['$ mise env\u2028More prose', 4],
        ['$ mise env\u2029More prose', 4],
        ['$ mise env\n', 2],
      ]) {
        const block = element('p', text(source));
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        const record = { id: 'prose', template: serialized.template, atoms: serialized.atoms,
          contract: serialized.contract, repair: null };
        const [result] = await execute([record], SETTINGS, async () =>
          response([{ id: record.id, template: source }]));
        assert.equal(result.diagnostic.quality.evidence.sourceProseWordCount, wordCount, source);
        assert.equal(result.disposition, 'reject', source);
        assert.equal(result.terminalCode, 'quality.target_language_missing', source);
        assert.equal(result.attemptCount, 2, source);
      }
    },
  },
  {
    name: 'accepts translated contributor prose while preserving linked account identifiers',
    async fn() {
      const { document, element, text } = createTestDocument();
      const names = ['@jcwayne', '@baob', '@rynz', '@sponge-b0b'];
      const links = names.map((name) => {
        const link = element('a', text(name));
        link.setAttribute('href', `https://github.com/${name.slice(1)}`);
        return link;
      });
      const block = element('p', text('Read the release notes. Thanks '), links[0], text(', '), links[1],
        text(', '), links[2], text(' and '), links[3], text('.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const record = { id: 'contributors', template: serialized.template, atoms: serialized.atoms,
        contract: serialized.contract, repair: null };
      const requests = [];
      const translated = record.template.replace('Read the release notes.', '릴리스 노트를 읽어보세요.')
        .replace('Thanks ', '감사합니다 ').replace(' and ', ' 및 ');
      const [result] = await execute([record], SETTINGS, async (request) => {
        requests.push(JSON.parse(request.input).records[0]);
        return response([{ id: record.id, template: translated }]);
      });
      assert.equal(result.disposition, 'apply');
      assert.equal(result.diagnostic.quality.status, 'complete');
      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0].atoms.map(({ label, preserveText }) => ({ label, preserveText })),
        names.map((label) => ({ label, preserveText: true })));
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, result.template).ok, true);
      assert.deepEqual(links.map((link) => link.textContent), names);

      const [partial] = await execute([record], SETTINGS, async () =>
        response([{ id: record.id, template: record.template.replace('Thanks ', '감사합니다 ') }]));
      assert.equal(partial.disposition, 'apply_with_warning');
      assert.equal(partial.terminalCode, 'quality.english_residue');
      assert.equal(partial.attemptCount, 2);
    },
  },
  {
    name: 'evaluates surrounding prose without treating a preserved button label as English residue',
    async fn() {
      const { document, element, text } = createTestDocument();
      const button = element('button', text('Review every animation frame in slow motion'));
      button.setAttribute('type', 'button');
      const block = element('p', text('You also get '), button, text(', an animation tool.'));
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const record = { id: 'button', template: serialized.template, atoms: serialized.atoms,
        contract: serialized.contract, repair: null };
      let calls = 0;
      const [result] = await execute(requestPreparation.normalizeSourceBatch([record]), SETTINGS, async (request) => {
        calls += 1;
        const input = JSON.parse(request.input).records[0];
        assert.equal(input.atoms[0].label, 'Review every animation frame in slow motion');
        assert.equal(input.atoms[0].preserveText, true);
        assert.equal(input.template.includes('Review every animation'), false);
        assert.equal(JSON.stringify(input).includes('type='), false);
        return response([{ id: record.id, template: `${record.atoms[0].token} 애니메이션 도구도 받습니다.` }]);
      });
      assert.equal(calls, 1);
      assert.equal(result.disposition, 'apply');
      assert.equal(result.diagnostic.quality.status, 'complete');
      assert.equal(codec.applyTranslatedTemplate(serialized.snapshot, result.template).ok, true);
      assert.equal(button.textContent, 'Review every animation frame in slow motion');
      let repairCalls = 0;
      const [repaired] = await execute([record], SETTINGS, async () => {
        repairCalls += 1;
        return response([{ id: record.id, template: repairCalls === 1 ? record.template : result.template }]);
      });
      assert.equal(repairCalls, 2);
      assert.equal(repaired.disposition, 'apply');
      assert.equal(repaired.template, result.template);
    },
  },
  {
    name: 'reserves bounded prior-template context using its escaped JSON size',
    fn() {
      const record = { id: 'escape-check', template: 'q"\\\n\t\u0001', atoms: [], repair: null };
      const baseCost = JSON.stringify({ records: [{ ...record }] }).length +
        JSON.stringify({ records: [{ ...record, repair: { attempt: 1, previousErrorCode: 'x'.repeat(80) } }] }).length;
      const escapedContextCost = 38;
      assert.equal(JSON.stringify({ previousTemplate: record.template }).length, escapedContextCost);
      assert.equal(requestPreparation.measureRecord(record).reservedCost, baseCost + escapedContextCost);

      const longRecord = { ...record, template: 'x'.repeat(3000) };
      const longBaseCost = JSON.stringify({ records: [{ ...longRecord }] }).length +
        JSON.stringify({ records: [{ ...longRecord, repair: { attempt: 1, previousErrorCode: 'x'.repeat(80) } }] }).length;
      assert.equal(JSON.stringify({ previousTemplate: longRecord.template }).length > 2048, true);
      assert.equal(requestPreparation.measureRecord(longRecord).reservedCost, longBaseCost + 2048);
    },
  },

  {
    name: 'guides Korean phase headings and references on initial and repair requests',
    async fn() {
      const record = plainRecord('phase', 'After Phase A, review Phase E.');
      const requests = [];
      const corrected = 'A 단계 후 E 단계를 검토하세요.';
      const [result] = await execute([record], SETTINGS, async request => {
        requests.push(request);
        return response([{ id: record.id, template: requests.length === 1 ? 'A 단계 후 Phase E를 검토하세요.' : corrected }]);
      });
      assert.equal(requests.length, 2);
      for (const { instructions } of requests) {
        assert.match(instructions, /Phase E[^\n]*E 단계/);
      }
      assert.equal(result.disposition, 'apply');
      assert.equal(result.template, corrected);
    },
  },
  {
    name: 'checks unmasked Korean phase references with existing longest-match priority',
    fn() {
      const source = 'After Phase A, review Phase E.';
      for (const phrase of ['Phase A', 'Phase E']) {
        const output = `${phrase}(해당 단계)를 검토하세요.`;
        assert.deepEqual(assessTranslationQuality(source, output, 'ko').codes, ['quality.english_residue']);
        assert.equal(assessTranslationQuality(source, output, 'ko', null,
          [{ source: phrase, meaning: '해당 단계' }]).status, 'complete');
      }
      assert.equal(assessTranslationQuality('Review Phase EU.', 'Phase EU 확인.', 'ko').status, 'complete');
      assert.equal(assessTranslationQuality(source, 'Phase E を確認。', 'ja').status, 'complete');
      const { evidence } = assessTranslationQuality(source, 'After Phase A 확인, Phase E 확인.', 'ko');
      assert.equal(evidence.sharedEnglishSequenceLength, 3);
      assert.equal(evidence.sharedEnglishSequenceCount, 1);
    },
  },
  {
    name: 'treats identifier prefixes as distinct from standalone Korean phase letters',
    fn() {
      for (const identifier of ['Phase E_MAX', 'Phase A_MAX', 'Phase E$MAX']) {
        assert.equal(assessTranslationQuality(identifier, `식별자는 ${identifier}입니다.`, 'ko').status,
          'complete', identifier);
      }
      assert.equal(assessTranslationQuality('Phase E', '식별자는 Phase E_MAX입니다.', 'ko').status,
        'complete');
    },
  },
  {
    name: 'gives English-residue repairs explicit guidance for quoted references and prose beside atoms',
    async fn() {
      for (const [source, initial, corrected, phrases] of [
        ['Read the "Setup guide" section.', '"Setup guide" 절을 읽으세요.', '설정 안내 절을 읽으세요.', ['Setup guide']],
        ['Use the Spawned session block.', 'Spawned session 블록을 사용하세요.', '생성된 세션 블록을 사용하세요.', ['Spawned session']],
      ]) {
        const record = plainRecord('reference', source);
        const requests = [];
        const [result] = await execute([record], SETTINGS, async (request) => {
          requests.push(request);
          const input = JSON.parse(request.input).records[0];
          if (requests.length === 2) {
            assert.match(request.instructions, /quality\.english_residue/);
            assert.notEqual(request.instructions, requests[0].instructions);
            assert.deepEqual(input, { id: record.id, template: source, atoms: [],
              repair: { attempt: 1, previousErrorCode: 'quality.english_residue', previousTemplate: initial, untranslatedPhrases: phrases } });
          }
          return response([{ id: record.id, template: requests.length === 1 ? initial : corrected }]);
        });
        assert.equal(requests.length, 2);
        assert.equal(result.disposition, 'apply');
        assert.equal(result.template, corrected);
        assert.equal(result.diagnostic.quality.status, 'complete');
        assert.equal(Number.isSafeInteger(result.repairRecordCost), true);
        assert.ok(result.repairRecordCost > requestPreparation.measureRecord(record).actualCost);
        assert.equal(JSON.stringify(result.diagnostic).includes(source), false);
        assert.equal(JSON.stringify(result.diagnostic).includes(initial), false);
      }
    },
  },
  {
    name: 'keeps a worker-admitted multi-record repair within the serialized request cap',
    async fn() {
      const { document, element, text } = createTestDocument();
      const records = [];
      for (let index = 0; index < 3; index += 1) {
        const block = element('p', text('Read this guide carefully. '.repeat(140)));
        document.body.appendChild(block);
        const serialized = codec.serializeBlock(block);
        assert.equal(serialized.ok, true);
        records.push({ id: `large-${index}`, template: serialized.template, atoms: serialized.atoms,
          contract: serialized.contract, repair: null });
      }
      const admitted = requestPreparation.normalizeSourceBatch(records);
      const requests = [];
      const results = await execute(admitted, SETTINGS, async (request) => {
        requests.push(request);
        return response(admitted.map(({ id }) => ({ id, template: requests.length === 1
          ? 'Read this guide carefully. ' + '번역 '.repeat(350)
          : '안내서를 주의 깊게 읽으세요.' })));
      });
      assert.equal(requests.length, 2);
      assert.ok(requests[0].input.length <= 12000);
      assert.ok(requests[1].input.length <= 12000);
      assert.equal(JSON.parse(requests[1].input).records.length, 3);
      assert.equal(results.every((result) => result.disposition === 'apply' && result.attemptCount === 2), true);
    },
  },
  {
    name: 'omits an oversized previous translation rather than truncating repair context',
    async fn() {
      for (const [source, initial] of [
        ['Use a short guide.', 'short guide ' + '\\'.repeat(4000) + ' 안내서를 읽으세요.'],
        ['Read the short guide. ' + '\\'.repeat(800), 'short guide ' + '\\'.repeat(1000) + ' 안내서를 읽으세요.'],
      ]) {
        const record = plainRecord('bounded', source);
        let calls = 0;
        const [result] = await execute([record], SETTINGS, async (request) => {
          calls += 1;
          if (calls === 2) {
            const input = JSON.parse(request.input).records[0];
            assert.equal(input.template, record.template);
            assert.deepEqual(input.repair, { attempt: 1, previousErrorCode: 'quality.english_residue' });
            assert.ok(requestPreparation.prepareInitialBatch([record]).input.length + request.input.length <= requestPreparation.measureRecord(record).reservedCost);
          }
          return response([{ id: record.id, template: calls === 1 ? initial : '짧은 안내서를 사용하세요.' }]);
        });
        assert.equal(calls, 2);
        assert.equal(result.disposition, 'apply');
        assert.equal('repairRecordCost' in result, false);
      }
    },
  },
  {
    name: 'still warns about untranslated quoted headings after a contextual repair',
    async fn() {
      const record = plainRecord('strict', 'Read the "QUICK START GUIDE" section.');
      const draft = '"QUICK START GUIDE" 절을 읽으세요.';
      let calls = 0;
      const [result] = await execute([record], SETTINGS, async () => {
        calls += 1;
        return response([{ id: record.id, template: draft }]);
      });
      assert.equal(calls, 2);
      assert.equal(result.disposition, 'apply_with_warning');
      assert.equal(result.terminalCode, 'quality.english_residue');
    },
  },
  {
    name: 'preserves Korean text, JSON escaping and record field order in the actual request',
    async fn() {
      const records = [plainRecord('한글', '한국어 "인용" \\ 경로\n다음\t줄'), plainRecord('second')];
      let calls = 0;
      const results = await execute(records, { ...SETTINGS, targetLanguage: 'English' }, async ({ input }) => {
        calls += 1;
        const expected = String.raw`{"records":[{"id":"한글","template":"한국어 \"인용\" \\ 경로\n다음\t줄","atoms":[],"repair":null},{"id":"second","template":"This is source prose.","atoms":[],"repair":null}]}`;
        assert.equal(input, expected);
        assert.equal(input.length, expected.length);
        return response(records.map(({ id }) => ({ id, template: 'Translated prose.' })));
      });
      assert.equal(calls, 1);
      assert.deepEqual(results.map(({ id, disposition }) => ({ id, disposition })), [
        { id: '한글', disposition: 'apply' }, { id: 'second', disposition: 'apply' },
      ]);
    },
  },
  {
    name: 'repairs only failed Semantic Blocks and preserves input order and first successes',
    async fn() {
      const records = [plainRecord('first', 'The first source sentence.'),
        plainRecord('second', 'The second source sentence.'), plainRecord('third', 'The third source sentence.')];
      const requests = [];
      const results = await execute(records, SETTINGS, async (request) => {
        requests.push(request);
        if (requests.length === 1) return response([
          { id: 'third', template: '세 번째 번역입니다.' },
          { id: 'second', template: 'The second source sentence.' },
          { id: 'first', template: '첫 번째 번역입니다.' },
        ]);
        assert.deepEqual(JSON.parse(request.input).records.map((record) => record.id), ['second']);
        return response([{ id: 'second', template: '두 번째 번역입니다.' }]);
      });
      assert.equal(requests.length, 2);
      assert.deepEqual(JSON.parse(requests[1].input).records.map(({ id, template }) => ({ id, template })), [
        { id: 'second', template: 'The second source sentence.' },
      ]);
      assert.deepEqual(results.map(({ id, template, disposition, attemptCount }) => ({ id, template, disposition, attemptCount })), [
        { id: 'first', template: '첫 번째 번역입니다.', disposition: 'apply', attemptCount: 1 },
        { id: 'second', template: '두 번째 번역입니다.', disposition: 'apply', attemptCount: 2 },
        { id: 'third', template: '세 번째 번역입니다.', disposition: 'apply', attemptCount: 1 },
      ]);
      assert.deepEqual(results[1].diagnostic.timeline, [
        { stage: 'initial_validation', disposition: 'retry', codes: ['quality.target_language_missing'] },
        { stage: 'repair_validation', disposition: 'apply', codes: [] },
      ]);
    },
  },
  {
    name: 'sends only model fields and preserves instructions, format, limits and settings for both attempts',
    async fn() {
      const record = reasoningRecord();
      const requests = [];
      const settings = { ...SETTINGS, model: 'configured-model', reasoningEffort: 'low', tone: 'formal', apiKey: 'must-not-leave-adapter' };
      const [result] = await execute([record], settings, async (request) => {
        requests.push(request);
        return response([{ id: record.id, template: requests.length === 1 ? record.template : translatedReasoning(record) }]);
      });
      assert.equal(result.disposition, 'apply');
      assert.equal(result.attemptCount, 2);
      assert.equal(requests.length, 2);
      for (const request of requests) {
        assert.deepEqual(Object.keys(request).sort(), ['input', 'instructions', 'maxOutputTokens', 'model', 'reasoningEffort', 'textFormat']);
        assert.equal(request.model, 'configured-model');
        assert.equal(request.reasoningEffort, 'low');
        assert.match(request.instructions, /complete semantic block/i);
        assert.match(request.instructions, /token.*byte-for-byte/i);
        assert.match(request.instructions, /formal and polite/);
        assert.match(request.instructions, /For Korean/);
        assert.match(request.instructions, /Do not add HTML/i);
        assert.match(request.instructions, /repair.*previousErrorCode/i);
        assert.equal(request.maxOutputTokens, 4096);
        const format = request.textFormat;
        assert.equal(format.type, 'json_schema');
        assert.equal(format.name, 'inline_block_translations');
        assert.equal(format.strict, true);
        assert.equal(format.schema.additionalProperties, false);
        assert.equal(format.schema.properties.translations.minItems, 1);
        assert.equal(format.schema.properties.translations.maxItems, 1);
        assert.equal(format.schema.properties.translations.items.additionalProperties, false);
        assert.deepEqual(format.schema.properties.translations.items.required, ['id', 'template', 'preservedExpressions', 'namesOnly']);
        assert.deepEqual(Object.keys(JSON.parse(request.input).records[0]).sort(), ['atoms', 'id', 'repair', 'template']);
        assert.deepEqual(JSON.parse(request.input).records[0].atoms, record.atoms);
        assert.equal(JSON.stringify(request).includes('must-not-leave-adapter'), false);
      }
      assert.equal(JSON.parse(requests[0].input).records[0].repair, null);
      assert.deepEqual(JSON.parse(requests[1].input).records[0].repair, { attempt: 1, previousErrorCode: 'quality.target_language_missing' });
      assert.equal(requests[0].instructions, requests[1].instructions);
      assert.equal(JSON.stringify(result).includes('must-not-leave-adapter'), false);

      for (const [length, expected] of [[11994, 15000]]) {
        const source = plainRecord('large', 'x'.repeat(length));
        await execute([source], { ...SETTINGS, targetLanguage: 'English', tone: 'unknown' }, async (request) => {
          assert.equal(request.maxOutputTokens, expected);
          assert.match(request.instructions, /clear, technical tone/);
          assert.doesNotMatch(request.instructions, /For Korean/);
          return response([{ id: 'large', template: 'Translated.' }]);
        });
      }
      const many = Array.from({ length: 500 }, (_, index) => plainRecord(`b${index}`, 'This is the input.'));
      let calls = 0;
      const results = await execute(many, SETTINGS, async (request) => {
        calls += 1;
        assert.equal(request.maxOutputTokens, calls === 1 ? 15000 : 16000);
        assert.equal(request.textFormat.schema.properties.translations.minItems, 500);
        assert.equal(request.textFormat.schema.properties.translations.maxItems, 500);
        return response(many.map((record) => ({ id: record.id, template: calls === 1 ? record.template : '한국어 번역입니다.' })));
      });
      assert.equal(calls, 2);
      assert.ok(results.every((result) => result.attemptCount === 2));
    },
  },
  {
    name: 'distinguishes initial protocol failures and sends no retry',
    async fn() {
      const cases = [
        ['{', 'protocol.invalid_json'],
        [JSON.stringify({ records: [] }), 'protocol.missing_translations'],
        [response([]), 'protocol.missing_id'],
        [response([{ id: 'b1', template: '번역문.' }]), 'protocol.missing_id'],
        [response([{ id: 'unexpected', template: '번역문.' }]), 'protocol.unexpected_id'],
        [response([{ id: 'b1', template: '하나.' }, { id: 'b1', template: '둘.' }]), 'protocol.duplicate_id'],
        [response([{ id: 'b1' }]), 'protocol.missing_template'],
      ];
      for (const [output, code] of cases) {
        let calls = 0;
        await assert.rejects(execute([plainRecord('b1'), plainRecord('b2')], SETTINGS, async () => { calls += 1; return output; }), (error) => error.code === code);
        assert.equal(calls, 1, code);
      }
      const failure = Object.assign(new Error('Model request did not complete'), { code: 'openai.incomplete' });
      let calls = 0;
      await assert.rejects(execute([plainRecord()], SETTINGS, async () => { calls += 1; throw failure; }), (error) => error === failure);
      assert.equal(calls, 1);
    },
  },
  {
    name: 'preserves first successes and initial evidence when a batched repair fails or has invalid protocol',
    async fn() {
      for (const failure of [new Error('transport failed'), '{', response([])]) {
        const records = [plainRecord('success'), plainRecord('repair-a'), plainRecord('repair-b')];
        const requests = [];
        const results = await execute(records, SETTINGS, async (request) => {
          requests.push(request);
          if (requests.length === 1) return response([
            { id: 'success', template: '성공한 번역입니다.' },
            { id: 'repair-a', template: records[1].template },
            { id: 'repair-b', template: records[2].template },
          ]);
          assert.deepEqual(JSON.parse(request.input).records.map(({ id }) => id), ['repair-a', 'repair-b']);
          if (failure instanceof Error) throw failure;
          return failure;
        });
        assert.equal(requests.length, 2);
        assert.equal(results[0].template, '성공한 번역입니다.');
        assert.equal(results[0].disposition, 'apply');
        assert.equal(results[0].attemptCount, 1);
        const code = failure instanceof Error ? 'runtime.repair_request_failed' : failure === '{' ? 'protocol.invalid_json' : 'protocol.missing_id';
        for (const result of results.slice(1)) {
          assert.equal(result.disposition, 'reject');
          assert.equal(result.terminalCode, code);
          assert.equal(result.messageKey, 'repair_request_failed');
          assert.equal('template' in result, false);
          assert.equal(result.attemptCount, 2);
          assert.deepEqual(result.diagnostic.quality.codes, ['quality.target_language_missing']);
          assert.deepEqual(result.diagnostic.timeline, [
            { stage: 'initial_validation', disposition: 'retry', codes: ['quality.target_language_missing'] },
            { stage: 'repair_validation', disposition: 'reject', codes: [code] },
          ]);
        }
      }
    },
  },
  {
    name: 'retains classified provider failures from a failed repair',
    async fn() {
      for (const [service, code] of [['openai', 'openai.rate_limit'], ['openrouter', 'openrouter.credits']]) {
        const records = [plainRecord('sibling'), plainRecord('repair')];
        const requests = [];
        const [sibling, repaired] = await execute(records, { ...SETTINGS, service }, async request => {
          requests.push(JSON.parse(request.input).records);
          if (requests.length === 2) throw Object.assign(new Error('Synthetic provider failure'), { code });
          return response([{ id: 'sibling', template: '완료된 번역입니다.' },
            { id: 'repair', template: records[1].template }]);
        });
        assert.deepEqual(requests.map(batch => batch.map(record => record.id)), [['sibling', 'repair'], ['repair']]);
        assert.equal(sibling.disposition, 'apply');
        assert.equal(sibling.template, '완료된 번역입니다.');
        assert.equal(repaired.disposition, 'reject');
        assert.equal(repaired.terminalCode, code);
        assert.equal(repaired.attemptCount, 2);
        assert.equal(Object.hasOwn(repaired, 'repairRecordCost'), false, 'a basic repair uses the existing source-cost estimate');
      }
    },
  },
  {
    name: 'repairs structure once, then rejects unsafe output without a template or third request',
    async fn() {
      const record = reasoningRecord();
      const token = record.contract.entries.find((entry) => entry.kind === 'atom').token;
      const broken = translatedReasoning(record).split(token).join('');
      let calls = 0;
      const [result] = await execute([record], SETTINGS, async (request) => {
        calls += 1;
        if (calls === 2) assert.deepEqual(JSON.parse(request.input).records[0].repair, { attempt: 1, previousErrorCode: 'structure.token_missing' });
        return response([{ id: record.id, template: broken }]);
      });
      assert.equal(calls, 2);
      assert.equal(result.attemptCount, 2);
      assert.equal(result.disposition, 'reject');
      assert.equal(result.messageKey, 'unsafe_translation_rejected');
      assert.equal(result.terminalCode, 'structure.token_missing');
      assert.equal('template' in result, false);
      assert.equal(result.diagnostic.structure.status, 'unsafe');
      assert.equal(result.diagnostic.quality.status, 'uncertain');
      assert.deepEqual(result.diagnostic.timeline, [
        { stage: 'initial_validation', disposition: 'retry', codes: ['structure.token_missing'] },
        { stage: 'repair_validation', disposition: 'reject', codes: ['structure.token_missing'] },
      ]);
    },
  },
  {
    name: 'applies a safe structural repair and retains an allowed emphasis drop',
    async fn() {
      const record = reasoningRecord();
      const strong = record.contract.entries.find((entry) => entry.tagName === 'STRONG');
      const dropped = translatedReasoning(record).split(strong.openToken).join('').split(strong.closeToken).join('');
      let calls = 0;
      const [repaired] = await execute([record], SETTINGS, async () => {
        calls += 1;
        return response([{ id: record.id, template: calls === 1 ? dropped.split(strong.closeToken).join('') + strong.closeToken : dropped }]);
      });
      assert.equal(calls, 2);
      assert.equal(repaired.disposition, 'apply');
      assert.equal(repaired.attemptCount, 2);
      assert.deepEqual(repaired.diagnostic.structure, { status: 'safe', codes: ['structure.emphasis_dropped'] });
      calls = 0;
      const [first] = await execute([record], SETTINGS, async () => { calls += 1; return response([{ id: record.id, template: dropped }]); });
      assert.equal(calls, 1);
      assert.equal(first.disposition, 'apply');
      assert.equal(first.attemptCount, 1);
      assert.equal(first.terminalCode, null);
      assert.equal(first.messageKey, 'translation_complete');
      assert.deepEqual(first.diagnostic.structure, { status: 'safe', codes: ['structure.emphasis_dropped'] });
    },
  },
  {
    name: 'rejects wrong target language after one repair and preserves numeric evidence',
    async fn() {
      for (const output of ['Ceci est une phrase traduite.', 'Completely different English prose.']) {
        let calls = 0;
        const [result] = await execute([plainRecord()], SETTINGS, async () => { calls += 1; return response([{ id: 'b1', template: output }]); });
        assert.equal(calls, 2);
        assert.equal(result.disposition, 'reject');
        assert.equal(result.attemptCount, 2);
        assert.equal(result.terminalCode, 'quality.target_language_missing');
        assert.equal(result.messageKey, 'wrong_target_language_rejected');
        assert.equal('template' in result, false);
        assert.equal(result.diagnostic.quality.evidence.outputHangulCount, 0);
        assert.ok(Object.values(result.diagnostic.quality.evidence).every((value) => typeof value === 'number'));
      }
    },
  },
  {
    name: 'applies Partial Translation after the single quality repair for prose residue and empty prose',
    async fn() {
      for (const [source, output, targetLanguage, code] of [
        ['This is source prose.', 'This is source prose. 번역.', 'Korean', 'quality.english_residue'],
        ['⟦Read the safety instructions carefully⟧', '⟦Read the safety instructions carefully⟧', 'Japanese', 'quality.english_residue'],
        ['This is source prose.', '   ', 'Japanese', 'quality.empty_prose'],
      ]) {
        const record = plainRecord('b1', source);
        if (code === 'quality.empty_prose') record.contract.requiresText = false;
        let calls = 0;
        const [result] = await execute([record], { ...SETTINGS, targetLanguage }, async () => { calls += 1; return response([{ id: 'b1', template: output }]); });
        assert.equal(calls, 2);
        assert.equal(result.disposition, 'apply_with_warning');
        assert.equal(result.attemptCount, 2);
        assert.equal(result.template, output);
        assert.equal(result.terminalCode, code);
        assert.equal(result.messageKey, 'partial_translation_applied');
        assert.equal(result.diagnostic.structure.status, 'safe');
        assert.equal(result.diagnostic.quality.status, 'partial');
        assert.equal(JSON.stringify(result.diagnostic.quality).includes(source), false);
      }
    },
  },
  {
    name: 'accepts protected technical names, tokens and Source Syntax without repair',
    async fn() {
      const { document, element, text } = createTestDocument();
      const link = element('a', text('mattpocock/skills'));
      link.setAttribute('href', 'https://github.com/mattpocock/skills');
      const block = element('dd', link);
      document.body.appendChild(block);
      const serialized = codec.serializeBlock(block);
      assert.equal(serialized.ok, true);
      const repository = { id: 'repository', template: serialized.template, atoms: serialized.atoms, contract: serialized.contract, repair: null };
      const example = element('p', text('Read the guide, e.g. README.md, i.e. the introduction.'));
      document.body.appendChild(example);
      const exampleRecord = codec.serializeBlock(example);
      assert.equal(exampleRecord.ok, true);
      const abbreviation = { id: 'abbreviation', template: exampleRecord.template, atoms: exampleRecord.atoms, contract: exampleRecord.contract, repair: null };
      const tokenized = reasoningRecord('tokenized');
      const cases = [
        [plainRecord('technical', 'GPT API'), 'GPT API'],
        [plainRecord('docs', 'Claude Code reads CLAUDE.md, not AGENTS.md.'), 'Claude Code는 CLAUDE.md를 읽으며 AGENTS.md는 읽지 않습니다.'],
        [repository, repository.template],
        [abbreviation, '안내서를 읽으세요. 예를 들면 README.md이며, 즉 소개 문서입니다.'],
        [tokenized, translatedReasoning(tokenized)],
      ];
      for (const [record, template] of cases) {
        let calls = 0;
        const [result] = await execute([record], SETTINGS, async () => { calls += 1; return response([{ id: record.id, template }]); });
        assert.equal(calls, 1, record.id);
        assert.equal(result.disposition, 'apply', record.id);
        assert.equal(result.diagnostic.quality.status, 'complete');
      }
      const changed = repository.template.replace('mattpocock/skills', 'other/project');
      let calls = 0;
      const [result] = await execute([repository], SETTINGS, async () => { calls += 1; return response([{ id: repository.id, template: changed }]); });
      assert.equal(calls, 2);
      assert.equal(result.disposition, 'reject');
      assert.equal(result.terminalCode, 'structure.source_syntax_changed');
      assert.equal('template' in result, false);
    },
  },
  {
    name: 'repairs unchanged ordinary Korean-target labels without retrying valid siblings',
    async fn() {
      const originals = [
        ['label', 'recommended'],
        ['repaired', 'Optional'],
        ['read', 'Read'],
        ['translated', 'Required'],
        ['korean', '이미 한국어'],
        ['syntax', 'owner/repository'],
        ['name', 'Visual Studio Code'],
      ];
      const { document, element, text } = createTestDocument();
      const link = element('a', text('owner/repository'));
      link.setAttribute('href', 'https://github.com/owner/repository');
      const block = element('dd', link);
      document.body.appendChild(block);
      const syntax = codec.serializeBlock(block);
      assert.equal(syntax.ok, true);
      const initial = ['recommended', 'Optional', 'READ', '필수', '이미 한국어', syntax.template, 'Visual Studio Code'];
      const calls = [];
      const records = originals.map(([id, source]) => id === 'syntax'
        ? { id, template: syntax.template, atoms: syntax.atoms, contract: syntax.contract, repair: null }
        : plainRecord(id, source));
      const results = await execute(records, SETTINGS, async request => {
        calls.push(JSON.parse(request.input).records.map(({ id }) => id));
        return response(calls.length === 1
          ? originals.map(([id], index) => ({ id, template: initial[index], namesOnly: id === 'name' }))
          : [{ id: 'label', template: 'recommended', namesOnly: false },
            { id: 'repaired', template: '선택 사항', namesOnly: false },
            { id: 'read', template: '읽기', namesOnly: false }]);
      });
      assert.deepEqual(calls, [originals.map(([id]) => id), ['label', 'repaired', 'read']]);
      assert.equal(results[0].disposition, 'reject');
      assert.equal(results[0].terminalCode, 'quality.target_language_missing');
      assert.equal('template' in results[0], false);
      assert.deepEqual(results.slice(1).map(({ disposition, template }) => [disposition, template]),
        ['선택 사항', '읽기', ...initial.slice(3)].map(template => ['apply', template]));
    },
  },
  {
    name: 'applies declared names returned unchanged and keeps refusing undeclared or prose-shaped ones',
    async fn() {
      async function run(source, namesOnlyByAttempt, template = source) {
        let calls = 0;
        const [result] = await execute([plainRecord('b1', source)], SETTINGS, async () => {
          const namesOnly = namesOnlyByAttempt[calls];
          calls += 1;
          return response([{ id: 'b1', template, namesOnly }]);
        });
        return { result, calls };
      }
      for (const source of ['Claude Code', 'Codex CLI, Replit Agent', 'Google Antigravity', 'Visual Studio Code']) {
        const { result, calls } = await run(source, [true]);
        assert.equal(calls, 1, source);
        assert.equal(result.disposition, 'apply', source);
        assert.equal(result.terminalCode, null, source);
      }
      for (const [source, namesOnlyByAttempt, template] of [
        ['Claude Code', [false, false]],
        ['Claude Code', [undefined, undefined]],
        ['AI Model Performance', [false, true]],
        ['Good to know', [true, true]],
        ['Back To Top', [true, true]],
        ['Claude Code', [true, true], 'Claude Codes'],
      ]) {
        const { result, calls } = await run(source, namesOnlyByAttempt, template);
        assert.equal(calls, 2, source);
        assert.equal(result.disposition, 'reject', source);
        assert.equal(result.terminalCode, 'quality.target_language_missing', source);
      }
      let calls = 0;
      const [japanese] = await execute([plainRecord('b1', 'Visual Studio Code')], { ...SETTINGS, targetLanguage: 'Japanese' }, async () => {
        calls += 1;
        return response([{ id: 'b1', template: 'Visual Studio Code', namesOnly: true }]);
      });
      assert.equal(calls, 2);
      assert.equal(japanese.disposition, 'apply_with_warning');
      assert.equal(japanese.terminalCode, 'quality.english_residue');
    },
  },
  {
    name: 'treats linguistic slash compounds as prose requiring a target-language repair',
    async fn() {
      for (const source of LINGUISTIC_SLASH_PROSE) {
        let calls = 0;
        const [result] = await execute([plainRecord('b1', source)], SETTINGS, async () => { calls += 1; return response([{ id: 'b1', template: source }]); });
        assert.equal(calls, 2, source);
        assert.equal(result.disposition, 'reject', source);
        assert.equal(result.terminalCode, 'quality.target_language_missing', source);
      }
    },
  },
];
