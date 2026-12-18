// The owner rule of the project walk (lib/project-root.js): a .git above the start folder, outside home, marks
// the project only when the runner owns both that folder and its .git. The cells here call the walk in process.
// Most stand in for the two owner reads with an inline copy of the stand-in below, so every uid is a fixture; the real-owner
// cells read the real owners and say where they can run. The file imports only node builtins and ./project-root.js.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findMarkedRoot, physical, ownedByRunner } = require('./project-root.js');

const RUNNER = 1000;
const OTHER = 2000;

// The owner stand-in, inline on purpose: this file imports only node builtins and ./project-root.js, so it travels
// as one file.
// Replaces process.getuid and fs.lstatSync for one cell; returns the restore function. A decision of 'throw' fails the lstat.
function install(fsMod, { runner = RUNNER, owner, hasGetuid = true }) {
  const realGetuid = process.getuid;
  const realLstat = fsMod.lstatSync;
  process.getuid = hasGetuid ? () => runner : undefined;
  fsMod.lstatSync = function lstatSync(p, ...rest) {
    const uid = owner(p);
    if (uid === 'throw') {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    }
    const st = realLstat.call(fsMod, p, ...rest);
    if (!st) return st;
    const copy = Object.create(st);
    // The type follows the stats the real call returned: a {bigint: true} read gets a BigInt uid.
    copy.uid = typeof st.uid === 'bigint' ? BigInt(uid) : uid;
    return copy;
  };
  return function restore() {
    process.getuid = realGetuid;
    fsMod.lstatSync = realLstat;
  };
}

// Applies the stand-in to one cell and restores it in t.after. Returns the list of paths whose owner was read.
function standIn(t, opts = {}) {
  const reads = [];
  const pick = opts.owner || (() => (opts.runner === undefined ? RUNNER : opts.runner));
  t.after(install(fs, {
    runner: opts.runner,
    hasGetuid: opts.hasGetuid,
    owner: (p) => {
      reads.push(p);
      return pick(p);
    },
  }));
  return { reads };
}

