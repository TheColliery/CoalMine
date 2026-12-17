// wave-run.test.mjs -- the test runner that admits its files by the live machine reading.
// Hermetic: the fixtures are written into a scratch folder at run time, the reading is a stub that answers what the test says, and every child runs under a heap cap and a
// finite clock.: ./wave-run.mjs did not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STATUS, parseTap, classifyFile, summarize, nodeOptionsWithHeap, withStdoutSync, runWaves, defaultRead } from './wave-run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WAVE_RUN = path.join(HERE, 'wave-run.mjs');
const MACHINE_READING = path.join(HERE, 'machine-reading.mjs');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-run-test-'));
// The sandbox is removed by an 'exit' handler, registered on the line after it is made, before a write below can throw. test.after is skipped when the run ends early (an uncaught error, a call to
// process.exit) or the file throws while it loads; 'exit' still runs, so the sandbox goes then too, and there is no test.after here. A process killed from outside (a runner's timeout) runs neither.
process.once('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) { process.exitCode = 1; console.error('could not remove ' + SANDBOX + ': ' + e.message); } });

// The room-supplied numbers of every run here: a heap cap, a clock per file, a whole-run deadline.
const LIMITS = { heapMb: 512, fileTimeoutMs: 20000, deadlineMs: 60000 };

// ---- the fixtures: what a test file can do, written once into the sandbox ------------------------------------------------------------------
const FIXTURES = {
  // records what environment a test file of the run actually sees (the sandbox test below)
  'env-probe.fixture.mjs': "import { test } from 'node:test'; import fs from 'node:fs';\ntest('probe', () => fs.writeFileSync(process.env.WAVE_PROBE_OUT, JSON.stringify({ home: process.env.HOME ?? null, profile: process.env.USERPROFILE ?? null, tmpdir: process.env.TMPDIR ?? null, secret: process.env.OPERATOR_SECRET ?? null })));\n",
  'pass.fixture.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('real check', () => assert.equal(1, 1));\ntest('second check', () => assert.equal(2, 2));\n",
  'pass-slow.fixture.mjs': "import { test } from 'node:test';\ntest('slow check', async () => { await new Promise((r) => setTimeout(r, 700)); });\n",
  'fail.fixture.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('good', () => assert.ok(true));\ntest('bad one', () => assert.equal(1, 2));\n",
  'skip.fixture.mjs': "import { test } from 'node:test';\ntest('platform leg', { skip: 'no symlink here' }, () => {});\n",
  'mixed.fixture.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('runs', () => assert.ok(true));\ntest('platform leg', { skip: 'no symlink here' }, () => {});\n",
  // exit 0 before any test registers, and exit 0 inside a test before its assert: both read "# pass 1" and exit 0 on Node 24.19 (main's measurement, 2026-10-08)
  'exit0-before.fixture.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict';\nprocess.exit(0);\ntest('never registered', () => assert.equal(1, 2));\n",
  'exit0-inside.fixture.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('exits before its assert', () => { process.exit(0); assert.equal(1, 2); });\n",
  'no-tests.fixture.mjs': '// registers no test at all\nconst x = 1;\n',
  'throws-at-load.fixture.mjs': "throw new Error('load failure');\n",
  // a test that finishes but leaves a handle open: only --test-force-exit lets the file end
  'open-handle.fixture.mjs': "import { test } from 'node:test';\ntest('done', () => {});\nsetInterval(() => {}, 1000);\n",
  // an async test that never settles: --test-timeout cancels it
  'hang-async.fixture.mjs': "import { test } from 'node:test';\ntest('waits forever', () => new Promise(() => {}));\n",
  // a synchronous block: --test-timeout cannot cut it, only the whole-run deadline (and its tree kill) can
  'hang-sync.fixture.mjs': "import { test } from 'node:test';\ntest('spins', () => { for (;;) { /* never returns */ } });\n",
};
for (const [name, text] of Object.entries(FIXTURES)) fs.writeFileSync(path.join(SANDBOX, name), text);
const fx = (...names) => names.map((n) => path.join(SANDBOX, n + '.fixture.mjs'));

// A reading that answers from a script: each call takes the next answer, the last answer repeats.
const scripted = (...answers) => {
  const calls = [];
  const read = async (arg) => { calls.push(arg); return { verdict: answers[Math.min(calls.length - 1, answers.length - 1)] }; };
  read.calls = calls;
  return read;
};
const trace = () => { const ev = []; const onEvent = (e) => ev.push(e); onEvent.events = ev; return onEvent; };
const maxRunning = (ev) => Math.max(0, ...ev.filter((e) => e.type === 'start').map((e) => e.running));
const statuses = (r) => Object.fromEntries(r.results.map((x) => [path.basename(x.file).replace('.fixture.mjs', ''), x.status]));

// ---- the TAP reader (pure) --------------------------------------------------------------------------------------------------------------
const tap = (lines) => ['TAP version 13', ...lines].join('\n') + '\n';
const REAL_PASS = tap(['# Subtest: real check', 'ok 1 - real check', '# Subtest: second check', 'ok 2 - second check', '1..2', '# tests 2', '# suites 0', '# pass 2', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 150']);
const FILE_ONLY = (name) => tap(['# Subtest: ' + name, 'ok 1 - ' + name, '1..1', '# tests 1', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 120']);

test('parseTap: reads the top-level result lines, the plan and the summary counts; a nested subtest is not a top-level result', () => {
  const p = parseTap(tap(['# Subtest: a suite', '    # Subtest: inner', '    ok 1 - inner', '    1..1', 'ok 1 - a suite', '1..1', '# tests 2', '# suites 1', '# pass 2', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0']));
  assert.deepEqual(p.results.map((r) => r.name), ['a suite']);
  assert.equal(p.plan, 1);
  assert.deepEqual(p.counts, { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.deepEqual(parseTap('no tap here\n').results, []);
  assert.equal(parseTap('no tap here\n').counts, null);
});

test('classifyFile: a real pass is PASS, a failing test is FAIL naming the test, a cancelled test is FAIL', () => {
  const pass = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: REAL_PASS });
  assert.equal(pass.status, STATUS.PASS);
  assert.equal(pass.counts.pass, 2);
  const failTap = tap(['# Subtest: good', 'ok 1 - good', '# Subtest: bad one', 'not ok 2 - bad one', '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 0']);
  const fail = classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: failTap });
  assert.equal(fail.status, STATUS.FAIL);
  assert.deepEqual(fail.failing, ['bad one']);
  const cancelled = classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: tap(['# Subtest: hangs', 'not ok 1 - hangs', '1..1', '# tests 1', '# suites 0', '# pass 0', '# fail 0', '# cancelled 1', '# skipped 0', '# todo 0']) });
  assert.equal(cancelled.status, STATUS.FAIL);
  assert.match(cancelled.reason, /cancelled 1/);
});

test('classifyFile: exit 0 and "# pass 1" where the only result line names the FILE is VACUOUS, in the relative, the bare and the absolute spelling', () => {
  for (const name of ['exit0-before.fixture.mjs', 'scripts/lib/exit0-before.fixture.mjs', 'C:\\work\\scripts\\lib\\exit0-before.fixture.mjs', 'C:\\\\work\\\\scripts\\\\lib\\\\exit0-before.fixture.mjs' /* TAP doubles each backslash */, '/work/scripts/lib/exit0-before.fixture.mjs']) {
    const r = classifyFile({ file: 'scripts/lib/exit0-before.fixture.mjs', code: 0, signal: null, stdout: FILE_ONLY(name) });
    assert.equal(r.status, STATUS.VACUOUS, name);
    assert.match(r.reason, /no test of its own/);
  }
});

test('classifyFile: no plan line, no summary or zero tests with exit 0 is VACUOUS; a signal is FAIL; a non-zero exit with no TAP is FAIL; an all-skipped file is SKIP, never vacuous', () => {
  assert.equal(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: 'TAP version 13\n' }).status, STATUS.VACUOUS);
  assert.equal(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: '' }).status, STATUS.VACUOUS);
  const none = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: tap(['1..0', '# tests 0', '# suites 0', '# pass 0', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0']) });
  assert.equal(none.status, STATUS.VACUOUS);
  assert.match(none.reason, /registered no test/, 'named for what it is, not for the file-name tell');
  // exit 0 with a summary that still reports a failure or a cancelled test is a FAIL, whatever the exit code says
  for (const [fail, cancelled] of [[1, 0], [0, 1]]) {
    const inconsistent = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: tap(['# Subtest: x', 'ok 1 - x', '1..1', '# tests 1', '# suites 0', '# pass 1', '# fail ' + fail, '# cancelled ' + cancelled, '# skipped 0', '# todo 0']) });
    assert.equal(inconsistent.status, STATUS.FAIL, 'fail ' + fail + ' cancelled ' + cancelled);
    assert.match(inconsistent.reason, /exit 0 but the summary reports/);
  }
  const sig = classifyFile({ file: 'a.test.mjs', code: null, signal: 'SIGKILL', stdout: '' });
  assert.equal(sig.status, STATUS.FAIL);
  assert.match(sig.reason, /SIGKILL/);
  const noTap = classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: 'Could not find a.test.mjs\n' });
  assert.equal(noTap.status, STATUS.FAIL);
  const skipTap = tap(['# Subtest: platform leg', 'ok 1 - platform leg # SKIP no symlink here', '1..1', '# tests 1', '# suites 0', '# pass 0', '# fail 0', '# cancelled 0', '# skipped 1', '# todo 0']);
  const skip = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: skipTap });
  assert.equal(skip.status, STATUS.SKIP);
  assert.equal(skip.counts.skipped, 1);
  const mixedTap = tap(['# Subtest: runs', 'ok 1 - runs', '# Subtest: platform leg', 'ok 2 - platform leg # SKIP no symlink here', '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 1', '# todo 0']);
  assert.equal(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: mixedTap }).status, STATUS.PASS, 'a skipped leg beside a real pass is still a PASS file');
});

