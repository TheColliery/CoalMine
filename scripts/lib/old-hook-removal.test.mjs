// The installer and the config step remove a git hook CoalMine wrote and put back a backup it recorded; they
// never write a git hook, read git for one, or touch a hooks folder other than the repository's own.
// Every run points HOME and USERPROFILE at a made-up home inside a temp folder of this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { oldHook, OLD_HEADER_ONLY_HOOK } from './old-hook-fixture.mjs';
import { gitEnv } from './git-env.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL = path.join(REPO, 'scripts', 'install.mjs');
const CONFIGURE = path.join(REPO, 'scripts', 'configure.mjs');
const USER_HOOK = '#!/bin/sh\necho "the user\'s own hook"\nexit 0\n';
const W1 = /removed the git hook an earlier CoalMine installed: pre-commit\. CoalMine installs no git hook any more\./;
const W2 = /put back your own git hook, which an earlier CoalMine had set aside: pre-commit\./;
const W3 = /Only this repository's own hooks folder was looked at\./;
const RECORDER = `const fs = require('fs'); const cp = require('child_process');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = cp[name];
  cp[name] = function recorded(...args) { fs.appendFileSync(process.env.REC_LOG, name + ' ' + String(args[0]) + '\\n'); return original.apply(this, args); };
}
require('module').syncBuiltinESMExports();
`;

const fwd = (p) => p.split(path.sep).join('/');
const read = (file) => fs.readFileSync(file);
const same = (file, bytes) => fs.existsSync(file) && read(file).equals(bytes);
const count = (text, re) => text.split(/\r?\n/).filter((l) => re.test(l)).length;
// git's blob id of some bytes, computed here from the definition, never from the code under test
const blobId = (bytes, algo = 'sha1') => createHash(algo).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const snapshot = (dir) => (fs.existsSync(dir) ? Object.fromEntries(fs.readdirSync(dir).sort().map((n) => [n, read(path.join(dir, n)).toString('hex')])) : null);

function sandbox(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-oh-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sb = { root, home: path.join(root, 'home'), project: path.join(root, 'project') };
  fs.mkdirSync(sb.home);
  fs.mkdirSync(sb.project);
  return sb;
}

