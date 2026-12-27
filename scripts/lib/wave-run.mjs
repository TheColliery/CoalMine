#!/usr/bin/env node
// wave-run.mjs -- run a room's enumerated test files in waves admitted by the LIVE machine reading.
//
//   node scripts/lib/wave-run.mjs --heap-mb N --file-timeout-ms N --deadline-ms N [--file-clock-ms N] [--cpu-max N] [--mem-min N] [--serial] [--floors FILE [--write-floors]] -- <test files...>
//   (--file-timeout-ms is the clock of one TEST, passed to node --test as --test-timeout; --file-clock-ms is the wall clock of one FILE)
//
// WHY: a serial runner is safe and slow; every file at once saturates the box (AGENTS.md THE MACHINE BOUND). This runs each file as its own child,
//   node --test --test-reporter=tap --test-timeout=<file clock> --test-force-exit <file>
// under the room's heap cap (NODE_OPTIONS, so a test's own spawns inherit it), and admits the next file only while a FRESH reading says BREATHE.
// The first file always runs (the core's own rule: a queue never sticks), a WAIT holds the next file until a running one exits, and the whole run
// has a deadline that kills the tree. An optional clock on each FILE (--file-clock-ms) kills just that file's tree, so a hang before its first test, which --test-timeout never
// reaches, ends that file alone and the rest of the roster still runs. The reading is CoalFace's machine-reading.mjs, adopted byte for byte beside this file and called as a child:
// it is the one core, `decide()` included, and an improvement to it belongs to CoalFace (its blob id is held by wave-run.test.mjs).
//
// A FORCE-EXITED FILE MUST NOT LOSE ITS TAIL: --test-force-exit ends the file process with process.exit(), and on a POSIX pipe whatever the kernel buffer had not
// taken yet is discarded, so the reader counts fewer tests than ran and the file reads VACUOUS or, worse, a lost `not ok` reads green. Windows pipes are blocking, so the defect was
// invisible on the machine that wrote this. Every child gets stdout-sync.mjs as a preload (withStdoutSync), which makes the pipes blocking.
//
// A RUN THAT IS TOLD TO STOP (Ctrl-C, Ctrl-Break, SIGTERM, SIGHUP) starts no new file, kills the tree of every running one at once, waits STOP_WAIT_MS at most for them, removes its temp folder and
// answers with 128 plus the signal's number. Every file gets that one folder as TMPDIR, TMP and TEMP, so what a killed test could not remove goes with it, at the end of any run. runWaves() does all of it,
// so a room that calls it from a script of its own has it too, and only has to exit with the code it is given.
// HOW A TREE IS ENDED: on Windows `taskkill /T /F` on the child this process started and still holds, elsewhere the process group it made. A room's tool does the same, and never builds the tree
// from parent numbers alone or ends a number read from a file: Windows gives a dead program's number out again (a stranger under such a number was spared by /T in 3 of 3 rounds, 2026-12-27).
// NOT ENDED: a process a test started in a group of its own (detached), and on Windows a process whose parent has already ended. A test keeps its temporary files under os.tmpdir() and detaches nothing.
//
// NO NUMBER OF OURS: the heap cap, the clock per test and the whole-run deadline are flags the room passes (a run with no finite clock is refused, not defaulted),
// and the CPU and memory thresholds are passed to the core only when the room gives them, so the core's own defaults apply otherwise.
//
// EVERY FILE IS COUNTED, AND A PASS IS READ FROM THE TAP, NEVER FROM THE EXIT CODE (measured on Node 24.19, 2026-10-08): a file that calls process.exit(0) before
// its tests register, or inside a test before its assert, exits 0 and prints "# pass 1", byte for byte like a real pass; the one tell is its only result
// line, which names the FILE where a real pass names a test. Such a file is VACUOUS: its own status beside PASS, FAIL, SKIP and NOT-RUN, never counted as a pass,
// never folded into FAIL (a file that never ran its checks needs a different fix from one that failed them), listed by name, and the run is RED. The summary
// reconciles the five counts against the roster and prints a mismatch as RED, so a file can never leave the denominator unseen. A legitimate platform skip
// uses t.skip, which reports a named skipped test: an all-skipped file is SKIP, a skipped leg beside a real pass leaves the file a PASS.
// THE FLOORS: a file that ends itself with exit 0 AFTER another test already passed reports only the tests that completed ("# pass 1" for the first), and its TAP is whole in form, so no
// reader of it can see the tests that vanished. The room therefore keeps a floor for each file, the fewest tests it may report, in one tracked JSON file ({"floors": {"<file>": N}}), and
// hands it over (--floors, or `floors: readFloors(file)` to runWaves): a file under its floor is FAIL, and a file with no floor, or a floor with no file, stops the run before it starts.
// --write-floors writes them anew from a green run. It never lowers one, because an early end and a test taken out look the same from here: that floor a person lowers by hand.
// WITHOUT A FLOORS FILE SUCH A FILE STILL READS PASS. A floor says nothing of a test added since it was written, so write them anew with each new test; and a test that is registered on one
// platform only counts there only, so its file's floor is the smallest count of the room's platforms, lowered by hand. Node 22 spells the file-level line
// with the absolute path, which the identity check accepts; the Node 22 shape is covered by a captured sample, not by a run on Node 22.
// NAMED OPEN (canon TODO, not built): the TAP of a PASS file is kept nowhere, so no room can compare test NAMES after the run.
// A `not ok ... # TODO` is a known gap, not a failure: Node counts it under `# todo`, reads `# fail 0` and exits 0, and classifyFile agrees.
//
// Pure functions (parseTap, classifyFile, summarize, nodeOptionsWithHeap), readFloors() and writeFloors(), plus runWaves(); node builtins only (Phoenix #2). Exit: 0 green, 1 red, 2 the runner itself could not run, 64 usage, 128 plus the signal's number when stopped.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // a program is looked for on PATH, never beside the files

