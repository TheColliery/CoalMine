// Shared spawn-sandbox helper for this room's OWN test files (scripts/lib/*.test.mjs).
// NOT shipped -- outside build-plugin.mjs's copy list, so Phoenix #9's copy-one-file
// rule (which binds a shipped hook, never a dev-only test harness) does not apply: ONE
// shared implementation is correct here, not a per-file duplicate.
//
// r34 findings-back MEDIUM-1/LOW-1 (INSPECT): the prior per-file helpers each built
// their own env-override literal, and install.test.mjs's own harness-proof TEST built
// a THIRD, separate literal that merely agreed with `runInstall`'s by coincidence --
// deleting `env:` from `runInstall` left that probe green, because the probe never
// called `runInstall` at all. install.test.mjs's `runInstall` and configure.test.mjs's
// `runConfigure` -- and their own harness-proof probes -- now go through THIS one
// function, so a regression in either helper is a regression a probe can see.
//
// SCOPE, named rather than implied (round 2 LOW-B): three OTHER sandboxed spawns in
// this room's suite still build their own env literal and do NOT go through this
// function -- hooks.test.mjs:33, hooks.test.mjs:1616, and conductor-update.test.mjs:39.
// Each spawns a different entry file (a hook, not install.mjs/configure.mjs) with its
// own fixture shape (a stdin payload, a pre-created unwritable path); migrating them is
// not asked for and is not done here. A change to THEIR literals is caught by nothing
// in this file -- only install.test.mjs and configure.test.mjs share this helper.
//
// sandboxDir is EXPLICIT and separate from cwd (LOW-1): a test whose SUBJECT is "what
// does the installer do when cwd is the live repo" (the self-pollution guard) still
// needs HOME/TEMP to resolve OUTSIDE that repo -- folding sandboxDir into cwd, as the
// pre-fix per-file helpers did, made that impossible to express for exactly that test.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function spawnSandboxed(command, args, { cwd, sandboxDir, timeout = 60_000 } = {}) {
  if (!sandboxDir) {
    throw new Error('spawnSandboxed: sandboxDir is required and explicit -- never inferred from cwd');
  }
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, TEMP: sandboxDir, TMP: sandboxDir, TMPDIR: sandboxDir, USERPROFILE: sandboxDir, HOME: sandboxDir },
  });
}

// r34 findings-back round 2 (LOW-C): MEDIUM-1's probes prove `spawnSandboxed` itself,
// never the WRAPPER's own use of it -- `runInstall`/`runConfigure` reverting to a raw
// `spawnSync` with no env stays fully green under those probes (INSPECT Mutations
// B/C/D), because the probe never spawns through the wrapper at all. These two
// helpers let a caller drive the proof through the ACTUAL wrapper call instead: write a
// tiny `--require` preload that reports the CHILD's own os.homedir()/os.tmpdir() to
// stderr before the wrapper's target script (install.mjs/configure.mjs) runs one line
// of its own code, then read that report back. Nothing is written outside `dir`.
export function writeHomeReporter(dir) {
  const reporterPath = path.join(dir, 'home-reporter.cjs');
  fs.writeFileSync(
    reporterPath,
    "const os = require('node:os'); console.error(JSON.stringify({ home: os.homedir(), tmp: os.tmpdir() }));",
    'utf8',
  );
  return reporterPath;
}

// Runs `fn` with NODE_OPTIONS carrying `--require <reporterPath>` for the DURATION of
// the call only -- restored (or deleted) in `finally`, never left mutated for a later
// test in the same process. `fn` is expected to make exactly one wrapper call
// (runInstall/runConfigure); `spawnSandboxed` spreads `process.env` at call time, so the
// temporary NODE_OPTIONS reaches the child exactly like every other inherited var.
//
// r34 findings-back round 3 (LOW-D): NODE_OPTIONS splits on whitespace, so an unquoted
// `reporterPath` under an os.tmpdir() containing a space (a real Windows account name,
// e.g. "C:\Users\John Smith\...") broke into two tokens and the child died on
// MODULE_NOT_FOUND before running anything -- a portability false-red, not a safety
// hole, but it failed a real contributor at the pre-commit gate. Quoting alone does NOT
// fix it: inside a double-quoted NODE_OPTIONS token, `\` is an escape character, so a
// quoted Windows backslash path is mangled (measured: still MODULE_NOT_FOUND, on a path
// with no space at all). The only shape measured to work in every case tried -- spaced
// or not, Windows or POSIX -- is quoted AND forward-slashed; `path.sep` is already `/`
// on POSIX, so the split/join is a no-op there.
export function withHomeReporter(reporterPath, fn) {
  const slashed = reporterPath.split(path.sep).join('/');
  const prev = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = prev ? `${prev} --require "${slashed}"` : `--require "${slashed}"`;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prev;
  }
}