function envFor(sb, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_') && k !== 'CLAUDE_PROJECT_DIR') env[k] = v;
  return Object.assign(env, {
    HOME: sb.home, USERPROFILE: sb.home, TEMP: sb.root, TMP: sb.root, TMPDIR: sb.root, XDG_CONFIG_HOME: path.join(sb.home, '.config'),
    GIT_CONFIG_GLOBAL: path.join(sb.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: sb.root,
  }, extra);
}

function git(sb, cwd, args) {
  const r = spawnSync('git', args, { cwd, env: gitEnv(sb.root), encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function initRepo(sb, dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(sb, dir, ['init', '-q']);
}

function commit(sb, dir) {
  git(sb, dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
}

function writeFile(file, bytes, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  if (mode !== undefined) fs.chmodSync(file, mode);
}

function run(sb, script, args, { cwd = sb.project, nodeArgs = [], env = {} } = {}) {
  return spawnSync(process.execPath, [...nodeArgs, script, ...args], { cwd, env: envFor(sb, env), encoding: 'utf8', timeout: 120000 });
}

const install = (sb, opts) => run(sb, INSTALL, ['antigravity'], opts);
const uninstall = (sb, opts) => run(sb, INSTALL, ['--uninstall', 'antigravity'], opts);

// The static import closure of the two scripts, walked from the files.
function importClosure() {
  const seen = new Set();
  const todo = [INSTALL, CONFIGURE];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^\s*import\s[^'"\n]*?from\s+['"](\.[^'"]+)['"]|^\s*import\s+['"](\.[^'"]+)['"]/gm)) {
      const target = path.resolve(path.dirname(file), m[1] || m[2]);
      if (fs.existsSync(target)) todo.push(target);
    }
  }
  return [...seen];
}

test('R1: the install and configure scripts import no module that starts a program', () => {
  const closure = importClosure();
  const starts = closure.filter((f) => /from\s+['"](?:node:)?child_process['"]/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(starts.map((f) => path.relative(REPO, f)), []);
  assert.ok(closure.length >= 10, `the import closure holds ${closure.length} files, fewer than 10`);
});

test('R2: the install, all, uninstall and config move start no program', (t) => {
  const sb = sandbox(t);
  const rec = path.join(sb.root, 'recorder.cjs');
  const log = path.join(sb.root, 'calls.log');
  fs.writeFileSync(rec, RECORDER);
  initRepo(sb, sb.project);
  fs.mkdirSync(path.join(sb.project, '.agents'));
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
  const recorded = { nodeArgs: ['--require', rec], env: { REC_LOG: log } };
  const cases = {
    install: () => install(sb, recorded),
    all: () => run(sb, INSTALL, ['all'], recorded),
    uninstall: () => uninstall(sb, recorded),
    configMove: () => { writeFile(path.join(sb.project, '.coalmine.json'), '{}\n'); return run(sb, CONFIGURE, ['--language', 'en'], recorded); },
  };
  for (const [name, go] of Object.entries(cases)) {
    fs.rmSync(log, { force: true });
    const r = go();
    assert.equal(r.status, 0, `${name} failed: ${r.stdout}${r.stderr}`);
    assert.equal(calls(), 0, `${name} started a program`);
  }
  const control = path.join(sb.root, 'control.cjs');
  fs.writeFileSync(control, `require('child_process').spawnSync(process.execPath, ['-e', '0']);\n`);
  fs.rmSync(log, { force: true });
  run(sb, control, [], recorded);
  assert.ok(calls() >= 1, 'the control child was not recorded');
});

test('R3: a first install in a plain repository writes no git hook', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hooks = path.join(sb.project, '.git', 'hooks');
  const before = snapshot(hooks);
  const r = install(sb);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshot(hooks), before);
  assert.doesNotMatch(r.stdout, /git hook/);
  assert.doesNotMatch(r.stdout, /Only this repository's own hooks folder was looked at/, 'the folder note is printed on a first install with nothing to say');
});

test('R4: a hook in a core.hooksPath folder outside the project is never touched', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const outside = path.join(sb.root, 'shared-hooks');
  const file = path.join(outside, 'pre-commit');
  writeFile(file, oldHook('pre-commit', ''), 0o755);
  git(sb, sb.project, ['config', 'core.hooksPath', fwd(outside)]);
  const bytes = read(file);
  const r1 = uninstall(sb);
  assert.ok(same(file, bytes), 'uninstall changed the hook outside the project');
  assert.match(r1.stdout, W3);
  install(sb);
  assert.ok(same(file, bytes), 'install changed the hook outside the project');
});

test('R5: a hook in a core.hooksPath folder inside the project, untracked, is never touched', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const inside = path.join(sb.project, 'hooks-plain');
  const file = path.join(inside, 'pre-commit');
  writeFile(file, oldHook('pre-commit', ''), 0o755);
  git(sb, sb.project, ['config', 'core.hooksPath', fwd(inside)]);
  const bytes = read(file);
  const r = uninstall(sb);
  assert.ok(same(file, bytes), 'uninstall changed an untracked hook in the core.hooksPath folder');
  assert.match(r.stdout, W3);
  install(sb);
  assert.ok(same(file, bytes), 'install changed the hook in the core.hooksPath folder');
});

const SHAPE_LINE = /CoalMine looked for no git hook here: this project's \.git is not a plain folder\./;
const EXPECTED_SHAPE = "  CoalMine looked for no git hook here: this project's .git is not a plain folder. An old hook stays there and goes on working until you remove it by hand. One from before v3.21.2 runs the project's own scripts and not your hook (see 3.21.2). Look in the folder git reads for pre-commit and pre-push: a file whose second line starts \"# CoalMine pre-commit hook\" or \"# CoalMine pre-push hook\" came from CoalMine. Read it, delete it if you added nothing to it, and if <hook>.pre-coalmine stands beside it, that is your own hook: rename it back.";
const RAN_RE = /It ran this project's scripts\/test\.mjs and scripts\/verify\.mjs before each commit/;
const KEPT_LINE = /\[kept\] pre-commit: .+ names CoalMine but is not exactly what CoalMine wrote, so it is left; read it, and delete it if you do not need it\./;
const PAIR_LINE = /move .*pre-commit\.pre-coalmine over .*pre-commit if it is your hook, or delete both; until then the old hook stops every commit/;
// Only a refused link is marked: a failure anywhere else in a set-up stays an error.
const junction = (target, link) => {
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (e) { if (['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(e.code)) { const x = new Error('link refused'); x.linkRefused = true; x.code = e.code; throw x; } throw e; }
};

// Shapes of the repository entry that git does not read as this project's own hooks folder. Each returns the
// folder to run in and the hook files that must not change.
const SHAPES = {
  'a linked worktree': (sb) => {
    const main = sb.project;
    initRepo(sb, main);
    commit(sb, main);
    const wt = path.join(sb.root, 'wt');
    git(sb, main, ['worktree', 'add', '-q', wt, '-b', 'wt-shape']);
    return { cwd: wt, watch: [path.join(main, '.git', 'hooks', 'pre-commit'), path.join(main, '.git', 'worktrees', 'wt', 'hooks', 'pre-commit')] };
  },
  'a linked worktree with relative paths': (sb) => {
    const main = sb.project;
    initRepo(sb, main);
    commit(sb, main);
    const wt = path.join(sb.root, 'wtr');
    git(sb, main, ['worktree', 'add', '-q', wt, '-b', 'wtr-shape']);
    const admin = path.join(main, '.git', 'worktrees', 'wtr');
    // git writes these two files read-only on Windows: remove each before it is written by hand
    fs.rmSync(path.join(wt, '.git'), { force: true });
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ' + fwd(path.relative(wt, admin)) + '\n');
    fs.rmSync(path.join(admin, 'gitdir'), { force: true });
    fs.writeFileSync(path.join(admin, 'gitdir'), fwd(path.relative(admin, path.join(wt, '.git'))) + '\n');
    return { cwd: wt, watch: [path.join(main, '.git', 'hooks', 'pre-commit'), path.join(admin, 'hooks', 'pre-commit')] };
  },
  'a linked worktree that was moved': (sb) => {
    const main = sb.project;
    initRepo(sb, main);
    commit(sb, main);
    const wt = path.join(sb.root, 'wt');
    git(sb, main, ['worktree', 'add', '-q', wt, '-b', 'wt-moved']);
    const moved = path.join(sb.root, 'wt-moved');
    git(sb, main, ['worktree', 'move', wt, moved]);
    return { cwd: moved, watch: [path.join(main, '.git', 'hooks', 'pre-commit'), path.join(main, '.git', 'worktrees', 'wt', 'hooks', 'pre-commit')] };
  },
  'a submodule': (sb) => {
    const main = sb.project;
    initRepo(sb, main);
    commit(sb, main);
    const lib = path.join(sb.root, 'lib');
    initRepo(sb, lib);
    commit(sb, lib);
    git(sb, main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', fwd(lib), 'sub']);
    return { cwd: path.join(main, 'sub'), watch: [path.join(main, '.git', 'modules', 'sub', 'hooks', 'pre-commit')] };
  },
  'a separate git folder': (sb) => {
    const gd = path.join(sb.root, 'gd');
    git(sb, sb.root, ['init', '-q', '--separate-git-dir', gd, 'project']);
    return { cwd: sb.project, watch: [path.join(gd, 'hooks', 'pre-commit')] };
  },
  'a .git file that names a repository which does not name it back': (sb) => {
    const other = path.join(sb.root, 'other');
    initRepo(sb, other);
    fs.writeFileSync(path.join(sb.project, '.git'), `gitdir: ${fwd(path.join(other, '.git'))}\n`);
    return { cwd: sb.project, watch: [path.join(other, '.git', 'hooks', 'pre-commit')] };
  },
  'a .git file whose admin folder names another common dir': (sb) => {
    const other = path.join(sb.root, 'other');
    initRepo(sb, other);
    const admin = path.join(sb.project, 'sub-admin');
    fs.mkdirSync(admin);
    fs.writeFileSync(path.join(admin, 'gitdir'), `${fwd(path.join(sb.project, '.git'))}\n`);
    fs.writeFileSync(path.join(admin, 'commondir'), `${fwd(path.join(other, '.git'))}\n`);
    fs.writeFileSync(path.join(sb.project, '.git'), `gitdir: ${fwd(admin)}\n`);
    return { cwd: sb.project, watch: [path.join(other, '.git', 'hooks', 'pre-commit')] };
  },
  'a .git that is a junction to another repository': (sb) => {
    const other = path.join(sb.root, 'other');
    initRepo(sb, other);
    junction(path.join(other, '.git'), path.join(sb.project, '.git'));
    return { cwd: sb.project, watch: [path.join(other, '.git', 'hooks', 'pre-commit')] };
  },
  'a hooks folder that is a junction': (sb) => {
    initRepo(sb, sb.project);
    const outside = path.join(sb.root, 'outside-hooks');
    fs.mkdirSync(outside);
    const hooks = path.join(sb.project, '.git', 'hooks');
    fs.rmSync(hooks, { recursive: true, force: true });
    junction(outside, hooks);
    return { cwd: sb.project, watch: [path.join(outside, 'pre-commit')] };
  },
};

for (const [name, build] of Object.entries(SHAPES)) {
  test(`not followed: ${name} is named by one sentence, and no file in any hooks folder changes`, (t) => {
    const sb = sandbox(t);
    let built;
    try { built = build(sb); }
    catch (e) { if (e.linkRefused) { t.skip(`no folder link can be made here: ${e.code}`); return; } throw e; }
    const { cwd, watch } = built;
    for (const f of watch) writeFile(f, oldHook('pre-commit', ''), 0o755);
    const bytes = watch.map((f) => read(f));
    for (const go of [install, uninstall]) {
      const r = go(sb, { cwd });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.equal(r.stdout.split(/\r?\n/).filter((l) => l === EXPECTED_SHAPE).length, 1, 'the sentence is not printed once, letter for letter');
      watch.forEach((f, i) => assert.ok(same(f, bytes[i]), `${f} changed`));
    }
  });
}

test('a hook that names CoalMine but is not exactly a text CoalMine wrote is kept and named, and its exit code does not change', (t) => {
  const texts = {
    'a comment that names CoalMine': '#!/bin/sh\n# CoalMine is used in this project\nexit 0\n',
    'one line added to ours': oldHook('pre-commit', '') + 'echo extra\n',
    'one line changed in ours': oldHook('pre-commit', '').slice(0, -1) + ' # edited\n',
    'ours with CRLF line ends': oldHook('pre-commit', '').replace(/\n/g, '\r\n'),
  };
  for (const [label, text] of Object.entries(texts)) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    writeFile(hook, text, 0o755);
    const bytes = read(hook);
    for (const go of [install, uninstall]) {
      const r = go(sb);
      assert.equal(r.status, 0, `${label}: ${r.stdout}${r.stderr}`);
      assert.ok(same(hook, bytes), `${label}: the hook changed`);
      assert.equal(count(r.stdout + r.stderr, KEPT_LINE), 1, `${label}: the kept line is not printed once`);
    }
  }
});

test('a recorded backup that names CoalMine in a comment is put back, not discarded', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const user = Buffer.from('#!/bin/sh\n# CoalMine is used in this project\nexit 0\n');
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, oldHook('pre-commit', blobId(user)), 0o755);
  writeFile(`${hook}.pre-coalmine`, user, 0o750);
  const r = install(sb);
  assert.ok(same(hook, user), 'the backup was not put back');
  assert.equal(count(r.stdout, W2), 1);
});

test('a backup that is one of our texts, with no hook of ours to restore over, is discarded as stale', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(`${hook}.pre-coalmine`, oldHook('pre-commit', ''), 0o750);
  const r = install(sb);
  assert.equal(fs.existsSync(`${hook}.pre-coalmine`), false, 'the stale backup is still there');
  assert.equal(fs.existsSync(hook), false, 'a hook was written');
  assert.match(r.stdout, /discarded stale CoalMine backup: pre-commit\.pre-coalmine/);
});

test('a backup that is not the one recorded, beside our hook, stays, and the line says how to end it', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  const backup = `${hook}.pre-coalmine`;
  const edited = Buffer.from(oldHook('pre-commit', '') + 'echo mine\n');
  writeFile(hook, oldHook('pre-commit', blobId(Buffer.from(oldHook('pre-commit', '')))), 0o755);
  writeFile(backup, edited, 0o750);
  const hookBytes = read(hook);
  const r = install(sb);
  assert.ok(same(backup, edited), 'the backup changed');
  assert.ok(same(hook, hookBytes), 'the hook changed');
  assert.equal(count(r.stdout + r.stderr, PAIR_LINE), 1, 'the line that says how to end it is not printed once');
});

