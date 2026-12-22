// A home folder that is not an absolute path is treated as no home: nothing global is read or written, the project walk
// still runs, and a script a user runs says so in one plain line. Each cell that asserts the gain has a control beside it
// where an absolute home reads as before. Spawns the real hooks of each shipped copy and the real
// scripts, with a sandboxed TEMP and HOME. Zero-dep (node:test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const standIn = createRequire(import.meta.url)('./owner-stand-in.cjs');
const COPIES = { source: path.join(repo, 'hooks'), plugin: path.join(repo, 'plugin', 'hooks') };
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const INSTALL = path.join(repo, 'scripts', 'install.mjs');
const TIMEOUT_MS = 60000;
const CONFIGURE_NO_HOME = 'your home folder is not an absolute path, so there is no global config to write';
const INSTALL_NO_HOME = 'your home folder is not an absolute path, so there is no install target to write';

// ROOT holds the project (PROJ, with a .git so the walk stops there), a temp folder and an absolute home (HOME_ABS).
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-home-abs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const proj = path.join(root, 'proj');
  const tmp = path.join(root, 'tmp');
  const homeAbs = path.join(root, 'home');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(tmp);
  fs.mkdirSync(homeAbs);
  return { root, proj, tmp, homeAbs };
}

// HOME and USERPROFILE are `home` (a relative value, '' or an absolute path); the drive and path pair is cleared.
function childEnv(sb, home) {
  const env = { ...process.env, TEMP: sb.tmp, TMP: sb.tmp, TMPDIR: sb.tmp, HOME: home, USERPROFILE: home, HOMEDRIVE: '', HOMEPATH: '' };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_DATA;
  return env;
}

function writeProjectConfig(sb, cfg) {
  fs.mkdirSync(path.join(sb.proj, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(sb.proj, '.claude', '.coalmine.json'), JSON.stringify(cfg), 'utf8');
}

function writeGlobalConfig(sb, cfg) {
  fs.mkdirSync(path.join(sb.homeAbs, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(sb.homeAbs, '.claude', '.coalmine.json'), JSON.stringify(cfg), 'utf8');
}

// The conductor's session-start text (the mode line and the self-update line are in it).
function conductorOut(copy, sb, home) {
  const r = spawnSync(process.execPath, [path.join(COPIES[copy], 'coalmine-conductor.js')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'HOME1', source: 'startup' }),
    encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, home),
  });
  assert.equal(r.status, 0, 'the conductor exits 0 on every path');
  return r.stdout;
}

function touch(copy, sb, home, sid, file) {
  return spawnSync(process.execPath, [path.join(COPIES[copy], 'rot-canary-touch.js')], {
    input: JSON.stringify({ session_id: sid, tool_input: { file_path: file } }),
    encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, home),
  });
}

function stop(copy, sb, home, sid) {
  return spawnSync(process.execPath, [path.join(COPIES[copy], 'rot-canary-stop.js')], {
    input: JSON.stringify({ session_id: sid, stop_hook_active: false }),
    encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, home),
  });
}

