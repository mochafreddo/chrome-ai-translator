const assert = require('node:assert/strict');

const promptComparison = () => import('./integration/prompt-comparison.mjs');

const MODEL = 'gpt-6-luna';

exports.name = 'prompt comparison';
exports.tests = [{
  name: 'compares only when given both a base and a budget',
  async fn() {
    const { parseComparison } = await promptComparison();
    assert.equal(parseComparison([]), null);
    assert.deepEqual(parseComparison(['--base', '3af9cea', '--budget-usd', '0.1']), { base: '3af9cea', budgetUsd: 0.1 });
    assert.deepEqual(parseComparison(['--budget-usd', '2', '--base', 'main']), { base: 'main', budgetUsd: 2 });
    for (const args of [['--base', '3af9cea'], ['--budget-usd', '0.1'], ['3af9cea'], ['--base'],
      ['--base', '', '--budget-usd', '0.1'], ['--base', 'a', '--base', 'b', '--budget-usd', '0.1'],
      ['--base', '--budget-usd', '0.1'], ['--base', 'a', '--budget-usd', '0.1', '--runs', '5'],
      ...['0', '-1', 'NaN', 'Infinity', '', '1e-1x'].map((value) => ['--base', 'a', '--budget-usd', value])]) {
      assert.throws(() => parseComparison(args), /--base <commit> --budget-usd <amount>/, args.join(' '));
    }
  },
}, {
  name: 'refuses a run whose worst case would pass the budget',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const worstRun = 0.055296;
    assert.equal(createRunBudget(0.055295).canStartRun(MODEL), false);
    assert.equal(createRunBudget(worstRun).worstRunUsd(MODEL), worstRun);
    const budget = createRunBudget(2 * worstRun);
    assert.equal(budget.canStartRun(MODEL), true);
    budget.settleRun(MODEL, { sent: 18, usages: [] });
    assert.equal(budget.spentUsd(), worstRun);
    assert.equal(budget.canStartRun(MODEL), true);
    budget.settleRun(MODEL, { sent: 1, usages: [{ inputTokens: 1, outputTokens: 0 }] });
    assert.equal(budget.canStartRun(MODEL), false);
    assert.throws(() => budget.canStartRun('another-model'), /no price.*another-model/);
  },
}, {
  name: 'adds up spend without rounding a budget that fits exactly',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const budget = createRunBudget(0.057006);
    budget.settleRun(MODEL, { sent: 9, usages: Array(9).fill({ inputTokens: 1200, outputTokens: 80 }) });
    assert.equal(budget.spentUsd(), 0.00171);
    assert.equal(budget.canStartRun(MODEL), true);
  },
}, {
  name: 'charges reported tokens, and the worst case for a sent request without them',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const budget = createRunBudget(0.1);
    budget.settleRun(MODEL, { sent: 4, usages: [
      { inputTokens: 1000, outputTokens: 100 }, { inputTokens: 2000, outputTokens: 50 }, { inputTokens: 1000, outputTokens: null },
    ] });
    assert.equal(budget.spentUsd(), 0.006594);
  },
}, {
  name: 'assumes every request was sent when nobody knows how many were',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const budget = createRunBudget(0.1);
    budget.settleRun(MODEL, { usages: [] });
    assert.equal(budget.spentUsd(), 0.055296);
    const partlyReported = createRunBudget(0.1);
    partlyReported.settleRun(MODEL, { usages: Array(9).fill({ inputTokens: 1200, outputTokens: 80 }) });
    assert.equal(partlyReported.spentUsd(), 0.029358);
  },
}, {
  name: 'refuses a request the worst case does not cover before sending it',
  async fn() {
    const { limitRequests, runLimit } = await promptComparison();
    const body = { model: MODEL, max_output_tokens: 4096, input: '가' };
    const ofBytes = (bytes) => ({ ...body, input: '가' + 'a'.repeat(bytes - Buffer.byteLength(JSON.stringify(body))) });
    const limited = () => {
      const sent = [];
      return { sent, ...limitRequests(async (url, init) => { sent.push([url, init]); return 'answer'; }, runLimit(MODEL)) };
    };
    for (const [refused, reason] of [[{ ...body, model: 'another-model' }, /another-model/],
      [{ ...body, max_output_tokens: 4097 }, /4097/], [{ ...body, max_output_tokens: undefined }, /undefined/],
      [ofBytes(8193), /8193/]]) {
      const run = limited();
      await assert.rejects(run.fetch('url', { body: JSON.stringify(refused) }), reason);
      assert.deepEqual(run.sent, []);
      assert.equal(run.report().sent, 0);
      assert.match(run.report().refusals.join(), reason);
    }
    const run = limited();
    const init = { body: JSON.stringify(ofBytes(8192)) };
    for (let request = 1; request <= 18; request += 1) assert.equal(await run.fetch('url', init), 'answer');
    assert.deepEqual(run.sent[0], ['url', init]);
    await assert.rejects(run.fetch('url', init), /18 requests/);
    assert.equal(run.sent.length, 18);
    assert.equal(run.report().sent, 18);
  },
}];
