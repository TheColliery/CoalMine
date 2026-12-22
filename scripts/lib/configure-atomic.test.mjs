// r30a c157 item 1 (class v, rev-rulings (v) configure.mjs:313 and :275): a kill mid-write must not leave the GLOBAL config (or its .bak)
// torn. The global writes went through fs.writeFileSync on the live path, so a kill in the middle left half a file that every hook's
// fail-silent read then treats as absent. The project branch already writes through writeRepoFile (temp, O_EXCL, rename).
// Witness: write-spy.cjs tears ONE write (the spy logs it, so each leg proves the tear happened). Each leg runs configure in a
// sandboxed HOME, never the real ~/.claude. Zero-dep (node:test + built-ins); every spawn passes a timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const SPY = path.join(repo, 'scripts', 'lib', 'write-spy.cjs').replace(/\\/g, '/');
const CHILD_TIMEOUT_MS = 120000;

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-cfg-atomic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  return { dir, home, work, globalCfg: path.join(home, '.claude', '.coalmine.json'), log: path.join(dir, 'spy.log') };
}

// The child gets a sandboxed HOME (and USERPROFILE, which os.homedir reads on Windows), a temp folder under the sandbox, and no host
// GIT_* key. NODE_OPTIONS carries the spy only when a leg asks for it.
function runConfigure(sb, extraEnv) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: sb.home, USERPROFILE: sb.home, TEMP: sb.dir, TMP: sb.dir, TMPDIR: sb.dir,
    GIT_CEILING_DIRECTORIES: sb.dir,
    ...extraEnv,
  };
  if (extraEnv && extraEnv.CM_SPY_TARGET) env.NODE_OPTIONS = `--require ${SPY}`;
  return spawnSync(process.execPath, [CONFIGURE, '--global', '--update-mode', 'remind'], {
    cwd: sb.work, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL', env,
  });
}

const OLD = JSON.stringify({ updateMode: 'ask' }, null, 2) + '\n';

function tempLeftovers(folder) {
  return fs.readdirSync(folder).filter((n) => /\.coalmine-tmp-/.test(n));
}

function spyTore(sb) {
  return fs.existsSync(sb.log) && /tear /.test(fs.readFileSync(sb.log, 'utf8'));
}

test('configure --global: a write torn mid-flight leaves the old global config byte-identical, and no temp behind', (t) => {
  const sb = sandbox(t);
  fs.mkdirSync(path.dirname(sb.globalCfg), { recursive: true });
  fs.writeFileSync(sb.globalCfg, OLD);
  const r = runConfigure(sb, { CM_SPY_TARGET: sb.globalCfg, CM_SPY_FD: '1', CM_SPY_LOG: sb.log });
  assert.ok(spyTore(sb), `control: the spy tore a write (log: ${fs.existsSync(sb.log) ? fs.readFileSync(sb.log, 'utf8') : 'absent'}; stderr: ${r.stderr})`);
  assert.equal(fs.readFileSync(sb.globalCfg, 'utf8'), OLD, `a torn write reached the global config: ${fs.readFileSync(sb.globalCfg, 'utf8')}`);
  assert.deepEqual(tempLeftovers(path.dirname(sb.globalCfg)), [], 'no temp is left in the global folder');
});

test('configure --global: a write torn mid-flight leaves no torn global .bak (the malformed config is still at its path)', (t) => {
  const sb = sandbox(t);
  const RAW = '{ "updateMode": "ask", ';
  const bak = sb.globalCfg + '.bak';
  fs.mkdirSync(path.dirname(sb.globalCfg), { recursive: true });
  fs.writeFileSync(sb.globalCfg, RAW);
  // CM_SPY_FD too: the .bak now goes through the temp writer, so its first write is a file descriptor; the spy tears the first write it sees.
  const r = runConfigure(sb, { CM_SPY_TARGET: bak, CM_SPY_FD: '1', CM_SPY_LOG: sb.log });
  assert.ok(spyTore(sb), `control: the spy tore the .bak write (log: ${fs.existsSync(sb.log) ? fs.readFileSync(sb.log, 'utf8') : 'absent'}; stderr: ${r.stderr})`);
  // r30a c159 (F2): the failed backup is named on stderr, and the line does not promise a backup that was not made.
  assert.match(r.stderr, /\.coalmine\.json\.bak could not be written .*so nothing was written/, `the failed backup is named: ${r.stderr}`);
  if (fs.existsSync(bak)) {
    assert.equal(fs.readFileSync(bak, 'utf8'), RAW, `a torn .bak was left behind: ${fs.readFileSync(bak, 'utf8')}`);
  }
  assert.deepEqual(tempLeftovers(path.dirname(sb.globalCfg)), [], 'no temp is left in the global folder');
});