test('an old hook that is read-only is refused at install and at uninstall, and nothing changes', (t) => {
  for (const go of [install, uninstall]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    writeFile(hook, oldHook('pre-commit', ''), 0o444);
    const bytes = read(hook);
    const r = go(sb);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(same(hook, bytes), 'the read-only hook changed');
    assert.match(r.stdout + r.stderr, /refus/i);
  }
});

test('all removes an old hook too, once, with its line', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  fs.mkdirSync(path.join(sb.project, '.agents'));
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, oldHook('pre-commit', ''), 0o755);
  const r = run(sb, INSTALL, ['all']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(hook), false, 'all left the old hook');
  assert.equal(count(r.stdout, W1), 1);
});

test('the list holds whole texts only: a prefix of one of ours, or ours with a line added, is not one of ours', async (t) => {
  const { isOldCoalMineHook } = await import('./old-hook-texts.mjs');
  assert.equal(isOldCoalMineHook(oldHook('pre-commit', '')), true);
  assert.equal(isOldCoalMineHook(oldHook('pre-commit', '') + 'echo x\n'), false);
  assert.equal(isOldCoalMineHook(oldHook('pre-commit', '').slice(0, 40)), false);
});

test('a hook with CoalMine\'s header and a body no version wrote is kept and named', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, OLD_HEADER_ONLY_HOOK, 0o755);
  const bytes = read(hook);
  const r = uninstall(sb);
  assert.ok(same(hook, bytes), 'the header-only hook changed');
  assert.equal(count(r.stdout + r.stderr, KEPT_LINE), 1);
});

