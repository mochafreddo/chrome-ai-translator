import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_CHECKS = 3;
const CHECK_TIMEOUT_MS = 180000;

// Longest first, so that a long check does not start last and run alone.
export const LOCAL_CHECKS = [
  ['text-translation-retention.test.mjs'],
  ['inline-inspection.test.mjs'],
  ['openrouter-translation.test.mjs'],
  ['inline-history.test.mjs'],
  ['ui-polish.test.mjs'],
  ['inline-consent.test.mjs'],
  ['text-translation-swap.test.mjs'],
  ['text-translation.test.mjs'],
  ['text-translation-long.test.mjs'],
  ['ai-hero-responsive-labels.test.mjs', '--fixture'],
  ['inline-button.test.mjs', '--fixture-only'],
  ['heading-permalink.test.mjs', '--fixture-only'],
  ['github-release-accounts.test.mjs', '--fixture-only'],
  ['performance.test.mjs'],
  ['disclosure-summary.test.mjs'],
  ['mise-recipe.test.mjs'],
];

export const EXCLUDED_CHECKS = {
  'action-click.test.mjs': 'opens a public page',
  'ai-hero-disclosure.smoke.test.mjs': 'opens a public page',
  'ai-hero-grill-with-docs.test.mjs': 'opens a public page',
  'data-as-paragraph.test.mjs': 'opens a public page',
  'github-skill-page.test.mjs': 'opens a public page',
  'content-readiness.test.mjs': 'needs a person to approve a permission prompt',
  'inline-translation.live.test.mjs': 'billed',
  'prompt-samples.live.test.mjs': 'billed',
};

function runCheck([file, ...args], dir, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const output = [];
    let failure = '';
    const child = spawn(process.execPath, [join(dir, file), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      failure = 'timed out';
      child.kill('SIGKILL');
      // A process the check started can hold these open and keep the check from closing.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    child.on('error', (error) => { failure ||= error.message; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0 && !failure,
        reason: failure || signal || `exit ${code}`,
        seconds: Math.round((Date.now() - started) / 1000),
        output: Buffer.concat(output).toString(),
      });
    });
  });
}

export async function runChecks(checks, { dir = HERE, timeoutMs = CHECK_TIMEOUT_MS, log = console.log } = {}) {
  const waiting = [...checks];
  let ok = true;
  async function work() {
    while (waiting.length) {
      const check = waiting.shift();
      const result = await runCheck(check, dir, timeoutMs);
      const name = check.join(' ');
      if (result.ok) {
        log(`PASS ${name} (${result.seconds}s)`);
      } else {
        ok = false;
        log(`FAIL ${name} (${result.seconds}s, ${result.reason})\n${result.output}`);
      }
    }
  }
  await Promise.all(Array.from({ length: MAX_CHECKS }, work));
  return ok;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runChecks(LOCAL_CHECKS) ? 0 : 1;
}
