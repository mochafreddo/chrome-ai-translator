const assert = require('node:assert/strict');

const promptComparison = () => import('./integration/prompt-comparison.mjs');

const MODEL = 'gpt-6-luna';
const request = { maxOutputTokens: 4096 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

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
    // Nine sentences, each with one repair, at 4,096 tokens in and out: 18 * 4096 * (0.125 + 0.5) / 1e6 USD.
    assert.equal(createRunBudget(0.046).canStartRun(MODEL), false);
    const budget = createRunBudget(0.1);
    assert.equal(budget.canStartRun(MODEL), true);
    const unanswered = { requests: Array(18).fill(request), usages: [] };
    budget.settleRun(MODEL, unanswered);
    near(budget.spentUsd(), 0.04608);
    assert.equal(budget.canStartRun(MODEL), true);
    budget.settleRun(MODEL, unanswered);
    near(budget.spentUsd(), 0.09216);
    assert.equal(budget.canStartRun(MODEL), false);
  },
}, {
  name: 'charges reported tokens, and the worst case for a request without them',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const budget = createRunBudget(0.1);
    budget.settleRun(MODEL, { requests: [request, request, request], usages: [
      { inputTokens: 1000, outputTokens: 100 }, { inputTokens: 2000, outputTokens: 50 }, { inputTokens: 1000, outputTokens: null },
    ] });
    near(budget.spentUsd(), 0.000175 + 0.000275 + 0.00256);
  },
}, {
  name: 'stops when a request is larger than the worst case assumes or its model has no price',
  async fn() {
    const { createRunBudget } = await promptComparison();
    const usage = { inputTokens: 1000, outputTokens: 100 };
    for (const [requests, usages] of [[[{ maxOutputTokens: 4097 }], [usage]], [[{}], [usage]],
      [[request], [{ ...usage, inputTokens: 4097 }]]]) {
      assert.throws(() => createRunBudget(0.1).settleRun(MODEL, { requests, usages }), /4096 tokens/);
    }
    assert.throws(() => createRunBudget(0.1).canStartRun('another-model'), /no price.*another-model/);
  },
}];
