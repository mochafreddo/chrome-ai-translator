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
  try {
    process.env = isolated;
    return run(directory);
  } finally {
    process.env = caller;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { withGitFixture };