test('all with no agent folder still takes away an old hook of this project', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, oldHook('pre-commit', ''), 0o755);
  const r = run(sb, INSTALL, ['all']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(hook), false, 'all with no agent folder left the old hook');
});

test('uninstall that is refused at its skills folder still takes away an old hook of this project', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const outside = path.join(sb.root, 'outside-agents');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(sb.project, '.agents'));
  try { junction(outside, path.join(sb.project, '.agents', 'skills')); }
  catch (e) { if (e.linkRefused) { t.skip(`no folder link can be made here: ${e.code}`); return; } throw e; }
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, oldHook('pre-commit', ''), 0o755);
  const r = uninstall(sb);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.existsSync(hook), false, 'a refused skills folder left the old hook');
});

test('all with no agent folder keeps the failure of the hook step as its exit code', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, oldHook('pre-commit', ''), 0o755);
  fs.mkdirSync(hook + '.pre-coalmine');
  const r = run(sb, INSTALL, ['all']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('a kept backup with no hook beside it says to move it to the hook\'s place or delete it, and names no old hook', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  const backup = hook + '.pre-coalmine';
  const edited = Buffer.from(oldHook('pre-commit', '') + 'echo mine\n');
  writeFile(backup, edited, 0o750);
  const r = install(sb);
  assert.ok(same(backup, edited), 'the backup changed');
  assert.equal(fs.existsSync(hook), false, 'a hook was written');
  assert.equal(count(r.stdout + r.stderr, /To finish: move it to .* if it is your hook, or delete it\./), 1);
  assert.doesNotMatch(r.stdout + r.stderr, /stops every/);
});

