const requestPreparation = require('../extension/inline-request.js');
const assert = require('node:assert/strict');
const session = require('../extension/inline-translation-session.js');
const codec = require('../extension/inline-block.js');
const { execute } = require('../extension/inline-model-execution.js');
const { createPrydwenSkillFixture, createReasoningFixture, createTestDocument } = require('./inline-block.test');
const { DEFAULT_MODEL } = require('../extension/default-model.js');

const KOREAN = {
  targetLanguage: 'Korean',
  tone: 'technical',
  model: 'gpt-5.4-mini',
  reasoningEffort: 'none',
};
const JAPANESE = { ...KOREAN, targetLanguage: 'Japanese' };
const ORIGINAL_TEXT = 'Reasoning models like GPT-5.5 use internal reasoning tokens.';
const TRANSLATED_TEXT = 'GPT-5.5와 같은 추론 모델은 내부 추론 토큰을 사용합니다.';
const NOTHING = { translated: 0, partial: 0, pending: 0, changed: 0, unsupported: 0, failed: 0 };

function translate(record) {
  const wrapper = record.contract.entries.find((entry) => entry.kind === 'wrapper');
  const atom = record.contract.entries.find((entry) => entry.kind === 'atom');
  return `${atom.token}와 같은 ${wrapper.openToken}추론 모델${wrapper.closeToken}은 내부 추론 토큰을 사용합니다.`;
}

function answer(batch, result = {}) {
  return {
    ok: true,
    results: batch.map((record) => ({
      id: record.id,
      disposition: 'apply',
      template: translate(record),
      attemptCount: 1,
      ...result,
    })),
  };
}

function otherReasoningFixture(label) {
  const fixture = createReasoningFixture();
  fixture.strong.childNodes[0].nodeValue = label;
  return { ...fixture, originalText: fixture.block.textContent };
}

function sendBlock(visit, fixture = createReasoningFixture()) {
  visit.admit(fixture.block);
  const batch = visit.takeBatch();
  assert.equal(batch.length, 1);
  return { ...fixture, batch };
}

function translateBlock(visit, fixture = createReasoningFixture(), result = {}) {
  const { batch } = sendBlock(visit, fixture);
  visit.settle(batch, answer(batch, result));
  assert.notEqual(fixture.block.textContent, fixture.originalText || ORIGINAL_TEXT);
  return fixture;
}

const SESSION_BUDGET = 150000;

function paragraph(length) {
  const { document, element, text } = createTestDocument();
  const block = element('p', text('word '.repeat(Math.ceil(length / 5)).slice(0, length - 1) + '.'));
  document.body.appendChild(block);
  return block;
}

function spend(visit, cost) {
  while (cost > 0) {
    const next = Math.min(4000, cost);
    visit.admit(paragraph(next - 6));
    const batch = visit.takeBatch();
    assert.equal(batch.length, 1, 'a paragraph within the remaining budget is admitted');
    visit.settle(batch, null);
    cost -= next;
  }
}

function assertRemainingBudget(visit, cost) {
  visit.stop();
  visit.begin(JAPANESE);
  if (cost > 0) spend(visit, cost);
  visit.admit(paragraph(20));
  assert.deepEqual(visit.takeBatch(), [], 'no budget is refunded or silently reset');
  const refusal = visit.outbox.at(-1);
  assert.equal(refusal.code, 'runtime.session_too_large');
  assert.equal(refusal.evidence.sessionCost, SESSION_BUDGET);
}

function drain(visit, attemptCount = 1) {
  const taken = [];
  for (let batch; (batch = visit.takeBatch()).length;) {
    taken.push(...batch);
    visit.settle(batch, { ok: true, results: batch.map(({ id }) => ({
      id, disposition: 'apply', template: '번역한 문장입니다.', attemptCount,
    })) });
  }
  return taken;
}

