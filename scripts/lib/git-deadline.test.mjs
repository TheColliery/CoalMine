// r30a A1 (i81/i83 class (i)): every git child the gate and the installer spawn is bounded IN CODE, and a git that was killed
// (a deadline or a signal) is a failure that names its cause. It is never a green SKIP, never an empty answer, never a hooks folder
// that git does not read. Two witnesses: a static scan of the three sources (every OS), and behaviour with a fake `git` that kills
// itself (POSIX only, probed and skipped visibly elsewhere: a Windows account cannot run a shell script as `git`).
// Hermetic: the fixture lives under os.tmpdir(); every child gets its own env; nothing here touches the live tree.
// Zero-dep (node:test + built-ins), testing.md: every spawn passes `timeout`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDistChangelog } from './dist-changelog.mjs';
import { gitEnv } from './git-env.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCES = ['scripts/lib/dist-changelog.mjs', 'scripts/verify.mjs'];
const POSIX = process.platform !== 'win32';
const CHILD_TIMEOUT_MS = 180000;

// Every `spawnSync('git'` call in a source, paired with the text of its whole argument list. A call without a `timeout:` key is a finding.
function gitSpawns(src) {
  const out = [];
  const re = /spawnSync\(\s*'git'/g;
  let m;
  while ((m = re.exec(src))) {
    const open = src.indexOf('(', m.index);
    let depth = 0;
    let end = -1;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, call: src.slice(m.index, end + 1) });
  }
  return out;
}

test('every git spawn in the gate and installer sources passes a timeout (static, every OS)', () => {
  for (const rel of SOURCES) {
    const spawns = gitSpawns(fs.readFileSync(path.join(repo, rel), 'utf8'));
    assert.ok(spawns.length > 0, `${rel}: the scan must find its git spawns (a scan that finds none proves nothing)`);
    const bare = spawns.filter((s) => !/\btimeout\s*:/.test(s.call)).map((s) => s.line);
    assert.deepEqual(bare, [], `${rel}: git spawn(s) with no timeout at line(s) ${bare.join(', ')}`);
  }
});

function sandbox(t, prefix) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

// A `git` that kills itself with SIGTERM: the same result shape a deadline kill gives (status null, signal set, no stdout).
function fakeGitFolder(t) {
  const dir = sandbox(t, 'cm-gitdl-');
  const git = path.join(dir, 'git');
  fs.writeFileSync(git, '#!/bin/sh\nkill -TERM $$\n');
  fs.chmodSync(git, 0o755);
  return dir;
}

function pathWithFakeGitFirst(dir) {
  return dir + path.delimiter + process.env.PATH;
}

test('checkDistChangelog: a git that is killed is a FAIL naming the cause, never a SKIP and never a clean bill', (t) => {
  if (!POSIX) { t.skip('a POSIX shell script stands in for git; this platform cannot run it as `git`. The static scan above is the witness here.'); return; }
  const fake = fakeGitFolder(t);
  const found = withPath(pathWithFakeGitFirst(fake), () => checkDistChangelog(fake));
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].level, 'FAIL', `a killed git must not read as a skip: ${JSON.stringify(found)}`);
  assert.match(found[0].msg, /did not answer \(killed by SIGTERM\)/);
});

function withPath(value, fn) {
  const prev = process.env.PATH;
  process.env.PATH = value;
  try { return fn(); } finally { process.env.PATH = prev; }
}

test('verify.mjs: a killed git ls-files is a FAIL naming the cause, never the "git unavailable" skip', (t) => {
  if (!POSIX) { t.skip('a POSIX shell script stands in for git; this platform cannot run it as `git`. The static scan above is the witness here.'); return; }
  const fake = fakeGitFolder(t);
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'verify.mjs')], {
    cwd: repo, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS,
    env: { ...process.env, PATH: pathWithFakeGitFirst(fake) },
  });
  const out = r.stdout + r.stderr;
  assert.match(out, /FAIL pointer check: git ls-files did not answer \(killed by SIGTERM\)/, out.slice(-2000));
  assert.doesNotMatch(out, /git unavailable/, 'a killed git is not an absent git');
  assert.notEqual(r.status, 0, 'the gate is red when git did not answer');
});


// r30a i84 F1: an unrunnable `git` as the ONLY one on PATH is a spawn error that is not ENOENT (EFTYPE on Windows, EACCES on POSIX)
// with no signal. It reaches the ERROR half of each "did not answer" guard, which the self-killing fake (a signal, no error) never does.
function unrunnableGitFolder(t) {
  const dir = sandbox(t, 'cm-gitbad-');
  const git = path.join(dir, process.platform === 'win32' ? 'git.exe' : 'git');
  fs.writeFileSync(git, '');
  if (process.platform !== 'win32') fs.chmodSync(git, 0o644);
  return dir;
}
const SPAWN_ERROR = /did not answer \((EFTYPE|EACCES|UNKNOWN)\)/;

// A copy of the environment with PATH replaced. Windows keeps `Path` and `PATH` as one name in process.env, but a spread copy keeps the
// original spelling, so both keys would reach the child: the old one wins and the real git answers. Every key that folds to PATH goes.
function envWithPath(value) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  env.PATH = value;
  return env;
}

test('checkDistChangelog: an unrunnable git (a spawn error, no signal) is a FAIL naming it, never the "git is unavailable" SKIP', (t) => {
  const bad = unrunnableGitFolder(t);
  const found = withPath(bad, () => checkDistChangelog(bad));
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].level, 'FAIL', JSON.stringify(found));
  assert.match(found[0].msg, SPAWN_ERROR);
});

test('verify.mjs: an unrunnable git ls-files is a FAIL naming it, never the "git unavailable" skip', (t) => {
  const bad = unrunnableGitFolder(t);
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'verify.mjs')], {
    cwd: repo, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, env: envWithPath(bad),
  });
  const out = r.stdout + r.stderr;
  assert.match(out, /FAIL pointer check: git ls-files did not answer \((EFTYPE|EACCES|UNKNOWN)\)/, out.slice(-2000));
  assert.doesNotMatch(out, /git unavailable/);
  assert.notEqual(r.status, 0);
});


test('checkDistChangelog: a git killed while it lists the tags is a FAIL naming the tag read, never the "no version tag" SKIP', (t) => {
  if (!POSIX) { t.skip('a POSIX shell script stands in for git; this platform cannot run it as `git`. CI owes this leg.'); return; }
  const dir = sandbox(t, 'cm-gitdl-tag-');
  const git = path.join(dir, 'git');
  // answers the repository probe, then dies on the tag read
  fs.writeFileSync(git, '#!/bin/sh\ncase "$1" in rev-parse) echo true ;; *) kill -TERM $$ ;; esac\n');
  fs.chmodSync(git, 0o755);
  const found = withPath(pathWithFakeGitFirst(dir), () => checkDistChangelog(dir));
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].level, 'FAIL', JSON.stringify(found));
  assert.match(found[0].msg, /did not answer \(killed by SIGTERM\) when asked for the last tag/);
});


// A child environment from scratch for the REAL git steps: nothing from the host's GIT_* family or the user's profile.
function childGitEnv(sb) {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: sb,
    USERPROFILE: sb,
    TEMP: sb,
    TMP: sb,
    TMPDIR: sb,
    GIT_CEILING_DIRECTORIES: path.dirname(sb),
  };
}