// CWK-137 findings-back (INSPECT MEDIUM-1c): an OPEN-DETECTING probe for a FIFO. A writer
// blocked in open(O_WRONLY) unblocks if and only if something opens the FIFO for reading,
// so "the code under test never opened it" becomes observable instead of inferred from
// "it returned quickly" (an O_NONBLOCK open also returns quickly, and still opened it).
// POSIX only -- the caller probes mkfifo first. The kill timer lives here, not in
// coreutils `timeout`, which macOS does not ship. Resolves 'blocked' (never opened) or
// 'opened'. The writer signals readiness by creating `readyFile` just before its open.
// Detection strength is platform-bound: measured on Linux only (a mutation that opens the
// FIFO went red 5/5); on macOS or a very slow runner a miss reads 'blocked' -- a false GREEN
// under a mutation, never a false RED on correct code -- so the Linux legs carry the gate.
export async function startFifoWriter(fifo, readyFile, blockMs = 3000) {
  const child = spawn('sh', ['-c', ': > "$1"; echo x > "$0"', fifo, readyFile], { stdio: 'ignore' });
  // The verdict comes from HOW the writer ended, never from a flag: a synchronous caller
  // (spawnSync of a hook) can hold the event loop past the timer, so the timer may fire
  // after the writer already exited -- a kill of a dead process is a no-op, and only a
  // writer still blocked in open() dies by SIGKILL.
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve(signal === 'SIGKILL' ? 'blocked' : 'opened')));
  for (let i = 0; i < 100 && !fs.existsSync(readyFile); i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 200)); // let the writer reach its blocking open()
  setTimeout(() => child.kill('SIGKILL'), blockMs).unref();
  return { exited };
}

// 16e item 4 (CWK2-041), ported from CoalWash's test-plan helper at its v1.12.4 (fire 63, PR #22; a file of the CoalWash repo, not of this one): the TEARDOWN removal of a fixture folder a test ran a
// git, or an installer that runs git, in. Windows refuses to remove a directory a live process holds as its cwd. When a spawn's `timeout` kills Git for
// Windows' launcher (or node running install.mjs), the real git.exe it started can live on with its cwd inside the fixture (2.9-7.6 s, CoalWash's n=6), and
// spawnSync cannot wait for a grandchild: one plain rmSync then answers EBUSY, EPERM or ENOTEMPTY and fails the test for a reason that is not the test's.
// So a teardown goes through removeTree: a loop of FRESH rmSync calls (Node's own maxRetries/retryDelay is not the instrument: CoalWash measured it clearing
// one holding shape and raising EPERM at once on the other), retried ONLY on a held-folder code, until TEARDOWN_BUDGET_MS, then thrown, so a real leak stays loud.
// The budget is CoalWash's figure (about 4x its longest measured linger, and inside this room's per-test clock of 120 s); it is a variable of that measurement,
// not re-measured here. remove-tree.test.mjs proves it with a child that holds the tree as its cwd.
export const TEARDOWN_BUDGET_MS = 30000;
export const TEARDOWN_POLL_MS = 100;
const HELD = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
// CWK2-053: rm, now and sleep are injection points for remove-tree.test.mjs (a counted retry loop and a fake clock instead of wall-clock asserts); the defaults are today's behaviour.
const blockingSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); // a synchronous wait: teardowns run in finally blocks and t.after alike
const realRm = (dir) => fs.rmSync(dir, { recursive: true, force: true });
// c97 (3.28.3): containment BEFORE any delete. The target is resolved by realpath on both sides (fs.realpathSync.native, the 8.3-aware form, and
// section 4 of node/runtime.md): an existing target by itself, a missing one by its nearest existing parent with the rest re-appended, so a target
// that does not exist yet still lands in the right place. An unresolvable root fails closed. The default root is the OS temp folder: a caller that
// removes anything elsewhere must name its root, and nothing widens the default.
function resolveForContainment(target) {
  // Joined as text, never path.resolve: that reads link/.. as text, while the system follows the link. Where the system follows it, so does this check.
  let probe = path.isAbsolute(target) ? target : process.cwd() + path.sep + target;
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(probe);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(probe);
      if (parent === probe) throw e;
      rest.push(path.basename(probe));
      probe = parent;
    }
  }
}
function assertInsideRoot(dir, root) {
  let realRoot;
  try {
    realRoot = fs.realpathSync.native(path.resolve(root));
  } catch (e) {
    throw new Error(`removeTree refused: root ${path.resolve(root)} cannot be resolved (${e.code || e.message}); nothing was deleted`);
  }
  const realTarget = resolveForContainment(dir);
  const rel = path.relative(realRoot, realTarget);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`removeTree refused: target ${realTarget} is not inside its root ${realRoot}; nothing was deleted`);
  }
  return realTarget;
}
// The path that is checked is the path that is deleted: rm gets the real path assertInsideRoot checked, never the spelling it was given.
export function removeTree(dir, { root = os.tmpdir(), budgetMs = TEARDOWN_BUDGET_MS, pollMs = TEARDOWN_POLL_MS, rm = realRm, now = Date.now, sleep = blockingSleep } = {}) {
  if (typeof dir !== 'string' || dir === '') {
    const e = new TypeError('removeTree refused: no target path was given; nothing was deleted');
    e.code = typeof dir === 'string' ? 'ERR_INVALID_ARG_VALUE' : 'ERR_INVALID_ARG_TYPE'; // the code Node gives a wrong argument, so a caller keyed on it still reads it
    throw e;
  }
  const target = assertInsideRoot(dir, root);
  const until = now() + budgetMs;
  for (;;) {
    try { rm(target); return; } catch (e) {
      if (!(e && HELD.has(e.code)) || now() >= until) throw e;
      sleep(pollMs);
    }
  }
}