test('summarize: pass + fail + vacuous + skipped + not-run is reconciled against the roster, and a mismatch is RED by itself', () => {
  const r = (status, file) => ({ file, status, reason: status === STATUS.PASS ? '' : 'why', counts: null, failing: [] });
  const ok = summarize([r(STATUS.PASS, 'a'), r(STATUS.PASS, 'b'), r(STATUS.SKIP, 'c')], 3);
  assert.equal(ok.red, false);
  assert.match(ok.line, /3 files/);
  assert.match(ok.line, /pass 2/);
  assert.match(ok.line, /skipped 1/);
  assert.match(ok.line, /reconciled 3 of 3/);
  const red = summarize([r(STATUS.PASS, 'a'), r(STATUS.FAIL, 'b'), r(STATUS.VACUOUS, 'c'), r(STATUS.NOT_RUN, 'd')], 4);
  assert.equal(red.red, true);
  assert.match(red.line, /fail 1 \(b\)/);
  assert.match(red.line, /vacuous 1 \(c\)/);
  assert.match(red.line, /not-run 1 \(d\)/);
  assert.equal(summarize([r(STATUS.PASS, 'a'), r(STATUS.NOT_RUN, 'b')], 2).red, true, 'a file that never started is not a green run');
  assert.equal(summarize([r(STATUS.PASS, 'a'), r(STATUS.VACUOUS, 'b')], 2).red, true, 'a vacuous file is not a green run');
  assert.equal(summarize([r(STATUS.PASS, 'a'), r(STATUS.FAIL, 'b')], 2).red, true);
  const mismatch = summarize([r(STATUS.PASS, 'a')], 2);
  assert.equal(mismatch.red, true);
  assert.match(mismatch.line, /MISMATCH 1 of 2/);
});

test('nodeOptionsWithHeap: the room\'s cap rides NODE_OPTIONS; a caller\'s own heap flag is kept, in either spelling, and never doubled', () => {
  assert.equal(nodeOptionsWithHeap('', 512), '--max-old-space-size=512');
  assert.equal(nodeOptionsWithHeap('--no-warnings', 512), '--no-warnings --max-old-space-size=512');
  assert.equal(nodeOptionsWithHeap('--max-old-space-size=1024', 512), '--max-old-space-size=1024');
  assert.equal(nodeOptionsWithHeap('--max_old_space_size=1024 --no-warnings', 512), '--max_old_space_size=1024 --no-warnings');
});

// ---- the admission loop (real children, a stub reading) ---------------------------------------------------------------------------------
test('a permanent WAIT never stops the run: at least one file is always running, so every file still runs, one at a time', async () => {
  const onEvent = trace();
  const r = await runWaves({ files: fx('pass', 'pass-slow', 'mixed'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('WAIT'), onEvent });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.PASS, STATUS.PASS, STATUS.PASS]);
  assert.equal(maxRunning(onEvent.events), 1, 'a WAIT holds every second file');
  assert.ok(onEvent.events.some((e) => e.type === 'hold'), 'a hold was recorded');
  assert.equal(r.exitCode, 0);
});

test('a WAIT holds the next file until a running one exits, a BREATHE admits it beside the running one', async () => {
  const held = trace();
  await runWaves({ files: fx('pass-slow', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('WAIT'), onEvent: held });
  const startOfSecond = held.events.findIndex((e) => e.type === 'start' && e.file.endsWith('pass.fixture.mjs'));
  const exitOfFirst = held.events.findIndex((e) => e.type === 'exit' && e.file.endsWith('pass-slow.fixture.mjs'));
  assert.ok(exitOfFirst >= 0 && startOfSecond > exitOfFirst, 'the second file started only after the first exited');
  const open = trace();
  const reading = scripted('BREATHE');
  await runWaves({ files: fx('pass-slow', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: reading, onEvent: open });
  assert.equal(maxRunning(open.events), 2, 'the second file started beside the first');
  assert.deepEqual(reading.calls, [{ running: 1 }], 'one reading, taken with the number of files already running');
});

test('a WAIT then a BREATHE: the file held at the first reading is admitted at the second', async () => {
  const onEvent = trace();
  const reading = scripted('WAIT', 'BREATHE');
  const r = await runWaves({ files: fx('pass-slow', 'pass', 'mixed'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: reading, onEvent });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.PASS, STATUS.PASS, STATUS.PASS]);
  assert.ok(reading.calls.length >= 2, 'the reading was taken again after the hold');
  assert.ok(onEvent.events.filter((e) => e.type === 'hold').length >= 1);
});

test('--serial runs one file at a time and takes no reading at all', async () => {
  const onEvent = trace();
  const reading = scripted('BREATHE');
  const r = await runWaves({ files: fx('pass', 'pass-slow', 'skip'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: reading, onEvent });
  assert.equal(maxRunning(onEvent.events), 1);
  assert.equal(reading.calls.length, 0);
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.PASS, STATUS.PASS, STATUS.SKIP]);
});

test('one failing file turns the run red and the summary names it; the other files still ran', async () => {
  const r = await runWaves({ files: fx('pass', 'fail', 'mixed'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('BREATHE') });
  assert.deepEqual(statuses(r), { pass: STATUS.PASS, fail: STATUS.FAIL, mixed: STATUS.PASS });
  assert.equal(r.exitCode, 1);
  assert.match(r.summary.line, /fail 1 \(fail\.fixture\.mjs\)/);
  assert.deepEqual(r.results.find((x) => x.file.endsWith('fail.fixture.mjs')).failing, ['bad one']);
});

test('a file that exits 0 before its tests, and one that exits 0 inside a test, are VACUOUS: never a pass, never a fail, the run is red and names them', async () => {
  const r = await runWaves({ files: fx('pass', 'exit0-before', 'exit0-inside', 'no-tests'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('BREATHE') });
  assert.deepEqual(statuses(r), { pass: STATUS.PASS, 'exit0-before': STATUS.VACUOUS, 'exit0-inside': STATUS.VACUOUS, 'no-tests': STATUS.VACUOUS });
  assert.equal(r.exitCode, 1, 'a run with a vacuous file is not green');
  assert.match(r.summary.line, /vacuous 3 \(exit0-before\.fixture\.mjs, exit0-inside\.fixture\.mjs, no-tests\.fixture\.mjs\)/);
  assert.match(r.summary.line, /pass 1/);
  assert.match(r.summary.line, /reconciled 4 of 4/);
});

test('the NODE_TEST_CONTEXT of a parent test runner never reaches a child: it would switch the child to a binary format and leave no TAP to read', async () => {
  const r = await runWaves({ files: fx('pass'), cwd: SANDBOX, env: sandboxEnv({ NODE_TEST_CONTEXT: 'child-v8' }), ...LIMITS, read: scripted('BREATHE') });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.PASS]);
});

