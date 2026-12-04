// 14a LOW-3 (09b INSPECT unit 2): a killed FIRST install used to leave a partial skill folder with no skill-meta.json and no
// manifest, which every later install refused and uninstall left behind. The cure: installSkillDir builds the folder inside a
// sibling work folder (`.<skill>.coalmine-tmp-<pid>`, marked), proves it complete, and renames it into place; the next install
// sweeps a dead installer's work folder, narrowly (a directory, a marker file, a dead pid, a realpath directly inside the parent).
// Hermetic: every installer child runs with cwd, HOME, USERPROFILE and TEMP in a fixture under os.tmpdir(), heap-capped and timed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL = path.join(repo, 'scripts', 'install.mjs');
const RENDER = pathToFileURL(path.join(repo, 'scripts', 'lib', 'render.mjs')).href;
const TIMEOUT = 100000;

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-low3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // SIGKILL the installer on the Nth fs.copyFileSync (a real kill mid-copy), or on the write of a SKILL.md (the last step of a skill).
  const pre = path.join(dir, 'kill-preload.mjs');
  fs.writeFileSync(pre, [
    "import fs from 'node:fs';",
    'const N = Number(process.env.KILL_AT || 0);',
    // 29ao (T-29al-10): a skill file is published by a rename into the work folder's new/ tree (the bounded copy), so the Nth such rename is the Nth copy.
    'if (N > 0) { const real = fs.renameSync; let n = 0; fs.renameSync = function (a, b) { if (/\\/new\\/[^/]+$/.test(String(b).replace(/\\\\/g, "/")) && ++n === N) process.kill(process.pid, "SIGKILL"); return real.call(this, a, b); }; }',
    'if (process.env.KILL_AT_SKILLMD === "1") { const real = fs.writeFileSync; fs.writeFileSync = function (f, ...a) { if (String(f).endsWith("SKILL.md")) process.kill(process.pid, "SIGKILL"); return real.call(this, f, ...a); }; }',
    'if (process.env.KILL_BEFORE_MARKER === "1") { const real = fs.writeFileSync; fs.writeFileSync = function (f, ...a) { if (String(f).endsWith(".coalmine-installing")) process.kill(process.pid, "SIGKILL"); return real.call(this, f, ...a); }; }',
    'if (process.env.KILL_BEFORE_MANIFEST_RENAME === "1") { const real = fs.renameSync; fs.renameSync = function (a, b) { if (String(b).endsWith(".coalmine-manifest.json")) process.kill(process.pid, "SIGKILL"); return real.call(this, a, b); }; }',
    '',
  ].join('\n'));
  return { dir, pre: pathToFileURL(pre).href };
}
function install(sb, cwd, args, env = {}) {
  return spawnSync(process.execPath, ['--max-old-space-size=512', '--import', sb.pre, INSTALL, ...args], {
    cwd, encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: sb.dir, USERPROFILE: sb.dir, TEMP: sb.dir, TMP: sb.dir, TMPDIR: sb.dir, ...env },
  });
}
// A SIGKILL reads as exit null + signal on POSIX and as exit 1 on Windows (TerminateProcess), so the control is: no clean exit and no closing summary line.
const wasKilled = (r) => r.status !== 0 && !/^Done:/m.test(r.stdout);
const files = (d) => {
  const out = [];
  const walk = (a, r) => { for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(a, e.name), r + e.name + '/'); else out.push(r + e.name); } };
  walk(d, '');
  return out.sort();
};
const skillDirs = (dest) => fs.readdirSync(dest, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
const dotEntries = (dest) => fs.readdirSync(dest).filter((n) => n.startsWith('.')).sort();
// The reference: a clean install into its own fixture, to compare every later state against.
function reference(sb) {
  const proj = path.join(sb.dir, 'ref'); fs.mkdirSync(proj);
  const dest = path.join(proj, 'skills');
  const r = install(sb, proj, [dest]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tree = {};
  for (const s of skillDirs(dest)) tree[s] = files(path.join(dest, s));
  assert.ok(Object.keys(tree).length >= 9, 'control: the reference install holds every skill');
  return tree;
}
function assertComplete(dest, ref, why) {
  assert.deepEqual(skillDirs(dest), Object.keys(ref).sort(), `${why}: every skill folder present`);
  for (const s of Object.keys(ref)) assert.deepEqual(files(path.join(dest, s)), ref[s], `${why}: ${s} is whole`);
}

for (const [label, env] of [['copy 1', { KILL_AT: '1' }], ['copy 3', { KILL_AT: '3' }], ['the SKILL.md write', { KILL_AT_SKILLMD: '1' }], ['the work folder marker write (15b: the folder exists, its marker does not)', { KILL_BEFORE_MARKER: '1' }], ['the manifest rename (15b LOW-1: its temp file exists)', { KILL_BEFORE_MANIFEST_RENAME: '1' }]]) {
  test(`LOW-3: a FIRST install killed at ${label} leaves no PARTIAL skill folder, and the next install completes with exit 0 and every skill`, (t) => {
    const sb = sandbox(t);
    const ref = reference(sb);
    const proj = path.join(sb.dir, 'p'); fs.mkdirSync(proj);
    const dest = path.join(proj, 'skills');
    const killed = install(sb, proj, [dest], env);
    assert.ok(wasKilled(killed), 'control: the installer really was killed before its summary line');
    // Skills finished before the kill are whole (a copy-1 kill lands in the first skill, so none exist); the one in flight lives only in the work folder.
    for (const s of skillDirs(dest)) assert.deepEqual(files(path.join(dest, s)), ref[s], `${s} is whole or absent, never partial`);
    // The manifest kill lands after every skill is in place, so only the skill-phase kills cut the skill set short.
    if (!env.KILL_BEFORE_MANIFEST_RENAME) assert.ok(skillDirs(dest).length < Object.keys(ref).length, 'control: the kill really cut the run short');
    const again = install(sb, proj, [dest]);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout + again.stderr, /\[refused\]/);
    assertComplete(dest, ref, 'after the next install');
    assert.deepEqual(dotEntries(dest), ['.coalmine-manifest.json'], 'the dead installer\'s work folder is gone and only the manifest is dotted');
  });
}

test('LOW-3: a REINSTALL killed mid-copy leaves every previously installed skill whole, and the next install completes', (t) => {
  const sb = sandbox(t);
  const ref = reference(sb);
  const proj = path.join(sb.dir, 'p'); fs.mkdirSync(proj);
  const dest = path.join(proj, 'skills');
  assert.equal(install(sb, proj, [dest]).status, 0);
  const killed = install(sb, proj, [dest], { KILL_AT: '3' });
  assert.ok(wasKilled(killed), 'control: killed');
  assertComplete(dest, ref, 'after the killed reinstall');
  const again = install(sb, proj, [dest]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assertComplete(dest, ref, 'after the next install');
  assert.deepEqual(dotEntries(dest), ['.coalmine-manifest.json']);
});

test('LOW-3: an uninstall after a killed first install removes the dead work folder; the complete folders it left are kept, named, exit 1', (t) => {
  const sb = sandbox(t);
  const proj = path.join(sb.dir, 'p'); fs.mkdirSync(proj);
  const dest = path.join(proj, 'skills');
  assert.ok(wasKilled(install(sb, proj, [dest], { KILL_AT: '3' })), 'control: killed');
  assert.ok(dotEntries(dest).some((n) => n.includes('.coalmine-tmp-')), 'control: the kill left a work folder');
  const un = install(sb, proj, ['--uninstall', dest]);
  // 29ag: the killed run wrote no record, so the folders it finished are byte-identical copies with no proof of ownership. A byte
  // match never authorizes a delete, so they are kept and named; the dead work folder is still swept by its own marker.
  assert.equal(un.status, 1, `the unrecorded folders the killed install finished are kept (${un.stdout}${un.stderr})`);
  assert.match(un.stdout + un.stderr, /\[kept\]/, 'a [kept] line names them');
  assert.deepEqual(dotEntries(dest), [], 'nothing dot-named is left: the dead work folder is gone');
});

// ---- the in-process legs: the leftover sweep's refusals and the rename-failure branch (a fault-injection seam on fs.renameSync) ----
const render = await import(RENDER);
const PID_DEAD = 2147483000; // far above any live pid on the box; process.kill(pid, 0) answers ESRCH
function leftover(parent, skill, pid, { marker = true } = {}) {
  const w = path.join(parent, `.${skill}.coalmine-tmp-${pid}`);
  fs.mkdirSync(path.join(w, 'new'), { recursive: true });
  fs.writeFileSync(path.join(w, 'new', 'half.md'), 'x');
  if (marker) fs.writeFileSync(path.join(w, '.coalmine-installing'), String(pid));
  return w;
}

test('LOW-3 sweep: a dead installer\'s MARKED work folder directly inside the parent is removed; nothing else is touched', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const w = leftover(parent, 'rot-canary', PID_DEAD);
  fs.mkdirSync(path.join(parent, 'rot-canary')); fs.writeFileSync(path.join(parent, 'rot-canary', 'keep.md'), 'user');
  const removed = render.sweepInstallLeftovers(parent);
  assert.deepEqual(removed, ['.rot-canary.coalmine-tmp-' + PID_DEAD]);
  assert.ok(!fs.existsSync(w));
  assert.equal(fs.readFileSync(path.join(parent, 'rot-canary', 'keep.md'), 'utf8'), 'user');
});

test('LOW-3 sweep: a folder with the temp NAME but no installer marker is kept (the marker is the proof, the name is not)', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const w = leftover(parent, 'rot-canary', PID_DEAD, { marker: false });
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.existsSync(path.join(w, 'new', 'half.md')));
});

