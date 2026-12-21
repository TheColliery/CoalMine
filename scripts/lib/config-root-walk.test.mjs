// CoalMine project-folder walk — node:test built-in, zero dependencies.
// Run: node --test scripts/lib/config-root-walk.test.mjs
// A folder above the start folder, outside the home folder, marks the project only when it is yours; on Windows no
// owner can be read, so nothing above the start folder marks it there. Inside the home folder the markers stay and
// the walk stops at home. Spawns the REAL hooks of each shipped copy and the real configure.mjs under made-up
// homes and roots, all under os.tmpdir(), with CLAUDE_PROJECT_DIR removed from every child unless a cell sets it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COPIES = {
  source: path.join(repo, 'hooks'),
  plugin: path.join(repo, 'plugin', 'hooks'),
};
const hookOf = (copy, name) => path.join(COPIES[copy], name);
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const NOTICE = 'CoalMine config: NOT READ';
const standIn = createRequire(import.meta.url)(path.join(repo, 'scripts', 'lib', 'owner-stand-in.cjs'));
// NODE_OPTIONS for a child whose owner reads are the stand-in's: runner 1000, or the uids map.
const ownerExtra = (sb, spec) => ({ NODE_OPTIONS: standIn.preloadOptions(sb.root, spec) });

// A made-up root: ROOT/home is the home folder (HOME, USERPROFILE and TEMP point there), ROOT/proj is a project
// folder outside it. The caller removes ROOT.
function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-rootwalk-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(home, 'coalmine'), { mode: 0o700 });
  fs.mkdirSync(path.join(root, 'proj'));
  return { root, home, proj: path.join(root, 'proj') };
}

function childEnv(sb, extra = {}) {
  const env = { ...process.env, TEMP: sb.home, TMP: sb.home, TMPDIR: sb.home, USERPROFILE: sb.home, HOME: sb.home };
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

// The Stop hook from the given working folder. A touched file is planted in ROOT/proj. Returns stdout
// ('' = silent: no scan, no block; anything else = the session is asked to report).
function stopOut(copy, sb, cwd, sid = 'RW', extra = {}) {
  const f = path.join(sb.proj, 'probe-file.js');
  fs.writeFileSync(f, 'x', 'utf8');
  fs.writeFileSync(path.join(sb.home, 'coalmine', `rot-canary-${sid}.touched`), `${f}\n`, 'utf8');
  const r = spawnSync(process.execPath, [hookOf(copy, 'rot-canary-stop.js')], {
    input: JSON.stringify({ session_id: sid, stop_hook_active: false }),
    encoding: 'utf8',
    timeout: 60000,
    cwd,
    env: childEnv(sb, extra),
  });
  assert.equal(r.status, 0, 'the stop hook exits 0 on every path');
  return r.stdout;
}

// The conductor's session-start text from the given working folder.
function conductorOut(copy, sb, cwd, extra = {}) {
  const r = spawnSync(process.execPath, [hookOf(copy, 'coalmine-conductor.js')], {
    input: '',
    encoding: 'utf8',
    timeout: 60000,
    cwd,
    env: childEnv(sb, extra),
  });
  assert.equal(r.status, 0, 'the conductor exits 0 on every path');
  return r.stdout;
}

// The Stop hook with HOME at `home` and the working folder `cwd`: a touched file is planted in `cwd`, and its record in
// the markers folder under `home`. Returns stdout ('' means silent).
function stopIn(copy, home, cwd, sid = 'RW', extra = {}) {
  const f = path.join(cwd, 'probe-file.js');
  fs.writeFileSync(f, 'x', 'utf8');
  fs.mkdirSync(path.join(home, 'coalmine'), { recursive: true });
  fs.writeFileSync(path.join(home, 'coalmine', `rot-canary-${sid}.touched`), `${f}\n`, 'utf8');
  const env = { ...process.env, TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home, ...extra };
  if (!('CLAUDE_PROJECT_DIR' in extra)) delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [hookOf(copy, 'rot-canary-stop.js')], {
    input: JSON.stringify({ session_id: sid, stop_hook_active: false }), encoding: 'utf8', timeout: 60000, cwd, env,
  });
  assert.equal(r.status, 0, 'the stop hook exits 0 on every path');
  return r.stdout;
}

