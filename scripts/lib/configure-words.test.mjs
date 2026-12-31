// What configure.mjs says beside its update line: that a value counts only from the global file, and that the written file is too
// large to be read. The cells run the script itself, in a made-up project and home inside one temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_CONFIG_BYTES } from './repo-fs.mjs';
import { removeTree } from './test-sandbox.mjs';

const CONFIGURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'configure.mjs');

function sandbox(t, globalText) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-cfg-words-'));
  t.after(() => removeTree(dir));
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  const file = path.join(work, '.claude', 'coal', 'coalmine.json');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(work, '.git'), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}\n');
  if (globalText) fs.writeFileSync(path.join(home, '.claude', '.coalmine.json'), globalText);
  const run = (...args) => spawnSync(process.execPath, [CONFIGURE, ...args], {
    cwd: work, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, TEMP: dir, TMP: dir, TMPDIR: dir, GIT_CEILING_DIRECTORIES: dir },
  });
  return { file, run };
}
const said = (r) => `exit ${r.status}\n${r.stdout}\n${r.stderr}`;
const line = (name) => `${name}: this value counts only from the global config, not from this project file. Run it again with --global to set it there.`;

for (const [what, args, name, globalText] of [
  ['autoFixMode safe', ['--autoFixMode', 'safe'], 'autoFixMode', null],
  ['a sweep age below 7 with no global file', ['--tempSweepStaleDays', '3'], 'tempSweepStaleDays', null],
  ['a sweep age below the global one', ['--tempSweepStaleDays', '10'], 'tempSweepStaleDays', '{ "tempSweepStaleDays": 20 }\n'],
  ['both at once', ['--autoFixMode', 'safe', '--tempSweepStaleDays', '3'], 'autoFixMode and tempSweepStaleDays', null],
]) {
  test(`a project run that sets ${what} says where it counts from`, (t) => {
    const r = sandbox(t, globalText).run(...args);
    assert.equal(r.status, 0, said(r));
    assert.match(r.stdout, /Successfully updated/);
    assert.ok(r.stderr.includes(line(name)), said(r));
  });
}
for (const [what, args, globalText] of [
  ['autoFixMode off', ['--autoFixMode', 'off'], null],
  ['autoFixMode interactive', ['--autoFixMode', 'interactive'], null],
  ['a sweep age of 7 or more with no global file', ['--tempSweepStaleDays', '7'], null],
  ['a sweep age at or above the global one', ['--tempSweepStaleDays', '5'], '{ "tempSweepStaleDays": 3 }\n'],
  ['autoFixMode safe with --global', ['--global', '--autoFixMode', 'safe'], null],
]) {
  test(`a run that sets ${what} says nothing of the global file`, (t) => {
    const r = sandbox(t, globalText).run(...args);
    assert.equal(r.status, 0, said(r));
    assert.doesNotMatch(r.stderr, /counts only from/);
  });
}
test('a change that would make the file larger than CoalMine reads is refused, and no other program is blamed', (t) => {
  const sb = sandbox(t);
  const [head, tail] = ['{\n  // ', '\n  "language": "en"\n}\n'];
  const before = head + 'x'.repeat(MAX_CONFIG_BYTES - head.length - tail.length - 10) + tail;
  fs.writeFileSync(sb.file, before);
  const r = sb.run('--disable', 'rot-canary');
  assert.equal(r.status, 1, said(r).slice(-600));
  assert.equal(fs.readFileSync(sb.file, 'utf8'), before);
  assert.ok(r.stderr.includes(`would be larger than ${MAX_CONFIG_BYTES} bytes; nothing was written.`), r.stderr);
  assert.doesNotMatch(r.stderr, /another program/);
  assert.doesNotMatch(r.stdout, /Successfully updated/);
});