test('a file that leaves a handle open still ends (--test-force-exit), and a test that never settles is cancelled at the clock of the room: FAIL naming the cancel', async () => {
  const open = await runWaves({ files: fx('open-handle'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(open.results.map((x) => x.status), [STATUS.PASS]);
  const hung = await runWaves({ files: fx('hang-async'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, fileTimeoutMs: 1500, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(hung.results.map((x) => x.status), [STATUS.FAIL]);
  assert.match(hung.results[0].reason, /cancelled 1/);
});

test('a module that throws at load is FAIL; a listed file that does not exist is FAIL without a child', async () => {
  const gone = path.join(SANDBOX, 'not-here.fixture.mjs');
  const onEvent = trace();
  const r = await runWaves({ files: [...fx('throws-at-load'), gone], cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('BREATHE'), onEvent });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.FAIL, STATUS.FAIL]);
  assert.match(r.results[1].reason, /missing/);
  assert.equal(onEvent.events.filter((e) => e.type === 'start').length, 1, 'no child for the missing file');
});

test('the whole-run deadline kills a hung file\'s tree and the run ends; a file never started is NOT-RUN and the roster still reconciles', async () => {
  const r = await runWaves({ files: fx('hang-sync', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, deadlineMs: 2500, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.FAIL, STATUS.NOT_RUN]);
  assert.match(r.results[0].reason, /whole-run deadline/);
  assert.match(r.results[1].reason, /before this file started/);
  assert.equal(r.exitCode, 1);
  assert.match(r.summary.line, /reconciled 2 of 2/);
});

test('the summary counts match the files: five files of five kinds, one line, every count named', async () => {
  const r = await runWaves({ files: fx('pass', 'mixed', 'skip', 'fail', 'exit0-before'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('BREATHE') });
  const s = r.summary;
  assert.deepEqual(s.counts, { pass: 2, fail: 1, vacuous: 1, skipped: 1, notRun: 0 });
  assert.equal(s.line.split('\n').length, 1, 'one line');
  assert.match(s.line, /^wave-run: 5 files · pass 2 · fail 1 \(fail\.fixture\.mjs\) · vacuous 1 \(exit0-before\.fixture\.mjs\) · skipped 1 · not-run 0 · reconciled 5 of 5 — RED$/);
});

test('an unreadable machine (exit 2 of the reading) never blocks a file and is counted', async () => {
  const unmeasured = async () => ({ verdict: 'UNMEASURED' });
  const onEvent = trace();
  const r = await runWaves({ files: fx('pass-slow', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: unmeasured, onEvent });
  assert.equal(maxRunning(onEvent.events), 2);
  assert.equal(r.readings.unmeasured, 1);
});

test('refuses a run with no finite clock, a duplicate file or an empty roster: the numbers are the room\'s, the clock is not optional', async () => {
  const base = { files: fx('pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, read: scripted('BREATHE') };
  await assert.rejects(runWaves({ ...base, deadlineMs: undefined }), /deadlineMs/);
  await assert.rejects(runWaves({ ...base, fileTimeoutMs: 0 }), /fileTimeoutMs/);
  await assert.rejects(runWaves({ ...base, heapMb: -1 }), /heapMb/);
  await assert.rejects(runWaves({ ...base, files: [...fx('pass'), ...fx('pass')] }), /twice/);
  await assert.rejects(runWaves({ ...base, files: [] }), /no test files/);
});

// ---- the reading itself: the byte-equal core, called as a child --------------------------------------------------------------------------
// CoalFace's machine-reading.mjs, adopted by blob id and NEVER edited here (the owner's rule, an improvement found here goes back to CoalFace, whose head builds it in its own belt,
// and this folder re-adopts by blob id). Source: CoalFace commit 87e5cfb (the file at skills/coalface/scripts/machine-reading.mjs, its plugin/ twin the same blob).
const MACHINE_READING_BLOB = '9e73258f6215350d87f0240aa422f66d69bb3c14'; // re-pinned 2026-12-01: CoalFace 923399f, skills/coalface/scripts/machine-reading.mjs (two comments name no house id any more); was 12192a84 (87e5cfb)
test('machine-reading.mjs is CoalFace\'s file byte for byte (its git blob id, line endings as the repository stores them)', () => {
  const text = fs.readFileSync(MACHINE_READING).toString('utf8').replace(/\r\n/g, '\n');
  const body = Buffer.from(text, 'utf8');
  const id = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex');
  assert.equal(id, MACHINE_READING_BLOB);
});

// A stand-in for the core: prints its own argv as JSON (with the verdict its exit code stands for) and exits with the code the test gives it.
const stubReader = (name, code, body) => {
  const p = path.join(SANDBOX, name);
  fs.writeFileSync(p, body ?? ('process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), verdict: ' + JSON.stringify(code === 0 ? 'BREATHE' : 'WAIT') + ' }) + String.fromCharCode(10)); process.exitCode = ' + code + ';'));
  return p;
};

test('defaultRead maps the exit codes of the core: 0 BREATHE, 1 WAIT, 2 or a garbage line or a missing reader UNMEASURED (never a block), 64 a usage error that throws', async () => {
  const t = LIMITS.fileTimeoutMs;
  assert.equal((await defaultRead({ readerPath: stubReader('r0.mjs', 0), timeoutMs: t })({ running: 1 })).verdict, 'BREATHE');
  assert.equal((await defaultRead({ readerPath: stubReader('r1.mjs', 1), timeoutMs: t })({ running: 1 })).verdict, 'WAIT');
  assert.equal((await defaultRead({ readerPath: stubReader('r2.mjs', 2), timeoutMs: t })({ running: 1 })).verdict, 'UNMEASURED');
  assert.equal((await defaultRead({ readerPath: stubReader('rg.mjs', 0, 'process.stdout.write("not json");'), timeoutMs: t })({ running: 1 })).verdict, 'UNMEASURED');
  assert.equal((await defaultRead({ readerPath: path.join(SANDBOX, 'no-such-reader.mjs'), timeoutMs: t })({ running: 1 })).verdict, 'UNMEASURED');
  await assert.rejects(defaultRead({ readerPath: stubReader('r64.mjs', 64), timeoutMs: t })({ running: 1 }), /usage/);
});

test('defaultRead passes the running count and the thresholds the room gives to the core as its own flags, and passes nothing it was not given', async () => {
  const reader = stubReader('rargs.mjs', 0);
  const full = await defaultRead({ readerPath: reader, timeoutMs: LIMITS.fileTimeoutMs, cpuMax: 70, memMin: 15 })({ running: 3 });
  assert.deepEqual(full.raw.argv, ['--json', '--running', '3', '--cpu-max', '70', '--mem-min', '15']);
  const bare = await defaultRead({ readerPath: reader, timeoutMs: LIMITS.fileTimeoutMs })({ running: 1 });
  assert.deepEqual(bare.raw.argv, ['--json', '--running', '1'], 'no threshold of ours is passed: the defaults of the core apply');
});

// A functioning reader returns BREATHE or WAIT, with its thresholds, even when an axis is unmeasured (the core reads
// os.cpus() for the CPU and process.availableMemory() for memory, never os.freemem(); an unmeasured axis never blocks on its own, and only every axis unmeasured admits nothing beyond --running 0). The test used to accept
// UNMEASURED as well, which is exactly what a core that crashes, exits 2 or prints nothing readable becomes, so a broken core passed. UNMEASURED stays a legitimate verdict of the STUB cores above (a missing reader,
// a garbage line, exit 2); against the real one it is a failure.
test('defaultRead against the real core: one reading comes back as BREATHE or WAIT with both thresholds, never UNMEASURED and no error, within the clock of the room', async () => {
  const r = await defaultRead({ readerPath: MACHINE_READING, timeoutMs: LIMITS.fileTimeoutMs })({ running: 1 });
  assert.ok(['BREATHE', 'WAIT'].includes(r.verdict), `${r.verdict} ${r.error ?? ''}`);
  assert.equal(r.error, undefined);
  assert.equal(typeof r.raw.thresholds.cpuMaxPct, 'number');
  assert.equal(typeof r.raw.thresholds.memMinPct, 'number');
});

// A runner whose checkout root is reached through a link (a junction on Windows, a symlinked folder elsewhere, as on a CI runner) starts the core by
// the linked path. Node realpaths the module's own URL but keeps argv[1] as typed, so a guard that compared the two raw ran nothing and every reading
// came back UNMEASURED. The link points at a sandbox copy of the core, never at this folder, and is removed by its own test. The capability is
// probed: a volume that refuses the link skips this leg visibly.
test('defaultRead against the real core started through a linked folder: still BREATHE or WAIT, never UNMEASURED', async (t) => {
  const real = path.join(SANDBOX, 'reader-real');
  const linked = path.join(SANDBOX, 'reader-linked');
  fs.mkdirSync(real);
  fs.copyFileSync(MACHINE_READING, path.join(real, 'machine-reading.mjs'));
  try { fs.symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`this volume refuses a folder link (${e.code})`); return; }
  try {
    const r = await defaultRead({ readerPath: path.join(linked, 'machine-reading.mjs'), timeoutMs: LIMITS.fileTimeoutMs, env: sandboxEnv() })({ running: 1 });
    assert.ok(['BREATHE', 'WAIT'].includes(r.verdict), `${r.verdict} ${r.error ?? ''}`);
    assert.equal(r.error, undefined);
  } finally { fs.unlinkSync(linked); }
});

// The reader child a test starts gets the sandbox's environment, never the operator's HOME and TEMP. defaultRead takes the child's
// environment as an option; with none it inherits, as the runner always did. A probe reader prints the HOME it was given.
test('defaultRead hands the reader child the environment it is given, and inherits only when none is given', async () => {
  const probe = path.join(SANDBOX, 'env-probe-reader.mjs');
  fs.writeFileSync(probe, "console.log(JSON.stringify({ home: process.env.HOME ?? null }));" + String.fromCharCode(10));
  const given = await defaultRead({ readerPath: probe, timeoutMs: LIMITS.fileTimeoutMs, env: sandboxEnv() })({ running: 1 });
  assert.equal(given.verdict, 'BREATHE', given.error ?? '');
  assert.equal(given.raw.home, SANDBOX, 'the reader got the sandbox HOME');
  // The inherit leg runs inside a parent this test sandboxes (its own HOME), so the reader inherits that, never the operator's HOME and TEMP
  const parentHome = path.join(SANDBOX, 'inherit-home');
  const code = 'const [, probe, waveRun, timeoutMs] = process.argv; const { defaultRead } = await import(waveRun); const r = await defaultRead({ readerPath: probe, timeoutMs: Number(timeoutMs) })({ running: 1 }); console.log(JSON.stringify(r.raw));';
  const parent = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', code, probe, pathToFileURL(WAVE_RUN).href, String(LIMITS.fileTimeoutMs)], { encoding: 'utf8', timeout: 60000, env: { ...sandboxEnv(), HOME: parentHome } });
  assert.equal(parent.status, 0, parent.stderr);
  assert.equal(JSON.parse(parent.stdout.trim()).home, parentHome, 'with no environment given, the reader inherits its parent\'s (here a sandboxed parent)');
});

// A hook of a commit made from a linked worktree gets GIT_DIR and GIT_INDEX_FILE; a test file that handed them on to a fixture's git would write in the repository being committed to.
test('a test file gets no GIT_ name of the runner\'s environment, in any case, and every other name still reaches it -- RED before 2026-12-17', () => {
  const out = path.join(SANDBOX, 'git-names.json');
  fs.writeFileSync(path.join(SANDBOX, 'git-names.fixture.mjs'), "import { test } from 'node:test'; import fs from 'node:fs';" + String.fromCharCode(10) + "test('names', () => fs.writeFileSync(process.env.WAVE_PROBE_OUT, JSON.stringify(Object.keys(process.env).filter((k) => /^(GIT_|WAVE_PROBE)/i.test(k)))));" + String.fromCharCode(10));
  const r = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('git-names')], { WAVE_PROBE_OUT: out, GIT_DIR: path.join(SANDBOX, 'elsewhere', '.git'), GIT_WORK_TREE: SANDBOX, GIT_INDEX_FILE: path.join(SANDBOX, 'index'), git_prefix: 'x/' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['WAVE_PROBE_OUT']);
});

// ---- the command line -----------------------------------------------------------------------------------------------------------------
// The environment of a child this file starts: named keys, never a copy of the process's own. The sandbox stands in for the operator's HOME, profile and temp folders.
const BASE_ENV_KEYS = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'PATHEXT', 'ComSpec'];
const sandboxEnv = (extra = {}) => ({
  ...Object.fromEntries(BASE_ENV_KEYS.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
  GIT_CEILING_DIRECTORIES: path.dirname(SANDBOX), GIT_CONFIG_NOSYSTEM: '1',
  ...extra,
  // the home and temp keys come after the caller's object: a case that needs another folder writes it after the spread of this answer
  HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX,
});
const cli = (args, extra) => spawnSync(process.execPath, [WAVE_RUN, ...args], { cwd: SANDBOX, encoding: 'utf8', timeout: 90000, env: sandboxEnv(extra) });
// Every runWaves child of this file gets the same sandbox: the runner hands `env` to each test child as it is, so a process.env there leaked the operator's own.
const SANDBOX_ENV = sandboxEnv();

// The cli() helper and the direct spawn of WAVE_RUN passed no `env`, so the runner and every test
// child it started got the operator's real HOME, USERPROFILE, TEMP, TMP, TMPDIR and CLAUDE_CONFIG_DIR (and any token in the shell). Both now go through sandboxEnv(): named keys only (the program path, and SystemRoot
// where Windows needs it), the folders of the sandbox, no GIT_ name but the two the flock allows, and whatever the case names in `extra`.
test('a run started through the command line sees the sandbox, never the operator\'s HOME, USERPROFILE, TMPDIR or an ambient token', () => {
  const out = path.join(SANDBOX, 'env-probe.json');
  process.env.OPERATOR_SECRET = 'operator-secret-' + process.pid; // an ambient value the child must not receive
  try {
    const r = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('env-probe')], { WAVE_PROBE_OUT: out });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally { delete process.env.OPERATOR_SECRET; }
  const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(seen, { home: SANDBOX, profile: SANDBOX, tmpdir: SANDBOX, secret: null });
  const env = sandboxEnv({ A: '1' });
  assert.ok(!Object.keys(env).some((k) => /^GIT_/.test(k) && !['GIT_CEILING_DIRECTORIES', 'GIT_CONFIG_NOSYSTEM'].includes(k)), 'no GIT_ name beyond the two the flock allows');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.A, '1');
});

test('the command line: --help prints usage and exits 0, a missing clock or an unknown flag exits 64 with the usage line on stderr', () => {
  const help = cli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--deadline-ms/);
  const noClock = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--', ...fx('pass')]);
  assert.equal(noClock.status, 64);
  assert.match(noClock.stderr, /--deadline-ms/);
  const unknown = cli(['--nope']);
  assert.equal(unknown.status, 64);
  assert.match(unknown.stderr, /unknown argument/);
});

// This test's line count includes a line added by design: a green run with a skipped test now prints that test's SKIPPED line before the one summary line.
test('the command line: a serial run over real files prints its SKIPPED lines and one summary line, last, on stdout and exits 0; a vacuous file makes it exit 1 and print its FAIL-style line', () => {
  const green = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('pass', 'skip')]);
  assert.equal(green.status, 0, green.stdout + green.stderr);
  const lines = green.stdout.trim().split(/\r?\n/);
  assert.deepEqual(lines.slice(0, -1).filter((l) => !l.startsWith('TIME ')), ['SKIPPED skip.fixture.mjs: "platform leg"']);
  assert.deepEqual(lines.filter((l) => l.startsWith('TIME ')).map((l) => l.replace(/: \d+\.\d s$/, '')), ['TIME pass.fixture.mjs', 'TIME skip.fixture.mjs'], 'one TIME line per file, before the summary');
  assert.match(lines.at(-1), /^wave-run: 2 files · pass 1 · fail 0 · vacuous 0 · skipped 1 · not-run 0 · reconciled 2 of 2 — GREEN$/);
  const red = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('pass', 'exit0-before')]);
  assert.equal(red.status, 1);
  assert.match(red.stdout, /^VACUOUS .*exit0-before\.fixture\.mjs: /m);
  assert.match(red.stdout, /RED$/m);
});

