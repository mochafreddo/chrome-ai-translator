const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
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
      const files = fs.readdirSync(INTEGRATION_DIR, { recursive: true }).filter((file) => file.endsWith('.test.mjs'));
      assert.deepEqual(listed.sort(), files.sort());
      for (const [file, reason] of Object.entries(EXCLUDED_CHECKS)) assert.ok(reason.trim(), file);
    },
  }, {
    name: 'a check that fails, hangs or cannot start fails the run after every other check has finished',
    async fn() {
      const { runChecks } = await import('./integration/run-local-checks.mjs');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-browser-checks-'));
      try {
        const write = (name, source) => fs.writeFileSync(path.join(dir, name), source);
        write('fails.mjs', "console.error('FAIL reason'); process.exitCode = 3;");
        write('hangs.mjs', "console.log('started'); setInterval(() => {}, 1000);");
        write('holds-output.mjs', `import { spawn } from 'node:child_process';
          spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' }).unref();`);
        write('passes.mjs', "console.log('PASS', process.argv[2]);");
        const run = async (checks) => {
          const lines = [];
          const ok = await runChecks(checks, { dir, timeoutMs: 1500, log: (line) => lines.push(line) });
          return { ok, output: lines.join('\n') };
        };
        const failed = await run([['fails.mjs'], ['hangs.mjs'], ['holds-output.mjs'],
          ['passes.mjs', '--fixture'], ['passes.mjs', '--last']]);
        assert.equal(failed.ok, false);
        assert.match(failed.output, /^FAIL fails\.mjs .*exit 3[\s\S]*FAIL reason/m);
        assert.match(failed.output, /^FAIL hangs\.mjs .*timed out/m);
        assert.match(failed.output, /^FAIL holds-output\.mjs .*timed out/m);
        assert.match(failed.output, /^PASS passes\.mjs --fixture /m);
        assert.match(failed.output, /^PASS passes\.mjs --last /m);
        const passed = await run([['passes.mjs', '--fixture']]);
        assert.equal(passed.ok, true);
        const execPath = process.execPath;
        try {
          process.execPath = path.join(dir, 'missing-node');
          const unstarted = await run([['fails.mjs'], ['passes.mjs']]);
          assert.equal(unstarted.ok, false);
          assert.match(unstarted.output, /^FAIL fails\.mjs .*ENOENT/m);
          assert.match(unstarted.output, /^FAIL passes\.mjs .*ENOENT/m);
        } finally {
          process.execPath = execPath;
        }
        const { spawn } = childProcess;
        try {
          // Out of file descriptors, Node returns a child without streams that never closes.
          childProcess.spawn = () => {
            const child = new EventEmitter();
            process.nextTick(() => child.emit('error', new Error('spawn EMFILE')));
            return child;
          };
          syncBuiltinESMExports();
          const exhausted = await run([['fails.mjs'], ['passes.mjs']]);
          assert.equal(exhausted.ok, false);
          assert.match(exhausted.output, /^FAIL passes\.mjs .*EMFILE/m);
        } finally {
          childProcess.spawn = spawn;
          syncBuiltinESMExports();
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  }, {
    name: 'the browser driver finishes its first run before any check starts',
    async fn() {
      const { runChecks } = await import('./integration/run-local-checks.mjs');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-browser-checks-'));
      const { PATH } = process.env;
      try {
        const ready = path.join(dir, 'ready');
        fs.writeFileSync(path.join(dir, 'agent-browser'), `#!/bin/sh\nsleep 0.3\necho ready > '${ready}'\n`, { mode: 0o755 });
        fs.writeFileSync(path.join(dir, 'needs-driver.mjs'),
          "import { statSync } from 'node:fs'; statSync(process.argv[2]);");
        process.env.PATH = `${dir}${path.delimiter}${PATH}`;
        const lines = [];
        const checks = [['needs-driver.mjs', ready], ['needs-driver.mjs', ready], ['needs-driver.mjs', ready]];
        assert.equal(await runChecks(checks, { dir, log: (line) => lines.push(line) }), true, lines.join('\n'));
      } finally {
        process.env.PATH = PATH;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  }],
};
