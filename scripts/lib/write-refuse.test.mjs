// r30a c158 item 4 (the head's ruling on the c157 pending decision): the in-place fallback of writeRepoFile is OPT-IN. A rename over a
// target that another process holds open (Windows EPERM) keeps the old file, removes the temp, and throws a named refusal for every
// caller except the git-hook install, which keeps the in-place route its measured case needs (re-installing the hooks from inside a
// running .githooks/pre-commit). Witness: rename-spy.cjs refuses ONE rename with EPERM (the spy logs it, so each leg proves the refusal
// happened). Each leg runs in a sandboxed HOME, never the real ~/.claude. Zero-dep (node:test + built-ins); every spawn passes a timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitEnv } from './git-env.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const INSTALL = path.join(repo, 'scripts', 'install.mjs');
const SPY = path.join(repo, 'scripts', 'lib', 'rename-spy.cjs').replace(/\\/g, '/');
const CHILD_TIMEOUT_MS = 120000;
const OLD = JSON.stringify({ updateMode: 'ask' }, null, 2) + '\n';

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-write-refuse-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  return { dir, home, work, log: path.join(dir, 'spy.log') };
}

function childEnv(sb, extra) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: sb.home, USERPROFILE: sb.home, TEMP: sb.dir, TMP: sb.dir, TMPDIR: sb.dir,
    GIT_CEILING_DIRECTORIES: sb.dir,
    NODE_OPTIONS: `--require ${SPY}`,
    ...extra,
  };
}

function refused(sb) {
  return fs.existsSync(sb.log) && /refuse rename /.test(fs.readFileSync(sb.log, 'utf8'));
}

function tempLeftovers(folder) {
  return fs.readdirSync(folder).filter((n) => /\.coalmine-tmp-/.test(n));
}

test('configure --global: a rename refused over a locked global config keeps the old file, leaves no temp, and fails naming the file', (t) => {
  const sb = sandbox(t);
  const cfgDir = path.join(sb.home, '.claude');
  const cfg = path.join(cfgDir, '.coalmine.json');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(cfg, OLD);
  const r = spawnSync(process.execPath, [CONFIGURE, '--global', '--update-mode', 'remind'], {
    cwd: sb.work, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    env: childEnv(sb, { CM_SPY_RENAME_TO: cfg, CM_SPY_LOG: sb.log }),
  });
  const out = r.stdout + r.stderr;
  assert.ok(refused(sb), `control: the spy refused the rename (log: ${fs.existsSync(sb.log) ? fs.readFileSync(sb.log, 'utf8') : 'absent'}; ${out})`);
  assert.equal(fs.readFileSync(cfg, 'utf8'), OLD, `a refused rename must not change the old config in place: ${fs.readFileSync(cfg, 'utf8')}`);
  assert.deepEqual(tempLeftovers(cfgDir), [], 'no temp is left behind');
  assert.notEqual(r.status, 0, `a refused write is a failed run: ${out}`);
  assert.match(out, /\.coalmine\.json/, `the failure names the file: ${out}`);
  assert.doesNotMatch(out, /Successfully updated/, 'the run does not claim success');
});

test('install: the git hook write over an existing hook still lands by the in-place route when its rename is refused (the measured case)', (t) => {
  const sb = sandbox(t);
  const repoDir = path.join(sb.dir, 'repo');
  fs.mkdirSync(repoDir);
  const init = spawnSync('git', ['init', '-q'], { cwd: repoDir, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, env: gitEnv(path.dirname(repoDir)) });
  assert.equal(init.status, 0, `control: git init (${init.stderr})`);
  const hookPath = path.join(repoDir, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hookPath, '#!/bin/sh\necho mine\n');
  const skills = path.join(sb.dir, 'skills');
  fs.mkdirSync(skills);
  const r = spawnSync(process.execPath, [INSTALL, skills], {
    cwd: repoDir, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    env: childEnv(sb, { CM_SPY_RENAME_TO: hookPath, CM_SPY_LOG: sb.log }),
  });
  const out = r.stdout + r.stderr;
  assert.ok(refused(sb), `control: the spy refused the hook rename (log: ${fs.existsSync(sb.log) ? fs.readFileSync(sb.log, 'utf8') : 'absent'}; ${out})`);
  assert.match(out, /installed git hook: pre-commit/, out);
  const now = fs.readFileSync(hookPath, 'utf8');
  assert.match(now, /# CoalMine pre-commit hook/, `the generated hook is in place: ${now}`);
  assert.equal(fs.readFileSync(hookPath + '.pre-coalmine', 'utf8'), '#!/bin/sh\necho mine\n', 'the replaced hook is kept as the backup');
  assert.deepEqual(tempLeftovers(path.join(repoDir, '.git', 'hooks')), [], 'no temp is left in the hooks folder');
});