export const STATUS = Object.freeze({ PASS: 'PASS', FAIL: 'FAIL', VACUOUS: 'VACUOUS', SKIP: 'SKIP', NOT_RUN: 'NOT-RUN' });
const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXIT_USAGE = 64;
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
const END_WAIT_MS = 30000; // after the whole-run deadline: how long the ends of the killed files are waited for
const STOP_WAIT_MS = 5000; // GitHub's runner gives a cancelled step 7.5 s before its next signal

class UsageError extends Error {}

// TAP escapes a backslash and a hash in a name with a backslash (a Windows path arrives with every backslash doubled).
const unescapeTap = (text) => text.replace(/\\([\\#])/g, '$1');

// ---- the TAP reader ------------------------------------------------------------------------------------------------------------------
// Top-level result lines only (a nested subtest is indented), the plan line, and the summary comments `# tests N` ... `# todo N`.
export function parseTap(text) {
  const results = [];
  const found = {};
  let plan = null;
  for (const line of String(text).split(/\r?\n/)) {
    let m = /^(not )?ok \d+(?= - |$|\s+# (?:SKIP|TODO)\b)(?: - )?/.exec(line);
    if (m) { // the directive is looked for in one pass over the rest: one pattern for the whole line takes the square of a long run of spaces
      const rest = line.slice(m[0].length), d = /\s# (SKIP|TODO)\b/.exec(rest);
      results.push({ ok: !m[1], name: unescapeTap(d ? rest.slice(0, d.index) : rest).trim(), directive: d ? d[1] : null });
      continue;
    }
    m = /^1\.\.(\d+)$/.exec(line);
    if (m) { plan = Number(m[1]); continue; }
    m = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (m) found[m[1]] = Number(m[2]);
  }
  const counts = 'tests' in found ? { tests: found.tests, pass: found.pass ?? 0, fail: found.fail ?? 0, cancelled: found.cancelled ?? 0, skipped: found.skipped ?? 0, todo: found.todo ?? 0 } : null;
  return { results, plan, counts };
}

// Does a result name the test FILE itself? The bare name (Node 24), the path as listed, or an absolute path (Node 22), in either slash.
function namesFile(name, file) {
  const n = name.replace(/\\/g, '/').toLowerCase();
  const f = file.replace(/\\/g, '/').toLowerCase();
  const base = f.slice(f.lastIndexOf('/') + 1);
  return n === f || n === base || n.endsWith('/' + f) || f.endsWith('/' + n);
}

// One finished child to one status. `killedBy` is a reason the runner itself ended the child.
export function classifyFile({ file, code, signal, stdout, killedBy = null }) {
  // `skipped` names every top-level test the file skipped, so a skipped leg is named, never only counted.
  const out = (status, reason, parsed, failing = []) => ({ file, status, reason, counts: parsed ? parsed.counts : null, failing, skipped: parsed ? parsed.results.filter((r) => r.directive === 'SKIP').map((r) => r.name) : [] });
  if (killedBy) return out(STATUS.FAIL, killedBy, null);
  if (signal) return out(STATUS.FAIL, `died by signal ${signal}`, null);
  const p = parseTap(stdout);
  // `not ok ... # TODO` is a test its author marked as a known gap: node counts it under `# todo`, reads `# fail 0` and exits 0, and so does this reader.
  const failing = p.results.filter((r) => !r.ok && r.directive !== 'TODO').map((r) => r.name);
  if (code !== 0) {
    const parts = [];
    if (failing.length) parts.push(`not ok: ${failing.join(', ')}`);
    if (p.counts && p.counts.cancelled > 0) parts.push(`cancelled ${p.counts.cancelled}`);
    if (!parts.length) parts.push(p.counts ? `exit ${code}` : `exit ${code} and no TAP result`);
    return out(STATUS.FAIL, parts.join('; '), p, failing);
  }
  if (!p.counts || p.plan === null) return out(STATUS.VACUOUS, 'exit 0 but the runner printed no plan line or no summary: there is no result to count', p);
  if (p.counts.fail > 0 || p.counts.cancelled > 0 || failing.length) return out(STATUS.FAIL, `exit 0 but the summary reports fail ${p.counts.fail}, cancelled ${p.counts.cancelled}`, p, failing);
  if (p.counts.tests === 0 || p.results.length === 0) return out(STATUS.VACUOUS, 'the file registered no test', p);
  if (p.results.length < p.plan) return out(STATUS.FAIL, `the plan line names ${p.plan} results and the report holds ${p.results.length}: a part of it is lost`, p);
  if (p.results.every((r) => namesFile(r.name, file))) return out(STATUS.VACUOUS, 'no test of its own was reported: the only result line names the file itself (it exited, or registered nothing, before a test ran)', p);
  if (p.counts.pass === 0 && p.counts.skipped > 0) return out(STATUS.SKIP, `all ${p.counts.skipped} test(s) skipped`, p);
  return out(STATUS.PASS, '', p);
}

// ---- the floors ------------------------------------------------------------------------------------------------------------------------
const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const readFloors = (file) => floorsJson(file).floors;
function floorsJson(file, ifNone) {
  let json;
  try { json = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT' && ifNone) return ifNone;
    throw new UsageError(`the floors file ${file} cannot be read (${e.code ?? e.message}): take it back from git, or write it with --write-floors`);
  }
  if (!isTable(json) || !isTable(json.floors)) throw new UsageError(`the floors file ${file} must hold a "floors" object: the fewest tests of each test file`);
  for (const [name, n] of Object.entries(json.floors)) if (!posInt(n)) throw new UsageError(`the floor of ${name} in ${file} must be a whole number of at least 1`);
  return json;
}
// A file under its floor. Only one that would be good is judged: a red or vacuous file keeps the reason it has.
function underFloor(r, floor) {
  if (r.status !== STATUS.PASS && r.status !== STATUS.SKIP || r.counts.tests >= floor) return r;
  return { ...r, status: STATUS.FAIL, reason: `reported ${r.counts.tests} test(s), under its floor of ${floor}: it ended before its last test, or tests were taken out (then lower its floor by hand)` };
}
// The floors anew from a run: every file's count, and no file that is not in the run. A run that is not green writes nothing, and a floor is never lowered. Answers the lines to print and whether
// every floor now holds its file's count; what else the JSON file holds stays.
export function writeFloors(file, run) {
  if (run.exitCode !== 0) return { ok: false, lines: [`FLOORS ${file}: nothing written, the run is not green`] };
  const json = floorsJson(file, { floors: {} }), old = json.floors;
  const lines = [], floors = [];
  const low = [];
  for (const { name, counts: { tests } } of run.results) {
    const was = Object.hasOwn(old, name) ? old[name] : 0;
    if (tests < was) { low.push(name); lines.push(`FAIL ${name}: its floor of ${was} stays, the file reported ${tests}: it ended before its last test, or tests were taken out (then lower it by hand)`); }
    else if (tests > was) lines.push(`FLOOR ${name}: ${was || 'none'} to ${tests}`);
    floors.push([name, Math.max(was, tests)]);
  }
  for (const name of Object.keys(old)) if (!run.results.some((r) => r.name === name)) lines.push(`FLOOR ${name}: gone, no such file in the run`);
  fs.writeFileSync(file, JSON.stringify({ ...json, floors: Object.fromEntries(floors) }, null, 2) + '\n');
  return { ok: low.length === 0, low, lines };
}

// One `SKIPPED <file>: <test name>` line per skipped test, in roster order. The test name is the file's own text, so it goes out through JSON.stringify (CWE-117): a
// newline in it cannot forge a line a reader of this output would parse. A room that calls runWaves itself prints these lines before its summary, as main() does.
// One `TIME <file>: <seconds> s` line per file that ran, in roster order, on EVERY run (green included): the wall time from its start to its exit, so a room sizes its
// per-file clock from a measured file and not a guess. A file that never started (missing, not run) has none.
// Under it, one line per top-level test of that file that took SLOW_TEST_MS or more, slowest first, at most SLOW_SHOWN, and one more line that counts the rest, from the duration the TAP already carries, so a file that meets its clock can be
// compared with a green run test by test. A file killed at its clock lists only the tests whose lines had ARRIVED: on Windows a busy file's lines reach this process late, so the last one listed is
// not the one that was running. The name goes out through JSON.stringify, as in skippedLines.
export const SLOW_TEST_MS = 10000;
const SLOW_SHOWN = 5;
export function slowTests(tap) {
  const out = [];
  let name = null;
  for (const line of String(tap).split(/\r?\n/)) {
    const t = /^(?:not )?ok \d+ - (.*)$/.exec(line);
    if (t) { name = t[1]; continue; }
    const d = /^ {2}duration_ms: ([\d.]+)$/.exec(line);
    if (d && name !== null) { if (Number(d[1]) >= SLOW_TEST_MS) out.push({ name, ms: Number(d[1]) }); name = null; }
  }
  return out.sort((a, b) => b.ms - a.ms);
}
export const timeLines = (results) => results.filter((r) => Number.isFinite(r.ms)).flatMap((r) => [`TIME ${r.name ?? r.file}: ${(r.ms / 1000).toFixed(1)} s`,
  ...(r.slow ?? []).slice(0, SLOW_SHOWN).map((t) => `TIME ${r.name ?? r.file} > ${JSON.stringify(t.name)}: ${(t.ms / 1000).toFixed(1)} s`),
  ...(r.slow?.length > SLOW_SHOWN ? [`TIME ${r.name ?? r.file} > ${r.slow.length - SLOW_SHOWN} more of ${SLOW_TEST_MS / 1000} s or longer`] : [])]);
export const skippedLines = (results) => results.flatMap((r) => (r.skipped ?? []).map((t) => `SKIPPED ${r.name ?? r.file}: ${JSON.stringify(t)}`));

// ---- the summary: one line, five counts, reconciled against the roster ---------------------------------------------------------------------
export function summarize(results, roster) {
  const by = (s) => results.filter((r) => r.status === s);
  const names = (list) => (list.length ? ` (${list.map((r) => r.name ?? r.file).join(', ')})` : '');
  const counts = { pass: by(STATUS.PASS).length, fail: by(STATUS.FAIL).length, vacuous: by(STATUS.VACUOUS).length, skipped: by(STATUS.SKIP).length, notRun: by(STATUS.NOT_RUN).length };
  const sum = counts.pass + counts.fail + counts.vacuous + counts.skipped + counts.notRun;
  const matched = sum === roster;
  const red = !matched || counts.fail > 0 || counts.vacuous > 0 || counts.notRun > 0;
  const line = `wave-run: ${roster} file${roster === 1 ? '' : 's'} · pass ${counts.pass} · fail ${counts.fail}${names(by(STATUS.FAIL))} · vacuous ${counts.vacuous}${names(by(STATUS.VACUOUS))} · skipped ${counts.skipped} · not-run ${counts.notRun}${names(by(STATUS.NOT_RUN))} · ${matched ? 'reconciled' : 'MISMATCH'} ${sum} of ${roster} — ${red ? 'RED' : 'GREEN'}`;
  return { line, red, counts };
}

// The preload that keeps a force-exited file process from losing what it has written (see stdout-sync.mjs: a POSIX pipe queues writes and process.exit() drops them).
const STDOUT_SYNC = new URL('./stdout-sync.mjs', import.meta.url).href;
export function withStdoutSync(env) {
  const have = String(env.NODE_OPTIONS || '');
  return have.includes(STDOUT_SYNC) ? env : { ...env, NODE_OPTIONS: (have + ' --import ' + STDOUT_SYNC).trim() };
}

// The room's heap cap rides NODE_OPTIONS so every descendant inherits it, a test's own spawns included. A caller's own heap flag wins, in either spelling.
export function nodeOptionsWithHeap(caller, heapMb) {
  const have = String(caller || '');
  return /(^|\s)--max[-_]old[-_]space[-_]size=/.test(have) ? have : `${have} --max-old-space-size=${heapMb}`.trim();
}

// ---- the reading: the byte-equal core, called as a child -------------------------------------------------------------------------------
// Exit 0 BREATHE, 1 WAIT, 2 or anything unreadable UNMEASURED (never blocks, counted), 64 the core refused its arguments (thrown as a usage error).
// env: the reader child's environment (a test hands it the sandbox's); with none the child inherits the runner's, as it always did
export function defaultRead({ readerPath = path.join(HERE, 'machine-reading.mjs'), timeoutMs, cpuMax, memMin, env } = {}) {
  return ({ running }, { signal } = {}) => new Promise((resolve, reject) => {
    const args = [readerPath, '--json', '--running', String(running)];
    if (cpuMax !== undefined) args.push('--cpu-max', String(cpuMax));
    if (memMin !== undefined) args.push('--mem-min', String(memMin));
    const child = execFile(process.execPath, args, { timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'utf8', windowsHide: true, ...(env ? { env } : {}) }, (err, stdout) => {
      signal?.removeEventListener('abort', stop);
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      if (code === EXIT_USAGE) { reject(new UsageError(`machine-reading refused its arguments (usage error ${EXIT_USAGE}): ${args.slice(1).join(' ')}`)); return; }
      let raw = null;
      try { raw = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { raw = null; }
      if ((code === 0 || code === 1) && raw && typeof raw === 'object') resolve({ verdict: code === 0 ? 'BREATHE' : 'WAIT', raw });
      else resolve({ verdict: 'UNMEASURED', raw, error: err ? String(err.code ?? err.message) : 'unparseable reading' });
    });
    // execFile's own `signal` drops killSignal and sends SIGTERM (its options reach spawn without it), so the reader is ended by hand
    const stop = () => child.kill('SIGKILL');
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  });
}

// ---- the run ---------------------------------------------------------------------------------------------------------------------------
function killTree(child) {
  if (process.platform === 'win32') { spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', timeout: 30000, windowsHide: true }); return; }
  try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') child.kill('SIGKILL'); }
}

// A Node timer reads anything above this as 1 ms, so a clock set far out would stop the run at once
const MAX_TIMER_MS = 2147483647;
const posInt = (n) => Number.isInteger(n) && n > 0;

export async function runWaves(opts) {
  // timers: the setTimeout/clearTimeout pair the FILE clock runs on: a test hands its own, fired by the run's events, so the clock's policy is tested with no wall time;
  // timers.now times each file; its default is performance.now, an interval clock, so a time of day stepped back never prints a negative TIME
  const { files, cwd = process.cwd(), env = process.env, heapMb, fileTimeoutMs, deadlineMs, fileClockMs, floors, serial = false, onEvent = () => {}, timers = { setTimeout, clearTimeout } } = opts;
  if (!Array.isArray(files) || files.length === 0) throw new UsageError('no test files were given');
  for (const [k, v] of [['heapMb', heapMb], ['fileTimeoutMs', fileTimeoutMs], ['deadlineMs', deadlineMs]]) {
    if (!posInt(v)) throw new UsageError(`${k} must be a positive integer: the heap cap, the clock per test (node --test's --test-timeout) and the whole-run deadline are the room's numbers, and a run with no finite clock is refused`);
  }
  if (fileClockMs !== undefined && !posInt(fileClockMs)) throw new UsageError('fileClockMs must be a positive integer when given: it is the wall clock of one file, in milliseconds');
  for (const [k, v] of [['fileTimeoutMs', fileTimeoutMs], ['deadlineMs', deadlineMs], ['fileClockMs', fileClockMs]]) if (v > MAX_TIMER_MS) throw new UsageError(`${k} must be at most ${MAX_TIMER_MS} milliseconds (got ${v})`);
  // the reader's own ranges, asked before any file starts: it is called only when a second file waits, and by then a refusal would leave a run with no summary
  for (const [k, v, min, max] of [['cpuMax', opts.cpuMax, 1, 100], ['memMin', opts.memMin, 0, 99]]) if (v !== undefined && !(Number.isInteger(v) && v >= min && v <= max)) throw new UsageError(`${k} must be a whole percentage from ${min} to ${max} (got ${v})`);
  const dupe = files.find((f, i) => files.indexOf(f) !== i);
  if (dupe) throw new UsageError(`${dupe} is listed twice`);
  const read = opts.read ?? defaultRead({ timeoutMs: fileTimeoutMs, cpuMax: opts.cpuMax, memMin: opts.memMin });
  // NODE_TEST_CONTEXT is what a parent test runner sets for its own children: a nested `node --test` that inherits it reports in the runner's binary format, not TAP.
  const syncEnv = withStdoutSync(env);
  const childEnv = { ...syncEnv, NODE_OPTIONS: nodeOptionsWithHeap(syncEnv.NODE_OPTIONS, heapMb) };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv[OUTER_NAME];
  // The run's own temp folder, inside the one `env` names. Windows reads these names in any case, and of two spellings a child gets only one, so every spelling goes first.
  const tempName = (name) => Object.keys(childEnv).find((k) => (process.platform === 'win32' ? k.toUpperCase() : k) === name && childEnv[k]);
  const given = (process.platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR', 'TMP', 'TEMP']).map(tempName).find(Boolean);
  // A hook of a commit made from a linked worktree gets GIT_DIR and GIT_INDEX_FILE, both absolute: a fixture's git that inherits them works in the repository being committed to, whatever
  // folder it is started in. So no test file gets a GIT_ name; a test that needs one hands it to its own child.
  for (const k of Object.keys(childEnv)) if (/^GIT_/i.test(k)) delete childEnv[k];
  // A name is shown relative to the folder only after BOTH sides are real paths: a temp folder can be a symlink (macOS /var is /private/var), so one folder has two spellings and
  // the lexical relative of a file named by one against a cwd spelled by the other leaves the folder. Fail closed: a path that cannot be resolved is shown as the caller wrote it.
  let realCwd = null;
  try { realCwd = fs.realpathSync.native(cwd); } catch { /* every name is shown as given */ }
  const display = (f) => {
    if (realCwd === null) return f;
    let rel;
    try { rel = path.relative(realCwd, fs.realpathSync.native(path.resolve(cwd, f))); } catch { return f; }
    // a relative path leaves the root when its FIRST SEGMENT is `..`; a lexical startsWith('..') also read a real folder named `..cfg` as outside (the exemplar's escapesRoot)
    const escapes = rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
    return rel && !escapes ? rel.split(path.sep).join('/') : f;
  };

  if (floors !== undefined) {
    const names = files.map(display), bare = names.filter((n) => !Object.hasOwn(floors, n)), stray = Object.keys(floors).filter((n) => !names.includes(n));
    if (bare.length || stray.length) throw new UsageError(`the floors and the list of test files differ${bare.length ? `; no floor for ${bare.join(', ')}` : ''}${stray.length ? `; no test file for ${stray.join(', ')}` : ''}: write them anew with --write-floors`);
  }
  const temp = fs.mkdtempSync(path.join(given ? childEnv[given] : os.tmpdir(), 'wave-run-'));
  for (const k of Object.keys(childEnv)) if (/^(TMPDIR|TMP|TEMP)$/i.test(k)) delete childEnv[k];
  Object.assign(childEnv, { TMPDIR: temp, TMP: temp, TEMP: temp });
  const results = new Map();
  const queue = [];
  for (const f of files) {
    if (fs.existsSync(path.resolve(cwd, f))) queue.push(f);
    else results.set(f, { file: f, name: display(f), status: STATUS.FAIL, reason: 'the listed test file is missing', counts: null, failing: [] });
  }
  const running = new Map();
  const closes = [];
  const readings = { n: 0, unmeasured: 0, ms: [] };
  let tick = 0;
  let waiter = null;
  const bump = () => { tick++; if (waiter) { const w = waiter; waiter = null; w(); } };
  let ended = null; // [why a running file was killed, why a waiting one never started], once the run ends before its roster does
  let stopped = null; // the signal that ended it
  let release;
  const over = new Promise((resolve) => { release = resolve; });
  const reader = new AbortController(); // a reading still open when the run ends is ended with it
  const endRun = (killed, unstarted) => {
    if (ended) return;
    ended = [killed, unstarted];
    for (const entry of running.values()) { entry.killed = killed; killTree(entry.child); }
    release(false);
    reader.abort();
    bump();
  };
  const onStop = (signal) => { stopped ??= signal; endRun(`stopped by ${signal}`, `the run was stopped by ${signal}`); };

  const start = (file) => {
    const t0 = (timers.now ?? (() => performance.now()))();
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', `--test-timeout=${fileTimeoutMs}`, '--test-force-exit', file], {
      cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const entry = { child, killed: null };
    const clock = fileClockMs === undefined ? null : timers.setTimeout(() => {
      if (!entry.killed) { entry.killed = `killed at the file clock (${fileClockMs} ms)`; killTree(child); }
    }, fileClockMs);
    running.set(file, entry);
    onEvent({ type: 'start', file, running: running.size });
    closes.push(new Promise((resolve) => {
      let finished = false;
      const finish = (code, signal, startError) => {
        if (finished) return;
        finished = true;
        if (clock) timers.clearTimeout(clock);
        running.delete(file);
        let r = startError
          ? { file, status: STATUS.FAIL, reason: `could not start: ${startError}`, counts: null, failing: [] }
          : classifyFile({ file, code, signal, stdout: out, killedBy: entry.killed });
        if (floors !== undefined) r = underFloor(r, floors[display(file)]);
        r.name = display(file);
        r.ms = Math.round((timers.now ?? (() => performance.now()))() - t0);
        r.slow = slowTests(out);
        if (r.status === STATUS.FAIL || r.status === STATUS.VACUOUS) { r.stdout = out; r.stderr = err; }
        results.set(file, r);
        onEvent({ type: 'exit', file, status: r.status, running: running.size });
        bump();
        resolve();
      };
      child.on('error', (e) => finish(null, null, e.code ?? e.message));
      child.on('close', (code, signal) => finish(code, signal));
    }));
  };

  const admission = async () => {
    const t0 = performance.now();
    try {
      const r = await read({ running: running.size }, { signal: reader.signal });
      if (r.verdict === 'UNMEASURED') { readings.unmeasured++; return true; }
      return r.verdict === 'BREATHE';
    } finally { readings.n++; readings.ms.push(Math.round(performance.now() - t0)); }
  };

  const timer = setTimeout(() => endRun('killed at the whole-run deadline', 'the whole-run deadline was reached'), deadlineMs);
  for (const s of STOP_SIGNALS) process.on(s, onStop);
  try {
    for (;;) {
      const seen = tick;
      while (queue.length && !ended) {
        let admit = running.size === 0; // the first file always runs, whatever the reading says
        if (!admit && !serial) admit = await Promise.race([admission(), over]);
        if (ended) break;
        if (!admit) { if (!serial) onEvent({ type: 'hold', file: queue[0], running: running.size }); break; }
        start(queue.shift());
      }
      if (ended || (queue.length === 0 && running.size === 0)) break;
      if (tick !== seen) continue; // a file exited while this pass was deciding
      await new Promise((resolve) => { waiter = resolve; });
    }
    // after a kill the closes arrive at once: wait for them, each kind of end by its own clock and never longer than one file may take
    await Promise.race([Promise.all(closes), new Promise((resolve) => setTimeout(resolve, Math.min(stopped ? STOP_WAIT_MS : END_WAIT_MS, fileTimeoutMs)).unref())]);
  } finally {
    clearTimeout(timer);
    for (const { child } of running.values()) { // a child the kill did not reach is reported below; its pipes and its handle no longer hold this process open
      killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    }
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { process.stderr.write(`wave-run: its temp folder ${temp} could not be removed (${e.code ?? e.message})\n`); }
    for (const s of STOP_SIGNALS) process.off(s, onStop); // last: until here a second Ctrl-C would leave the folder
  }
  for (const [file] of running) results.set(file, { file, name: display(file), status: STATUS.FAIL, reason: 'did not stop after the kill', counts: null, failing: [] });
  for (const file of queue) results.set(file, { file, name: display(file), status: STATUS.NOT_RUN, reason: `${ended[1]} before this file started`, counts: null, failing: [] });
  const ordered = files.map((f) => results.get(f));
  const summary = summarize(ordered, files.length);
  return { results: ordered, summary, exitCode: stopped ? 128 + os.constants.signals[stopped] : summary.red ? 1 : 0, stopped, readings };
}

// ---- the outer clock --------------------------------------------------------------------------------------------------------------------
// Every clock above runs in the runner's own process, so a loop there that never yields (a room's entry point, a hook of its own, a reader of a long line) stops them all. The entry point
// therefore starts ITSELF once more as a child, does nothing but wait, and at its own deadline ends that child with everything under it: the run is RED.
//   const outer = underOuterClock(import.meta.url, deadlineMs + OUTER_MARGIN_MS);
//   if (outer) process.exitCode = await outer; else { ...the run... }
// A room's scripts/test.mjs opens with these two lines, before it reads anything else; the command line below does the same. It answers null in the child, which goes on and does the work.
// NOT ENDED: what NOT ENDED says at the top, and an entry point that is itself killed from outside takes nothing with it.
export const OUTER_MARGIN_MS = 60000; // over the whole-run deadline: the kill of every file, the wait for their ends and the summary
const OUTER_NAME = 'WAVE_RUN_OUTER';
export function underOuterClock(entry, ms, { args = process.argv.slice(2), env = process.env } = {}) {
  if (env[OUTER_NAME] === String(process.ppid)) return null; // the name holds the parent's own id, so a copy that a grandchild inherits says nothing
  if (!posInt(ms)) throw new UsageError('the outer clock must be a positive whole number of milliseconds');
  return new Promise((resolve) => {
    let late = false;
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(entry), ...args], { stdio: 'inherit', windowsHide: true, env: { ...env, [OUTER_NAME]: String(process.pid) } });
    const forward = (signal) => { if (process.platform !== 'win32') child.kill(signal); }; // a Windows console tells every process in it by itself
    const end = (code) => { clearTimeout(clock); for (const s of STOP_SIGNALS) process.off(s, forward); resolve(late ? 1 : code); };
    const clock = setTimeout(() => {
      late = true;
      process.stderr.write(`wave-run: the outer clock (${ms} ms) ended the run: the runner did not end by itself -- RED\n`);
      killUnder(child);
      setTimeout(() => { child.unref(); end(1); }, STOP_WAIT_MS).unref();
    }, Math.min(ms, MAX_TIMER_MS));
    for (const s of STOP_SIGNALS) process.on(s, forward);
    child.on('error', (e) => { process.stderr.write(`wave-run: the runner could not start (${e.code ?? e.message})\n`); end(2); });
    child.on('exit', (code, signal) => end(code ?? 128 + (os.constants.signals[signal] ?? 0)));
  });
}
// The child and every process under it. On POSIX each test file leads a group of its own, so the tree is read from ps, and each of its processes is ended with the group it leads.
function killUnder(child) {
  if (process.platform === 'win32') { killTree(child); return; }
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 10000 });
  if (ps.status !== 0) process.stderr.write(`wave-run: the process list could not be read (${ps.error?.code ?? ps.signal ?? `exit ${ps.status}`}): only the runner was ended, a test file under it may still run\n`);
  const rows = String(ps.stdout ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const tree = [child.pid];
  for (let i = 0; i < tree.length; i++) for (const [pid, parent] of rows) if (parent === tree[i] && pid > 1 && !tree.includes(pid)) tree.push(pid);
  for (const pid of tree) for (const target of pid === child.pid ? [pid] : [-pid, pid]) { try { process.kill(target, 'SIGKILL'); } catch { /* it leads no group, or it has ended */ } }
}

// ---- the command line ------------------------------------------------------------------------------------------------------------------
const USAGE = `usage: ${SELF} --heap-mb N --file-timeout-ms N --deadline-ms N [--file-clock-ms N] [--cpu-max N] [--mem-min N] [--serial] [--floors FILE [--write-floors]] [--] <test files...>
  Runs each test file as its own node --test child, admitting the next only while a fresh machine reading says BREATHE (the first always runs).
  --heap-mb N          heap cap for every child and every process a test starts (required: the room's number)
  --file-timeout-ms N  clock per TEST, passed as --test-timeout (required)
  --deadline-ms N      whole-run deadline; the tree of every running file is killed there (required)
  --file-clock-ms N    wall clock of ONE file; the tree of a file still running at it is killed and the file is FAIL, the rest of the roster runs (optional)
  --cpu-max N          WAIT when CPU busy is at or above N percent (passed to the core only when given)
  --mem-min N          WAIT when free memory is below N percent (passed to the core only when given)
  --serial             one file at a time, no reading
  --floors FILE        the fewest tests of each file, {"floors": {"<file>": N}}: a file that reports fewer is FAIL, and a list that differs from the test files is refused (optional)
  --write-floors       with --floors: judge the run without them, then write them anew from it; one that would go down stays, is named, and the exit is 1
  Prints FAIL/VACUOUS/NOT-RUN lines, one SKIPPED line per skipped test (its name as a JSON string) and ONE summary line, last, on stdout; the diagnostics of a red file go to stderr. Exit 0 green, 1 red, 2 the runner itself could not run (stderr says why, and there is no summary line), 64 usage, 128 plus the signal's number when stopped (Ctrl-C: 130).
  Example: ${SELF} --heap-mb 2048 --file-timeout-ms 240000 --deadline-ms 600000 -- ${startOf(new URL('wave-run.test.mjs', import.meta.url)).replace(/^node /, '')}
`;

function parseArgs(argv) {
  const out = { files: [], serial: false, help: false, floorsFile: null, writeFloors: false };
  const num = { '--heap-mb': 'heapMb', '--file-timeout-ms': 'fileTimeoutMs', '--deadline-ms': 'deadlineMs', '--file-clock-ms': 'fileClockMs', '--cpu-max': 'cpuMax', '--mem-min': 'memMin' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out.files.push(...argv.slice(i + 1)); break; }
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--serial') out.serial = true;
    else if (a === '--write-floors') out.writeFloors = true;
    else if (a === '--floors') { out.floorsFile = argv[++i]; if (!out.floorsFile || out.floorsFile.startsWith('-')) throw new UsageError('--floors needs a file'); }
    else if (a in num) {
      const raw = argv[++i];
      if (!/^\d+$/.test(raw ?? '')) throw new UsageError(`${a} needs a whole number`);
      if (a.endsWith('-ms') && !(Number(raw) >= 1 && Number(raw) <= MAX_TIMER_MS)) throw new UsageError(`${a} must be a whole number of milliseconds from 1 to ${MAX_TIMER_MS} (got ${raw})`);
      out[num[a]] = Number(raw);
    } else if (a.startsWith('-')) throw new UsageError(`unknown argument: ${a}`);
    else out.files.push(a);
  }
  if (out.writeFloors && !out.floorsFile) throw new UsageError('--write-floors needs --floors FILE');
  return out;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) {
    process.stderr.write(`wave-run: ${e.message}\n${USAGE}`);
    process.exitCode = EXIT_USAGE;
    return;
  }
  if (args.help) { process.stdout.write(USAGE); return; }
  const outer = posInt(args.deadlineMs) ? underOuterClock(import.meta.url, args.deadlineMs + OUTER_MARGIN_MS) : null;
  if (outer) { process.exitCode = await outer; return; }
  let run;
  try {
    const floors = args.floorsFile && !args.writeFloors ? readFloors(args.floorsFile) : undefined;
    run = await runWaves({ ...args, floors, cwd: process.cwd(), env: process.env });
  } catch (e) {
    process.stderr.write(`wave-run: ${e.message}\n${e instanceof UsageError ? USAGE : ''}`);
    process.exitCode = e instanceof UsageError ? EXIT_USAGE : 2;
    return;
  }
  for (const r of run.results) {
    if (r.status === STATUS.PASS || r.status === STATUS.SKIP) continue;
    process.stdout.write(`${r.status} ${r.name}: ${r.reason}\n`);
    if (r.stdout || r.stderr) process.stderr.write(`--- ${r.name} (${r.status}) ---\n${r.stdout ?? ''}${r.stderr ?? ''}\n`);
  }
  for (const line of skippedLines(run.results)) process.stdout.write(`${line}\n`);
  for (const line of timeLines(run.results)) process.stdout.write(`${line}\n`);
  process.exitCode = run.exitCode;
  let { line } = run.summary;
  if (args.writeFloors) {
    const written = writeFloors(args.floorsFile, run);
    for (const line of written.lines) process.stdout.write(`${line}\n`);
    if (!written.ok) process.exitCode ||= 1;
    if (written.low?.length) line = summarize(run.results.map((r) => (written.low.includes(r.name) ? { ...r, status: STATUS.FAIL } : r)), run.results.length).line; // a file under its floor is a failure in the last line too
  }
  process.stdout.write(`${line}\n`, () => { if (run.stopped) process.exit(); }); // a stopped run waits for nothing that is still open
}

// dev:ino of what a path names, or null where the volume gives none (stat fails, or answers ino 0: a zero id would make any two files one)
function fileIdentity(p) {
  try {
    const s = fs.statSync(p, { bigint: true });
    return s.ino === 0n ? null : `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
}

function isMainModule(url) {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(url);
  try {
    return fs.realpathSync.native(self) === fs.realpathSync.native(process.argv[1]);
  } catch {
    // the real path cannot be resolved: compare file identity (stat follows a link, so a symlinked temp folder still matches); where stat gives no identity (it fails, or a volume answers ino 0) the
    // plain paths are the last resort
    const a = fileIdentity(self);
    const b = fileIdentity(process.argv[1]);
    return a !== null && b !== null ? a === b : path.resolve(self) === path.resolve(process.argv[1]);
  }
}

if (isMainModule(import.meta.url)) {
  // a reader that closed its end (a pipe into head) is no verdict on the files: the run keeps its own exit code
  for (const s of [process.stdout, process.stderr]) s.on('error', (e) => { if (e.code !== 'EPIPE') throw e; });
  main().catch((e) => { process.stderr.write(`wave-run: crashed (${e && e.message ? e.message : 'error'})\n`); process.exitCode = 2; });
}