test('LOW-3 sweep: a temp-named LINK to a folder outside the parent is never followed, even with a marker behind it', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const outside = path.join(sb.dir, 'outside'); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, '.coalmine-installing'), 'x'); fs.writeFileSync(path.join(outside, 'precious.md'), 'keep');
  fs.symlinkSync(outside, path.join(parent, `.rot-canary.coalmine-tmp-${PID_DEAD}`), 'junction');
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.equal(fs.readFileSync(path.join(outside, 'precious.md'), 'utf8'), 'keep');
});

// T-31a-1 (36a pass 3): the "another pid" leg uses a REAL live child for the whole sweep. A child that exits at once is a dead pid, and
// a sweep that ignored liveness would still pass the old version of this test.
test('LOW-3 sweep: a work folder whose installer is still ALIVE (another pid, or this process) is left alone', async (t) => {
  const { spawn } = await import('node:child_process');
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const mine = leftover(parent, 'a-skill', process.pid);
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch { /* gone */ } });
  assert.ok(Number.isInteger(child.pid) && child.pid !== process.pid, 'control: a second live pid');
  const theirs = leftover(parent, 'b-skill', child.pid);
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.existsSync(mine), 'this process\'s own work folder is never swept');
  assert.ok(fs.existsSync(theirs), 'another live installer\'s work folder is left alone');
});

