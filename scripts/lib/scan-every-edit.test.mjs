// The Stop hook asks for the session-end scan once per batch of edits, and only once per batch. A batch is acknowledged by the LENGTH of the
// touch list the Stop hook read (`.scanned` holds `bytes <n>`), never by a file time: the touch hook appends a name once per batch, so a second
// edit of the same file is a new line and asks again. The session's own list is never swept by its own Stop hook. Spawns the real hooks, the
// shipped copies (hooks/ and plugin/hooks/), with a sandboxed TEMP and HOME and a heap cap on each child. Zero-dep (node:test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COPIES = [
  { name: 'hooks/', touch: path.join(repo, 'hooks', 'rot-canary-touch.js'), stop: path.join(repo, 'hooks', 'rot-canary-stop.js') },
  { name: 'plugin/hooks/', touch: path.join(repo, 'plugin', 'hooks', 'rot-canary-touch.js'), stop: path.join(repo, 'plugin', 'hooks', 'rot-canary-stop.js') },
];
const TIMEOUT_MS = 60000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// A sandbox temp root (the markers live in <tmp>/coalmine) and a separate project folder with two code files.
function sandbox(t) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-scan-edit-scan-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'coalmine'), { mode: 0o700 });
  const proj = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-scan-edit-proj-')));
  t.after(() => fs.rmSync(proj, { recursive: true, force: true }));
  fs.writeFileSync(path.join(proj, 'a.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(proj, 'b.js'), 'const b = 2;\n');
  return { tmp, proj, a: path.join(proj, 'a.js'), b: path.join(proj, 'b.js') };
}

function run(script, input, sb) {
  return spawnSync(process.execPath, ['--max-old-space-size=512', script], {
    input: JSON.stringify(input), encoding: 'utf8', cwd: sb.proj, timeout: TIMEOUT_MS,
    env: { ...process.env, TEMP: sb.tmp, TMP: sb.tmp, TMPDIR: sb.tmp, USERPROFILE: sb.tmp, HOME: sb.tmp },
  });
}
const edit = (copy, sb, sid, file) => run(copy.touch, { session_id: sid, tool_input: { file_path: file } }, sb);
const stop = (copy, sb, sid) => run(copy.stop, { session_id: sid, stop_hook_active: false }, sb);
// ASKS: the Stop hook emitted the decision:block nudge. Silent: no stdout at all.
function asks(r) {
  assert.equal(r.status, 0, `the hook exits 0: ${r.stdout}${r.stderr}`);
  if (r.stdout === '') return false;
  return JSON.parse(r.stdout).decision === 'block';
}
const markers = (sb, sid) => ({
  touched: path.join(sb.tmp, 'coalmine', `rot-canary-${sid}.touched`),
  scanned: path.join(sb.tmp, 'coalmine', `rot-canary-${sid}.scanned`),
});
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);

for (const copy of COPIES) {
  test(`${copy.name}: edit a, stop asks; edit a again, stop asks; stop with no edit is silent`, (t) => {
    const sb = sandbox(t);
    assert.equal(edit(copy, sb, 'S1', sb.a).status, 0);
    assert.equal(asks(stop(copy, sb, 'S1')), true, 'the first batch asks');
    assert.equal(edit(copy, sb, 'S1', sb.a).status, 0);
    assert.equal(asks(stop(copy, sb, 'S1')), true, 'the same file edited again is a new batch and asks');
    assert.equal(asks(stop(copy, sb, 'S1')), false, 'a stop with no edit since the ack is silent');
  });

  test(`${copy.name}: the batch is not acknowledged by a file time: the list set an hour back after the ack still asks on a new edit`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S2');
    edit(copy, sb, 'S2', sb.a);
    assert.equal(asks(stop(copy, sb, 'S2')), true, 'the first batch asks');
    edit(copy, sb, 'S2', sb.a);
    const back = new Date(Date.now() - HOUR);
    fs.utimesSync(m.touched, back, back);
    assert.equal(asks(stop(copy, sb, 'S2')), true, 'an edit after the ack asks, whatever the list time says');
  });

  test(`${copy.name}: the list dated exactly equal to the ack still asks on a new edit`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S3');
    edit(copy, sb, 'S3', sb.a);
    assert.equal(asks(stop(copy, sb, 'S3')), true, 'the first batch asks');
    // The list's time set equal to the ack file's own time, sub-millisecond kept (utimes takes seconds).
    const at = fs.statSync(m.scanned).mtimeMs / 1000;
    edit(copy, sb, 'S3', sb.a);
    fs.utimesSync(m.touched, at, at);
    assert.equal(asks(stop(copy, sb, 'S3')), true, 'an edit after the ack asks when the list time equals the ack time');
  });

  test(`${copy.name}: two files in one batch are listed once each; one file edited five times is one line`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S4');
    edit(copy, sb, 'S4', sb.a);
    edit(copy, sb, 'S4', sb.b);
    assert.equal(asks(stop(copy, sb, 'S4')), true, 'the batch asks');
    assert.deepEqual(lines(m.touched).map((x) => path.basename(x)).sort(), ['a.js', 'b.js'], 'each file is listed once');

    const sb2 = sandbox(t);
    const m2 = markers(sb2, 'S5');
    for (let i = 0; i < 5; i++) edit(copy, sb2, 'S5', sb2.a);
    assert.equal(asks(stop(copy, sb2, 'S5')), true, 'the batch asks');
    assert.equal(lines(m2.touched).length, 1, 'five edits of one file in one batch are one line');
  });

  test(`${copy.name}: the session's own list dated eight days back still asks; another session's eight-day-old list is swept`, (t) => {
    const sb = sandbox(t);
    const own = markers(sb, 'OWN');
    const other = markers(sb, 'OTHER');
    edit(copy, sb, 'OWN', sb.a);
    edit(copy, sb, 'OTHER', sb.b);
    const old = new Date(Date.now() - 8 * DAY);
    fs.utimesSync(own.touched, old, old);
    fs.utimesSync(other.touched, old, old);
    assert.equal(asks(stop(copy, sb, 'OWN')), true, 'the running session asks about its own batch, however old its list file is');
    assert.equal(fs.existsSync(other.touched), false, 'another session\'s eight-day-old list is still swept');
  });

  test(`${copy.name}: a .scanned that holds a time value is not an acknowledgement: it asks once, then is silent`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S6');
    edit(copy, sb, 'S6', sb.a);
    fs.writeFileSync(m.scanned, String(fs.statSync(m.touched).mtimeMs));
    assert.equal(asks(stop(copy, sb, 'S6')), true, 'a time value in .scanned is not an ack: the batch asks');
    assert.equal(asks(stop(copy, sb, 'S6')), false, 'after the ack the next stop is silent');
  });
}