test('a kept backup beside an older hook of ours: the hook is taken away, and no line says commits stop', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  const v200 = '#!/bin/sh\n# CoalMine pre-commit hook\nif [ -f scripts/verify.mjs ]; then\n  node scripts/verify.mjs\n  exit $?\nfi\nexit 0\n';
  writeFile(hook, v200, 0o755);
  writeFile(hook + '.pre-coalmine', Buffer.from(v200 + 'echo mine\n'), 0o750);
  const r = install(sb);
  assert.equal(fs.existsSync(hook), false, 'the older hook is still there');
  assert.equal(count(r.stdout + r.stderr, /To finish: move it to .* if it is your hook, or delete it\./), 1);
  assert.doesNotMatch(r.stdout + r.stderr, /stops every/);
});

test('the v2.0.0 hook text is taken away at install and at uninstall', (t) => {
  const v200 = '#!/bin/sh\n# CoalMine pre-commit hook\nif [ -f scripts/verify.mjs ]; then\n  node scripts/verify.mjs\n  exit $?\nfi\nexit 0\n';
  for (const go of [install, uninstall]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    writeFile(hook, v200, 0o755);
    const r = go(sb);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.existsSync(hook), false, 'the v2.0.0 hook is still there');
    assert.equal(count(r.stdout, W1), 1);
    assert.equal(count(r.stdout, RAN_RE), 1, 'the run line is not printed once');
  }
});