// ---- a force-exited file process must not lose the tail of its report on a POSIX pipe; a hang before the first test needs a clock of its own ----
// A POSIX pipe, SIMULATED (a Windows pipe is blocking, so the loss cannot happen on the machine that wrote this): in the test FILE's own process (the runner's child) the first
// 32 KiB written go through at once, the rest is queued and dies with process.exit() -- unless the stream was switched to blocking, which is what stdout-sync.mjs does.
const SIM = [
  "if (process.env.NODE_TEST_CONTEXT === 'child-v8') {",
  '  const out = process.stdout;',
  '  let written = 0;',
  '  let blocking = false;',
  '  const h = out._handle;',
  "  if (h && typeof h.setBlocking === 'function') { const real = h.setBlocking.bind(h); h.setBlocking = (v) => { blocking = !!v; return real(v); }; }",
  '  const realWrite = out.write.bind(out);',
  '  out.write = function (chunk, enc, cb) {',
  "    const n = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;",
  '    const direct = blocking || written + n <= 32768;',
  '    written += n;',
  '    if (direct) return realWrite(chunk, enc, cb);',
  '    setTimeout(() => realWrite(chunk, enc, cb), 400);',
  '    return true;',
  '  };',
  '}',
  '',
].join(String.fromCharCode(10));
fs.writeFileSync(path.join(SANDBOX, 'async-pipe.sim.mjs'), SIM);
const SIM_NODE_OPTIONS = '--import ' + pathToFileURL(path.join(SANDBOX, 'async-pipe.sim.mjs')).href;
const MANY = 300;
fs.writeFileSync(path.join(SANDBOX, 'many.fixture.mjs'), "import { test } from 'node:test';" + String.fromCharCode(10) + 'for (let i = 0; i < ' + MANY + "; i++) test('t' + i, () => {});" + String.fromCharCode(10));
// a hang BEFORE the first test: --test-timeout never applies to it, only a clock on the file itself can end it
fs.writeFileSync(path.join(SANDBOX, 'hang-top.fixture.mjs'), "import { test } from 'node:test';" + String.fromCharCode(10) + 'setInterval(() => {}, 1000);' + String.fromCharCode(10) + 'await new Promise(() => {});' + String.fromCharCode(10));

