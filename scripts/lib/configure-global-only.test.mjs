// configure.mjs: --scan-exclude is read from the global config only, so it needs --global and writes nothing without it.
// Spawns the real scripts/configure.mjs in a sandbox root under the OS temp folder: HOME, USERPROFILE and TEMP point there,
// every GIT_* name and CLAUDE_PROJECT_DIR are removed from the child, and the fixture project is a git repository inside it.
// Zero-dep (node:test); each test registers its cleanup with t.after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitEnv } from './git-env.mjs';
import { ownDirDefault, projectConfigCandidates } from './config-paths.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const TIMEOUT_MS = 60000;

function sandbox(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-63m6-cfg-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(home);
  fs.mkdirSync(proj);
  const env = { ...gitEnv(root), HOME: home, USERPROFILE: home, TEMP: root, TMP: root, TMPDIR: root };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  delete env.CLAUDE_PROJECT_DIR;
  const init = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'init', '-q'], { cwd: proj, env: gitEnv(root), encoding: 'utf8', timeout: TIMEOUT_MS });
  assert.equal(init.status, 0, 'the fixture project is a git repository');
  return { root, home, proj, env, globalFile: path.join(home, '.claude', '.coalmine.json') };
}

function configure(sb, args) {
  return spawnSync(process.execPath, [CONFIGURE, ...args], { cwd: sb.proj, env: sb.env, encoding: 'utf8', timeout: TIMEOUT_MS });
}

test('--scan-exclude without --global exits 1, names --global, and writes neither the project config nor the global one', (t) => {
  const sb = sandbox(t);
  const r = configure(sb, ['--scan-exclude', 'lab']);
  assert.equal(r.status, 1, 'the run is refused');
  assert.ok(r.stderr.includes('--global'), `the refusal names the flag that supplies the answer: ${r.stderr}`);
  for (const p of [...projectConfigCandidates(sb.proj), sb.globalFile]) {
    assert.equal(fs.existsSync(p), false, `no config file was written at ${p}`);
  }
});

test('--global --scan-exclude writes the list to the global config file', (t) => {
  const sb = sandbox(t);
  const r = configure(sb, ['--global', '--scan-exclude', 'lab']);
  assert.equal(r.status, 0, `the run succeeds: ${r.stderr}`);
  const written = JSON.parse(fs.readFileSync(sb.globalFile, 'utf8'));
  assert.deepEqual(written.scanExcludePaths, ['lab'], 'the global file holds the list');
});

test('another key without --global still writes the project config (the refusal is only for --scan-exclude)', (t) => {
  const sb = sandbox(t);
  const r = configure(sb, ['--file-cap', '7']);
  assert.equal(r.status, 0, `the run succeeds: ${r.stderr}`);
  const project = JSON.parse(fs.readFileSync(ownDirDefault(sb.proj), 'utf8'));
  assert.equal(project.autoScanFileCap, 7, 'the project config holds the cap');
});

test('the --help line for --scan-exclude says the list is read from the global config', (t) => {
  const sb = sandbox(t);
  const r = configure(sb, ['--help']);
  assert.equal(r.status, 0, 'help exits 0');
  const line = r.stdout.split('\n').find((l) => l.includes('--scan-exclude'));
  assert.ok(line, 'the help prints a --scan-exclude line');
  assert.ok(line.includes('global config'), `the line says where the list is read from: ${line}`);
});