// base/ is outside home; base/outer/start is the start folder. Nothing above base holds a .git.
function layout(t) {
  const base = physical(fs.mkdtempSync(path.join(os.tmpdir(), 'project-root-owner-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const outer = path.join(base, 'outer');
  const start = path.join(outer, 'start');
  fs.mkdirSync(home);
  fs.mkdirSync(outer);
  fs.mkdirSync(start);
  return { base, home, outer, start };
}

const noMarker = () => false;

test('a .git above the start folder marks the project when the runner owns the folder and the .git', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t);
  assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
});

test('a .git another account owns does not mark the project, though the folder is the runner\'s', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: (p) => (p === path.join(outer, '.git') ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('a folder another account owns does not mark the project, though its .git is the runner\'s', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: (p) => (p === outer ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('a .git and folder that cannot be read do not mark the project', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: (p) => (p === path.join(outer, '.git') || p === outer ? 'throw' : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('with no getuid, a .git above the start folder does not mark the project', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { hasGetuid: false });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
  assert.strictEqual(ownedByRunner(outer), false);
});

test('with no getuid, the start folder\'s own .git still marks the project', (t) => {
  const { home, start } = layout(t);
  fs.mkdirSync(path.join(start, '.git'));
  standIn(t, { hasGetuid: false });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), start);
});

test('the start folder\'s own .git marks the project even when another account owns it', (t) => {
  const { home, start } = layout(t);
  fs.mkdirSync(path.join(start, '.git'));
  standIn(t, { owner: (p) => (p === path.join(start, '.git') ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), start);
});

test('a nearer .git another account owns is passed over for a further one the runner owns', (t) => {
  const { home, base, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  fs.mkdirSync(path.join(base, '.git'));
  standIn(t, { owner: (p) => (p === path.join(outer, '.git') || p === outer ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), base);
});

test('when the runner is root, a .git and folder of uid 0 mark the project', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { runner: 0 });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
});

test('when the runner is root, a .git of uid 1000 does not mark the project', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { runner: 0, owner: (p) => (p === path.join(outer, '.git') ? RUNNER : 0) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('when the runner is 1000, a .git and folder of uid 0 do not mark the project', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { runner: RUNNER, owner: (p) => (p === path.join(outer, '.git') || p === outer ? 0 : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('a filesystem that gives one uid to everything marks the project when that uid is the runner\'s', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { runner: RUNNER, owner: () => RUNNER });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
});

test('a filesystem that gives one uid to everything does not mark the project when that uid is another\'s', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { runner: RUNNER, owner: () => OTHER });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('a .git that is a link is judged by the link\'s own owner, not its target\'s', (t) => {
  const { home, outer, start, base } = layout(t);
  const target = path.join(base, 'elsewhere-git');
  fs.mkdirSync(target);
  const link = path.join(outer, '.git');
  try {
    fs.symlinkSync(target, link, 'junction');
  } catch (err) {
    t.skip('no link can be made on this volume: ' + err.code);
    return;
  }
  standIn(t, { owner: (p) => (p === link ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
});

test('a .git link the runner owns marks the project even when its target belongs to another account', (t) => {
  const { home, outer, start, base } = layout(t);
  const target = path.join(base, 'elsewhere-git');
  fs.mkdirSync(target);
  const link = path.join(outer, '.git');
  try {
    fs.symlinkSync(target, link, 'junction');
  } catch (err) {
    t.skip('no link can be made on this volume: ' + err.code);
    return;
  }
  standIn(t, { owner: (p) => (p === target ? OTHER : RUNNER) });
  assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
});

test('started through a link, the start folder\'s own .git counts when no owner can be read', (t) => {
  const { home, base, start } = layout(t);
  fs.mkdirSync(path.join(start, '.git'));
  const link = path.join(base, 'through-link');
  try {
    fs.symlinkSync(start, link, 'junction');
  } catch (err) {
    t.skip('no link can be made on this volume: ' + err.code);
    return;
  }
  standIn(t, { owner: () => 'throw' });
  assert.strictEqual(findMarkedRoot(link, home, noMarker), physical(start));
});

test('inside home no owner is read, and the caller\'s marker decides', (t) => {
  const { home } = layout(t);
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const stand = standIn(t, { owner: () => 'throw' });
  assert.strictEqual(findMarkedRoot(project, home, (d) => d === project), project);
  assert.strictEqual(stand.reads.length, 0);
});

test('inside home with no marker, the walk stops at home and reads no owner', (t) => {
  const { home } = layout(t);
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const stand = standIn(t, { owner: () => 'throw' });
  assert.strictEqual(findMarkedRoot(project, home, noMarker), null);
  assert.strictEqual(stand.reads.length, 0);
});

test('markersEverywhere asks the caller\'s marker outside home and reads no owner', (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  const stand = standIn(t, { owner: () => OTHER });
  const hasGit = (d) => fs.existsSync(path.join(d, '.git'));
  assert.strictEqual(findMarkedRoot(start, home, hasGit, true), outer);
  assert.strictEqual(stand.reads.length, 0);
});

// A home that is the top folder of a disk counts as no home: no folder is inside it, so the outside-home rule holds everywhere.
test('a home at the top of a disk: a marker above the start folder with no .git does not mark, and the marker is never asked', (t) => {
  const { base, outer, start } = layout(t);
  const asked = [];
  const hasMarker = (d) => { asked.push(d); return d === outer; };
  standIn(t, { owner: () => RUNNER });
  assert.strictEqual(findMarkedRoot(start, path.parse(base).root, hasMarker), null);
  assert.strictEqual(asked.length, 0);
});

test('a home at the top of a disk: a .git above the start folder marks the project when the runner owns it', (t) => {
  const { base, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: () => RUNNER });
  assert.strictEqual(findMarkedRoot(start, path.parse(base).root, noMarker), outer);
});

test('a home at the top of a disk: a .git another account owns does not mark the project', (t) => {
  const { base, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: () => OTHER });
  assert.strictEqual(findMarkedRoot(start, path.parse(base).root, noMarker), null);
});

test('a home at the top of a disk: the start folder\'s own .git marks it, even when another account owns it', (t) => {
  const { base, start } = layout(t);
  fs.mkdirSync(path.join(start, '.git'));
  standIn(t, { owner: () => OTHER });
  assert.strictEqual(findMarkedRoot(start, path.parse(base).root, noMarker), start);
});

test('an empty home, asked from another working folder: a marker above does not mark, a .git the runner owns does', (t) => {
  const { outer, start } = layout(t);
  const asked = [];
  const hasMarker = (d) => { asked.push(d); return d === outer; };
  standIn(t, { owner: () => RUNNER });
  assert.strictEqual(findMarkedRoot(start, '', hasMarker), null);
  assert.strictEqual(asked.length, 0);
  fs.mkdirSync(path.join(outer, '.git'));
  assert.strictEqual(findMarkedRoot(start, '', noMarker), outer);
});

test('a home that does not resolve: the same answers as an empty home', (t) => {
  const { base, outer, start } = layout(t);
  const missing = path.join(base, 'no-such-home');
  fs.mkdirSync(path.join(outer, '.git'));
  standIn(t, { owner: () => RUNNER });
  assert.strictEqual(findMarkedRoot(start, missing, noMarker), outer);
  fs.rmSync(path.join(outer, '.git'), { recursive: true, force: true });
  const asked = [];
  assert.strictEqual(findMarkedRoot(start, missing, (d) => { asked.push(d); return d === outer; }), null);
  assert.strictEqual(asked.length, 0);
});

test('an ordinary home is unchanged: a marker between the start folder and home still marks, with no owner read', (t) => {
  const { home } = layout(t);
  const a = path.join(home, 'a');
  const start = path.join(a, 'b');
  fs.mkdirSync(start, { recursive: true });
  const stand = standIn(t, { owner: () => 'throw' });
  assert.strictEqual(findMarkedRoot(start, home, (d) => d === a), a);
  assert.strictEqual(stand.reads.length, 0);
});

test('ownedByRunner is false for an unreadable path and for a path another account owns, and true for the runner\'s own file', (t) => {
  const { outer } = layout(t);
  const mine = path.join(outer, 'mine');
  const theirs = path.join(outer, 'theirs');
  fs.writeFileSync(mine, '');
  fs.writeFileSync(theirs, '');
  standIn(t, { owner: (p) => (p === outer ? 'throw' : p === mine ? RUNNER : OTHER) });
  assert.strictEqual(ownedByRunner(outer), false);
  assert.strictEqual(ownedByRunner(theirs), false);
  assert.strictEqual(ownedByRunner(mine), true);
});

test('ownedByRunner with no path is false, even when getuid is present', (t) => {
  standIn(t);
  assert.strictEqual(ownedByRunner(), false);
});

// ---- real owners: no stand-in. Asked by capability: a platform with no process.getuid reports no file owner ----
// Read once at load, before any stand-in is installed. It is asked first, so a sudo of another kind (Windows 11 has
// its own) is never started on a platform that reports no owner.
const HAS_OWNER = typeof process.getuid === 'function';

test('real owners: on macOS and Linux, a .git of the runner\'s above the start folder is the root', { skip: HAS_OWNER ? false : 'this platform reports no file owner (no process.getuid)' }, (t) => {
  const { home, outer, start } = layout(t);
  fs.mkdirSync(path.join(outer, '.git'));
  assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
});

// The sudo cell: run only where the platform reports a file owner, GITHUB_ACTIONS is set, and passwordless sudo works.
// It hands the .git, then the folder, to root and asserts the walk stops counting them, and gives them back.
const SUDO_OK = HAS_OWNER && !!process.env.GITHUB_ACTIONS
  && spawnSync('sudo', ['-n', 'true'], { timeout: 10000 }).status === 0;

test('real owners: a .git or folder the runner does not own does not mark the project (sudo chown)', { skip: SUDO_OK ? false : 'needs a platform that reports a file owner, GITHUB_ACTIONS and passwordless sudo' }, (t) => {
  const { home, outer, start } = layout(t);
  const gitDir = path.join(outer, '.git');
  const uid = process.getuid();
  fs.mkdirSync(gitDir);
  const give = (p) => spawnSync('sudo', ['-n', 'chown', String(uid), p], { timeout: 10000 });
  // Hand both back in a finally: layout()'s delete runs after the test body and needs the folders to be the runner's.
  try {
    assert.strictEqual(findMarkedRoot(start, home, noMarker), outer);
    assert.strictEqual(spawnSync('sudo', ['-n', 'chown', '0', gitDir], { timeout: 10000 }).status, 0);
    assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
    assert.strictEqual(give(gitDir).status, 0);
    assert.strictEqual(spawnSync('sudo', ['-n', 'chown', '0', outer], { timeout: 10000 }).status, 0);
    assert.strictEqual(findMarkedRoot(start, home, noMarker), null);
  } finally {
    give(gitDir);
    give(outer);
  }
});