// A FILE CLOCK IS NEVER SIZED FROM A WALL TIME (it was once sized from a measured solo run, and two such runs saw different loads and flaked). The clock is the wall clock of
// EVERY file the run starts, so a fixed figure also kills a PASSING file whenever a loaded runner starts it late (CoalWash PR #23, run 38774701714). Its policy is tested with injected timers; a
// command-line test hands a fixed clock only to a file that never ends on its own (a hang).
// The limits that go with a file clock : node's --test-timeout at twice the clock, never the fixed 20 s, so under load the
// sized clock cannot pass it and leave Node 22 to cancel the hang by the wrong clock; the whole-run deadline four clocks and 20 s.
const clockedLimits = (clock) => ({ ...LIMITS, fileTimeoutMs: clock * 2, deadlineMs: clock * 4 + 20000, fileClockMs: clock });
// A loaded runner stood in for: a preload that makes EVERY node of the tree (the runner's children included) sleep before it runs, handed on NODE_OPTIONS, which the runner carries into each child.
// 1,500 ms: every node of a slow-start run pays it, so it is the largest cost of the test that uses it; any start above the fixed clock below makes the witness.
const SLOW_START_MS = 1500;
// The preload also writes its node's arguments to a log, so the slow-start test can prove the preload reached the file's own node and its kill is not
// only a slow runner's.
const SLOW_START_LOG = path.join(SANDBOX, 'slow-start.log');
fs.writeFileSync(path.join(SANDBOX, 'slow-start.preload.mjs'), "import fs from 'node:fs';" + String.fromCharCode(10) + "fs.appendFileSync(new URL('./slow-start.log', import.meta.url), " + 'JSON.stringify(process.argv.slice(1)) + String.fromCharCode(10));' + String.fromCharCode(10) + 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ' + SLOW_START_MS + ');' + String.fromCharCode(10));
const SLOW_START_ENV = { NODE_OPTIONS: '--import ' + pathToFileURL(path.join(SANDBOX, 'slow-start.preload.mjs')).href };
// A slow RUNNER spends time in node's own start before any preload runs, and on a hosted Windows runner that time
// passed the 1,000 ms file clock, so the passing file was killed before the preload wrote its log line. That start made deterministic: a preload that sleeps
// past the clock BEFORE the logging one, so every node of the run is still starting when the clock fires. It EXERCISES that variant on every run and pins
// nothing: no assertion reads it, and the clocked run passes under the slow start alone. It costs about a second.
const SLOW_RUNNER_MS = 1200;
fs.writeFileSync(path.join(SANDBOX, 'slow-runner.preload.mjs'), 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ' + SLOW_RUNNER_MS + ');' + String.fromCharCode(10));
const SLOW_RUNNER_ENV = { NODE_OPTIONS: '--import ' + pathToFileURL(path.join(SANDBOX, 'slow-runner.preload.mjs')).href + ' ' + SLOW_START_ENV.NODE_OPTIONS };
const STDOUT_SYNC_URL = pathToFileURL(path.join(HERE, 'stdout-sync.mjs')).href;

test('the simulation is faithful: with no preload a force-exited file of 300 tests loses the end of its TAP and reads VACUOUS (the control for the fix below)', () => {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-force-exit', path.join(SANDBOX, 'many.fixture.mjs')], {
    cwd: SANDBOX, env: sandboxEnv({ NODE_OPTIONS: SIM_NODE_OPTIONS }), encoding: 'utf8', timeout: 60000,
  });
  const c = classifyFile({ file: 'many.fixture.mjs', code: r.status, signal: r.signal, stdout: r.stdout });
  assert.ok(c.status === STATUS.VACUOUS || c.status === STATUS.FAIL, `the loss must show: ${c.status} ${c.reason}`);
  assert.notEqual(c.status, STATUS.PASS);
});