function fixtureSkill(sb) {
  const from = path.join(sb.dir, 'src'); fs.mkdirSync(path.join(from, 'references'), { recursive: true });
  fs.writeFileSync(path.join(from, 'SKILL.md'), '# skill\n');
  fs.writeFileSync(path.join(from, 'skill-meta.json'), '{}');
  fs.writeFileSync(path.join(from, 'references', 'a.md'), 'a');
  const shared = { languageHeader: 'LANG', orchestration: 'ORCH', escalationFooter: 'ESC', reportingFooter: 'REP', sharedReferences: {} };
  return { from, shared };
}
function withRename(fake, fn) {
  const real = fs.renameSync;
  fs.renameSync = function (a, b) { return fake(real, a, b); };
  try { return fn(); } finally { fs.renameSync = real; }
}
const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });

test('LOW-3 rename failure: the move of the NEW folder into place fails (EPERM) -> the old folder is restored byte for byte, the work folder is gone, the error surfaces, no in-place copy', (t) => {
  const sb = sandbox(t);
  const { from, shared } = fixtureSkill(sb);
  const to = path.join(sb.dir, 'skills', 'sk'); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'old.md'), 'OLD');
  assert.throws(() => withRename((real, a, b) => { if (path.resolve(b) === path.resolve(to) && String(a).endsWith(path.join('new'))) throw eperm(); return real(a, b); },
    () => render.installSkillDir(from, to, shared)), /EPERM/);
  assert.deepEqual(files(to), ['old.md'], 'the previous install is exactly as it was: nothing of the new copy leaked in');
  assert.equal(fs.readFileSync(path.join(to, 'old.md'), 'utf8'), 'OLD');
  assert.deepEqual(fs.readdirSync(path.join(sb.dir, 'skills')), ['sk'], 'no work folder is left');
});

