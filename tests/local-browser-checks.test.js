const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const INTEGRATION_DIR = path.join(__dirname, 'integration');

module.exports = {
  name: 'local-browser-checks',
  tests: [{
    name: 'every browser check either runs locally or states why it does not',
    async fn() {
      const { LOCAL_CHECKS, EXCLUDED_CHECKS } = await import('./integration/run-local-checks.mjs');
      const listed = [...LOCAL_CHECKS.map(([file]) => file), ...Object.keys(EXCLUDED_CHECKS)];
      const files = fs.readdirSync(INTEGRATION_DIR).filter((file) => file.endsWith('.test.mjs'));
      assert.deepEqual(listed.sort(), files.sort());
      for (const [file, reason] of Object.entries(EXCLUDED_CHECKS)) assert.ok(reason.trim(), file);
    },
  }, {
    name: 'a failing or hanging check fails the run after every other check has finished',
    async fn() {
      const { runChecks } = await import('./integration/run-local-checks.mjs');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-browser-checks-'));
      try {
        const write = (name, source) => fs.writeFileSync(path.join(dir, name), source);
        write('fails.mjs', "console.error('FAIL reason'); process.exitCode = 3;");
        write('hangs.mjs', "console.log('started'); setInterval(() => {}, 1000);");
        write('passes.mjs', "console.log('PASS', process.argv[2]);");
        const run = async (checks) => {
          const lines = [];
          const ok = await runChecks(checks, { dir, timeoutMs: 1500, log: (line) => lines.push(line) });
          return { ok, output: lines.join('\n') };
        };
        const failed = await run([['fails.mjs'], ['hangs.mjs'], ['passes.mjs', '--fixture'], ['passes.mjs', '--last']]);
        assert.equal(failed.ok, false);
        assert.match(failed.output, /^FAIL fails\.mjs .*exit 3[\s\S]*FAIL reason/m);
        assert.match(failed.output, /^FAIL hangs\.mjs .*timed out/m);
        assert.match(failed.output, /^PASS passes\.mjs --fixture /m);
        assert.match(failed.output, /^PASS passes\.mjs --last /m);
        const passed = await run([['passes.mjs', '--fixture']]);
        assert.equal(passed.ok, true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  }],
};
