// install.mjs leaves a person's trigger file whole at every step: the copy to .bak is written first, then the new text beside, then
// a last look, then one rename. The cells run the script itself in a made-up project and home inside one temp folder. A kill, a
// refused rename, a full disk or a file saved by somebody else is made by a preload in the child, on the trigger file's own calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTree } from './test-sandbox.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL = path.join(repo, 'scripts', 'install.mjs');
const TEMPLATE = fs.readFileSync(path.join(repo, 'platform-configs', 'clinerules.template'), 'utf8');

// Every count is of the calls on the trigger file, its temp files and its copy, in this one child.
const PRELOAD = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { open, writeFileSync: write, renameSync: rename } = { open: fs.openSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync };
const env = process.env;
const ours = new Set();
const named = (p) => typeof p === 'string' && path.basename(p).startsWith('.clinerules');
let writes = 0;
let renames = 0;
const stop = () => process.kill(process.pid, 'SIGKILL');
const fail = (code) => { const e = new Error(code + ': made by the test'); e.code = code; throw e; };
fs.openSync = function (p, ...rest) {
  const fd = open.call(this, p, ...rest);
  if (named(p)) ours.add(fd); else ours.delete(fd);
  return fd;
};
fs.writeFileSync = function (file, ...rest) {
  if (typeof file !== 'number' || !ours.has(file)) return write.call(this, file, ...rest);
  writes++;
  if (env.T_KILL_AT_WRITE === String(writes)) stop();
  if (env.T_FAIL_WRITE === String(writes)) fail('ENOSPC');
  const out = write.call(this, file, ...rest);
  if (env.T_SAVE_AT_WRITE === String(writes)) write.call(this, env.T_SAVE_FILE, env.T_SAVE_TEXT);
  return out;
};
fs.renameSync = function (from, to) {
  if (!named(from) && !named(to)) return rename.call(this, from, to);
  renames++;
  if (env.T_KILL_AT_RENAME === String(renames)) stop();
  if (env.T_FAIL_RENAME === String(renames)) fail('EPERM');
  if (env.T_SAVE_BEFORE_RENAME === String(renames)) write.call(this, env.T_SAVE_FILE, env.T_SAVE_TEXT);
  return rename.call(this, from, to);
};
`;

function sandbox(t, folder = 'work') {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-inst-edit-'));
  t.after(() => removeTree(dir));
  const home = path.join(dir, 'home');
  const work = path.join(dir, folder);
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(work, '.git'), { recursive: true });
  const preload = path.join(dir, 'preload.cjs');
  fs.writeFileSync(preload, PRELOAD);
  const file = path.join(work, '.clinerules');
  return { dir, home, work, preload, file, bak: `${file}.bak` };
}
// The text at `p`, or null where nothing stands there: read once, never looked at first.
function textOf(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
const put = (p, text) => { fs.writeFileSync(p, text); return text; };
function run(sb, args, extra = {}) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: sb.home, USERPROFILE: sb.home, TEMP: sb.dir, TMP: sb.dir, TMPDIR: sb.dir,
    GIT_CEILING_DIRECTORIES: sb.dir,
    NODE_OPTIONS: `--require "${sb.preload.split(path.sep).join('/')}"`,
    ...extra,
  };
  return spawnSync(process.execPath, [INSTALL, ...args], { cwd: sb.work, encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL', env });
}
const said = (r) => `exit ${r.status}\n${r.stdout}\n${r.stderr}`;
const uninstall = (sb, extra) => run(sb, ['--uninstall', 'cline'], extra);
const mine = `# my own rules\nkeep it short\n\n${TEMPLATE}\n`;
function left(r, words) {
  assert.equal(r.status, 1, said(r));
  assert.ok(`${r.stdout}${r.stderr}`.includes(words), `wanted: ${words}\n${said(r)}`);
  assert.doesNotMatch(r.stdout, /cleared configs/);
  assert.doesNotMatch(r.stdout, /removed trigger config block/);
}

