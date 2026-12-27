// Dev-only test helper: the removal of a temp project that ran git. The engine never imports it; only the tests do.
//
// THE CLASS. Windows refuses to remove a directory a live process holds as its cwd. When spawnSync kills Git for Windows' launcher (cmd\git.exe) on a timeout,
// on ENOBUFS, or on a stdin error, the real git.exe the launcher started lives on with its cwd inside the test project, and spawnSync cannot wait for a
// grandchild. A plain fs.rmSync in the test's teardown then raises EBUSY, EPERM or ENOTEMPTY (CI: windows-latest, where the launcher is first on PATH; a machine whose PATH
// finds the real git first never shows it).
// The cure is removeTree below: fresh rmSync calls, retried on a hold code until a budget, then a throw so a real leak stays loud.
// Provenance: a sibling room's copy of this helper, kept here once for the rooms to adopt by blob. Its measured readings (the linger time, why node's own retry
// option did not fit) are in that room's records, not in this copy. The held-cwd test is test-teardown.test.mjs beside this file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEARDOWN_BUDGET_MS = 30000; // about 4x the longest linger measured on Windows (7,639 ms), inside a room's per-test clock
export const TEARDOWN_POLL_MS = 100;
const HELD = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);

// rm, now and wait are injectable so the budget and the code split are testable on every platform with no wall time; the defaults are the real call, the
// real clock and a real synchronous wait, so the helper behaves as before.
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); // a synchronous wait: teardowns run in finally blocks and t.after alike
// Containment: THE PATH THAT IS CHECKED IS THE PATH THAT IS DELETED. The target is judged as the system reads it, never through path.resolve, which collapses
// link/.. as text while the system follows the link. An absolute target is used as written; a relative one is joined as text to the working folder.
// fs.realpathSync.native follows a link the target runs through or is, so a link is judged by where it points. Where a folder does not exist the walk steps up
// to the nearest folder that does and re-appends the missing tail. The walk steps up on ENOENT only: a spelling the system refuses because a part that must be
// a folder is a file (ENOTDIR, e.g. a file name with a trailing separator) is refused here too, never reduced to that file. A '.' or '..' segment never reaches
// that tail: assertNoDotSegment refuses it first. A trailing separator is judged by the system's stat, never by realpath (assertFolderSpelling): realpath accepts one on
// a file on macOS, where the system refuses that spelling. The real path this returns is the one removeTree deletes. A refusal throws and deletes nothing.
function resolveForContainment(target) {
  let probe = path.isAbsolute(target) ? target : process.cwd() + path.sep + target;
  const rest = [];
  for (;;) {
    try { const real = fs.realpathSync.native(probe); return rest.length ? path.join(real, ...rest) : real; } catch (e) {
      const parent = path.dirname(probe);
      if (e.code !== 'ENOENT' || parent === probe) throw e;
      rest.unshift(path.basename(probe));
      probe = parent;
    }
  }
}
// A '.' or '..' segment is refused before any path is judged. Measured once on Windows (Node 26): realpath.native of R\missing\..\kept returns R\kept, so the spelling
// would be judged one way here and another way where the system follows a link. A final '.' names a folder as a trailing separator does, so it is refused too.
// A caller names the folder itself; path.join, which every caller uses, has already removed both segments where it could collapse them.
function assertNoDotSegment(dir) {
  if (dir.split(/[\\/]/).some((seg) => seg === '.' || seg === '..')) throw new Error(`removeTree refused: target "${dir}" has a "." or ".." segment; name the folder itself; nothing was deleted`);
}
// A trailing separator names a folder, so the real path must be a directory when it exists. The judge is stat, never realpath: realpath returns a file's real
// path for that spelling on macOS, where the system refuses it. A real path that does not exist (the walk stepped over a missing tail) is not refused here;
// rm finds nothing there, as before. A bare root (a directory) passes.
function assertFolderSpelling(dir, targetReal) {
  if (!/[\\/]$/.test(dir)) return;
  let st;
  try { st = fs.statSync(targetReal); } catch (e) {
    if (e.code === 'ENOENT') return;
    throw new Error(`removeTree refused: target "${dir}" cannot be read; nothing was deleted`, { cause: e });
  }
  if (!st.isDirectory()) throw new Error(`removeTree refused: target "${dir}" ends with a separator but names a file; nothing was deleted`);
}
// Returns the real path it checked; removeTree deletes that path and no other spelling of it.
function assertInsideRoot(dir, root) {
  if (typeof dir !== 'string' || dir === '') throw new Error(`removeTree refused: target "${dir}" is not a non-empty path (root "${root}"); nothing was deleted`);
  assertNoDotSegment(dir);
  let rootReal;
  let targetReal;
  try { rootReal = fs.realpathSync.native(root); } catch (e) { throw new Error(`removeTree refused: root "${root}" cannot be resolved (target "${dir}"); nothing was deleted`, { cause: e }); }
  try { targetReal = resolveForContainment(dir); } catch (e) { throw new Error(`removeTree refused: target "${dir}" cannot be resolved (root "${root}"); nothing was deleted`, { cause: e }); }
  const rel = path.relative(rootReal, targetReal);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`removeTree refused: target "${dir}" resolves to "${targetReal}", which is not strictly inside root "${root}"; nothing was deleted`);
  }
  assertFolderSpelling(dir, targetReal);
  return targetReal;
}

export function removeTree(dir, { budgetMs = TEARDOWN_BUDGET_MS, pollMs = TEARDOWN_POLL_MS, rm = fs.rmSync, now = Date.now, wait = sleepSync, root = os.tmpdir() } = {}) {
  const target = assertInsideRoot(dir, root);
  const until = now() + budgetMs;
  for (;;) {
    try { rm(target, { recursive: true, force: true }); return; } catch (e) {
      if (!(e && HELD.has(e.code)) || now() >= until) throw e; // another code is a real error at once; a hold past the budget is a real leak
      wait(pollMs);
    }
  }
}