test('LOW-3 rename failure: the old folder cannot be moved aside (EBUSY, a process holds it) -> nothing changed, work folder gone, error surfaces', (t) => {
  const sb = sandbox(t);
  const { from, shared } = fixtureSkill(sb);
  const to = path.join(sb.dir, 'skills', 'sk'); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'old.md'), 'OLD');
  assert.throws(() => withRename((real, a, b) => { if (path.resolve(a) === path.resolve(to)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(a, b); },
    () => render.installSkillDir(from, to, shared)), /EBUSY/);
  assert.deepEqual(files(to), ['old.md']);
  assert.deepEqual(fs.readdirSync(path.join(sb.dir, 'skills')), ['sk']);
});

test('LOW-3 rename failure: when the restore ALSO fails the work folder is kept (it holds the only copy of the old install) and the error names it', (t) => {
  const sb = sandbox(t);
  const { from, shared } = fixtureSkill(sb);
  const to = path.join(sb.dir, 'skills', 'sk'); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'old.md'), 'OLD');
  let err;
  try {
    withRename((real, a, b) => { if (path.resolve(b) === path.resolve(to)) throw eperm(); return real(a, b); }, () => render.installSkillDir(from, to, shared));
  } catch (e) { err = e; }
  assert.ok(err && /EPERM/.test(err.message), 'the original error surfaces');
  const left = fs.readdirSync(path.join(sb.dir, 'skills')).filter((n) => n.includes('.coalmine-tmp-'));
  assert.equal(left.length, 1, 'the work folder holding the old copy is kept');
  assert.equal(fs.readFileSync(path.join(sb.dir, 'skills', left[0], 'old', 'old.md'), 'utf8'), 'OLD');
  assert.ok(err.message.includes(left[0]), 'the message names where the old copy is');
});

test('LOW-3: the copy is proven complete before the rename -- a missing source file in the new folder aborts and leaves the old folder alone', (t) => {
  const sb = sandbox(t);
  const { from, shared } = fixtureSkill(sb);
  const to = path.join(sb.dir, 'skills', 'sk'); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'old.md'), 'OLD');
  // 29ao (T-29al-10): a skill file is published by a rename (the bounded copy), so the fault is a publish that "succeeds" and writes nothing.
  const real = fs.renameSync;
  fs.renameSync = function (a, b) { if (String(b).endsWith('skill-meta.json')) { try { fs.rmSync(a, { force: true }); } catch {} return undefined; } return real.call(this, a, b); };
  try { assert.throws(() => render.installSkillDir(from, to, shared), /incomplete/i); } finally { fs.renameSync = real; }
  assert.deepEqual(files(to), ['old.md']);
  assert.deepEqual(fs.readdirSync(path.join(sb.dir, 'skills')), ['sk']);
});