exports.name = 'inline translation session';
exports.tests = [
  {
    name: 'skips Prydwen skill lists without reporting failure or sending a request',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, first, second, text } = createPrydwenSkillFixture();
      block.replaceChildren(first.node, text(' | '), second.node);
      visit.admit(block);
      assert.equal(visit.takeBatch().length, 0);
      assert.deepEqual(visit.progress().counts, NOTHING);
      assert.equal(visit.outbox.length, 0);
      block.appendChild(text(' work together.'));
      visit.admit(block);
      assert.match(visit.takeBatch()[0].template, / work together\.$/);
    },
  },
  {
    name: 'skips Prydwen paragraphs that become skill lists while queued or awaiting a response',
    fn() {
      for (const stage of ['queued', 'in flight', 'failed response']) {
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const { block, first, second, text } = createPrydwenSkillFixture();
        visit.admit(block);
        const batch = stage === 'queued' ? [] : visit.takeBatch();
        block.replaceChildren(first.node, text(' | '), second.node);
        if (stage === 'in flight') {
          const [record] = batch;
          const [firstToken, secondToken] = record.atoms.map((atom) => atom.token);
          const settlement = visit.settle(batch, { ok: true, results: [{
            id: record.id, correlationToken: 'old-answer', disposition: 'apply',
            template: `${secondToken} 전에 ${firstToken}을 사용합니다.`, attemptCount: 1,
          }] });
          assert.deepEqual(settlement.runtimeOutcomes, []);
          assert.deepEqual(settlement.releaseTokens, ['old-answer']);
        } else if (stage === 'failed response') {
          visit.settle(batch, null);
        }
        assert.equal(visit.takeBatch().length, 0, stage);
        assert.deepEqual(visit.progress().counts, NOTHING, stage);
        assert.equal(block.textContent, 'First Skill | Second Skill', stage);
        block.appendChild(text(' work together.'));
        visit.admit(block);
        assert.match(visit.takeBatch()[0].template, / work together\.$/, stage);
      }
    },
  },
  {
    name: 'reuses Prydwen skill translations with the current image nodes and restores their order',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { batch } = sendBlock(visit, createPrydwenSkillFixture());
      const [record] = batch;
      const [firstToken, secondToken] = record.atoms.map((atom) => atom.token);
      visit.settle(batch, { ok: true, results: [{
        id: record.id, disposition: 'apply', template: `${secondToken} 전에 ${firstToken}을 사용합니다.`, attemptCount: 1,
      }] });
      const current = createPrydwenSkillFixture();
      const children = [...current.block.childNodes];
      current.second.image.setAttribute('src', '/current-icon.png');
      visit.admit(current.block);
      assert.equal(visit.takeBatch().length, 0);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 2 });
      assert.equal(current.block.childNodes[0], current.second.node);
      assert.equal(current.second.image.isConnected, true);
      visit.restore();
      assert.deepEqual(current.block.childNodes, children);
      assert.equal(current.second.image.getAttribute('src'), '/current-icon.png');
    },
  },
  {
    name: 'translates fresh Prydwen prose after a carried translation became a skill list',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, first, second, text } = createPrydwenSkillFixture();
      function settle() {
        const batch = visit.takeBatch();
        assert.equal(batch.length, 1);
        const [record] = batch;
        const [firstToken, secondToken] = record.atoms.map((atom) => atom.token);
        visit.settle(batch, { ok: true, results: [{
          id: record.id, disposition: 'apply', template: `${firstToken}와 ${secondToken}을 사용합니다.`, attemptCount: 1,
        }] });
        assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 1 });
      }
      visit.admit(block);
      settle();
      visit.stop();
      visit.begin(KOREAN);
      block.replaceChildren(first.node, text(' | '), second.node);
      visit.admit(block);
      assert.deepEqual(visit.progress().counts, NOTHING);
      block.appendChild(text(' work together.'));
      visit.admit(block);
      settle();
      assert.equal(block.textContent, 'First Skill와 Second Skill을 사용합니다.');
    },
  },
  {
    name: 'restores an owned Prydwen translation that changed its separators',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, first, second, text } = createPrydwenSkillFixture();
      block.replaceChildren(first.node, text(' + '), second.node);
      const { batch } = sendBlock(visit, { block });
      const [record] = batch;
      const [firstToken, secondToken] = record.atoms.map((atom) => atom.token);
      visit.settle(batch, { ok: true, results: [{
        id: record.id, disposition: 'apply', template: `${secondToken} | ${firstToken}`, attemptCount: 1,
      }] });
      assert.equal(block.textContent, 'Second Skill | First Skill');
      visit.admit(block);
      visit.restore();
      assert.equal(block.textContent, 'First Skill + Second Skill');
    },
  },
  {
    name: 'reuses button translations with current page nodes and separates changed labels',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const make = (label) => {
        const { document, element, text } = createTestDocument();
        const button = element('button', text(label));
        button.setAttribute('type', 'button');
        const block = element('p', text('You also get '), button, text(', an animation tool.'));
        document.body.appendChild(block);
        return { block, button };
      };
      const first = make('Lapse');
      visit.admit(first.block);
      const batch = visit.takeBatch();
      assert.equal(batch.length, 1);
      visit.settle(batch, { ok: true, results: [{ id: batch[0].id, disposition: 'apply',
        template: `${batch[0].atoms[0].token} 애니메이션 도구도 받습니다.`, attemptCount: 1 }] });
      assert.equal(first.block.textContent, 'Lapse 애니메이션 도구도 받습니다.');
      const cached = make('Lapse');
      cached.button.setAttribute('aria-expanded', 'true');
      const cachedNodes = [...cached.block.childNodes];
      visit.admit(cached.block);
      assert.deepEqual(visit.takeBatch(), []);
      assert.equal(cached.block.textContent, 'Lapse 애니메이션 도구도 받습니다.');
      assert.equal(cached.block.childNodes[0], cached.button);
      assert.equal(first.block.childNodes[0], first.button);
      assert.equal(cached.button.getAttribute('aria-expanded'), 'true');
      const changed = make('Other tool');
      visit.admit(changed.block);
      assert.equal(visit.takeBatch().length, 1);
      visit.restore();
      assert.deepEqual(cached.block.childNodes, cachedNodes);
      assert.equal(cached.button.getAttribute('aria-expanded'), 'true');
      assert.equal(first.block.textContent, 'You also get Lapse, an animation tool.');
    },
  },
  {
    name: 'reuses one unsent Semantic Block admission across 100 viewport resets',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const block = paragraph(40);
      const serializeBlock = codec.serializeBlock;
      let serializations = 0;
      const ids = new Set();
      codec.serializeBlock = (...args) => {
        serializations += 1;
        return serializeBlock(...args);
      };
      try {
        ids.add(visit.admit(block).id);
        for (let index = 0; index < 100; index += 1) {
          visit.resetQueue();
          assert.deepEqual(visit.progress().counts, NOTHING);
          ids.add(visit.admit(block).id);
          assert.deepEqual(visit.progress().counts, { ...NOTHING, pending: 1 });
        }
      } finally {
        codec.serializeBlock = serializeBlock;
      }
      assert.equal(serializations, 1, `100 resets: ${serializations} serializations, ${ids.size} record ids`);
      assert.equal(ids.size, 1);
      assert.equal(visit.takeBatch().length, 1);
      assert.deepEqual(visit.takeBatch(), []);
    },
  },
  {
    name: 'refreshes an unsent admission from changed prose and replacement page nodes',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, strong, link } = createReasoningFixture();
      const first = visit.admit(block);
      visit.resetQueue();
      strong.childNodes[0].nodeValue = 'Updated reasoning models';
      assert.equal(visit.admit(block).id, first.id);
      visit.resetQueue();
      const replacement = block.ownerDocument.createElement('a');
      replacement.setAttribute('href', 'https://example.com/new-model');
      replacement.appendChild(block.ownerDocument.createTextNode('GPT-6'));
      block.insertBefore(replacement, link);
      block.removeChild(link);
      const originalNodes = [...block.childNodes];
      const refreshed = visit.admit(block);
      assert.equal(refreshed.id, first.id);
      const batch = visit.takeBatch();
      assert.match(batch[0].template, /Updated reasoning models/);
      assert.equal(batch[0].atoms[0].label, 'GPT-6');
      visit.settle(batch, answer(batch));
      assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 1 });
      visit.restore();
      assert.equal(block.textContent, 'Updated reasoning models like GPT-6 use internal reasoning tokens.');
      assert.deepEqual([...block.childNodes], originalNodes);
      assert.equal(replacement.parentNode, block);
      assert.equal(link.parentNode, null);
    },
  },
  {
    name: 'exposes only allowlisted rejection metadata from unsupported page content',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { document, element, text } = createTestDocument();
      for (const [tag, attributes] of [
        ['private-widget', {}],
        ['button', { 'aria-label': 'private label' }],
        ['span', { hidden: '' }],
        ['span', { contenteditable: 'true' }],
        ['p', {}],
      ]) {
        const child = element(tag, text('private page prose'));
        for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
        if (tag === 'span' && 'hidden' in attributes) child.hidden = true;
        const block = element('p', text('Visible article prose. '), child,
          text(' Article prose continues.'));
        block.setAttribute('id', 'private-selector');
        document.body.appendChild(block);
        visit.admit(block);
      }
      assert.deepEqual(visit.takeBatch(), []);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, unsupported: 5 });
      assert.deepEqual(visit.outbox, [
        { reason: 'custom_element' },
        { reason: 'interactive_content', tag: 'BUTTON' },
        { reason: 'hidden_content', tag: 'SPAN' },
        { reason: 'editable_content', tag: 'SPAN' },
        { reason: 'nested_semantic_block', tag: 'P' },
      ].map(localRejection => ({ code: 'runtime.unsupported_block', evidence: {}, localRejection })));
      assert.equal(JSON.stringify(visit.outbox).includes('private'), false);
    },
  },
  ...[
    ['root role', ({ block }) => block.setAttribute('role', 'button'), 'interactive_content', 'P'],
    ['root visibility', ({ block }) => { block.hidden = true; }, 'hidden_content', 'P'],
    ['descendant visibility', ({ strong }) => { strong.hidden = true; }, 'hidden_content', 'STRONG'],
    ['ancestor editing', ({ document }) => document.body.setAttribute('contenteditable', 'true'), 'editable_content', 'P'],
  ].map(([label, change, reason, tag]) => ({
    name: `refuses a reusable admission after its ${label} classification changes`,
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const fixture = createReasoningFixture();
      const first = visit.admit(fixture.block);
      visit.resetQueue();
      assert.equal(visit.admit(fixture.block).id, first.id);
      visit.resetQueue();
      change(fixture);
      visit.admit(fixture.block);
      assert.deepEqual(visit.takeBatch(), []);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, unsupported: 1 });
      assert.deepEqual(visit.outbox, [{
        code: 'runtime.unsupported_block', evidence: {}, localRejection: { reason, tag },
      }]);
    },
  })),
  {
    name: 'admits a Semantic Block once across repeated scans',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block } = createReasoningFixture();
      visit.admit(block);
      assert.equal(visit.admit(block), null);
      const batch = visit.takeBatch();
      assert.equal(batch.length, 1);
      assert.equal(batch[0].template.includes('GPT-5.5'), false);
      assert.equal(batch[0].atoms[0].label, 'GPT-5.5');
      assert.deepEqual(visit.progress().counts, { ...NOTHING, pending: 1 });
      assert.deepEqual(visit.takeBatch(), []);
    },
  },
  {
    name: 'charges actual record cost while reserving space for each request and repair',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      for (let index = 0; index < 500; index++) visit.admit(paragraph(40));
      const taken = drain(visit);
      assert.equal(taken.length, 500);
      assert.equal(taken.reduce((sum, record) => sum + requestPreparation.measureRecord(record).reservedCost, 0) > SESSION_BUDGET, true);
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, translated: 500 }, reason: '' });
      assertRemainingBudget(visit, SESSION_BUDGET - 23000);
    },
  },
  {
    name: 'translates the ADR-0007 page reconstruction whole even when every block is repaired',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const lengths = [...Array(213).fill(36), ...Array(29).fill(30), ...Array(23).fill(55), ...Array(91).fill(303)];
      const blocks = lengths.map(paragraph);
      for (const block of blocks) visit.admit(block);
      const taken = drain(visit, 2);
      assert.equal(taken.length, 356);
      assert.equal(taken.reduce((sum, record) => sum + record.template.length, 0), 37376);
      assert.equal(taken.reduce((sum, record) => sum + requestPreparation.measureRecord(record).actualCost, 0), 39512);
      assert.equal(taken.reduce((sum, record) => sum + requestPreparation.measureRecord(record).reservedCost, 0), 208388);
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, translated: 356 }, reason: '' });
      assert.equal(blocks.every(block => block.textContent === '번역한 문장입니다.'), true);
      assertRemainingBudget(visit, SESSION_BUDGET - 79024);
    },
  },
  {
    name: 'keeps a previously admissible individual record within the request reservation cap',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      visit.admit(paragraph(5200));
      const batch = visit.takeBatch();
      assert.equal(batch.length, 1);
      assert.equal(requestPreparation.measureRecord(batch[0]).reservedCost, 12000);
      assert.equal(requestPreparation.measureRecord(batch[0]).actualCost < 12000, true);
    },
  },
  {
    name: 'refuses a full Session Budget and tells the reader to reload without naming a figure',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      spend(visit, SESSION_BUDGET);
      visit.restore();
      visit.begin(KOREAN);
      const block = paragraph(20);
      visit.admit(block);
      assert.deepEqual(visit.takeBatch(), []);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, failed: 1 });
      assert.equal(block.textContent, 'word word word word.');
      const reason = visit.progress().reason;
      assert.match(reason, /reached this page visit's limit, so no request was sent. Reload the page to continue/);
      assert.doesNotMatch(reason.split(': ')[1], /\d/);
      assert.deepEqual(visit.outbox.map(({ code, evidence }) => ({ code, limit: evidence.limit })), [
        { code: 'runtime.session_too_large', limit: SESSION_BUDGET },
      ]);
    },
  },
  {
    name: 'splits requests on reserved cost while retaining every admitted paragraph',
    async fn() {
      for (const [length, sizes] of [[4000, [1, 1, 1]], [2500, [1, 1, 1]]]) {
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const admitted = Array.from({ length: 3 }, () => visit.admit(paragraph(length)).id);
        const sent = [];
        for (const size of sizes) {
          const batch = visit.takeBatch();
          assert.equal(batch.length, size);
          const inputs = [];
          const results = await execute(batch, KOREAN, async ({ input }) => {
            inputs.push(input);
            const records = JSON.parse(input).records;
            if (inputs.length === 1) sent.push(...records.map(({ id }) => id));
            return JSON.stringify({ translations: records.map(({ id, template }) => ({
              id, template: inputs.length === 1 ? template : '번역한 문장입니다.',
            })) });
          });
          assert.equal(inputs.length, 2);
          assert.equal(inputs[0].length + inputs[1].length <= 12000, true);
          assert.deepEqual(JSON.parse(inputs[1]).records.map(({ id }) => id), batch.map(({ id }) => id));
          assert.equal(results.every(({ disposition, attemptCount }) => disposition === 'apply' && attemptCount === 2), true);
          visit.settle(batch, { ok: true, results });
        }
        assert.deepEqual(visit.takeBatch(), []);
        assert.deepEqual(sent, admitted);
        assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 3 });
      }
    },
  },
  {
    name: 'retains a queued page-change retry when a viewport rescan resets ordinary queued work',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { strong, batch, block } = sendBlock(visit);
      strong.childNodes[0].nodeValue = 'Updated reasoning models';
      visit.settle(batch, answer(batch));
      const control = paragraph(40);
      visit.admit(control);
      visit.resetQueue();
      assert.equal(visit.admit(block), null);
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, pending: 1 }, reason: '' });
      const retry = visit.takeBatch();
      assert.equal(retry.length, 1);
      assert.match(retry[0].template, /Updated reasoning models/);
      visit.settle(retry, answer(retry));
      assert.equal(block.textContent, TRANSLATED_TEXT);
      assert.deepEqual(visit.takeBatch(), []);
      visit.admit(control);
      assert.equal(visit.takeBatch().length, 1);
    },
  },
  {
    name: 'keeps a restarted operation retry distinct from its carried translation when stopped',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      translateBlock(visit);
      visit.stop();
      visit.begin(KOREAN);
      const { strong, batch } = sendBlock(visit, otherReasoningFixture('New reasoning models'));
      strong.childNodes[0].nodeValue = 'Updated reasoning models';
      visit.settle(batch, answer(batch));
      visit.stop();
      assert.deepEqual(visit.progress(), {
        counts: { ...NOTHING, translated: 1, pending: 1, changed: 1 },
        reason: '',
        details: 'Changed (1 block): Page changed before translation could be applied.',
      });
      assert.deepEqual(visit.takeBatch(), []);
    },
  },
  {
    name: 'restores and replays a cached partial translation as partial without a request',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block } = translateBlock(visit, undefined, {
        disposition: 'apply_with_warning', terminalCode: 'quality.english_residue', attemptCount: 2,
      });
      const progress = visit.progress();
      assert.deepEqual(progress.counts, { ...NOTHING, partial: 1 });
      assert.match(progress.warning, /Partial translation \(1 block\)/);
      visit.restore();
      assert.equal(block.textContent, ORIGINAL_TEXT);
      assert.deepEqual(visit.progress().counts, NOTHING);
      visit.begin(KOREAN);
      assert.equal(visit.admit(block), null);
      assert.deepEqual(visit.takeBatch(), []);
      assert.equal(block.textContent, TRANSLATED_TEXT);
      assert.deepEqual(visit.progress(), progress);
    },
  },
  {
    name: 'isolates an application failure from its valid sibling and files its runtime code',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const failed = createReasoningFixture();
      const sibling = otherReasoningFixture('Other reasoning models');
      visit.admit(failed.block);
      visit.admit(sibling.block);
      const batch = visit.takeBatch();
      failed.block.replaceChildren = () => { throw new Error('page refused update'); };
      const settled = visit.settle(batch, answer(batch, { correlationToken: 'apply-token' }));
      assert.deepEqual(settled.runtimeOutcomes, [{ code: 'runtime.apply_failed', correlationToken: 'apply-token' }]);
      assert.equal(failed.block.textContent, ORIGINAL_TEXT);
      assert.equal(sibling.block.textContent, TRANSLATED_TEXT);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 1, failed: 1 });
      assert.match(visit.progress().reason, /page rejected the translated update/);
    },
  },
  {
    name: 'readmits a translated block whose page-owned nodes were replaced',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, document } = translateBlock(visit);
      const previous = block.childNodes[1];
      const replacement = document.createTextNode(previous.nodeValue);
      block.childNodes.splice(1, 1, replacement);
      previous.parentNode = null;
      replacement.parentNode = block;
      visit.admit(block);
      assert.equal(visit.takeBatch().length, 1);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, pending: 1, changed: 1 });
      assert.match(visit.progress().details, /Page changed/);
    },
  },
  {
    name: 'aggregates terminal reasons from real transitions in stable reader-facing order',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      spend(visit, SESSION_BUDGET - 6000);
      visit.restore();
      visit.begin(KOREAN);
      for (const terminalCode of ['protocol.invalid_json', 'structure.token_missing', 'quality.target_language_missing',
        'quality.unexpected_newline_escape', 'quality.english_residue', 'quality.english_residue']) {
        const fixture = sendBlock(visit, otherReasoningFixture(`${terminalCode} ${visit.progress().counts.partial}`));
        visit.settle(fixture.batch, answer(fixture.batch, {
          disposition: terminalCode === 'quality.english_residue' ? 'apply_with_warning' : 'reject', terminalCode,
        }));
      }
      const application = sendBlock(visit, otherReasoningFixture('DOM failure'));
      application.block.replaceChildren = () => { throw new Error('page refused update'); };
      visit.settle(application.batch, answer(application.batch));
      const changed = sendBlock(visit, otherReasoningFixture('Detached block'));
      changed.document.body.replaceChildren();
      visit.settle(changed.batch, answer(changed.batch));
      const { document, element, text } = createTestDocument();
      const unsupported = element('li', text('Outer prose'), element('p', text('Nested prose')),
        text(' Outer prose continues.'));
      document.body.appendChild(unsupported);
      visit.admit(unsupported);
      visit.admit(paragraph(7000));
      visit.admit(paragraph(5000));
      visit.takeBatch();
      visit.settle(sendBlock(visit, otherReasoningFixture('Failed request')).batch, null);
      assert.equal(visit.progress().warning,
        'Partial translation (2 blocks): Some source-language prose remained after one repair attempt.');
      assert.equal(visit.progress().details, [
        'Unsupported (1 block): The page structure prevented safe translation. The original text was kept and no translation request was sent for this content.',
        'Changed (1 block): Page changed before translation could be applied.',
      ].join('\n'));
      assert.equal(visit.progress().reason, [
        'Translation failed (1 block): The model did not return the target language, so the original was kept.',
        'Translation failed (1 block): Protected page structure could not be preserved, so the original was kept.',
        'Translation failed (2 blocks): The model response was malformed or incomplete.',
        'Translation failed (1 block): The page rejected the translated update, so the original was kept.',
        'Translation failed (1 block): This page block exceeds the 12,000-character request limit, so no request was sent.',
        "Translation failed (1 block): The visible translation reached this page visit's limit, so no request was sent. Reload the page to continue.",
        'Translation failed (1 block): The translation request could not be completed.',
      ].join('\n'));
    },
  },

  {
    name: 'keeps the Session Budget across stop, Start and Original text',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      spend(visit, 1200);
      visit.stop();
      visit.begin(KOREAN);
      spend(visit, 300);
      visit.restore();
      visit.begin(JAPANESE);
      assertRemainingBudget(visit, SESSION_BUDGET - 1500);

      const fresh = session.createInlineTranslationSession();
      fresh.begin(KOREAN);
      assertRemainingBudget(fresh, SESSION_BUDGET);
    },
  },
  {
    name: 'advances the operation id on begin, stop and restore',
    fn() {
      const visit = session.createInlineTranslationSession();
      assert.equal(visit.status, 'original');
      const initial = visit.operationId;

      const first = visit.begin(KOREAN);
      assert.equal(first > initial, true);
      assert.equal(visit.operationId, first);
      assert.equal(visit.status, 'active');

      const stopped = visit.stop();
      assert.equal(stopped > first, true);
      assert.equal(visit.operationId, stopped);
      assert.equal(visit.status, 'stopped');
      assert.equal(visit.stop(), stopped);

      const second = visit.begin(KOREAN);
      assert.equal(second > stopped, true);

      const restored = visit.restore();
      assert.equal(restored > second, true);
      assert.equal(visit.operationId, restored);
      assert.equal(visit.status, 'original');
    },
  },
  {
    name: 'carries translated blocks into the next operation under unchanged settings',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block } = translateBlock(visit);
      visit.stop();

      visit.begin({ ...KOREAN, apiKey: 'other' });

      assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 1 });
      assert.equal(block.textContent, TRANSLATED_TEXT);
      assert.equal(visit.admit(block), null);
      assert.deepEqual(visit.takeBatch(), []);
    },
  },
  {
    name: 'restores carried blocks when the settings change',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, strong, link } = translateBlock(visit);
      visit.stop();

      visit.begin(JAPANESE);

      assert.deepEqual(visit.progress().counts, NOTHING);
      assert.equal(block.textContent, ORIGINAL_TEXT);
      assert.equal(block.childNodes[0], strong);
      assert.equal(block.childNodes[2], link);
      visit.admit(block);
      assert.equal(visit.takeBatch().length, 1);
    },
  },
  {
    name: 'restores through Original text every block the visit translated',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const earlier = translateBlock(visit);
      visit.stop();
      visit.begin(KOREAN);
      const current = translateBlock(visit, otherReasoningFixture('Other reasoning models'));
      const queued = otherReasoningFixture('Queued reasoning models');
      visit.admit(queued.block);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, translated: 2, pending: 1 });

      visit.restore();

      assert.equal(earlier.block.textContent, ORIGINAL_TEXT);
      assert.equal(current.block.textContent, current.originalText);
      assert.equal(queued.block.textContent, queued.originalText);
      assert.deepEqual(visit.progress().counts, NOTHING);
      visit.begin(KOREAN);
      assert.deepEqual(visit.progress().counts, NOTHING);
    },
  },
  {
    name: 'keeps one translation cache per translation settings',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin({ ...KOREAN, apiKey: 'secret-one' });
      const { block } = translateBlock(visit);
      visit.restore();

      for (const settings of [
        { ...KOREAN, targetLanguage: 'Japanese' },
        { ...KOREAN, tone: 'natural' },
        { ...KOREAN, model: 'gpt-5.4' },
        { ...KOREAN, reasoningEffort: 'low' },
      ]) {
        visit.begin(settings);
        visit.admit(block);
        assert.equal(visit.takeBatch().length, 1, JSON.stringify(settings));
        assert.equal(block.textContent, ORIGINAL_TEXT);
        visit.restore();
      }
      visit.begin({ ...KOREAN, apiKey: 'secret-two' });
      assert.equal(visit.admit(block), null);
      assert.equal(block.textContent, TRANSLATED_TEXT);
    },
  },
  {
    name: 'a nested layout with only a Block Child contributes no Session record or rejection',
    fn() {
      const { document, element, text } = createTestDocument();
      const paragraph = element('p', text('Reply.'));
      const inner = element('div', text(' '), paragraph);
      const block = element('li', element('div', inner));
      document.body.appendChild(block);
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      assert.equal(visit.admit(block), null);
      assert.deepEqual(visit.progress().counts, NOTHING);
      assert.deepEqual(visit.outbox, []);
      assert.deepEqual(visit.takeBatch(), []);
      inner.insertBefore(text('Introduction.'), paragraph);
      visit.admit(block);
      assert.deepEqual(visit.takeBatch().map(record => record.template), [' Introduction.']);
    },
  },
  {
    name: 'reuses a nested introduction only while its wrapper path and child order are intact',
    fn() {
      for (const change of ['none', 'replace', 'move', 'role', 'edit']) {
        const { document, element, text } = createTestDocument();
        const reply = element('p', text('Reply.'));
        const intro = text('Introduction.');
        const inner = element('div', intro, reply);
        const outer = element('div', inner);
        const block = element('li', outer);
        document.body.appendChild(block);
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const { batch } = sendBlock(visit, { block });
        visit.settle(batch, { ok: true, results: [{ id: batch[0].id, disposition: 'apply', template: '도입부.' }] });
        assert.equal(block.textContent, '도입부.Reply.');
        visit.restore();
        assert.equal(block.textContent, 'Introduction.Reply.');
        if (change === 'replace') block.replaceChildren(element('div', inner));
        if (change === 'move') inner.insertBefore(reply, intro);
        if (change === 'role') outer.setAttribute('role', 'button');
        if (change === 'edit') intro.nodeValue = 'Updated.';
        const before = block.textContent;
        visit.begin(KOREAN);
        visit.admit(block);
        if (change === 'none') {
          assert.equal(block.textContent, '도입부.Reply.');
          assert.deepEqual(visit.takeBatch(), []);
          assertRemainingBudget(visit, SESSION_BUDGET - requestPreparation.measureRecord(batch[0]).actualCost);
        } else {
          assert.equal(block.textContent, before, change);
          assert.equal(visit.takeBatch().length, change === 'role' ? 0 : 1);
        }
      }
    },
  },
  {
    name: 'applies a cached translation without a request or a charge',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, batch } = sendBlock(visit);
      const initialCost = requestPreparation.measureRecord(batch[0]).actualCost;
      const repairCost = initialCost + 31;
      visit.settle(batch, answer(batch, { attemptCount: 2, repairRecordCost: repairCost }));
      assert.notEqual(block.textContent, ORIGINAL_TEXT);
      visit.restore();
      assert.equal(block.textContent, ORIGINAL_TEXT);
      const spent = initialCost + repairCost;

      visit.begin(KOREAN);

      assert.equal(visit.admit(block), null);
      assert.deepEqual(visit.takeBatch(), []);
      assert.equal(block.textContent, TRANSLATED_TEXT);
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, translated: 1 }, reason: '' });
      assertRemainingBudget(visit, SESSION_BUDGET - spent);
    },
  },
  {
    name: 'refuses a block too large for one request without sending it',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('p', text('An article sentence with ordinary prose. '.repeat(175)));
      document.body.appendChild(block);
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);

      visit.admit(block);

      assert.deepEqual(visit.takeBatch(), []);
      const { counts, reason } = visit.progress();
      assert.deepEqual(counts, { ...NOTHING, failed: 1 });
      assert.match(reason, /exceeds the 12,000-character request limit, so no request was sent/);
      assert.deepEqual(
        visit.outbox.map(({ code, evidence }) => ({ code, limit: evidence.limit })),
        [{ code: 'runtime.block_too_large', limit: 12000 }]
      );
      assert.equal(visit.outbox[0].evidence.recordCost > 12000, true);
      assertRemainingBudget(visit, SESSION_BUDGET);
    },
  },
  {
    name: 'refuses a block it cannot serialize without sending it',
    fn() {
      const { document, element, text } = createTestDocument();
      const block = element('li', text('Outer item text.'), element('p', text('Nested paragraph.')),
        text(' Outer item continues.'));
      document.body.appendChild(block);
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);

      visit.admit(block);

      assert.deepEqual(visit.takeBatch(), []);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, unsupported: 1 });
      assert.match(visit.progress().details, /Unsupported .*original text was kept and no translation request was sent for this content/);
      assert.deepEqual(visit.outbox, [{
        code: 'runtime.unsupported_block',
        evidence: {},
        localRejection: { reason: 'nested_semantic_block', tag: 'P' },
      }]);
      assert.equal(visit.admit(block), null);
      assert.equal(visit.outbox.length, 1);
      assertRemainingBudget(visit, SESSION_BUDGET);
    },
  },
  {
    name: 'charges a repair the current operation reports, and only a repair',
    fn() {
      for (const attemptCount of [1, 2]) {
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const { batch } = sendBlock(visit);
        const recordCost = requestPreparation.measureRecord(batch[0]).actualCost;
        assert.equal(recordCost > 0, true);

        visit.settle(batch, answer(batch, { attemptCount }));

        assertRemainingBudget(visit, SESSION_BUDGET - recordCost * attemptCount);
      }
    },
  },
  {
    name: 'charges a reported contextual repair cost for current and stale results',
    fn() {
      for (const stale of [false, true]) {
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const { batch } = sendBlock(visit);
        const initialCost = requestPreparation.measureRecord(batch[0]).actualCost;
        const repairCost = initialCost + 75;
        assert.equal(repairCost <= 12000, true);
        if (stale) visit.stop();

        visit.settle(batch, answer(batch, { attemptCount: 2, repairRecordCost: repairCost }));

        assertRemainingBudget(visit, SESSION_BUDGET - initialCost - repairCost);
      }
    },
  },
  {
    name: 'charges the repair upper bound when a present reported cost is invalid',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { batch } = sendBlock(visit);
      const initialCost = requestPreparation.measureRecord(batch[0]).actualCost;
      visit.settle(batch, answer(batch, {
        attemptCount: 2,
        repairRecordCost: initialCost - 1,
      }));
      assertRemainingBudget(visit, SESSION_BUDGET - initialCost - 12000);
    },
  },
  ...[
    { name: 'Stop', end: (visit) => visit.stop() },
    { name: 'Original text', end: (visit) => visit.restore() },
    { name: 'Stop and Start', end: (visit) => { visit.stop(); visit.begin(KOREAN); } },
    { name: 'Original text and Start', end: (visit) => { visit.restore(); visit.begin(KOREAN); } },
  ].map(({ name, end }) => ({
    name: `charges a late repair after ${name} and only releases its token`,
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, batch } = sendBlock(visit);
      const recordCost = requestPreparation.measureRecord(batch[0]).actualCost;
      end(visit);
      const progress = visit.progress();

      const settled = visit.settle(
        batch,
        answer(batch, { attemptCount: 2, correlationToken: 'late-token' })
      );

      assert.deepEqual(settled, {
        runtimeOutcomes: [],
        releaseTokens: ['late-token'],
        diagnosticsUnavailable: false,
      });
      assert.equal(block.textContent, ORIGINAL_TEXT);
      assert.deepEqual(visit.progress(), progress);
      assert.deepEqual(visit.takeBatch(), []);
      assertRemainingBudget(visit, SESSION_BUDGET - recordCost * 2);
    },
  })),
  {
    name: 'fails a batch whose request came back with nothing, without refunding it',
    fn() {
      for (const response of [null, { ok: false, results: [] }, { ok: true }]) {
        const visit = session.createInlineTranslationSession();
        visit.begin(KOREAN);
        const { block, batch } = sendBlock(visit);
        const spent = requestPreparation.measureRecord(batch[0]).actualCost;

        const settled = visit.settle(batch, response);

        assert.deepEqual(settled, {
          runtimeOutcomes: [],
          releaseTokens: [],
          diagnosticsUnavailable: false,
        });
        assert.equal(block.textContent, ORIGINAL_TEXT);
        assert.deepEqual(visit.progress(), {
          counts: { ...NOTHING, failed: 1 },
          reason: 'Translation failed (1 block): The translation request could not be completed.',
        });
        assertRemainingBudget(visit, SESSION_BUDGET - spent);
      }
    },
  },
  {
    name: 'fails a batch whose answer the page could not settle, rather than leaving it pending',
    fn() {
      const codec = require('../extension/inline-block.js');
      const previousApplyTranslatedTemplate = codec.applyTranslatedTemplate;
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { batch } = sendBlock(visit);
      codec.applyTranslatedTemplate = () => {
        throw new Error('synthetic codec failure');
      };
      try {
        assert.deepEqual(visit.settle(batch, answer(batch, { correlationToken: 'token' })), {
          runtimeOutcomes: [],
          releaseTokens: [],
          diagnosticsUnavailable: false,
        });
      } finally {
        codec.applyTranslatedTemplate = previousApplyTranslatedTemplate;
      }
      assert.deepEqual(visit.progress().counts, { ...NOTHING, failed: 1 });
      sendBlock(visit, otherReasoningFixture('Next reasoning models'));
      sendBlock(visit, otherReasoningFixture('Last reasoning models'));
    },
  },
  {
    name: 'holds at most two requests in flight, and settling one frees its place',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const first = sendBlock(visit, otherReasoningFixture('First reasoning models'));
      sendBlock(visit, otherReasoningFixture('Second reasoning models'));
      visit.admit(otherReasoningFixture('Third reasoning models').block);

      assert.deepEqual(visit.takeBatch(), []);

      visit.settle(first.batch, { ok: true, results: [null] });
      assert.equal(visit.takeBatch().length, 1);
      assert.deepEqual(visit.progress().counts, { ...NOTHING, pending: 2, failed: 1 });
    },
  },
  {
    name: 'retries a block the page changed once, and lets the retry answer for the change',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { block, strong, batch } = sendBlock(visit);
      strong.childNodes[0].nodeValue = 'Updated reasoning models';

      const first = visit.settle(batch, answer(batch, { correlationToken: 'first' }));

      assert.deepEqual(first, { runtimeOutcomes: [], releaseTokens: ['first'], diagnosticsUnavailable: false });
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, pending: 1 }, reason: '' });
      const retry = visit.takeBatch();
      assert.equal(retry.length, 1);
      assert.match(retry[0].template, /Updated reasoning models/);

      visit.settle(retry, answer(retry));

      assert.equal(block.textContent, TRANSLATED_TEXT);
      assert.deepEqual(visit.progress(), { counts: { ...NOTHING, translated: 1 }, reason: '' });
    },
  },
  {
    name: 'files a change its one retry did not survive',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { strong, batch } = sendBlock(visit);
      strong.childNodes[0].nodeValue = 'Updated reasoning models';
      visit.settle(batch, answer(batch));
      const retry = visit.takeBatch();
      strong.childNodes[0].nodeValue = 'Updated again';

      const settled = visit.settle(retry, answer(retry, { correlationToken: 'retry' }));

      assert.deepEqual(settled.runtimeOutcomes, [
        { code: 'runtime.page_changed', correlationToken: 'retry' },
      ]);
      assert.deepEqual(settled.releaseTokens, []);
      assert.deepEqual(visit.takeBatch(), []);
      assert.deepEqual(visit.progress(), {
        counts: { ...NOTHING, changed: 1 },
        reason: '',
        details: 'Changed (1 block): Page changed before translation could be applied.',
      });
    },
  },
  ...['queued', 'translating'].map((retryState) => ({
    name: `stopping a ${retryState} retry leaves the change it superseded unresolved`,
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { strong, batch } = sendBlock(visit);
      strong.childNodes[0].nodeValue = 'Updated reasoning models';
      visit.settle(batch, answer(batch));
      if (retryState === 'translating') assert.equal(visit.takeBatch().length, 1);

      visit.stop();

      assert.deepEqual(visit.progress(), {
        counts: { ...NOTHING, pending: 1, changed: 1 },
        reason: '',
        details: 'Changed (1 block): Page changed before translation could be applied.',
      });
    },
  })),
  ...[
    {
      name: 'an application failure',
      result: { template: 'no tokens survive' },
      settled: { runtimeOutcomes: [{ code: 'runtime.token_missing', correlationToken: 'token' }], releaseTokens: [] },
      counts: { failed: 1 },
    },
    {
      name: 'a worker verdict',
      result: { disposition: 'reject', template: undefined, terminalCode: 'structure.token_missing', attemptCount: 2 },
      settled: { runtimeOutcomes: [], releaseTokens: ['token'] },
      counts: { failed: 1 },
    },
    {
      name: 'a partial translation',
      result: { disposition: 'apply_with_warning', terminalCode: 'quality.english_residue' },
      settled: { runtimeOutcomes: [], releaseTokens: ['token'] },
      counts: { partial: 1 },
    },
    {
      name: 'a changed block no retry supersedes',
      change: ({ document }) => document.body.replaceChildren(),
      settled: { runtimeOutcomes: [{ code: 'runtime.page_changed', correlationToken: 'token' }], releaseTokens: [] },
      counts: { changed: 1 },
    },
    {
      name: 'a missing result',
      results: [],
      settled: { runtimeOutcomes: [], releaseTokens: [] },
      counts: { failed: 1 },
    },
  ].map(({ name, result = {}, results, change, settled, counts }) => ({
    name: `returns the runtime outcomes to file after ${name}`,
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const fixture = sendBlock(visit);
      change?.(fixture);
      const response = answer(fixture.batch, { correlationToken: 'token', ...result });
      if (results) response.results = results;

      assert.deepEqual(visit.settle(fixture.batch, response), {
        ...settled,
        diagnosticsUnavailable: false,
      });
      assert.deepEqual(visit.progress().counts, { ...NOTHING, ...counts });
    },
  })),
  {
    name: 'says when the worker could not save diagnostics for a batch',
    fn() {
      const visit = session.createInlineTranslationSession();
      visit.begin(KOREAN);
      const { batch } = sendBlock(visit);

      const settled = visit.settle(batch, answer(batch, { diagnosticsUnavailable: true }));

      assert.equal(settled.diagnosticsUnavailable, true);
    },
  },
  {
    name: 'builds inline translation settings snapshot without api key',
    fn() {
      assert.deepEqual(
        session.createSettingsSnapshot({
          targetLanguage: 'Japanese',
          tone: 'natural',
          model: 'gpt-5.4',
          reasoningEffort: 'low',
          apiKey: 'sk-secret',
          viewMode: 'bilingual',
          chunkMaxChars: 24000,
        }),
        {
          targetLanguage: 'Japanese',
          tone: 'natural',
          service: 'openai',
          model: 'gpt-5.4',
          reasoningEffort: 'low',
        }
      );
      assert.deepEqual(session.createSettingsSnapshot({}), {
        targetLanguage: 'Korean',
        tone: 'technical',
        service: 'openai',
        model: DEFAULT_MODEL,
        reasoningEffort: 'none',
      });
    },
  },
];

exports.tests.push({
  name: 'OpenRouter cache follows effective settings while service and OpenAI reasoning remain separate',
  fn() {
    const visit = session.createInlineTranslationSession();
    visit.begin({ ...KOREAN, service: 'openrouter', model: 'ignored-openai-one', reasoningEffort: 'high' });
    const { block } = translateBlock(visit);
    visit.stop();
    visit.begin({ ...KOREAN, service: 'openrouter', model: 'ignored-openai-two', reasoningEffort: 'low', openrouterApiKey: 'changed-secret' });
    visit.admit(block);
    assert.equal(visit.takeBatch().length, 0);
    assert.equal(block.textContent, TRANSLATED_TEXT);
    visit.stop();
    visit.begin({ ...KOREAN, service: 'openai', model: 'deepseek/deepseek-v4.1-flash-1017' });
    assert.equal(block.textContent, ORIGINAL_TEXT);
    visit.admit(block);
    assert.equal(visit.takeBatch().length, 1);
    visit.restore();
    visit.begin({ ...KOREAN, service: 'openrouter' });
    assert.equal(visit.admit(block), null);
    assert.equal(visit.takeBatch().length, 0);
    assert.equal(block.textContent, TRANSLATED_TEXT);
  },
});
