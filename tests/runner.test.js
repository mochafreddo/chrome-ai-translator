const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'run.js'), ...args], {
  encoding: 'utf8', timeout: 30000,
});

function runSuites(suites, { timeoutMs = 20000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-ai-translator-runner-'));
  try {
    const source = fs.readFileSync(path.join(__dirname, 'run.js'), 'utf8');
    const list = /const suiteFiles = \[[^\]]*\];/;
    const timeout = /const SUITE_TIMEOUT_MS = \d+;/;
    assert.match(source, list);
    assert.match(source, timeout);
    fs.writeFileSync(path.join(dir, 'run.js'), source
      .replace(list, `const suiteFiles = ${JSON.stringify(Object.keys(suites))};`)
      .replace(timeout, `const SUITE_TIMEOUT_MS = ${timeoutMs};`));
    for (const [name, body] of Object.entries(suites)) {
      fs.writeFileSync(path.join(dir, `${name}.test.js`),
        `exports.name = '${name}'; exports.tests = [{ name: 'runs', async fn() { ${body} } }];`);
    }
    return spawnSync(process.execPath, [path.join(dir, 'run.js')], { cwd: dir, encoding: 'utf8', timeout: 30000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

exports.name = 'unit runner';
exports.tests = [{
  name: 'runs suites side by side and prints their results in the registered order',
  fn() {
    const result = runSuites({
      first: `const fs = require('node:fs'); const deadline = Date.now() + 10000;
        while (!fs.existsSync('second-started')) {
          if (Date.now() > deadline) throw new Error('the second suite never started');
          await new Promise(resolve => setTimeout(resolve, 10));
        }`,
      second: `require('node:fs').writeFileSync('second-started', '');`,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'PASS first - runs\nPASS second - runs\n');
  },
}, {
  name: 'exits unsuccessfully when any suite fails, never settles, exits early or dies, after running the rest',
  fn() {
    for (const [body, message] of [
      [`throw new Error('broken suite');`, /broken suite/],
      ['await new Promise(() => {});', /did not settle/],
      ['process.exit(0);', /did not settle/],
      [`setTimeout(() => process.exit(0), 50); throw new Error('broken before exit');`, /broken before exit/],
      [`process.kill(process.pid, 'SIGKILL');`, /FAIL broken - ended by SIGKILL/],
    ]) {
      const result = runSuites({ broken: body, healthy: '' });
      assert.equal(result.status, 1, body);
      assert.match(result.stderr, message);
      assert.equal(result.stdout, 'PASS healthy - runs\n');
    }
  },
}, {
  name: 'fails a suite that runs past the time limit even when it handles termination',
  fn() {
    const result = runSuites({
      endless: `const timer = setInterval(() => {}, 1000); process.on('SIGTERM', () => clearInterval(timer));`,
      healthy: '',
    }, { timeoutMs: 2000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FAIL endless - ended by SIGKILL/);
    assert.equal(result.stdout, 'PASS endless - runs\nPASS healthy - runs\n');
  },
}, {
  name: 'exits unsuccessfully when a selected test never settles',
  fn() {
    const result = spawnSync(process.execPath, ['-e', `
      require('./default-model.test').tests[0].fn = () => new Promise(() => {});
      process.argv = [process.execPath, 'run.js', '--suite', 'default-model'];
      require('./run.js');
    `], { cwd: __dirname, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /did not settle/);
  },
}, {
  name: 'selects a suite by its exact file stem',
  fn() {
    const result = run('--suite', 'default-model');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, require('./default-model.test').tests.length);
    assert.ok(result.stdout.trim().split('\n').every((line) => line.startsWith('PASS default model - ')));
  },
}, {
  name: 'selects an exact test alone or within a suite',
  fn() {
    const name = 'agrees with the settings the worker stores when the reader has chosen none';
    for (const args of [[], ['--suite', 'default-model']]) {
      const result = run(...args, '--test', name);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, `PASS default model - ${name}\n`);
    }
  },
}, {
  name: 'fails on empty selections and invalid options without running checks',
  fn() {
    for (const args of [
      ['--suite', 'default'], ['--test', 'agrees'],
      ['--suite', 'default-model', '--test', 'missing'],
      ['--unknown', 'value'], ['--suite'], ['--test', '--suite', 'default-model'],
      ['--suite', 'default-model', '--suite', 'runner'],
    ]) {
      const result = run(...args);
      assert.equal(result.status, 1, JSON.stringify(args));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Usage:|No tests matched/);
    }
  },
}];