// ---- 15b: the two kill windows INSPECT 14a found (MEDIUM-1 the unmarked work folder, LOW-1 the manifest temp file) ----
// 29ai: the expected exit code and whether the kill leaves complete skill folders are FIXED per leg here, before any run; neither is
// read from the output the assert checks. Each leg also compares the skill folders and every byte in them before and after uninstall.
// 29ak: each file is a Buffer, so the compare is byte for byte (a text decode folds every non-UTF-8 byte to U+FFFD).
const treeOf = (dest) => Object.fromEntries(skillDirs(dest).map((s) => [s, Object.fromEntries(files(path.join(dest, s)).map((f) => [f, fs.readFileSync(path.join(dest, s, f))]))]));
for (const [label, env, what, exit, leavesFolders] of [
  ['the work folder marker write', { KILL_BEFORE_MARKER: '1' }, '.coalmine-tmp-', 0, false],
  ['the manifest rename', { KILL_BEFORE_MANIFEST_RENAME: '1' }, '.coalmine-manifest.json.coalmine-tmp-', 1, true],
]) {
  test(`15b: a first install killed at ${label} leaves a litter the next UNINSTALL removes`, (t) => {
    const sb = sandbox(t);
    const proj = path.join(sb.dir, 'p'); fs.mkdirSync(proj);
    const dest = path.join(proj, 'skills');
    assert.ok(wasKilled(install(sb, proj, [dest], env)), 'control: killed');
    assert.ok(dotEntries(dest).some((n) => n.includes(what)), `control: the kill left the litter this window leaves (${what})`);
    const before = treeOf(dest);
    assert.equal(Object.keys(before).length > 0, leavesFolders, `control: the kill ${leavesFolders ? 'left complete skill folders' : 'left no complete skill folder'}`);
    const un = install(sb, proj, ['--uninstall', dest]);
    // 29ag: a complete folder a killed install left has no record, so it is kept (exit 1) rather than removed.
    assert.equal(un.status, exit, `this leg's fixed expectation is exit ${exit} (${un.stdout}${un.stderr})`);
    assert.deepEqual(treeOf(dest), before, 'the skill folders and every byte in them are unchanged by uninstall');
    assert.deepEqual(fs.readdirSync(dest).filter((n) => n.includes('.coalmine-tmp-')), [], 'the uninstall took the dead installer litter');
  });
}

// 29ak: treeOf compares bytes, not decoded text. A UTF-8 decode folds every non-UTF-8 byte to U+FFFD, so 0xFF and 0xFE would compare equal.
test('29ak: the tree check tells 0xFF from 0xFE: two folders holding different non-UTF-8 bytes are not equal', (t) => {
  const sb = sandbox(t);
  const a = path.join(sb.dir, 'a');
  const b = path.join(sb.dir, 'b');
  fs.mkdirSync(path.join(a, 'skill'), { recursive: true });
  fs.mkdirSync(path.join(b, 'skill'), { recursive: true });
  fs.writeFileSync(path.join(a, 'skill', 'f.bin'), Buffer.from([0xff]));
  fs.writeFileSync(path.join(b, 'skill', 'f.bin'), Buffer.from([0xfe]));
  assert.notDeepStrictEqual(treeOf(a), treeOf(b), 'the byte check must not fold 0xFF and 0xFE together');
});

test('15b sweep: an EMPTY work folder with the installer exact name and a dead pid is removed (the kill landed before the marker write)', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  fs.mkdirSync(path.join(parent, `.rot-canary.coalmine-tmp-${PID_DEAD}`));
  assert.deepEqual(render.sweepInstallLeftovers(parent), ['.rot-canary.coalmine-tmp-' + PID_DEAD]);
  assert.deepEqual(fs.readdirSync(parent), []);
});

test('15b sweep: an empty work folder whose installer is alive is kept, and an UNMARKED folder with any content is kept (only emptiness is proof without the marker)', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  fs.mkdirSync(path.join(parent, `.a.coalmine-tmp-${process.pid}`));
  const full = path.join(parent, `.b.coalmine-tmp-${PID_DEAD}`); fs.mkdirSync(full); fs.writeFileSync(path.join(full, 'user.txt'), 'mine');
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.existsSync(path.join(full, 'user.txt')));
  assert.ok(fs.existsSync(path.join(parent, `.a.coalmine-tmp-${process.pid}`)));
});