test('every child gets the stdout preload: the 300 tests of a force-exited file all report under the simulated POSIX pipe -- RED before the fix', async () => {
  const r = await runWaves({ files: fx('many'), cwd: SANDBOX, env: sandboxEnv({ NODE_OPTIONS: SIM_NODE_OPTIONS }), ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.equal(r.results[0].status, STATUS.PASS, r.results[0].reason);
  assert.equal(r.results[0].counts.tests, MANY);
  assert.equal(r.exitCode, 0);
});

test('withStdoutSync: the preload goes AFTER what the caller already set in NODE_OPTIONS, once, and the other variables are kept', () => {
  assert.equal(withStdoutSync({ A: '1' }).NODE_OPTIONS, '--import ' + STDOUT_SYNC_URL);
  assert.equal(withStdoutSync({ A: '1' }).A, '1');
  const mine = '--import file:///sim.mjs --max-old-space-size=512';
  assert.equal(withStdoutSync({ NODE_OPTIONS: mine }).NODE_OPTIONS, mine + ' --import ' + STDOUT_SYNC_URL);
  const once = withStdoutSync({ NODE_OPTIONS: mine });
  assert.equal(withStdoutSync(once), once, 'a second call adds nothing');
});

test('the stdout preload is silent and harmless: with stdout a pipe, a file or nothing it exits 0 and says nothing', () => {
  const out = path.join(SANDBOX, 'preload-out.txt');
  const fd = fs.openSync(out, 'w+'); // read back through this descriptor, never through the path again
  try {
    const piped = spawnSync(process.execPath, ['--import', STDOUT_SYNC_URL, '-e', "process.stdout.write('hello'); process.stderr.write('')"], { encoding: 'utf8', timeout: 30000, env: sandboxEnv() });
    assert.equal(piped.status, 0);
    assert.equal(piped.stdout, 'hello');
    assert.equal(piped.stderr, '');
    const toFile = spawnSync(process.execPath, ['--import', STDOUT_SYNC_URL, '-e', "process.stdout.write('hello')"], { stdio: ['ignore', fd, 'pipe'], encoding: 'utf8', timeout: 30000, env: sandboxEnv() });
    assert.equal(toFile.status, 0);
    assert.equal(toFile.stderr, '');
    const none = spawnSync(process.execPath, ['--import', STDOUT_SYNC_URL, '-e', '1'], { stdio: 'ignore', timeout: 30000, env: sandboxEnv() });
    assert.equal(none.status, 0);
    const got = Buffer.alloc(16);
    assert.equal(got.toString('utf8', 0, fs.readSync(fd, got, 0, got.length, 0)), 'hello', 'the output of the child reached the file');
  } finally {
    fs.closeSync(fd);
  }
});

test('the stdout preload switches BOTH pipes, stdout and stderr, to blocking (a recorder loaded first sees the two calls)', () => {
  const rec = path.join(SANDBOX, 'record-blocking.mjs');
  fs.writeFileSync(rec, [
    'globalThis.__calls = [];',
    "for (const [name, s] of [['stdout', process.stdout], ['stderr', process.stderr]]) {",
    "  const h = s._handle;",
    "  if (h && typeof h.setBlocking === 'function') { const real = h.setBlocking.bind(h); h.setBlocking = (v) => { globalThis.__calls.push(name + ':' + v); return real(v); }; }",
    '}',
    '',
  ].join(String.fromCharCode(10)));
  // Under the canon runner every child inherits the preload through NODE_OPTIONS, and NODE_OPTIONS imports run BEFORE the command line's, so a recorder
  // started the old way sees nothing. This child therefore gets an EMPTY NODE_OPTIONS (its heap cap rides its own argv) and loads the preload only by the flag below: the test means the same
  // alone and under the runner, and the runner's claim that every node process of the run inherits the preload stays true (the preload is not moved onto a command line).
  const probe = (extra, over = {}) => spawnSync(process.execPath, ['--max-old-space-size=256', ...extra, '-e', 'console.log(JSON.stringify(globalThis.__calls))'], { encoding: 'utf8', timeout: 30000, env: sandboxEnv({ NODE_OPTIONS: '', ...over }) });
  const r = probe(['--import', pathToFileURL(rec).href, '--import', STDOUT_SYNC_URL]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()).sort(), ['stderr:true', 'stdout:true']);
  // the control: the shape the runner hands a child (the preload already in NODE_OPTIONS) runs the preload first, so a recorder behind it sees no call -- why the strip above is needed
  const inherited = probe(['--import', pathToFileURL(rec).href], withStdoutSync(sandboxEnv({ NODE_OPTIONS: '' })));
  assert.equal(inherited.status, 0, inherited.stderr);
  assert.deepEqual(JSON.parse(inherited.stdout.trim()), []);
});

// 2026-10-16 (CoalWash PR #23, run 38774701714, the Windows leg: [FAIL, FAIL] where [FAIL, PASS] was expected, 4.8 s): the clock is the wall clock of EVERY file the run starts, so a fixed 2,000 ms also killed the
// PASSING file whenever a loaded runner took more than two seconds to start it (a node child with a heap cap and the stdout preload). Reproduced here by making every node start take 2.5 s (a preload that sleeps,
// NODE_OPTIONS=--import=<it>): the old test read [FAIL, FAIL] in 4.7 s, the runner's own figure. The clock was then sized from a measured solo run of the passing file; since then no test sizes a
// wall clock: the test below fires an injected clock from the run's own events.
// The clock's POLICY is tested with no wall time at all. runWaves takes its file clock from an injectable timer pair (`timers`); this test's clock fires only
// when the test fires it: as soon as the hanging file starts, and again after the run, when the passing file has ended. So a file still running at its clock is killed and named, a file that ended
// before its clock is spared (its timer was cleared at its exit and the late firing does nothing), and the next file still runs, whatever the load. The command-line tests below keep only
// what needs no sizing: a hang killed at a fixed clock (a hang never ends on its own), and the slow-start witness of why a wall clock cannot be sized for every machine.
const fakeTimers = () => {
  const made = [];
  return {
    made,
    setTimeout: (fn, ms) => { const h = { fn, ms, cleared: false, fired: false }; made.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cleared = true; },
    fire: () => { for (const h of made) if (!h.cleared && !h.fired) { h.fired = true; h.fn(); } },
  };
};
test('the file clock: a file still running at its clock is killed (FAIL naming it), a file that ended before it is spared, and the next file still runs -- an injected clock fired by the run\'s own events, no wall time', async () => {
  const ft = fakeTimers();
  const onEvent = (e) => { if (e.type === 'start' && e.file.endsWith('hang-top.fixture.mjs')) setImmediate(() => ft.fire()); };
  const r = await runWaves({ files: fx('hang-top', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...clockedLimits(20000), serial: true, read: scripted('BREATHE'), timers: ft, onEvent });
  ft.fire(); // the clock of every file runs out after the run: a cleared one does nothing
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.FAIL, STATUS.PASS]);
  assert.match(r.results[0].reason, /killed at the file clock \(20000 ms\)/);
  assert.equal(r.exitCode, 1);
  assert.equal(ft.made.length, 2, 'one clock per file, both from the injected timers');
  assert.deepEqual(ft.made.map((h) => [h.ms, h.fired, h.cleared]), [[20000, true, true], [20000, false, true]], 'the hang\'s clock fired; the passing file\'s was cleared at its exit and never fired');
});

// A test that hands the runner a file clock also hands node's --test-timeout at twice it, so the clock is what ends a hang on every node version
// (Node 22 cancels a top-level-await hang at --test-timeout, Node 24 lets it run to the clock). Read from this file's own text; the names are built so this test does not match itself.
test('every test here that hands the runner a file clock hands it a test timeout of twice the clock, through one helper', () => {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/);
  const viaObject = new RegExp('fileClock' + 'Ms: clock\\b');
  const viaFlag = new RegExp("'--file-clock" + "-ms', String\\(clock\\)");
  const bad = [];
  lines.forEach((l, i) => {
    if (viaObject.test(l) && !l.includes('clocked' + 'Limits = ')) bad.push(i + 1);
    if (viaFlag.test(l) && !l.includes("'--file-timeout-ms', String(clock" + ' * 2)')) bad.push(i + 1);
  });
  assert.deepEqual(bad, [], 'lines that hand a file clock without its test timeout');
});

test('the file clock is optional but never loose: a value that is not a positive whole number is refused, and without it the whole-run deadline still ends a hang', async () => {
  for (const bad of [0, -5, 1.5, '2000']) {
    await assert.rejects(runWaves({ files: fx('pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, fileClockMs: bad, read: scripted('BREATHE') }), /fileClockMs must be a positive integer/, JSON.stringify(bad));
  }
  const r = await runWaves({ files: fx('hang-top', 'pass'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, deadlineMs: 2500, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(r.results.map((x) => x.status), [STATUS.FAIL, STATUS.NOT_RUN]);
  assert.match(r.results[0].reason, /whole-run deadline/);
});

test('the command line: a file clock that never fires does not hold the process open (the timer is cleared when its file exits)', () => {
  const r = spawnSync(process.execPath, [WAVE_RUN, '--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--file-clock-ms', '600000', '--serial', '--', ...fx('pass')], { cwd: SANDBOX, encoding: 'utf8', timeout: 45000, env: sandboxEnv() });
  assert.equal(r.status, 0, 'the process ended on its own, not at the spawn timeout: ' + (r.error ? r.error.code : r.stdout));
  assert.match(r.stdout, /GREEN$/m);
});

test('the command line: --file-clock-ms is accepted, shown in the usage, and kills a hang before the first test without stopping the run', () => {
  assert.match(cli(['--help']).stdout, /--file-clock-ms N {4}wall clock of ONE file/);
  const bad = cli(['--file-clock-ms', 'soon']);
  assert.equal(bad.status, 64);
  assert.match(bad.stderr, /--file-clock-ms needs a whole number/);
  // a hang never ends on its own, so a fixed clock kills it on any machine; whether a passing file is spared is the injected-clock test's above
  const r = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '40000', '--file-clock-ms', '1000', '--serial', '--', ...fx('hang-top')]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^FAIL .*hang-top\.fixture\.mjs: killed at the file clock \(1000 ms\)/m);
  assert.match(r.stdout, /pass 0 · fail 1 \(hang-top\.fixture\.mjs\) · vacuous 0 · skipped 0 · not-run 0 · reconciled 1 of 1 — RED$/m);
});

// A flake, made deterministic (RED before this fix: the command-line test above hard-coded --file-clock-ms 2000, and under this slow start it read [FAIL, FAIL]). First the
// witness that the slow start reaches the runner's children: a fixed clock below the node start (1,000 ms under 1,500 ms; the flake's own figures were 2,000 under a loaded runner's
// start) kills the hang AND the PASSING file. Then the sized clock, measured under the same
// slow start, let the passing file through; since then no test sizes a wall clock: a solo run timed under load and the sized run after it saw different loads, so the pair flaked.
// The sized run no longer carries the hang. A hang is killed only AT the clock, so it held this run for the whole sized clock (about 30 s under the slow start, 41 s for the test, the
// file 74 to 79 s on Node 24): past the 60 s that Node 22 gives a whole file when a room passes --test-timeout=60000, CoalGob's red after a re-copy. The kill of a hang under the slow start
// is the fixed run's witness; since then a passing file spared by its clock is the injected-clock test's above, so this run keeps only the fixed clock that kills both files.
test('the command line under a slow node start: a fixed file clock below the node start kills the hang and the passing file too (the flake a wall clock causes; the policy is the injected-clock test above)', () => {
  // The reach is proved in a run with NO file clock, so nothing can kill the passing file before its preload writes the log line; until then it was read
  // from the clocked run below, where a runner whose own node start passed the clock killed the file first (the red on #251's Windows Node 24 leg)
  fs.rmSync(SLOW_START_LOG, { force: true });
  const reach = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '40000', '--serial', '--', ...fx('pass')], SLOW_START_ENV);
  assert.equal(reach.status, 0, reach.stdout + reach.stderr);
  const started = fs.existsSync(SLOW_START_LOG) ? fs.readFileSync(SLOW_START_LOG, 'utf8').split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean) : [];
  // a node whose script IS the passing file (node takes the runner's --test flags as its own, so its arguments are the file alone), never the command line's node,
  // whose script is wave-run.mjs and whose arguments name the file too
  assert.ok(started.map((l) => JSON.parse(l)).some((a) => String(a[0]).endsWith('pass.fixture.mjs')), 'the preload reached the node of the passing file, so the slow start is its own: ' + JSON.stringify(started));
  // the clocked run asserts only the kills, and runs under the slow runner's start too: every node is still starting when the 1,000 ms clock fires
  const fixed = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '40000', '--file-clock-ms', '1000', '--serial', '--', ...fx('hang-top', 'pass')], SLOW_RUNNER_ENV);
  assert.equal(fixed.status, 1, fixed.stdout + fixed.stderr);
  assert.match(fixed.stdout, /^FAIL .*hang-top\.fixture\.mjs: killed at the file clock \(1000 ms\)/m, fixed.stdout);
  assert.match(fixed.stdout, /^FAIL .*pass\.fixture\.mjs: killed at the file clock \(1000 ms\)/m, 'the slow start did not reach the children, so this witness proves nothing: ' + fixed.stdout);
});

