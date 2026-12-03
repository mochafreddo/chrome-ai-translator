import assert from 'node:assert/strict';

export async function interceptInlineOpenAI(ctx, worker, translate) {
  const requests = [];
  const failures = [];
  ctx.cdp.on('Fetch.requestPaused', (event, sessionId) => {
    if (sessionId !== worker.sessionId) return;
    void (async () => {
      assert.equal(event.request.url, 'https://api.openai.com/v1/responses');
      const preflight = event.request.method === 'OPTIONS';
      let data;
      if (!preflight) {
        const records = JSON.parse(JSON.parse(event.request.postData).input).records;
        requests.push(records);
        data = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text',
          text: JSON.stringify({ translations: records.map(record => ({
            id: record.id, template: translate(record),
          })) }),
        }] }] };
      }
      const result = await ctx.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId, responseCode: preflight ? 204 : 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
          { name: 'Access-Control-Allow-Methods', value: 'POST, OPTIONS' }],
        ...(data ? { body: Buffer.from(JSON.stringify(data)).toString('base64') } : {}),
      }, sessionId);
      assert.ok(!result.__error && !result.__timeout, 'Mock response succeeds');
    })().catch(async error => {
      failures.push(error.message);
      await ctx.cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }, sessionId);
    });
  });
  const intercepted = await ctx.cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  }, worker.sessionId);
  assert.ok(!intercepted.__error && !intercepted.__timeout, 'Intercept before storing a synthetic key');
  return { requests, failures };
}