test('15b sweep: the manifest temp FILE of a dead installer is removed; a live pid, a user file with a similar name and a non-numeric suffix are kept', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const M = '.coalmine-manifest.json';
  fs.writeFileSync(path.join(parent, `${M}.coalmine-tmp-${PID_DEAD}`), '{"half');
  fs.writeFileSync(path.join(parent, `${M}.coalmine-tmp-${process.pid}`), 'mine-alive');
  fs.writeFileSync(path.join(parent, `notes.txt.coalmine-tmp-${PID_DEAD}`), 'user file');
  fs.writeFileSync(path.join(parent, `${M}.coalmine-tmp-notapid`), 'x');
  assert.deepEqual(render.sweepInstallLeftovers(parent), [`${M}.coalmine-tmp-${PID_DEAD}`]);
  assert.ok(fs.existsSync(path.join(parent, `${M}.coalmine-tmp-${process.pid}`)));
  assert.ok(fs.existsSync(path.join(parent, `notes.txt.coalmine-tmp-${PID_DEAD}`)));
  assert.ok(fs.existsSync(path.join(parent, `${M}.coalmine-tmp-notapid`)));
});

// T-31a-2 (36a pass 3): the file-link rule had one leg, and a diagnostic let it pass without the link where no link can be made.
// Now it has two legs: a capability-free one (the listing reports the entry as a link, so the sweep must not unlink it, on every
// volume), and a real-link leg that PROBES the capability and skips visibly where no file link can be made.
test('15b sweep: a manifest temp name the listing reports as a LINK is kept, never unlinked (capability-free)', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const name = `.coalmine-manifest.json.coalmine-tmp-${PID_DEAD + 1}`;
  fs.writeFileSync(path.join(parent, name), 'a plain file on disk, reported as a link by the listing');
  const realReaddir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, opts) => {
    const out = realReaddir(dir, opts);
    if (String(dir) !== parent || !(opts && opts.withFileTypes)) return out;
    return out.map((d) => (d.name === name
      ? { name: d.name, isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true }
      : d));
  });
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.existsSync(path.join(parent, name)), 'a link-reported entry is never unlinked');
});

test('15b sweep: a manifest temp name that is a real file LINK to outside is kept, and its target keeps its bytes (real link)', (t) => {
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const probe = path.join(sb.dir, 'probe-target.txt'); fs.writeFileSync(probe, 'x');
  try { fs.symlinkSync(probe, path.join(sb.dir, 'probe-link.txt'), 'file'); }
  catch { t.skip('this volume cannot create a file link without privilege: the real-link leg is not run here'); return; }
  const outside = path.join(sb.dir, 'outside.txt'); fs.writeFileSync(outside, 'precious');
  const link = path.join(parent, `.coalmine-manifest.json.coalmine-tmp-${PID_DEAD + 1}`);
  fs.symlinkSync(outside, link, 'file');
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is kept');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'precious', 'the link target keeps its bytes');
});

// A REAL other live process (not this one): a child that sleeps until the test ends. Its pid must keep both kinds of litter.
test('15b sweep: a work folder and a manifest temp file named with ANOTHER live process pid are both kept', async (t) => {
  const { spawn } = await import('node:child_process');
  const sb = sandbox(t);
  const parent = path.join(sb.dir, 'skills'); fs.mkdirSync(parent);
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch { /* gone */ } });
  assert.ok(Number.isInteger(child.pid) && child.pid !== process.pid, 'control: a second live pid');
  const w = leftover(parent, 'a-skill', child.pid);
  const f = path.join(parent, `.coalmine-manifest.json.coalmine-tmp-${child.pid}`); fs.writeFileSync(f, '{"half');
  assert.deepEqual(render.sweepInstallLeftovers(parent), []);
  assert.ok(fs.existsSync(path.join(w, 'new', 'half.md')) && fs.existsSync(f), 'both litters of a live installer are untouched');
});
