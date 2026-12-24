import { PROMPT_SAMPLES } from './prompt-samples.mjs';

// Billionths of a USD per token, from https://developers.openai.com/api/docs/models/gpt-6-luna on 2026-12-24.
// Input is the cache-write rate, the most an input token can cost.
const PRICES = Object.freeze({ 'gpt-6-luna': Object.freeze({ input: 125, output: 500 }) });
const NANO = 1e9;
// A token takes at least one byte, so the body's bytes bound its input tokens.
const REQUEST_LIMIT = Object.freeze({ bodyBytes: 8192, outputTokens: 4096 });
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

export const runLimit = (model) => ({ ...REQUEST_LIMIT, model, requests: REQUESTS_PER_RUN });

// This also runs in the extension worker from its source text, so it can use nothing outside itself.
export function limitRequests(send, limit) {
  const refusals = [];
  let sent = 0;
  return {
    async fetch(url, init) {
      const { model, max_output_tokens: outputTokens } = JSON.parse(init.body);
      const bodyBytes = new TextEncoder().encode(init.body).length;
      let refusal = '';
      if (sent === limit.requests) refusal = `more than ${limit.requests} requests`;
      else if (model !== limit.model) refusal = `model ${model} instead of ${limit.model}`;
      else if (!(outputTokens <= limit.outputTokens)) refusal = `${outputTokens} output tokens, over ${limit.outputTokens}`;
      else if (bodyBytes > limit.bodyBytes) refusal = `a body of ${bodyBytes} bytes, over ${limit.bodyBytes}`;
      if (refusal) {
        refusals.push(refusal);
        throw new Error(`Refused before sending: ${refusal}`);
      }
      sent += 1;
      return send(url, init);
    },
    report: () => ({ sent, refusals }),
  };
}

export function createRunBudget(limitUsd) {
  const limitNano = Math.round(limitUsd * NANO);
  let spentNano = 0;
  const costNano = (model, { inputTokens, outputTokens }) => {
    const price = PRICES[model];
    if (!price) throw new Error(`no price recorded for ${model}`);
    return inputTokens * price.input + outputTokens * price.output;
  };
  const worstRequestNano = (model) =>
    costNano(model, { inputTokens: REQUEST_LIMIT.bodyBytes, outputTokens: REQUEST_LIMIT.outputTokens });
  const worstRunNano = (model) => REQUESTS_PER_RUN * worstRequestNano(model);
  return {
    spentUsd: () => spentNano / NANO,
    worstRunUsd: (model) => worstRunNano(model) / NANO,
    canStartRun: (model) => spentNano + worstRunNano(model) <= limitNano,
    // A run that broke off cannot say how many requests it sent, so it is charged as if it sent them all.
    settleRun(model, { sent = REQUESTS_PER_RUN, usages }) {
      const reported = usages.filter(({ inputTokens, outputTokens }) =>
        Number.isInteger(inputTokens) && Number.isInteger(outputTokens));
      for (const usage of reported) spentNano += costNano(model, usage);
      spentNano += (sent - reported.length) * worstRequestNano(model);
    },
  };
}