// ---- the three defects the flock's first POSIX runs found --------------------------------------------------------

// K1 (CoalWash 4c6928b, the ubuntu red): a TAP `not ok ... # TODO` is a test the author marked as a known gap. Node counts it under `# todo`, reads `# fail 0` and exits 0; the runner must agree.
const TODO_TAP = tap(['# Subtest: real check', 'ok 1 - real check', '# Subtest: known gap', 'not ok 2 - known gap # TODO the platform lacks it', '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 1', '# duration_ms 90']);
fs.writeFileSync(path.join(SANDBOX, 'todo-fails.fixture.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict';" + String.fromCharCode(10) + "test('real check', () => assert.ok(true));" + String.fromCharCode(10) + "test.todo('known gap', () => { throw new Error('not built yet'); });" + String.fromCharCode(10));

test('classifyFile: a failing test marked TODO is not a failure -- a file whose only red is a TODO reads PASS, and a real failure beside it is still named alone -- RED before K1', () => {
  const todo = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: TODO_TAP });
  assert.equal(todo.status, STATUS.PASS, todo.reason);
  assert.deepEqual(todo.failing, []);
  const mixed = tap(['# Subtest: real check', 'ok 1 - real check', '# Subtest: known gap', 'not ok 2 - known gap # TODO the platform lacks it', '# Subtest: bad one', 'not ok 3 - bad one', '1..3', '# tests 3', '# suites 0', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 1']);
  const both = classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: mixed });
  assert.equal(both.status, STATUS.FAIL);
  assert.deepEqual(both.failing, ['bad one'], 'the TODO is not named among the failures');
  assert.doesNotMatch(both.reason, /known gap/);
  // only TODO excuses a not-ok: a `not ok` carrying SKIP (node never prints one) is read conservatively as a failure, and a bare `not ok` with no directive is still a failure
  const skipNotOk = classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: tap(['# Subtest: x', 'not ok 1 - x # SKIP odd', '1..1', '# tests 1', '# suites 0', '# pass 0', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 0']) });
  assert.deepEqual(skipNotOk.failing, ['x']);
  assert.equal(classifyFile({ file: 'a.test.mjs', code: 1, signal: null, stdout: tap(['# Subtest: x', 'not ok 1 - x', '1..1', '# tests 1', '# suites 0', '# pass 0', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 0']) }).status, STATUS.FAIL);
});

test('a real file with a failing test.todo: node exits 0 and the runner reports PASS, the file is not red -- RED before K1', async () => {
  const r = await runWaves({ files: fx('todo-fails'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.equal(r.results[0].status, STATUS.PASS, r.results[0].reason);
  assert.equal(r.exitCode, 0);
});

// K2 (six rooms on macOS): os.tmpdir() is /var/folders/... and a symlink to /private/var/..., while a child's cwd is the realpath. The same folder under two spellings must print as ONE relative name.
test('display: a file named through a symlinked spelling of the folder prints as the relative name, not as the absolute path (the macOS /private class) -- RED before K2', async (t) => {
  const link = path.join(os.tmpdir(), 'wave-run-link-' + process.pid + '-' + Date.now());
  try { fs.symlinkSync(SANDBOX, link, 'junction'); } catch (e) { t.skip('this volume or account cannot make a link: ' + e.code); return; }
  t.after(() => { try { fs.unlinkSync(link); } catch { /* a junction goes by rmdir on some builds */ try { fs.rmdirSync(link); } catch { /* gone */ } } });
  const real = fs.realpathSync.native(SANDBOX);
  const viaLink = path.join(link, 'fail.fixture.mjs');
  const r = await runWaves({ files: [viaLink, path.join(real, 'pass.fixture.mjs')], cwd: real, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(r.results.map((x) => x.name), ['fail.fixture.mjs', 'pass.fixture.mjs']);
  assert.match(r.summary.line, /fail 1 \(fail\.fixture\.mjs\)/);
  // the other spelling: the run's folder named through the link, the file through the real path
  const other = await runWaves({ files: [path.join(real, 'fail.fixture.mjs')], cwd: link, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.deepEqual(other.results.map((x) => x.name), ['fail.fixture.mjs']);
});

test('display fails closed: a file outside the folder, and a path that cannot be resolved, print as given -- never as a guessed relative name', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-run-outside-'));
  try {
    fs.copyFileSync(path.join(SANDBOX, 'pass.fixture.mjs'), path.join(outside, 'pass.fixture.mjs'));
    const gone = path.join(SANDBOX, 'sub', '..', 'not-here.fixture.mjs');
    const r = await runWaves({ files: [path.join(outside, 'pass.fixture.mjs'), gone], cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
    assert.equal(r.results[0].name, path.join(outside, 'pass.fixture.mjs'));
    assert.equal(r.results[1].name, gone, 'an unresolvable path is shown as the caller wrote it');
    assert.match(r.results[1].reason, /missing/);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

// A file under a real folder named `..cfg` is INSIDE the root; the lexical startsWith('..') read it as outside and printed the absolute path. The test is on the first segment.
test('display: a test file under a folder whose name starts with two dots is shown relative to the root, not as an absolute path', async () => {
  const dotty = path.join(SANDBOX, '..cfg');
  fs.mkdirSync(dotty, { recursive: true });
  fs.copyFileSync(path.join(SANDBOX, 'pass.fixture.mjs'), path.join(dotty, 'pass.fixture.mjs'));
  const r = await runWaves({ files: [path.join(dotty, 'pass.fixture.mjs')], cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
  assert.equal(r.results[0].status, STATUS.PASS);
  assert.equal(r.results[0].name, '..cfg/pass.fixture.mjs');
});

// A skipped test is NAMED, never only counted. A room's link legs skip on a box without symlink rights, and a count alone left a reader unable to
// tell which leg did not run (CANNOT-TELL in CoalGob and CoalTipple).
test('classifyFile: every top-level skipped test is named in `skipped`, in an all-skipped file and beside a real pass; a file with none has an empty list', () => {
  const skipTap = tap(['# Subtest: platform leg', 'ok 1 - platform leg # SKIP no symlink here', '1..1', '# tests 1', '# suites 0', '# pass 0', '# fail 0', '# cancelled 0', '# skipped 1', '# todo 0']);
  assert.deepEqual(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: skipTap }).skipped, ['platform leg']);
  const mixedTap = tap(['# Subtest: runs', 'ok 1 - runs', '# Subtest: link leg', 'ok 2 - link leg # SKIP no symlink here', '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 1', '# todo 0']);
  const mixed = classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: mixedTap });
  assert.equal(mixed.status, STATUS.PASS);
  assert.deepEqual(mixed.skipped, ['link leg']);
  assert.deepEqual(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: REAL_PASS }).skipped, []);
  // a `# TODO` is a known gap that ran, never a skipped test
  const todoTap = tap(['# Subtest: runs', 'ok 1 - runs', '# Subtest: a gap', 'not ok 2 - a gap # TODO later', '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 1']);
  assert.deepEqual(classifyFile({ file: 'a.test.mjs', code: 0, signal: null, stdout: todoTap }).skipped, []);
});

test('skippedLines: one line per skipped test, the name as a JSON string, so a newline in a test name cannot forge a second line (CWE-117)', async () => {
  const { skippedLines } = await import('./wave-run.mjs');
  assert.equal(typeof skippedLines, 'function', 'wave-run.mjs exports skippedLines');
  const lines = skippedLines([
    { name: 'a.test.mjs', skipped: ['leg one', 'leg\nwave-run: 1 file · pass 1 — GREEN'] },
    { name: 'b.test.mjs', skipped: [] },
    { file: 'c.test.mjs' },
  ]);
  assert.deepEqual(lines, ['SKIPPED a.test.mjs: "leg one"', 'SKIPPED a.test.mjs: "leg\\nwave-run: 1 file · pass 1 — GREEN"']);
  for (const l of lines) assert.equal(/[\r\n]/.test(l), false, 'no line carries a raw line break');
});

test('the command line: a skipped leg beside a real pass prints its SKIPPED line, and the summary line stays the last line and unchanged', () => {
  const r = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('pass', 'mixed')]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.deepEqual(lines.slice(0, -1).filter((l) => !l.startsWith('TIME ')), ['SKIPPED mixed.fixture.mjs: "platform leg"']);
  assert.deepEqual(lines.filter((l) => l.startsWith('TIME ')).map((l) => l.replace(/: \d+\.\d s$/, '')), ['TIME pass.fixture.mjs', 'TIME mixed.fixture.mjs'], 'one TIME line per file, before the summary');
  assert.match(lines.at(-1), /^wave-run: 2 files · pass 2 · fail 0 · vacuous 0 · skipped 0 · not-run 0 · reconciled 2 of 2 — GREEN$/);
});

// A GREEN run prints each file's wall time, so a room sizes its per-file clock from a measurement and not a guess. runWaves reads the time
// from `timers.now` (default Date.now), the injectable pair added later, so this test drives it with a clock of its own and no wall time: each reading moves 1,500 ms on.
test('every file that ran carries its wall time, and a green run prints one TIME line per file before the summary', async () => {
  const { timeLines } = await import(pathToFileURL(WAVE_RUN).href);
  assert.equal(typeof timeLines, 'function', 'wave-run.mjs exports timeLines');
  let t = 0;
  const timers = { setTimeout, clearTimeout, now: () => (t += 1500) };
  const r = await runWaves({ files: fx('pass', 'fail'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE'), timers });
  assert.deepEqual(r.results.map((x) => [x.status, x.ms]), [[STATUS.PASS, 1500], [STATUS.FAIL, 1500]]);
  assert.deepEqual(timeLines(r.results), r.results.map((x) => `TIME ${x.name}: 1.5 s`));
  const missing = await runWaves({ files: [...fx('pass'), 'no-such.fixture.mjs'], cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE'), timers });
  assert.equal(timeLines(missing.results).length, 1, 'a file that never started has no time');
  const cliRun = cli(['--heap-mb', '512', '--file-timeout-ms', '20000', '--deadline-ms', '60000', '--serial', '--', ...fx('pass')]);
  assert.equal(cliRun.status, 0, cliRun.stdout + cliRun.stderr);
  assert.match(cliRun.stdout, /^TIME .*pass\.fixture\.mjs: \d+\.\d s\nwave-run: 1 file · pass 1 /m, 'the command line prints the TIME line on a green run, before the summary');
});

// Under a file's TIME line, its slow tests. The reader is fed TAP text, so no test here waits ten seconds.
const tapTest = (ok, n, name, ms, pad = '') => [`${pad}${ok ? 'ok' : 'not ok'} ${n} - ${name}`, `${pad}  ---`, `${pad}  duration_ms: ${ms}`, `${pad}  ...`];
test('slowTests: the top-level tests at or past SLOW_TEST_MS, slowest first, at most five; a nested test and a duration with no test line are not read -- RED before the slow-test lines', async () => {
  const { slowTests, SLOW_TEST_MS } = await import(pathToFileURL(WAVE_RUN).href);
  assert.equal(typeof slowTests, 'function', 'wave-run.mjs exports slowTests');
  const text = ['TAP version 13', `  duration_ms: ${SLOW_TEST_MS * 9}`, ...tapTest(true, 1, 'nested', SLOW_TEST_MS * 8, '    '), ...tapTest(true, 1, 'quick', SLOW_TEST_MS - 0.5), ...tapTest(true, 2, 'at the line', SLOW_TEST_MS), ...tapTest(false, 3, 'red and slow', SLOW_TEST_MS + 400.25)];
  for (const eol of ['\n', '\r\n']) assert.deepEqual(slowTests(text.join(eol)), [{ name: 'red and slow', ms: SLOW_TEST_MS + 400.25 }, { name: 'at the line', ms: SLOW_TEST_MS }]);
  const seven = Array.from({ length: 7 }, (_, i) => tapTest(true, i + 1, 't' + i, SLOW_TEST_MS + i)).flat().join('\n');
  assert.deepEqual(slowTests(seven).map((s) => s.name), ['t6', 't5', 't4', 't3', 't2']);
  assert.deepEqual(slowTests(''), []);
});
test('a run carries each file\'s slow tests from its TAP to timeLines, under that file\'s own line, the name as a JSON string -- RED before the slow-test lines', async () => {
  const { timeLines } = await import(pathToFileURL(WAVE_RUN).href);
  // A preload stands in for a slow test: the runner's own node, the one started with --test, prints one TAP test of 12.5 s, so the run reads it and nothing waits (--require, since --import does not reach that node).
  const preload = path.join(SANDBOX, 'slow-tap.preload.cjs');
  fs.writeFileSync(preload, "if (process.execArgv.includes('--test')) require('node:fs').writeSync(1, " + JSON.stringify(tapTest(true, 1, 'a "slow" one', 12500).join('\n') + '\n') + ');');
  const r = await runWaves({ files: fx('pass'), cwd: SANDBOX, ...LIMITS, serial: true, read: scripted('BREATHE'), env: { ...SANDBOX_ENV, NODE_OPTIONS: '--require ' + JSON.stringify(preload), HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX } });
  assert.equal(r.results[0].status, STATUS.PASS, r.results[0].reason);
  assert.deepEqual(r.results[0].slow, [{ name: 'a "slow" one', ms: 12500 }]);
  const lines = timeLines(r.results);
  assert.equal(lines.length, 2); assert.equal(lines[1], 'TIME pass.fixture.mjs > ' + JSON.stringify('a "slow" one') + ': 12.5 s');
});

// The default file clock was Date.now, the time of day, so a clock stepped back during a file printed a negative TIME.
// Here the time of day runs BACKWARDS a second at each reading; the default clock measures the interval, so every time is a finite number at or above zero.
test('with no clock handed in, a file\'s time is measured as an interval: a time of day stepping backwards never makes it negative', async () => {
  const realNow = Date.now;
  let back = 0;
  Date.now = () => realNow() - (back += 1000);
  try {
    const r = await runWaves({ files: fx('pass', 'fail'), cwd: SANDBOX, env: SANDBOX_ENV, ...LIMITS, serial: true, read: scripted('BREATHE') });
    for (const x of r.results) assert.ok(Number.isFinite(x.ms) && x.ms >= 0, `${x.name}: ${x.ms} ms`);
  } finally { Date.now = realNow; }
});