// r30a c159 (F1, HIGH): README:222 promises that --global writes THROUGH a link at ~/.claude/.coalmine.json (a dotfile manager links it).
// The writer refuses a link at its target, so the run resolves the link once and writes the real file. Skips visibly where this
// account cannot make a file symlink (Windows without privilege); ubuntu and macOS CI run it.
test('configure --global: a global config that is a link to a dotfile is rewritten at its target, and the link stays a link (README)', (t) => {
  const sb = sandbox(t);
  const real = path.join(sb.home, 'dotfiles-coalmine.json');
  fs.writeFileSync(real, OLD);
  fs.mkdirSync(path.dirname(sb.globalCfg), { recursive: true });
  try { fs.symlinkSync(real, sb.globalCfg, 'file'); } catch (e) { t.skip(`no file symlink on this volume (${e.code})`); return; }
  const r = runConfigure(sb, {});
  assert.equal(r.status, 0, `configure ran: ${r.stdout}${r.stderr}`);
  assert.ok(fs.lstatSync(sb.globalCfg).isSymbolicLink(), 'the link stays a link');
  assert.equal(JSON.parse(fs.readFileSync(real, 'utf8')).updateMode, 'remind', 'the dotfile holds the new value');
  assert.deepEqual(tempLeftovers(path.dirname(real)), [], 'no temp is left beside the dotfile');
});

// r30a c159 (F1, changed behaviour) and c160 (the red fix): a DANGLING link is refused at the READ, before any write. configure.mjs's read
// preflight (lexists by lstat, then seedOf, which returns null when the target cannot be resolved) refuses it with "not a readable regular
// file", so the writer's own link refusal is never reached. The leg asserts that real path: exit 1, the message names the global config
// file, and nothing is created at the link target. Skips visibly where this account cannot make a file symlink; ubuntu and macOS CI run it.
test('configure --global: a DANGLING link at the global config is refused at the read, by name, exit 1, and nothing is created at its target', (t) => {
  const sb = sandbox(t);
  const missing = path.join(sb.home, 'not-there-coalmine.json');
  fs.mkdirSync(path.dirname(sb.globalCfg), { recursive: true });
  try { fs.symlinkSync(missing, sb.globalCfg, 'file'); } catch (e) { t.skip(`no file symlink on this volume (${e.code})`); return; }
  const r = runConfigure(sb, {});
  assert.equal(r.status, 1, `a dangling link is refused: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /refused to use the config file .*\.coalmine\.json/, `the refusal names the global config file: ${r.stderr}`);
  assert.equal(fs.existsSync(missing), false, 'nothing is created at the link target');
});

test('configure --global: with no tear the new global config is written (control: the write path itself works)', (t) => {
  const sb = sandbox(t);
  fs.mkdirSync(path.dirname(sb.globalCfg), { recursive: true });
  fs.writeFileSync(sb.globalCfg, OLD);
  const r = runConfigure(sb, {});
  assert.equal(r.status, 0, `configure ran: ${r.stdout}${r.stderr}`);
  assert.equal(JSON.parse(fs.readFileSync(sb.globalCfg, 'utf8')).updateMode, 'remind');
  assert.deepEqual(tempLeftovers(path.dirname(sb.globalCfg)), [], 'no temp is left after a clean write');
});
