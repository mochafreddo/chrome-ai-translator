import { execFileSync } from 'node:child_process';

const run = (args, env) => execFileSync('git', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A Git hook exports GIT_DIR and similar names, and Git follows them instead of the directory it is given.
export function repositoryGit(directory, ...args) {
  const env = { ...process.env };
  for (const name of run(['rev-parse', '--local-env-vars'], env).split('\n')) delete env[name];
  return run(['-C', directory, ...args], env);
}
