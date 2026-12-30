// What the README promises of the hooks, each cell run through the hook file itself in a made-up home and project.
// Zero-dep (node:test + built-ins); every spawn passes a timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const TOUCH = path.join(repo, 'hooks', 'rot-canary-touch.js');
const CONDUCTOR = path.join(repo, 'hooks', 'coalmine-conductor.js');
const WIN = process.platform === 'win32';
const CONFLICT = '<<<<<<< HEAD\nconst value = 1;\n';

// The hooks consult the OS account record independently of HOME. Give that
// lookup the fixture's home too. Keep the outside-home walk inside the
// fixture, even when the machine's temp folder has a .git ancestor.
//
// Observe real opens, including attempts that fail. For the cap test only,
// retain the merged object when the hook attaches its autoFixNote. Read the
// final values on exit, after the hook has finished applying its clamps.
const PRELOAD = String.raw`
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.env.CM_ROOT;
const report = { hatchOpens: [], configOpens: [] };
os.userInfo = () => ({ homedir: process.env.HOME });

if (os.homedir() !== process.env.HOME ||
    os.tmpdir() !== process.env.TMPDIR) {
  throw new Error('Hook home or temp escaped the fixture');
}

if (process.platform !== 'win32') process.umask(0o022);

const exists = fs.existsSync;
fs.existsSync = function (p) {
  if (typeof p === 'string' && path.basename(p) === '.git') {
    const rel = path.relative(root, p);
    if (rel === '..' || rel.startsWith('..' + path.sep) ||
        path.isAbsolute(rel)) return false;
  }
  return exists.call(this, p);
};

const open = fs.openSync;
fs.openSync = function (p, flags, ...rest) {
  if (typeof p === 'string') {
    if (path.basename(p) === 'debug-hatch.jsonl') {
      report.hatchOpens.push(flags);
    }
    if (path.basename(p) === 'coalmine.json') {
      report.configOpens.push(p);
    }
  }
  return open.call(this, p, flags, ...rest);
};

let merged;
if (process.env.CM_WATCH_CAPS === '1') {
  const define = Object.defineProperty;
  Object.defineProperty = function (obj, key, descriptor) {
    const result = define(obj, key, descriptor);
    if (key === 'autoFixNote') merged = obj;
    return result;
  };
}

process.on('exit', () => {
  if (merged) {
    report.caps = [
      merged.autoScanFileCap,
      merged.autoScanFileCapSlice,
    ];
    report.scanEverything = merged.scanEverything;
  }
  fs.writeFileSync(process.env.CM_REPORT, JSON.stringify(report));
});
`;

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

function projectConfig(dir, cfg) {
  return write(
    path.join(dir, '.claude', 'coal', 'coalmine.json'),
    JSON.stringify(cfg),
  );
}