// A stamp dated later than now is not a stamp: the sweep throttle and the update stamp must treat it as absent.
const YEAR = 365 * DAY;
for (const copy of COPIES) {
  test(`${copy.name}: a sweep stamp dated a year ahead is no stamp: the stop still sweeps an old orphaned list`, (t) => {
    const sb = sandbox(t);
    const dir = path.join(sb.tmp, 'coalmine');
    const stampFile = path.join(dir, 'rot-canary-sweep.marker');
    const orphan = path.join(dir, 'rot-canary-GONE.touched');
    fs.writeFileSync(stampFile, '');
    fs.utimesSync(stampFile, new Date(Date.now() + YEAR), new Date(Date.now() + YEAR));
    fs.writeFileSync(orphan, 'C:\\old\\x.js\n');
    const old = new Date(Date.now() - 8 * DAY);
    fs.utimesSync(orphan, old, old);
    stop(copy, sb, 'NOW1');
    assert.equal(fs.existsSync(orphan), false, 'the eight-day-old orphan is swept even though the stamp says the future');
  });

  test(`${copy.name}: the session-start update stamp dated a year ahead is no stamp: it is rewritten to today`, (t) => {
    const sb = sandbox(t);
    const stampDir = path.join(sb.tmp, '.claude', 'coal', 'coalmine'); // HOME is the sandbox temp root
    fs.mkdirSync(stampDir, { recursive: true });
    const stamp = path.join(stampDir, 'update-check');
    const future = new Date(Date.now() + YEAR).toISOString().slice(0, 10);
    fs.writeFileSync(stamp, future + '\n');
    const conductor = copy.touch.replace('rot-canary-touch.js', 'coalmine-conductor.js');
    const before = new Date().toISOString().slice(0, 10);
    run(conductor, { hook_event_name: 'SessionStart', session_id: 'NOW2', source: 'startup' }, sb);
    const after = new Date().toISOString().slice(0, 10);
    const written = fs.readFileSync(stamp, 'utf8').trim();
    assert.match(written, /^\d{4}-\d{2}-\d{2}$/, `the stamp has the YYYY-MM-DD form: ${written}`);
    assert.notEqual(written, future, 'the planted future date is replaced');
    assert.ok(written === before || written === after, `the stamp is the date read just before or just after the hook ran (before ${before}, after ${after}): ${written}`);
  });
}

// The list a stop names, from its decision:block reason (the JSON-encoded paths are inside it).
const named = (r) => JSON.parse(r.stdout).reason;

for (const copy of COPIES) {
  test(`${copy.name}: an acknowledgement left without its list does not answer for a new list of the same length`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S7');
    edit(copy, sb, 'S7', sb.a);
    assert.equal(asks(stop(copy, sb, 'S7')), true, 'the first batch asks');
    fs.unlinkSync(m.touched); // the sweep of another session can take the list alone
    edit(copy, sb, 'S7', sb.a);
    assert.equal(asks(stop(copy, sb, 'S7')), true, 'the new list asks, whatever length it has');
  });

  test(`${copy.name}: after a scan, a file edited again is the only one a later stop names`, (t) => {
    const sb = sandbox(t);
    edit(copy, sb, 'S9', sb.a);
    edit(copy, sb, 'S9', sb.b);
    assert.equal(asks(stop(copy, sb, 'S9')), true, 'the first batch asks');
    edit(copy, sb, 'S9', sb.b);
    const r = stop(copy, sb, 'S9');
    assert.equal(asks(r), true, 'the edit after the scan asks');
    assert.ok(named(r).includes('b.js'), 'the file edited again is named');
    assert.ok(!named(r).includes('a.js'), 'a file the scan already covered is not named again');
  });

  test(`${copy.name}: a .scanned that holds a longer length than the list is not an acknowledgement: the batch asks`, (t) => {
    const sb = sandbox(t);
    const m = markers(sb, 'S8');
    edit(copy, sb, 'S8', sb.a);
    fs.writeFileSync(m.scanned, 'bytes 9999');
    assert.equal(asks(stop(copy, sb, 'S8')), true, 'a length the list does not have acknowledges nothing');
  });
}
