// CoalMine project-folder walk, two cells the shared function's own tests do not hold, through the REAL hooks of each
// shipped copy: a .git of the runner's ABOVE the home folder never marks a start inside home, and a walk that climbs
// from a start spelled by its 8.3 name, with TEMP spelled that way too, still finds the marked folder. Each cell that
// asserts silence has a cell beside it where the same hook prints. Zero-dep (node:test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COPIES = { source: path.join(repo, 'hooks'), plugin: path.join(repo, 'plugin', 'hooks') };
const standIn = createRequire(import.meta.url)(path.join(repo, 'scripts', 'lib', 'owner-stand-in.cjs'));
const OFF = JSON.stringify({ enableConductor: false });

// ROOT/home is the home folder; the caller removes ROOT.
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-homeroot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  return { root, home };
}

// The conductor's session-start text. `temp` is TEMP, TMP and TMPDIR; HOME and USERPROFILE are `home`.
function conductorOut(copy, home, cwd, temp, extra = {}) {
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, USERPROFILE: home, HOME: home, ...extra };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [path.join(COPIES[copy], 'coalmine-conductor.js')], { input: '', encoding: 'utf8', timeout: 60000, cwd, env });
  assert.equal(r.status, 0, 'the conductor exits 0 on every path');
  return r.stdout;
}

// The 8.3 short name of a folder from the scripting host (Windows only); empty when it cannot be read.
function shortName(dir) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir}').ShortPath`], { encoding: 'utf8', timeout: 60000 });
  return r.status === 0 ? r.stdout.trim() : '';
}

for (const copy of Object.keys(COPIES)) {
  test(`[${copy}] inside home: a .git of the runner's above the home folder does not mark the project, so a config beside it is not read`, (t) => {
    const { root, home } = sandbox(t);
    const work = path.join(home, 'work');
    fs.mkdirSync(work);
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.coalmine.json'), OFF, 'utf8');
    const owners = { NODE_OPTIONS: standIn.preloadOptions(root, { runner: 1000 }) };
    assert.ok(conductorOut(copy, home, work, home, owners).length > 0, 'the config above home is not read: the conductor prints');
  });

  test(`[${copy}] inside home: the same config in a folder the walk does reach is read, and the conductor prints nothing`, (t) => {
    const { root, home } = sandbox(t);
    const work = path.join(home, 'work');
    fs.mkdirSync(work);
    fs.mkdirSync(path.join(home, '.git'));
    fs.writeFileSync(path.join(home, '.coalmine.json'), OFF, 'utf8');
    const owners = { NODE_OPTIONS: standIn.preloadOptions(root, { runner: 1000 }) };
    assert.equal(conductorOut(copy, home, work, home, owners), '', 'the config at the marked folder is read: silent');
  });

  test(`[${copy}] a start and TEMP spelled by their 8.3 names: the walk climbs to the marked folder and reads its config`, (t) => {
    if (process.platform !== 'win32') { t.skip('Windows only: 8.3 names'); return; }
    const { home } = sandbox(t);
    const proj = path.join(home, 'project-with-a-long-name');
    fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(proj, '.claude', 'coal'), { recursive: true });
    const shortProj = shortName(proj);
    const shortHome = shortName(home);
    if (!/~\d/.test(path.basename(shortProj))) { t.skip('this volume gives the folder no 8.3 name'); return; }
    const start = path.join(shortProj, 'sub');
    assert.ok(conductorOut(copy, home, start, shortHome).length > 0, 'with no config the conductor prints');
    fs.writeFileSync(path.join(proj, '.claude', 'coal', 'coalmine.json'), OFF, 'utf8');
    assert.equal(conductorOut(copy, home, start, shortHome), '', 'the config at the marked folder is read: silent');
  });
}

// The Stop hook started from the 8.3 spelling of a subfolder of a marked folder, with the touched file recorded in that same
// spelling: the project folder is given back in the caller's spelling, so the touched file is inside it and is scanned.
for (const copy of Object.keys(COPIES)) {
  test(`[${copy}] a start spelled by its 8.3 name: the Stop hook still asks for the scan of a file touched there`, (t) => {
    if (process.platform !== 'win32') { t.skip('Windows only: 8.3 names'); return; }
    const { home } = sandbox(t);
    const proj = path.join(home, 'project-with-a-long-name');
    fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(proj, '.git'));
    const shortProj = shortName(proj);
    if (!/~\d/.test(path.basename(shortProj))) { t.skip('this volume gives the folder no 8.3 name'); return; }
    const start = path.join(shortProj, 'sub');
    const touched = path.join(start, 'probe-file.js');
    fs.writeFileSync(touched, 'x', 'utf8');
    fs.mkdirSync(path.join(home, 'coalmine'), { mode: 0o700 });
    fs.writeFileSync(path.join(home, 'coalmine', 'rot-canary-SN.touched'), `${touched}\n`, 'utf8');
    const env = { ...process.env, TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home };
    delete env.CLAUDE_PROJECT_DIR;
    const r = spawnSync(process.execPath, [path.join(COPIES[copy], 'rot-canary-stop.js')], {
      input: JSON.stringify({ session_id: 'SN', stop_hook_active: false }), encoding: 'utf8', timeout: 60000, cwd: start, env,
    });
    assert.equal(r.status, 0, 'the stop hook exits 0 on every path');
    assert.ok(r.stdout.length > 0, 'the touched file is inside the project folder, so the scan is asked for');
  });
}