// The 8.3 short name of a folder from the scripting host (Windows only); empty when it cannot be read.
function shortName(dir) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir}').ShortPath`], { encoding: 'utf8', timeout: 60000 });
  return r.status === 0 ? r.stdout.trim() : '';
}

const OFF = JSON.stringify({ rotCanaryMode: 'off' });

for (const copy of ['source', 'plugin']) {
  test(`[${copy}] outside home, no .git: a config in an ancestor folder is not the project's, so the scan still runs`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const out = stopOut(copy, sb, sb.proj);
      assert.ok(out.length > 0, 'the ancestor config (rotCanaryMode off) must not silence the hook');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home, a .git between the start folder and an ancestor config: the config above it is not read`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const mid = path.join(sb.root, 'mid');
      const start = path.join(mid, 'start');
      fs.mkdirSync(start, { recursive: true });
      fs.mkdirSync(path.join(mid, '.git'));
      assert.ok(stopOut(copy, sb, start).length > 0, 'a config above the .git-marked folder is not the project config');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home, a .git in the start folder itself: the start folder is the project and its config counts`, () => {
    const sb = sandbox();
    try {
      fs.mkdirSync(path.join(sb.proj, '.git'));
      fs.writeFileSync(path.join(sb.proj, '.coalmine.json'), OFF, 'utf8');
      assert.equal(stopOut(copy, sb, sb.proj), '', 'the config in the marked start folder silences the hook');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home, no .git anywhere: a config in the working folder itself is honoured`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.proj, '.coalmine.json'), OFF, 'utf8');
      assert.equal(stopOut(copy, sb, sb.proj), '', 'the working folder config silences the hook');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] inside home: a config in an ancestor folder below home is honoured from a subfolder`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.home, '.coalmine.json'), OFF, 'utf8');
      const work = path.join(sb.home, 'work', 'deep');
      fs.mkdirSync(work, { recursive: true });
      assert.equal(stopOut(copy, sb, work), '', 'the home-level config silences a folder under home');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] inside home: a config ABOVE home is never read`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const work = path.join(sb.home, 'work');
      fs.mkdirSync(work);
      assert.ok(stopOut(copy, sb, work).length > 0, 'the walk stops at home and the config above it is not read');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] inside home: a .git ABOVE home does not mark the project either`, () => {
    const sb = sandbox();
    try {
      fs.mkdirSync(path.join(sb.root, '.git'));
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const work = path.join(sb.home, 'work');
      fs.mkdirSync(work);
      assert.ok(stopOut(copy, sb, work).length > 0, 'the walk does not climb above home to a .git there');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] a start AT home does not take the global file for a project config`, () => {
    const sb = sandbox();
    try {
      fs.mkdirSync(path.join(sb.home, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(sb.home, '.claude', '.coalmine.json'), OFF, 'utf8');
      // the global file is read as the global layer, so `off` there silences the hook: the walk must not count it as a project
      assert.equal(stopOut(copy, sb, sb.home), '', 'the global config still applies as the global layer');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home: the session-start context names, once, the ancestor folder whose config is no longer read`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const out = conductorOut(copy, sb, sb.proj);
      assert.ok(out.includes(NOTICE), 'the notice names the config no longer read');
      assert.equal(out.split(NOTICE).length - 1, 1, 'at most one notice line');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] inside home, no notice: the walk keeps its markers and stops at home`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const work = path.join(sb.home, 'work');
      fs.mkdirSync(work);
      assert.ok(!conductorOut(copy, sb, work).includes(NOTICE), 'no notice inside home');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] CLAUDE_PROJECT_DIR outside home: a subfolder start takes the opened folder's config`, () => {
    const sb = sandbox();
    try {
      const opened = path.join(sb.root, 'opened');
      const sub = path.join(opened, 'src');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(opened, '.coalmine.json'), OFF, 'utf8');
      fs.mkdirSync(path.join(opened, '.git'));
      assert.equal(stopOut(copy, sb, sub, 'RW', { CLAUDE_PROJECT_DIR: opened }), '', 'the opened folder config is honoured');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] CLAUDE_PROJECT_DIR naming an unrelated folder changes nothing`, () => {
    const sb = sandbox();
    try {
      const unrelated = path.join(sb.root, 'unrelated');
      fs.mkdirSync(unrelated);
      fs.writeFileSync(path.join(unrelated, '.coalmine.json'), OFF, 'utf8');
      assert.ok(stopOut(copy, sb, sb.proj, 'RW', { CLAUDE_PROJECT_DIR: unrelated }).length > 0, 'a folder the session is not in does not supply the config');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });
}

for (const copy of ['source', 'plugin']) {
  test(`[${copy}] (i) control: no config and no .git, the runner owns everything: the conductor prints its session text`, () => {
    const sb = sandbox();
    try {
      assert.ok(conductorOut(copy, sb, sb.proj, ownerExtra(sb, { runner: 1000 })).length > 0, 'with no config the conductor prints');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] (ii) a .git and a config above the start, both the runner's: honoured, the conductor prints nothing`, () => {
    const sb = sandbox();
    try {
      fs.mkdirSync(path.join(sb.root, '.git'));
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), JSON.stringify({ enableConductor: false }), 'utf8');
      assert.equal(conductorOut(copy, sb, sb.proj, ownerExtra(sb, { runner: 1000 })), '', 'the owned .git marks the root and its config is honoured');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] (iii) the .git is another account's, the config above the start: not honoured, the first notice form`, () => {
    const sb = sandbox();
    try {
      const phys = fs.realpathSync.native(sb.root);
      fs.mkdirSync(path.join(sb.root, '.git'));
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), JSON.stringify({ enableConductor: false }), 'utf8');
      const uids = { [path.join(phys, '.git').split(path.sep).join('/')]: 2000 };
      const out = conductorOut(copy, sb, sb.proj, ownerExtra(sb, { runner: 1000, uids }));
      assert.ok(out.length > 0, 'not honoured: the conductor prints');
      assert.ok(out.includes('could not be confirmed as yours'), 'the first notice form');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] (iv) the folder is another account's and the .git the runner's: not honoured, the first notice form`, () => {
    const sb = sandbox();
    try {
      const phys = fs.realpathSync.native(sb.root);
      fs.mkdirSync(path.join(sb.root, '.git'));
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), JSON.stringify({ enableConductor: false }), 'utf8');
      const out = conductorOut(copy, sb, sb.proj, ownerExtra(sb, { runner: 1000, uids: { [phys.split(path.sep).join('/')]: 2000 } }));
      assert.ok(out.length > 0, 'not honoured: the conductor prints');
      assert.ok(out.includes('could not be confirmed as yours'), 'the first notice form');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home, a folder with no marker: the second notice form names the old folder and says git init`, () => {
    const sb = sandbox();
    try {
      const phys = fs.realpathSync.native(sb.root);
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const out = conductorOut(copy, sb, sb.proj);
      assert.ok(out.includes('is outside your home folder'), 'the second notice form');
      assert.ok(out.includes('git init'), 'the second form says git init');
      assert.ok(out.includes(JSON.stringify(phys)), 'the notice names the old folder, as a quoted string');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] outside home, a folder with no marker: the config path the notice suggests is one quoted JSON string`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const out = conductorOut(copy, sb, sb.proj);
      const suggested = [sb.proj, fs.realpathSync.native(sb.proj)].map((p) => JSON.stringify(path.join(p, '.claude', 'coal', 'coalmine.json')));
      assert.ok(suggested.some((s) => out.includes(s)), 'the whole suggested config path is one quoted string, so no quote falls inside it');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });
}

test('configure.mjs --update-mode off run below an ancestor config outside home writes in the start folder and leaves the ancestor file unchanged', () => {
  const sb = sandbox();
  try {
    const ancestor = path.join(sb.root, '.coalmine.json');
    fs.writeFileSync(ancestor, OFF, 'utf8');
    const before = fs.readFileSync(ancestor, 'utf8');
    const r = spawnSync(process.execPath, [CONFIGURE, '--update-mode', 'off'], { encoding: 'utf8', timeout: 60000, cwd: sb.proj, env: childEnv(sb) });
    assert.equal(r.status, 0, 'configure exits 0: ' + r.stderr);
    assert.equal(fs.readFileSync(ancestor, 'utf8'), before, 'the ancestor config is byte-identical');
    assert.ok(fs.existsSync(path.join(sb.proj, '.claude', 'coal', 'coalmine.json')), 'the config is written under the start folder');
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
});

for (const copy of ['source', 'plugin']) {
  test(`[${copy}] home given by a junction: honoured through the link and from the real path`, (t) => {
    const sb = sandbox();
    try {
      const real = path.join(sb.root, 'realhome');
      const work = path.join(real, 'work', 'sub');
      fs.mkdirSync(work, { recursive: true });
      fs.writeFileSync(path.join(real, 'work', '.coalmine.json'), OFF, 'utf8');
      const link = path.join(sb.root, 'homelink');
      try { fs.symlinkSync(real, link, 'junction'); } catch (e) { t.skip(`no junction here (${e.code})`); return; }
      assert.equal(stopIn(copy, link, work), '', 'HOME through the link, start real: silent');
      assert.equal(stopIn(copy, real, path.join(link, 'work', 'sub')), '', 'HOME real, start through the link: silent');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] home given by its 8.3 name: honoured from a subfolder`, (t) => {
    if (process.platform !== 'win32') { t.skip('Windows only: 8.3 names'); return; }
    const sb = sandbox();
    try {
      const short = shortName(sb.home);
      if (!short || short.toLowerCase() === sb.home.toLowerCase()) { t.skip('no 8.3 alias for this folder on this volume'); return; }
      fs.writeFileSync(path.join(sb.home, '.coalmine.json'), OFF, 'utf8');
      const work = path.join(sb.home, 'work');
      fs.mkdirSync(work);
      assert.equal(stopIn(copy, short, work), '', 'HOME by its 8.3 name: silent');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] another drive: a config in a folder there is not taken from a subfolder, and is taken in the folder itself`, (t) => {
    if (process.platform !== 'win32') { t.skip('Windows only: another drive'); return; }
    let base = null;
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`;
      if (!fs.existsSync(root)) continue;
      try { base = fs.mkdtempSync(path.join(root, 'cm-drive-')); break; } catch { /* not writable: next letter */ }
    }
    if (!base) { t.skip('no second drive takes a folder here'); return; }
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(base, '.coalmine.json'), OFF, 'utf8');
      const sub = path.join(base, 'sub');
      fs.mkdirSync(sub);
      assert.ok(stopIn(copy, sb.home, sub).length > 0, 'a subfolder on another drive does not take the config above it');
      assert.equal(stopIn(copy, sb.home, base), '', 'the folder itself: its config is read, silent');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] CLAUDE_PROJECT_DIR inside home changes nothing: the start's own .git is the project`, () => {
    const sb = sandbox();
    try {
      const a = path.join(sb.home, 'a');
      const b = path.join(a, 'b');
      fs.mkdirSync(b, { recursive: true });
      fs.writeFileSync(path.join(a, '.coalmine.json'), OFF, 'utf8');
      fs.mkdirSync(path.join(b, '.git'));
      assert.ok(stopIn(copy, sb.home, b, 'RW', { CLAUDE_PROJECT_DIR: a }).length > 0, 'the .git below home marks the project, which has no config');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] the Antigravity and Gemini adapters print the notice once, inside valid JSON`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const ag = spawnSync(process.execPath, [hookOf(copy, 'coalmine-conductor.js'), 'PreInvocation'], {
        input: JSON.stringify({ conversationId: 'rw', workspacePaths: [sb.proj] }), encoding: 'utf8', timeout: 60000, cwd: sb.root, env: childEnv(sb),
      });
      assert.equal(ag.status, 0, 'the Antigravity adapter exits 0');
      JSON.parse(ag.stdout);
      assert.equal(ag.stdout.split('NOT READ').length - 1, 1, 'the Antigravity adapter prints the notice once');
      const gem = spawnSync(process.execPath, [hookOf(copy, 'coalmine-conductor.js'), 'SessionStart'], {
        input: JSON.stringify({ cwd: sb.proj, hook_event_name: 'SessionStart' }), encoding: 'utf8', timeout: 60000, cwd: sb.root, env: childEnv(sb),
      });
      assert.equal(gem.status, 0, 'the Gemini adapter exits 0');
      JSON.parse(gem.stdout);
      assert.equal(gem.stdout.split('NOT READ').length - 1, 1, 'the Gemini adapter prints the notice once');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] the touch and Stop hooks never print NOT READ, with a config above the start outside home`, () => {
    const sb = sandbox();
    try {
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      assert.ok(!stopIn(copy, sb.home, sb.proj).includes('NOT READ'), 'the Stop hook prints no notice');
      const f = path.join(sb.proj, 'probe-file.js');
      fs.writeFileSync(f, 'x', 'utf8');
      const r = spawnSync(process.execPath, [hookOf(copy, 'rot-canary-touch.js')], {
        input: JSON.stringify({ session_id: 'RW', tool_name: 'Edit', tool_input: { file_path: f } }), encoding: 'utf8', timeout: 60000, cwd: sb.proj, env: childEnv(sb),
      });
      assert.equal(r.status, 0, 'the touch hook exits 0');
      assert.ok(!r.stdout.includes('NOT READ'), 'the touch hook prints no notice');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] a start AT home with the global file enabling the conductor: no legacy line and no notice`, () => {
    const sb = sandbox();
    try {
      fs.mkdirSync(path.join(sb.home, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(sb.home, '.claude', '.coalmine.json'), JSON.stringify({ enableConductor: true }), 'utf8');
      const out = conductorOut(copy, sb, sb.home);
      assert.ok(!out.includes('LEGACY config location'), 'no legacy line');
      assert.ok(!out.includes('NOT READ'), 'no notice');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });

  test(`[${copy}] folder name with a line break: the notice stays one line`, (t) => {
    if (process.platform === 'win32') { t.skip('Windows folder names cannot hold a line break'); return; }
    const sb = sandbox();
    try {
      const odd = path.join(sb.root, 'a\nb');
      fs.mkdirSync(odd);
      fs.writeFileSync(path.join(sb.root, '.coalmine.json'), OFF, 'utf8');
      const out = conductorOut(copy, sb, odd);
      for (const line of out.split('\n')) if (line.includes('NOT READ')) assert.ok(line.includes('outside your home') || line.includes('could not'), 'the notice line holds its whole sentence');
    } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
  });
}

test('configure.mjs --update-mode off inside home, from a subfolder of a folder with a .git: written at the folder with the .git', () => {
  const sb = sandbox();
  try {
    const repo = path.join(sb.home, 'repo');
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(sub);
    const r = spawnSync(process.execPath, [CONFIGURE, '--update-mode', 'off'], { encoding: 'utf8', timeout: 60000, cwd: sub, env: childEnv(sb) });
    assert.equal(r.status, 0, 'configure exits 0: ' + r.stderr);
    assert.ok(fs.existsSync(path.join(repo, '.claude', 'coal', 'coalmine.json')), 'the config is written at the folder with the .git');
  } finally { fs.rmSync(sb.root, { recursive: true, force: true }); }
});
