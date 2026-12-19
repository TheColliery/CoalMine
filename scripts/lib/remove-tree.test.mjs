// 16e item 4 (CWK2-041): the teardown shape. On Windows a process that outlives its launcher (a git.exe the launcher's timeout killed the parent of, an install.mjs
// the test's own spawn timeout killed) can hold the fixture folder as its working directory, and one plain `fs.rmSync(dir, { recursive: true, force: true })` then
// answers EBUSY, EPERM or ENOTEMPTY: a red that has nothing to do with the code under test. `removeTree` (scripts/lib/test-sandbox.mjs, the CoalWash repo's test-plan
// helper at its v1.12.4) retries ONLY on those held-folder codes, inside a time budget, then throws.
// The class is provoked here with a child whose cwd is inside the tree. POSIX has no such lock (a plain rmSync of a folder another process stands in succeeds),
// so the held legs probe the capability (plain rmSync fails on a held tree) and skip VISIBLY where it cannot be provoked, never by process.platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { removeTree } from './test-sandbox.mjs';

const HOLDER = 'console.log("ready"); setTimeout(() => {}, Number(process.argv[1]))';

// c97 (ruling on c96): a fake target for the injected-rm tests lives under a fresh temp root, never the cwd. The guard resolves the
// nearest existing parent, so the target need not exist, and the injected rm is still reached.
function freshTempRoot(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-rmfake-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* the test's own fixture */ } });
  return base;
}

function mkRoot(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-rmtree-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* a still-held tree is the test's own concern */ } });
  return root;
}

// A tree with a live child standing in it for `holdMs`; resolves once the child exists. The returned stop() ends it and waits for the exit.
async function heldTree(t, holdMs) {
  const dir = path.join(mkRoot(t), 'held');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'f.txt'), 'x');
  const child = spawn(process.execPath, ['--max-old-space-size=64', '-e', HOLDER, String(holdMs)], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', resolve); }); // the child printed: it is running JS, so its cwd handle on the tree exists (the 'spawn' event alone fires before the child initialises, and a removal in that gap succeeds)
  const stop = async () => { child.kill('SIGKILL'); await exited; };
  t.after(stop);
  return { dir, stop, exited };
}

// The capability: does a plain rmSync of a tree a live child holds as its cwd FAIL here? Probed on a throwaway tree, never decided by the platform name.
async function plainRmFailsOnHeld(t) {
  const h = await heldTree(t, 30_000);
  let failed = null;
  try { fs.rmSync(h.dir, { recursive: true, force: true }); } catch (e) { failed = e.code; }
  await h.stop();
  return failed;
}