test('control: an uninstall keeps the words of the person, and the file as it was at .bak', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  const r = uninstall(sb);
  assert.equal(r.status, 0, said(r));
  assert.ok(textOf(sb.file).includes('keep it short'), textOf(sb.file));
  assert.ok(!textOf(sb.file).includes('CoalMine'), textOf(sb.file));
  assert.equal(textOf(sb.bak), mine);
});
// Stopped at each of the steps, the file stands whole at its name.
for (const [step, env, bak] of [
  ['before the copy takes its name', { T_KILL_AT_RENAME: '1' }, null],
  ['after the copy, while the new text is written beside', { T_KILL_AT_WRITE: '2' }, mine],
  ['after the last look, before the rename', { T_KILL_AT_RENAME: '2' }, mine],
]) {
  test(`an uninstall stopped ${step} leaves the file whole`, (t) => {
    const sb = sandbox(t);
    put(sb.file, mine);
    const r = uninstall(sb, env);
    assert.notEqual(r.status, 0, said(r));
    assert.equal(textOf(sb.file), mine);
    assert.equal(textOf(sb.bak), bak);
  });
}
test('where only our section stood, the file goes to .bak, and an install then works', (t) => {
  const sb = sandbox(t);
  put(sb.file, `${TEMPLATE}\n`);
  assert.equal(uninstall(sb).status, 0);
  assert.equal(textOf(sb.file), null);
  assert.equal(textOf(sb.bak), `${TEMPLATE}\n`);
  const r = run(sb, ['cline']);
  assert.equal(r.status, 0, said(r));
  assert.ok(textOf(sb.file).includes('CoalMine'));
});
const other = 'somebody else wrote this\n';
test('an uninstall leaves a file that was saved while it worked, and says where the copy is', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  const r = uninstall(sb, { T_SAVE_AT_WRITE: '2', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  left(r, `  [kept] .clinerules: it changed while this ran, so it was left as it is. Run this again. ${sb.bak} holds it as it was read.`);
  assert.equal(textOf(sb.file), other);
  assert.equal(textOf(sb.bak), mine);
});
test('an install leaves a trigger file that was saved while it worked', (t) => {
  const sb = sandbox(t);
  put(sb.file, 'only mine\n');
  const r = run(sb, ['cline'], { T_SAVE_AT_WRITE: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  assert.equal(r.status, 1, said(r));
  assert.ok(r.stderr.includes('  [kept] .clinerules: it changed while this ran, so it was left as it is. Run this again.'), said(r));
  assert.ok(!r.stderr.includes('holds it as it was read'), said(r));
  assert.equal(textOf(sb.file), other);
});
test('a rename refused after the copy leaves the file, one sentence that names the copy', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  const r = uninstall(sb, { T_FAIL_RENAME: '2' });
  left(r, 'could not be replaced (EPERM): another process may hold it open.');
  left(r, `${sb.bak} holds the same text`);
  assert.ok(!/nothing was written|rename it back/i.test(r.stderr), said(r));
  assert.equal(r.stderr.split('\n').filter((l) => l.includes('.clinerules')).length, 1, said(r));
  assert.equal(textOf(sb.file), mine);
  assert.equal(textOf(sb.bak), mine);
});
test('an install whose rename is refused says it once', (t) => {
  const sb = sandbox(t);
  put(sb.file, 'only mine\n');
  const r = run(sb, ['cline'], { T_FAIL_RENAME: '1' });
  assert.equal(r.status, 1, said(r));
  const about = r.stderr.split('\n').filter((l) => l.includes('.clinerules'));
  assert.equal(about.length, 1, said(r));
  assert.ok(about[0].includes('could not be replaced (EPERM)'), said(r));
  assert.ok(!about[0].includes('could not write config'), said(r));
  assert.equal(textOf(sb.file), 'only mine\n');
});
test('a full disk says the file was left as it is, and names the copy', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  const r = uninstall(sb, { T_FAIL_WRITE: '2' });
  left(r, `.clinerules could not be written (ENOSPC), so it was left as it is. ${sb.bak} holds the same text.`);
  assert.equal(textOf(sb.file), mine);
});
test('the new text and the copy take the mode of the trigger file', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  fs.chmodSync(sb.file, 0o600);
  if ((fs.statSync(sb.file).mode & 0o777) !== 0o600) { t.skip('this volume keeps no owner-only mode'); return; }
  assert.equal(uninstall(sb).status, 0);
  assert.equal(fs.statSync(sb.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(sb.bak).mode & 0o777, 0o600);
});
const note = (tmp) => `Note: ${tmp} is from another CoalMine run, stopped or still at work. It is not your file. Delete it if no other CoalMine run is at work.`;
test('a leftover beside the trigger file is named by install and by uninstall, and left', (t) => {
  for (const args of [['cline'], ['--uninstall', 'cline']]) {
    const sb = sandbox(t);
    put(sb.file, mine);
    const tmp = `${sb.file}.coalmine-tmp-4242`;
    const bakTmp = `${sb.bak}.coalmine-tmp-7`;
    put(tmp, 'half');
    put(bakTmp, 'half');
    put(`${sb.file}.coalmine-tmp-notes`, 'mine');
    const r = run(sb, args);
    assert.equal(r.status, 0, said(r));
    assert.ok(r.stderr.includes(note(tmp)), said(r));
    assert.ok(r.stderr.includes(note(bakTmp)), said(r));
    assert.ok(!r.stderr.includes('tmp-notes'), said(r));
    assert.equal(textOf(tmp), 'half');
    assert.equal(textOf(bakTmp), 'half');
  }
});

test('an install leaves a trigger file that appeared while it worked, with the way on', (t) => {
  const sb = sandbox(t);
  const r = run(sb, ['cline'], { T_SAVE_AT_WRITE: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  assert.equal(r.status, 1, said(r));
  assert.ok(r.stderr.includes('  [kept] .clinerules: it changed while this ran, so it was left as it is. Run this again.'), said(r));
  assert.equal(textOf(sb.file), other);
});
test('a folder name with $& in it stands as it is in the uninstall sentence of a refused rename', (t) => {
  const sb = sandbox(t, 'a$&b');
  put(sb.file, mine);
  left(uninstall(sb, { T_FAIL_RENAME: '2' }), `${sb.bak} holds the same text`);
});

test('the git line says removal where the file is gone, and change where it stays', (t) => {
  const sb = sandbox(t);
  put(sb.file, mine);
  const stays = uninstall(sb);
  assert.ok(stays.stdout.includes('If git tracks .clinerules, commit the change; .clinerules.bak is new to git.'), said(stays));
  put(sb.file, TEMPLATE + '\n');
  const gone = uninstall(sb);
  assert.ok(gone.stdout.includes('If git tracks .clinerules, commit its removal; .clinerules.bak is new to git.'), said(gone));
});
test('a marker in a sentence of the person is named, with nothing to do about it', (t) => {
  const sb = sandbox(t);
  put(sb.file, `I once used # COALMINE:START here\n\n${TEMPLATE}\n`);
  const r = uninstall(sb);
  assert.match(r.stderr, /line 1 still holds "# COALMINE:START" and was not touched\. If a CoalMine section stands there, delete it by hand\. If it is your own sentence, there is nothing to do\./);
});
test('our section alone, saved by another in the last moment, is not told as removed empty', (t) => {
  const sb = sandbox(t);
  put(sb.file, TEMPLATE + '\n');
  put(sb.bak, 'older\n');
  const r = uninstall(sb, { T_SAVE_BEFORE_RENAME: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: 'saved by somebody else\n' });
  assert.equal(r.status, 1, said(r));
  assert.equal(textOf(sb.bak), 'saved by somebody else\n');
  assert.ok(r.stderr.includes('so the two differ'), said(r));
  assert.ok(r.stderr.includes('An earlier backup was replaced.'), said(r));
  assert.doesNotMatch(r.stdout, /removed empty trigger config/);
});