function sandbox(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), 'cm-promises-'),
  );
  t.after(() => fs.rmSync(root, {
    recursive: true, force: true, maxRetries: 5, retryDelay: 200,
  }));

  const home = path.join(root, 'home');
  const tmp = path.join(root, 'tmp');
  const project = path.join(home, 'project');
  const hatch = path.join(home, '.claude', 'coal', 'coalmine', 'debug-hatch.jsonl');
  const preload = write(path.join(root, 'observe.mjs'), PRELOAD);
  const report = path.join(tmp, 'observations.json');

  fs.mkdirSync(tmp);
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });

  function globalConfig(cfg) {
    write(path.join(home, '.claude', '.coalmine.json'), JSON.stringify(cfg));
  }

  function run(script, {
    args = [], input = {}, debug = false, watchCaps = false,
  } = {}) {
    fs.rmSync(report, { force: true });
    const env = {
      HOME: home,
      USERPROFILE: home,
      TEMP: tmp,
      TMP: tmp,
      TMPDIR: tmp,
      CM_ROOT: root,
      CM_REPORT: report,
      CM_WATCH_CAPS: watchCaps ? '1' : '',
      COALMINE_DEBUG: debug ? '1' : '',
    };
    if (WIN && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;

    const r = spawnSync(process.execPath, [
      '--import', pathToFileURL(preload).href, script, ...args,
    ], {
      cwd: project,
      env,
      input: JSON.stringify(input),
      encoding: 'utf8',
      timeout: 60000,
    });

    assert.ifError(r.error);
    assert.equal(r.status, 0, `${path.basename(script)}: ${r.stderr}`);
    assert.equal(r.stderr, '', 'the hook stays silent on stderr');
    if (script === TOUCH) assert.equal(r.stdout, '', 'touch stays silent');
    return { stdout: r.stdout, ...JSON.parse(fs.readFileSync(report, 'utf8')) };
  }

  function marker(sid, suffix) {
    return path.join(tmp, 'coalmine', `rot-canary-${sid}.${suffix}`);
  }

  function edit(sid, file) {
    return {
      session_id: sid,
      cwd: project,
      tool_input: { file_path: file },
    };
  }

  // A silent exit alone cannot distinguish a deliberate refusal from a
  // crash. Read only the records produced by this invocation.
  function observed(script, input = {}) {
    fs.rmSync(hatch, { force: true });
    const result = run(script, { input, debug: true });
    const events = fs.readFileSync(hatch, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(events[0].ev, 'start');
    assert.ok(!events.some((e) => e.ev === 'crash'), JSON.stringify(events));
    return { ...result, last: events.at(-1) };
  }

  function touch(sid, file) {
    return observed(TOUCH, edit(sid, file)).last;
  }

  function noRecording(sid) {
    for (const suffix of ['touched', 'smells', 'memmoved']) {
      assert.equal(fs.existsSync(marker(sid, suffix)), false, `${sid}.${suffix}`);
    }
  }

  return {
    root, home, tmp, project, hatch, globalConfig, run,
    marker, edit, observed, touch, noRecording,
  };
}

function linkUnavailable(e) {
  return ['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(e.code);
}

// hooks/rot-canary-touch.js: replacing `if (!st.isFile()) return;` with `if (false) return;` turns this red.
test('debug-hatch creates its folder at 0700 and its file at 0600 on Linux and macOS, opens without following links, and refuses a non-plain file before opening it on Windows', (t) => {
  for (const script of [TOUCH, CONDUCTOR]) {
    const s = sandbox(t);
    const dir = path.dirname(s.hatch);
    const file = write(path.join(s.project, 'main.js'), 'const ok = true;\n');
    s.globalConfig({ updateMode: 'off' });
    assert.equal(fs.existsSync(dir), false);

    function invoke(sid) {
      const r = s.run(script, { debug: true, input: s.edit(sid, file) });
      if (script === TOUCH) {
        assert.equal(fs.readFileSync(s.marker(sid, 'touched'), 'utf8'), file + '\n');
      } else {
        assert.match(r.stdout, /quality canaries installed/);
      }
      return r;
    }

    const good = invoke('plain');
    const events = fs.readFileSync(s.hatch, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(events[0].ev, 'start');
    assert.equal(events.at(-1).ev, 'done');
    assert.ok(good.hatchOpens.length > 0, 'the open observer saw a real write');

    if (!WIN) {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(s.hatch).mode & 0o777, 0o600);
      assert.ok(fs.constants.O_NOFOLLOW, 'this platform supplies O_NOFOLLOW');
      for (const flags of good.hatchOpens) {
        assert.ok(flags & fs.constants.O_NOFOLLOW, 'every hatch open refuses links');
      }
    }

    // A directory needs no symlink privilege. An attempted open would fail
    // anyway, so the observer must establish that no open was attempted.
    fs.unlinkSync(s.hatch);
    fs.mkdirSync(s.hatch);
    assert.deepEqual(invoke('directory').hatchOpens, []);
    assert.deepEqual(fs.readdirSync(s.hatch), []);
    fs.rmdirSync(s.hatch);

    const target = write(path.join(s.root, 'untouched.txt'), 'keep me\n');
    try {
      fs.symlinkSync(target, s.hatch, 'file');
    } catch (e) {
      if (!linkUnavailable(e)) throw e;
      t.diagnostic(`${path.basename(script)}: file symlink leg skipped (${e.code})`);
      continue;
    }

    assert.deepEqual(invoke('link').hatchOpens, []);
    assert.ok(fs.lstatSync(s.hatch).isSymbolicLink());
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep me\n');
  }
});

// hooks/coalmine-conductor.js: replacing `const startAbs = physical(startDir);` with `const startAbs = path.resolve(startDir);` turns this red.
test('a link in your home folder to a folder elsewhere is outside your home folder, so an ancestor config alone does not mark the project', (t) => {
  const s = sandbox(t);
  s.globalConfig({ updateMode: 'off' });
  const outside = path.join(s.root, 'elsewhere');
  const leaf = path.join(outside, 'src');
  const link = path.join(s.home, 'linked');
  fs.mkdirSync(leaf, { recursive: true });
  projectConfig(outside, { rotCanaryMode: 'off' });

  try {
    fs.symlinkSync(outside, link, WIN ? 'junction' : 'dir');
  } catch (e) {
    if (!linkUnavailable(e)) throw e;
    t.skip(`this volume refuses directory links (${e.code})`);
    return;
  }

  const start = path.join(link, 'src');
  assert.equal(fs.realpathSync.native(start), fs.realpathSync.native(leaf));

  // Pass the lexical spelling in the payload. A child cwd alone can lose
  // that spelling before the JavaScript hook starts.
  function session(cwd) {
    const r = s.run(CONDUCTOR, { args: ['SessionStart'], input: { cwd } });
    const context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    return { context, opens: r.configOpens };
  }

  const ignored = session(start);
  assert.match(ignored.context, /rot-canary: hooks auto-scan touched files/);
  assert.match(ignored.context, /NOT READ: .* is outside your home folder/);
  assert.deepEqual(ignored.opens, [], 'the ancestor config was never opened');

  // Starting in that very folder makes its own config effective.
  assert.match(session(link).context, /rotCanaryMode: off/);

  // With no qualifying ancestor, the start folder supplies the config.
  projectConfig(leaf, { rotCanaryMode: 'manual' });
  assert.match(session(start).context, /rotCanaryMode: manual/);

  // An owned ancestor .git counts where ownership can be established.
  fs.mkdirSync(path.join(outside, '.git'));
  assert.match(session(start).context,
    WIN ? /rotCanaryMode: manual/ : /rotCanaryMode: off/);

  // The start folder's own .git counts on every platform.
  fs.mkdirSync(path.join(leaf, '.git'));
  assert.match(session(start).context, /rotCanaryMode: manual/);
});

// hooks/rot-canary-touch.js: replacing `disabled.includes('all')` with `false` turns this red.
test('disabledCanaries: ["all"] is the full off-switch for conductor injection and touch recording, even with scanEverything: true', (t) => {
  const s = sandbox(t);
  const file = write(path.join(s.project, 'main.js'), CONFLICT);
  const memory = write(path.join(s.project, 'MEMORY.md'), 'updated\n');
  const cfg = { updateMode: 'off', scanEverything: true };

  s.globalConfig(cfg);
  assert.match(s.observed(CONDUCTOR).stdout, /quality canaries installed/);
  assert.equal(s.touch('on', file).recorded, true);
  assert.equal(fs.readFileSync(s.marker('on', 'touched'), 'utf8'), file + '\n');
  assert.match(fs.readFileSync(s.marker('on', 'smells'), 'utf8'), /merge-conflict/);
  assert.equal(s.touch('on', memory).memory, true);
  assert.ok(fs.existsSync(s.marker('on', 'memmoved')));

  s.globalConfig({ ...cfg, disabledCanaries: ['all'] });
  projectConfig(s.project, { disabledCanaries: [], enableConductor: true });

  const off = s.observed(CONDUCTOR);
  assert.equal(off.stdout, '');
  assert.equal(off.last.guard, 'conductor-disabled');
  assert.equal(s.touch('off', file).guard, 'project-off');
  assert.equal(s.touch('off', memory).guard, 'project-off');
  s.noRecording('off');

  // The single-name global spelling is supported too. Only rot-canary
  // should be disabled in this case.
  s.globalConfig({ ...cfg, disabledCanaries: 'rot-canary' });
  const named = s.observed(CONDUCTOR);
  assert.match(named.stdout, /rot-canary: disabled in the config/);
  assert.equal(s.touch('named', file).guard, 'project-off');
  s.noRecording('named');
});

// hooks/rot-canary-touch.js: replacing `merged[key] = Math.min(Math.max(1, Math.floor(projectVal)), ceiling);` with `merged[key] = Math.max(1, Math.floor(projectVal));` turns this red.
test('in the Node hooks a project can only lower autoScanFileCap and autoScanFileCapSlice, with ceilings of 10 and 5 by default', (t) => {
  const s = sandbox(t);
  const raised = { autoScanFileCap: 99, autoScanFileCapSlice: 88 };
  const lowered = { autoScanFileCap: 3, autoScanFileCapSlice: 1 };

  function check(global, project, expected) {
    s.globalConfig({ updateMode: 'off', autoFixMode: 'off', ...global });
    projectConfig(s.project, project);
    for (const script of [TOUCH, CONDUCTOR]) {
      const r = s.run(script, { watchCaps: true });
      assert.deepEqual(r.caps, expected, path.basename(script));
      if (global.scanEverything === true) {
        assert.equal(r.scanEverything, true, 'the owner retains the full-scan override');
      }
    }
  }

  check({}, raised, [10, 5]);
  const limits = { autoScanFileCap: 7, autoScanFileCapSlice: 2 };
  check(limits, raised, [7, 2]);
  check(limits, lowered, [3, 1]);
  check({ ...limits, scanEverything: true }, raised, [7, 2]);
});

// hooks/coalmine-conductor.js: replacing `cfg.enableConductor === false` with `cfg.enableConductor === true` turns this red.
test('enableConductor: false silences only the session-start conductor and leaves rot-canary recording touched files and reporting tripwires', (t) => {
  const s = sandbox(t);
  const file = write(path.join(s.project, 'main.js'), CONFLICT);

  s.globalConfig({ updateMode: 'off', enableConductor: true });
  assert.match(s.observed(CONDUCTOR).stdout, /quality canaries installed/);

  s.globalConfig({ updateMode: 'off', enableConductor: false });
  const quiet = s.observed(CONDUCTOR);
  assert.equal(quiet.stdout, '');
  assert.equal(quiet.last.guard, 'conductor-off');

  const event = s.touch('active', file);
  assert.equal(event.ev, 'done');
  assert.equal(event.recorded, true);
  assert.equal(fs.readFileSync(s.marker('active', 'touched'), 'utf8'), file + '\n');
  assert.equal(fs.readFileSync(s.marker('active', 'smells'), 'utf8'),
    `${file}: merge-conflict markers\n`);
});

// hooks/rot-canary-touch.js: replacing `getTripwireMaxFileSizeKb() * 1024` with `100 * 1024` turns this red.
test('scanEverything: true does not override watchedExtensions, the tmpdir exclusion, or tripwireMaxFileSizeKb', (t) => {
  const s = sandbox(t);
  s.globalConfig({
    updateMode: 'off',
    scanEverything: true,
    watchedExtensions: ['.js'],
    tripwireMaxFileSizeKb: 1,
  });

  const source = write(path.join(s.project, 'main.js'), CONFLICT);
  const excluded = write(path.join(s.project, 'main.ts'), CONFLICT);
  const scratch = write(path.join(s.tmp, 'scratch.js'), CONFLICT);
  const memory = write(path.join(s.tmp, 'MEMORY.md'), 'updated\n');

  assert.equal(s.touch('source', source).recorded, true);
  assert.equal(fs.readFileSync(s.marker('source', 'touched'), 'utf8'), source + '\n');
  assert.match(fs.readFileSync(s.marker('source', 'smells'), 'utf8'), /merge-conflict/);

  assert.equal(s.touch('extension', excluded).guard, 'unwatched-extension');
  s.noRecording('extension');
  assert.equal(s.touch('scratch', scratch).guard, 'under-tmpdir');
  s.noRecording('scratch');
  assert.equal(s.touch('memory', memory).guard, 'under-tmpdir');
  s.noRecording('memory');

  // Both files contain the same conflict. Only one fits the tripwire
  // budget. Both must still be recorded for the session-end scan.
  const atLimit = write(path.join(s.project, 'limit.js'), CONFLICT.padEnd(1024, 'x'));
  const overLimit = write(path.join(s.project, 'large.js'), CONFLICT.padEnd(1025, 'x'));

  assert.equal(s.touch('limit', atLimit).recorded, true);
  assert.match(fs.readFileSync(s.marker('limit', 'smells'), 'utf8'), /merge-conflict/);

  assert.equal(s.touch('large', overLimit).guard, 'unreadable-file');
  assert.equal(fs.readFileSync(s.marker('large', 'touched'), 'utf8'), overLimit + '\n');
  assert.equal(fs.existsSync(s.marker('large', 'smells')), false);
});
