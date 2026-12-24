import { PROMPT_SAMPLES } from './prompt-samples.mjs';

// USD per million tokens at https://developers.openai.com/api/docs/models/gpt-6-luna on 2026-12-24.
// Input is the cache-write rate, the most an input token can cost.
const PRICES = Object.freeze({ 'gpt-6-luna': Object.freeze({ input: 0.125, output: 0.5 }) });
const REQUEST_TOKENS = 4096;
const REQUESTS_PER_RUN = Object.keys(PROMPT_SAMPLES).length * 2;

export function parseComparison(args) {
  if (!args.length) return null;
  const options = Object.fromEntries([args.slice(0, 2), args.slice(2, 4)]);
  const { '--base': base, '--budget-usd': amount } = options;
  const budgetUsd = amount ? Number(amount) : NaN;
  if (args.length !== 4 || !base || base.startsWith('-') || !Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    throw new Error('Compare with --base <commit> --budget-usd <amount>. The comparison is billed.');
  }
  return { base, budgetUsd };
}

export function createRunBudget(limitUsd) {
  let spentUsd = 0;
  const costUsd = (model, { inputTokens, outputTokens }) => {
    const price = PRICES[model];
    if (!price) throw new Error(`no price recorded for ${model}`);
    return (inputTokens * price.input + outputTokens * price.output) / 1e6;
  };
  const worstRequest = { inputTokens: REQUEST_TOKENS, outputTokens: REQUEST_TOKENS };
  return {
    spentUsd: () => spentUsd,
    canStartRun: (model) => spentUsd + REQUESTS_PER_RUN * costUsd(model, worstRequest) <= limitUsd,
    settleRun(model, { requests, usages }) {
      const reported = usages.filter(({ inputTokens, outputTokens }) =>
        Number.isInteger(inputTokens) && Number.isInteger(outputTokens));
      for (const usage of reported) spentUsd += costUsd(model, usage);
      spentUsd += (requests.length - reported.length) * costUsd(model, worstRequest);
      if (requests.some(({ maxOutputTokens }) => !(maxOutputTokens <= REQUEST_TOKENS)) ||
          reported.some(({ inputTokens }) => inputTokens > REQUEST_TOKENS)) {
        throw new Error(`A request can pass the ${REQUEST_TOKENS} tokens that the budget assumes.`);
      }
    },
  };
}