test('the v3.21.2 hook text is taken away at install; with a backup beside it both stay and no line says commits stop', (t) => {
  const v3212 = ['#!/bin/sh', '# CoalMine pre-commit hook', '# Generated by CoalMine', '# Runs the hook this one replaced (kept beside it as <hook>.pre-coalmine), if any, and nothing else.', "# CoalMine's own repo gate belongs to CoalMine's repo and is never copied into yours.", 'prev="$0.pre-coalmine"', 'if [ -x "$prev" ]; then exec "$prev" "$@"; fi', 'exit 0'].join('\n') + '\n';
  let sb = sandbox(t);
  initRepo(sb, sb.project);
  let hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook, v3212, 0o755);
  let r = install(sb);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(hook), false, 'the v3.21.2 hook is still there');
  sb = sandbox(t);
  initRepo(sb, sb.project);
  hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  const backup = Buffer.from(v3212 + 'echo mine\n');
  writeFile(hook, v3212, 0o755);
  writeFile(hook + '.pre-coalmine', backup, 0o750);
  const hookBytes = read(hook);
  r = install(sb);
  assert.ok(same(hook, hookBytes), 'the hook changed');
  assert.ok(same(hook + '.pre-coalmine', backup), 'the backup changed');
  assert.doesNotMatch(r.stdout + r.stderr, /stops every/);
  assert.equal(count(r.stdout + r.stderr, /To finish: move .* if it is your hook, or delete both\./), 1);
});

test('a backup alone, kept, names no old hook', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  writeFile(hook + '.pre-coalmine', Buffer.from(oldHook('pre-commit', '') + 'echo mine\n'), 0o750);
  const r = install(sb);
  assert.doesNotMatch((r.stdout + r.stderr).split('\n').filter((l) => l.includes('[kept]')).join('\n'), /old hook/);
  assert.doesNotMatch(r.stdout + r.stderr, /stops every/);
});

test('a CoalMine header after the user\'s first six lines is left as it is, with no line', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
  const user = ['# one', '# two', '# three', '# four', '# five', '# six'].join('\n') + '\n';
  writeFile(hook, user + oldHook('pre-commit', ''), 0o755);
  const bytes = read(hook);
  for (const go of [install, uninstall]) {
    const r = go(sb);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(same(hook, bytes), 'the hook changed');
    assert.equal(count(r.stdout + r.stderr, KEPT_LINE), 0, 'a kept line is printed');
  }
});

test('the list holds 36 texts: one for each version row the reviewer recorded', async () => {
  const { LIST_SIZE } = await import('./old-hook-texts.mjs');
  assert.equal(LIST_SIZE, 36);
});

test('the 3.28.21 text is taken away and prints no run line', (t) => {
  for (const go of [install, uninstall]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    writeFile(hook, oldHook('pre-commit', ''), 0o755);
    const r = go(sb);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.existsSync(hook), false, 'the 3.28.21 hook is still there');
    assert.equal(count(r.stdout, RAN_RE), 0, 'the run line is printed for a text from v3.21.2 on');
  }
});

const V200_TEXT = '#!/bin/sh\n# CoalMine pre-commit hook\nif [ -f scripts/verify.mjs ]; then\n  node scripts/verify.mjs\n  exit $?\nfi\nexit 0\n';
const V3212_TEXT = ['#!/bin/sh', '# CoalMine pre-commit hook', '# Generated by CoalMine', '# Runs the hook this one replaced (kept beside it as <hook>.pre-coalmine), if any, and nothing else.', "# CoalMine's own repo gate belongs to CoalMine's repo and is never copied into yours.", 'prev="$0.pre-coalmine"', 'if [ -x "$prev" ]; then exec "$prev" "$@"; fi', 'exit 0'].join('\n') + '\n';

