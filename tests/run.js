const { spawn } = require('node:child_process');

const suiteFiles = [
  'runner',
  'commit-format',
  'docs-check',
  'integration-harness',
  'browser-check-mode',
  'local-browser-checks',
  'dom-tree',
  'verify-local',
  'lint',
  'placeholder-tokens',
  'inline-block',
  'inline-restore-property',
  'inline-translation-session',
  'openai-response',
  'inline-model-execution',
  'preserved-expressions-property',
  'inline-inspection',
  'inline-request-flow',
  'text-translation-page',
  'button-visibility',
  'inline-translation-controls',
  'default-model',
  'translation-diagnostics',
  'inline-diagnostics-controller',
  'inline-local-diagnostic-transport',
  'inline-translation-operation',
  'content-helpers',
  'inline-viewport',
  'inline-viewport.regression-1',
  'background-helpers',
  'settings-lifecycle',
  'options-helpers',
  'sidepanel-helpers',
  'sidepanel-tab-state',
  'static-assets',
  'syntax-check',
  'live-key',
  'prompt-samples',
  'prompt-comparison',
  'routing-pilot',
  'routing-budget',
  'evaluation-execution',
  'model-quality',
  'model-quality-preparation',
  'model-quality-live',
  'qa-issue-003.regression-1',
];

const MAX_SUITE_PROCESSES = 4;
const SUITE_TIMEOUT_MS = 120000;

function runSuiteProcess(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...process.execArgv, __filename, '--suite', file],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: SUITE_TIMEOUT_MS, killSignal: 'SIGKILL' });
    const output = [];
    child.stdout.on('data', (chunk) => output.push([process.stdout, chunk]));
    child.stderr.on('data', (chunk) => output.push([process.stderr, chunk]));
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ output, code, signal }));
  });
}

async function runAllSuites() {
  const results = new Map();
  const waiting = [...suiteFiles];
  let printed = 0;
  async function work() {
    while (waiting.length) {
      const file = waiting.shift();
      results.set(file, await runSuiteProcess(file));
      for (; results.has(suiteFiles[printed]); printed += 1) {
        const { output, code, signal } = results.get(suiteFiles[printed]);
        for (const [stream, chunk] of output) stream.write(chunk);
        if (signal) console.error(`FAIL ${suiteFiles[printed]} - ended by ${signal}`);
        if (code !== 0) process.exitCode = 1;
      }
    }
  }
  await Promise.all(Array.from({ length: MAX_SUITE_PROCESSES }, work));
}

(async function run() {
  let failures = 0;
  const options = {};
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i];
    const value = args[i + 1];
    if (!['--suite', '--test'].includes(option) || !value || value.startsWith('--') || options[option]) {
      throw new Error('Usage: node tests/run.js [--suite <file-stem>] [--test <exact-name>]');
    }
    options[option] = value;
  }
  if (!args.length) return runAllSuites();

  const files = suiteFiles.filter((file) => !options['--suite'] || file === options['--suite']);
  let selected = 0;
  let pending;
  process.once('exit', () => {
    if (pending) console.error(`FAIL ${pending} - did not settle before the process ended`);
    if (pending || failures > 0) process.exitCode = 1;
  });

  for (const file of files) {
    pending = file;
    const suite = require(`./${file}.test`);
    pending = null;
    for (const test of suite.tests) {
      if (options['--test'] && test.name !== options['--test']) continue;
      selected += 1;
      pending = `${suite.name} - ${test.name}`;
      try {
        await test.fn();
        console.log(`PASS ${suite.name} - ${test.name}`);
      } catch (error) {
        failures += 1;
        console.error(`FAIL ${suite.name} - ${test.name}`);
        console.error(error?.stack || error);
      } finally {
        pending = null;
      }
    }
  }

  if (selected === 0) throw new Error('No tests matched the selection');
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