test('the class: a plain rmSync of a tree a live child holds as its cwd fails (EBUSY, EPERM or ENOTEMPTY); the tree is still there', async (t) => {
  const h = await heldTree(t, 30_000);
  let code = null;
  try { fs.rmSync(h.dir, { recursive: true, force: true }); } catch (e) { code = e.code; }
  if (code === null) { t.skip('a plain rmSync removes a held tree on this volume and platform, so the class cannot be provoked here'); await h.stop(); return; }
  assert.ok(['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code), `the held-folder code: ${code}`);
  assert.ok(fs.existsSync(h.dir), 'the tree survives the failed removal');
  await h.stop();
});

// A counting rm over the real one, and a fake clock that only the injected sleep advances: the retry count and the budget are observed, never timed.
function counted() {
  const c = { rm: 0, sleeps: 0, clock: 0 };
  return { c, opts: { rm: (d) => { c.rm++; fs.rmSync(d, { recursive: true, force: true }); }, now: () => c.clock, sleep: (ms) => { c.sleeps++; c.clock += ms; } } };
}

test('removeTree clears a held tree once the holder exits: the tree is gone and it retried (the first attempt failed)', async (t) => {
  const held = await plainRmFailsOnHeld(t);
  if (held === null) { t.skip('the class cannot be provoked here (plain rmSync succeeds on a held tree)'); return; }
  const h = await heldTree(t, 1500);
  const { c, opts } = counted();
  removeTree(h.dir, { rm: opts.rm }); // real clock and sleep: the holder exits by itself, the budget is the default
  assert.ok(!fs.existsSync(h.dir), 'the tree is gone');
  assert.ok(c.rm >= 2, `the first attempt hit the held folder and a later one cleared it (${c.rm} attempts)`);
});

test('removeTree is LOUD: a tree still held when the budget is spent throws the held-folder code after budget/poll retries; nothing is dropped', async (t) => {
  const held = await plainRmFailsOnHeld(t);
  if (held === null) { t.skip('the class cannot be provoked here (plain rmSync succeeds on a held tree)'); return; }
  const h = await heldTree(t, 30_000);
  const { c, opts } = counted();
  assert.throws(() => removeTree(h.dir, { budgetMs: 600, pollMs: 50, ...opts }), (e) => ['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e.code));
  assert.equal(c.sleeps, 12, 'it slept once per poll until the fake clock reached the 600 ms budget');
  assert.equal(c.rm, 13, 'one attempt per poll plus the first and the last');
  assert.ok(fs.existsSync(h.dir), 'the tree is still there: nothing is silently dropped');
});

test('removeTree retries ONLY a held-folder code: any other error is thrown at once, never waited out', () => {
  const { c, opts } = counted();
  // c97: a non-string target is refused by the input check before the containment guard and before rm: the TypeError's code is asserted, and rm is never called.
  assert.throws(() => removeTree(12345, { budgetMs: 5000, pollMs: 50, ...opts }), (e) => e.code === 'ERR_INVALID_ARG_TYPE');
  assert.equal(c.rm, 0, 'a non-string target is refused before rm is ever called');
  assert.equal(c.sleeps, 0, 'a non-held error does not enter the retry loop');
});

test('removeTree retries a held code with a stubbed rm until it clears, then returns (no held tree needed)', (t) => {
  const fake = path.join(freshTempRoot(t), 'x');
  let left = 3; const c = { sleeps: 0 };
  removeTree(fake, { rm: () => { if (left-- > 0) throw Object.assign(new Error('held'), { code: 'EBUSY' }); }, now: () => 0, sleep: () => { c.sleeps++; } });
  assert.equal(c.sleeps, 3, 'three held answers, three sleeps, the fourth attempt cleared');
});

test('removeTree removes an ordinary tree and tolerates a path that is not there', (t) => {
  const root = mkRoot(t);
  const dir = path.join(root, 'plain');
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'f.txt'), 'x');
  removeTree(dir);
  assert.ok(!fs.existsSync(dir));
  removeTree(dir);
});

test('removeTree waits through its DEFAULT sleep between held-folder retries (E1 t208 #3: a spy on Atomics.wait, not the clock)', (t) => {
  const fake = path.join(freshTempRoot(t), 'x');
  // The default sleep is test-sandbox's blockingSleep, which looks Atomics.wait up at call time. Swapping it for a spy
  // records each wait without any real delay; the original is restored in finally so no other test sees the spy.
  let left = 2, calls = 0;
  const waits = [];
  const realWait = Atomics.wait;
  Atomics.wait = (buf, idx, expected, ms) => { waits.push(ms); return 'timed-out'; };
  try {
    removeTree(fake, { pollMs: 60, rm: () => { calls++; if (left-- > 0) throw Object.assign(new Error('held'), { code: 'EBUSY' }); } });
  } finally {
    Atomics.wait = realWait;
  }
  assert.equal(calls, 3, 'two held answers, then it cleared');
  assert.deepEqual(waits, [60, 60], 'the default sleep waited pollMs before each retry; a no-op default records no waits and fails here');
});

// c96 (3.28.3): removeTree refuses a target outside the root it owns, BEFORE any delete. The bait is a folder this test creates with a marker file,
// never a drive root, a home folder or a repository root.
function mkBait(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-rmroot-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* the test's own fixture */ } });
  const A = path.join(base, 'a');
  const B = path.join(base, 'b');
  fs.mkdirSync(A); fs.mkdirSync(B);
  fs.writeFileSync(path.join(B, 'marker.txt'), 'keep');
  return { A, B };
}

test('removeTree refuses a sibling of its root, reached directly, and keeps it and its marker', (t) => {
  const { A, B } = mkBait(t);
  assert.throws(() => removeTree(B, { root: A }), (e) => e instanceof Error && e.message.includes(B) && e.message.includes(A));
  assert.ok(fs.existsSync(B) && fs.existsSync(path.join(B, 'marker.txt')), 'the sibling and its marker must survive a refusal');
});

test('removeTree refuses a sibling reached through a .. segment, and keeps it', (t) => {
  const { A, B } = mkBait(t);
  const viaDotDot = path.join(A, '..', path.basename(B));
  assert.throws(() => removeTree(viaDotDot, { root: A }), (e) => e instanceof Error);
  assert.ok(fs.existsSync(B) && fs.existsSync(path.join(B, 'marker.txt')), 'the sibling reached by .. must survive');
});

test('removeTree refuses the root itself and keeps it', (t) => {
  const { A } = mkBait(t);
  fs.writeFileSync(path.join(A, 'inside.txt'), 'keep');
  assert.throws(() => removeTree(A, { root: A }), (e) => e instanceof Error);
  assert.ok(fs.existsSync(path.join(A, 'inside.txt')), 'the root must survive a refusal');
});

test('removeTree removes a child of its root (positive twin)', (t) => {
  const { A } = mkBait(t);
  const child = path.join(A, 'child');
  fs.mkdirSync(path.join(child, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(child, 'deep', 'f.txt'), 'x');
  removeTree(child, { root: A });
  assert.ok(!fs.existsSync(child));
  assert.ok(fs.existsSync(A), 'the root itself stays');
});

// 57m5: the path that is checked is the path that is deleted. Each case below names what a person keeps.
// A link inside the root whose parent is outside it: base/root/link -> base/other, so root/link/../outside names base/outside
// where the system follows the link (POSIX), and root/outside where it reads `..` as text (Windows). Which one this volume does
// is read from the volume, never from process.platform.
function linkLayout(t) {
  const base = freshTempRoot(t);
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(base, 'other'));
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  const link = path.join(root, 'link');
  try { fs.symlinkSync(path.join(base, 'other'), link, 'junction'); } catch (e) { return { skip: `no folder link can be made here (${e.code})` }; }
  const raw = (name) => [link, '..', name].join(path.sep); // joined as text, never normalized: the caller's own spelling
  return { base, root, outside, raw, followsLink: fs.existsSync(raw('outside')) };
}

test('removeTree given root/link/../outside, the link leading out: the folder outside survives, and where the link is followed the call is refused', (t) => {
  const l = linkLayout(t);
  if (l.skip) { t.skip(l.skip); return; }
  if (l.followsLink) assert.throws(() => removeTree(l.raw('outside'), { root: l.root }), /removeTree refused/);
  else removeTree(l.raw('outside'), { root: l.root });
  assert.ok(fs.existsSync(path.join(l.outside, 'keep.txt')), 'the folder outside the root and its file are still there');
});

test('removeTree given root/link/../missing, a target not there yet: nothing outside is deleted, and where the link is followed the call is refused', (t) => {
  const l = linkLayout(t);
  if (l.skip) { t.skip(l.skip); return; }
  const calls = [];
  const rm = (p) => calls.push(p);
  if (l.followsLink) {
    assert.throws(() => removeTree(l.raw('missing'), { root: l.root, rm }), /removeTree refused/);
    assert.deepEqual(calls, [], 'nothing is handed to rm');
  } else {
    removeTree(l.raw('missing'), { root: l.root, rm });
    assert.deepEqual(calls, [path.join(fs.realpathSync.native(l.root), 'missing')], 'rm gets the path that was checked');
  }
  assert.ok(fs.existsSync(path.join(l.outside, 'keep.txt')), 'the folder outside the root is still there');
});

test('removeTree hands rm the real path it checked, never the spelling it was given', (t) => {
  const base = freshTempRoot(t);
  const root = path.join(base, 'root');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'child'));
  const calls = [];
  removeTree([root, 'sub', '..', 'child'].join(path.sep), { root, rm: (p) => calls.push(p) });
  assert.deepEqual(calls, [path.join(fs.realpathSync.native(root), 'child')]);
});

test('removeTree refuses an empty or missing target before it resolves anything, and rm is never called', () => {
  const calls = [];
  const rm = (p) => calls.push(p);
  const top = path.parse(process.cwd()).root; // a root the working folder is inside, so only the empty-path check can refuse
  assert.throws(() => removeTree('', { root: top, rm }), /removeTree refused: no target/);
  assert.throws(() => removeTree(undefined, { root: top, rm }), /removeTree refused: no target/);
  assert.deepEqual(calls, []);
});