test('an old text from before v3.21.2 with an unrecorded backup: the hook is taken away, the backup stays, and the lines say so', (t) => {
  for (const go of [install, uninstall]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    const backup = Buffer.from('#!/bin/sh\necho mine\n');
    writeFile(hook, V200_TEXT, 0o755);
    writeFile(hook + '.pre-coalmine', backup, 0o750);
    const r = go(sb);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(fs.existsSync(hook), false, 'the v2.0.0 hook is still there');
    assert.ok(same(hook + '.pre-coalmine', backup), 'the backup changed');
    assert.equal(count(r.stdout, W1), 1, 'W1 is not printed once');
    assert.equal(count(r.stdout + r.stderr, /\[kept\] pre-commit: .* is not the backup CoalMine recorded/), 1, 'the kept line is not printed once');
    assert.equal(count(r.stdout, RAN_RE), 1, 'the run line is not printed once');
  }
});

test('its twin with the v3.21.2 text: both files stay, exit 1, no removal line and no run line', (t) => {
  for (const go of [install, uninstall]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const hook = path.join(sb.project, '.git', 'hooks', 'pre-commit');
    const backup = Buffer.from('#!/bin/sh\necho mine\n');
    writeFile(hook, V3212_TEXT, 0o755);
    writeFile(hook + '.pre-coalmine', backup, 0o750);
    const bytes = read(hook);
    const r = go(sb);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(same(hook, bytes), 'the v3.21.2 hook changed');
    assert.ok(same(hook + '.pre-coalmine', backup), 'the backup changed');
    assert.equal(count(r.stdout, W1), 0, 'W1 is printed');
    assert.equal(count(r.stdout, RAN_RE), 0, 'the run line is printed');
  }
});

test('an install over another version says where to look when git reads the hooks from another folder; the next one is quiet', (t) => {
  const sb = sandbox(t);
  initRepo(sb, sb.project);
  const file = path.join(sb.project, 'hooks-plain', 'pre-commit');
  writeFile(file, V200_TEXT, 0o755);
  git(sb, sb.project, ['config', 'core.hooksPath', 'hooks-plain']);
  const first = install(sb);
  assert.doesNotMatch(first.stdout, W3, 'the note is printed at a first install');
  const record = path.join(sb.project, '.agents', 'skills', '.coalmine-manifest.json');
  const m = JSON.parse(fs.readFileSync(record, 'utf8'));
  fs.writeFileSync(record, JSON.stringify({ ...m, version: '3.28.21' }));
  const second = install(sb);
  assert.equal(count(second.stdout, W3), 1, 'an install over 3.28.21 does not print the note');
  assert.match(second.stdout, /One from before v3\.21\.2 runs the project's own scripts and not your hook \(see 3\.21\.2\)\./);
  assert.equal(read(file).toString('utf8'), V200_TEXT, 'the hook changed');
  assert.doesNotMatch(install(sb).stdout, W3, 'the note is printed again at the same version');
});

test('an install over a record that cannot be read, or that names no version, says where to look when git reads the hooks from another folder', (t) => {
  for (const damage of [
    () => '{ broken',
    (m) => { const { version, ...rest } = m; return JSON.stringify(rest); },
  ]) {
    const sb = sandbox(t);
    initRepo(sb, sb.project);
    const file = path.join(sb.project, 'hooks-plain', 'pre-commit');
    writeFile(file, V200_TEXT, 0o755);
    git(sb, sb.project, ['config', 'core.hooksPath', 'hooks-plain']);
    install(sb);
    const record = path.join(sb.project, '.agents', 'skills', '.coalmine-manifest.json');
    const m = JSON.parse(fs.readFileSync(record, 'utf8'));
    fs.writeFileSync(record, damage(m));
    const second = install(sb);
    assert.equal(count(second.stdout, W3), 1, 'the note is not printed once');
    assert.equal(read(file).toString('utf8'), V200_TEXT, 'the hook changed');
  }
});