function tree(dir) {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

for (const copy of Object.keys(COPIES)) {
  test(`[${copy}] a relative home is treated as no home: the session start reads as it does with an absolute home that holds no config, and the project folder is left as it is`, (t) => {
    const sb = sandbox(t);
    writeProjectConfig(sb, { autoFixMode: 'safe', updateMode: 'auto' });
    const before = tree(sb.proj);
    const rest = (s) => s.split('\n').filter((l) => !l.startsWith('- CoalMine self-update'));
    const plain = conductorOut(copy, sb, sb.homeAbs);
    for (const home of ['./././', 'relhome', '']) {
      const out = conductorOut(copy, sb, home);
      assert.deepEqual(rest(out), rest(plain), `the same lines for the home ${JSON.stringify(home)}`);
      assert.deepEqual(out.split('\n').length, rest(out).length, 'no self-update line: there is no stamp to space it');
    }
    assert.deepEqual(tree(sb.proj), before, 'the project folder is left as it is');
  });

  test(`[${copy}] control: an absolute home with a global config is read`, (t) => {
    const sb = sandbox(t);
    writeGlobalConfig(sb, { autoFixMode: 'safe' });
    writeProjectConfig(sb, { autoFixMode: 'safe' });
    const out = conductorOut(copy, sb, sb.homeAbs);
    assert.ok(out.includes('autoFixMode in effect: safe'), 'the global value applies');
  });

  test(`[${copy}] an empty home: a project rotCanaryMode off keeps the Stop hook silent`, (t) => {
    const sb = sandbox(t);
    writeProjectConfig(sb, { rotCanaryMode: 'off' });
    const file = path.join(sb.proj, 'a.js');
    fs.writeFileSync(file, '1;\n', 'utf8');
    touch(copy, sb, '', 'EMPTY1', file);
    const r = stop(copy, sb, '', 'EMPTY1');
    assert.equal(r.status, 0, 'the Stop hook exits 0');
    assert.equal(r.stdout.trim(), '', 'a project off with no home is honoured: silent');
  });

  test(`[${copy}] control: an absolute home with the same project off is silent`, (t) => {
    const sb = sandbox(t);
    writeProjectConfig(sb, { rotCanaryMode: 'off' });
    const file = path.join(sb.proj, 'a.js');
    fs.writeFileSync(file, '1;\n', 'utf8');
    touch(copy, sb, sb.homeAbs, 'ABS1', file);
    const r = stop(copy, sb, sb.homeAbs, 'ABS1');
    assert.equal(r.stdout.trim(), '', 'the control is silent');
  });
}

test('configure --global with a relative home: one line, exit 1, nothing written', (t) => {
  const sb = sandbox(t);
  const before = tree(sb.proj);
  const r = spawnSync(process.execPath, [CONFIGURE, '--global', '--conductor', 'false'], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, '.') });
  assert.equal(r.status, 1, 'exit 1');
  const err = r.stderr.trim().split('\n');
  assert.equal(err.length, 1, 'one stderr line, no stack trace');
  assert.ok(err[0].includes(CONFIGURE_NO_HOME), 'the line names the home');
  assert.deepEqual(tree(sb.proj), before, 'nothing written');
});

test('configure without --global works on the project config with a relative home', (t) => {
  const sb = sandbox(t);
  const r = spawnSync(process.execPath, [CONFIGURE, '--conductor', 'false'], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, '.') });
  assert.equal(r.status, 0, 'the project form still runs');
});

test('control: configure --global with an absolute home still runs', (t) => {
  const sb = sandbox(t);
  const r = spawnSync(process.execPath, [CONFIGURE, '--global', '--conductor', 'false'], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, sb.homeAbs) });
  assert.equal(r.status, 0, 'the absolute home takes the global write');
});

test('install claude with a relative home: one line, exit 1, nothing written', (t) => {
  const sb = sandbox(t);
  const before = tree(sb.proj);
  const r = spawnSync(process.execPath, [INSTALL, 'claude'], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, '.') });
  assert.equal(r.status, 1, 'exit 1');
  const err = r.stderr.trim().split('\n');
  assert.equal(err.length, 1, 'one stderr line, no stack trace');
  assert.ok(err[0].includes(INSTALL_NO_HOME), 'the line names the home');
  assert.deepEqual(tree(sb.proj), before, 'nothing written');
});

test('install to a named folder with a relative home: the skills are installed, one line says the install is not recorded, exit 1', (t) => {
  const sb = sandbox(t);
  const named = path.join(sb.root, 'named');
  const r = spawnSync(process.execPath, [INSTALL, named], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.proj, env: childEnv(sb, 'relhome') });
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.ok(fs.existsSync(path.join(named, 'rot-canary', 'SKILL.md')), 'the skills are there');
  assert.equal(r.stderr.trim().split('\n').length, 1, `one stderr line: ${r.stderr}`);
  assert.match(r.stderr, /this install is not recorded/, 'the line says so');
});

