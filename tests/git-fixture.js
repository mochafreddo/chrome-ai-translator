const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let localNames;

function withGitFixture(prefix, run) {
  localNames ??= execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  const caller = process.env;
  const isolated = { ...caller };
  for (const name of localNames) delete isolated[name];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const restore = () => {
    process.env = caller;
    fs.rmSync(directory, { recursive: true, force: true });
  };
  let result;
  try {
    process.env = isolated;
    result = run(directory);
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) return result.finally(restore);
  restore();
  return result;
}

module.exports = { withGitFixture };