// The hooks of the session S1 in `cwd`: edit `file`, then stop. True when the stop asks for the scan.
function asksFor(copy, sb, home, cwd, file, { extra = {}, preload } = {}) {
  const run = (hook, input) => spawnSync(process.execPath, [...(preload ? ['--require', preload] : []), path.join(COPIES[copy], hook)], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: TIMEOUT_MS, cwd, env: { ...childEnv(sb, home), ...extra },
  });
  run('rot-canary-touch.js', { session_id: 'S1', tool_input: { file_path: file } });
  return run('rot-canary-stop.js', { session_id: 'S1', stop_hook_active: false }).stdout.includes('"decision"');
}

for (const copy of Object.keys(COPIES)) {
  test(`[${copy}] a relative home: the folder the host named is still the project when the session starts below it`, (t) => {
    const sb = sandbox(t);
    writeProjectConfig(sb, { rotCanaryMode: 'off' });
    const sub = path.join(sb.proj, 'sub');
    fs.mkdirSync(sub);
    const file = path.join(sub, 's.js');
    fs.writeFileSync(file, '1;\n', 'utf8');
    assert.equal(asksFor(copy, sb, 'relhome', sub, file, { extra: { CLAUDE_PROJECT_DIR: sb.proj } }), false, 'the project config is found');
  });

  test(`[${copy}] a relative home: a .git above the start folder that is the runner's own is still found`, (t) => {
    const sb = sandbox(t);
    writeProjectConfig(sb, { autoFixMode: 'off' });
    const sub = path.join(sb.proj, 'sub');
    fs.mkdirSync(sub);
    // Node names no owner on Windows, so the owner reads are stood in for; every path is the runner's.
    const start = (home) => spawnSync(process.execPath, [path.join(COPIES[copy], 'coalmine-conductor.js')], {
      input: '{"session_id":"S1"}', encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sub, env: standIn.withOptions(childEnv(sb, home), standIn.preloadOptions(sb.root)),
    }).stdout;
    for (const home of [sb.homeAbs, 'relhome']) assert.match(start(home), /autoFixMode in effect: off/, `the project config is found with the home ${home}`);
  });

  test(`[${copy}] a relative home: a mode file in the working folder is not the user's`, (t) => {
    const sb = sandbox(t);
    fs.mkdirSync(path.join(sb.proj, '.claude'));
    fs.writeFileSync(path.join(sb.proj, '.claude', '.rot-canary-mode'), 'off', 'utf8');
    const file = path.join(sb.proj, 'a.js');
    fs.writeFileSync(file, '1;\n', 'utf8');
    assert.equal(asksFor(copy, sb, './././', sb.proj, file), true, 'it is not read');
  });
}

test('configure in the account\'s own home folder with a relative home: the global config there is kept', (t) => {
  const sb = sandbox(t);
  writeGlobalConfig(sb, { rotCanaryMode: 'off' });
  const file = path.join(sb.homeAbs, '.claude', '.coalmine.json');
  const before = fs.readFileSync(file);
  const account = path.join(sb.root, 'account.cjs'); // the account record names the sandbox home
  fs.writeFileSync(account, `const os = require('node:os');\nconst real = os.userInfo;\nos.userInfo = (...a) => ({ ...real(...a), homedir: ${JSON.stringify(sb.homeAbs)} });\n`);
  const r = spawnSync(process.execPath, ['--require', account, CONFIGURE, '--conductor', 'false'], { encoding: 'utf8', timeout: TIMEOUT_MS, cwd: sb.homeAbs, env: childEnv(sb, 'relhome') });
  assert.equal(r.status, 0, `exit 0: ${r.stdout}${r.stderr}`);
  assert.ok(fs.existsSync(file), `it is not moved: ${r.stdout}`);
  assert.deepEqual(fs.readFileSync(file), before, 'its bytes are the same');
});
