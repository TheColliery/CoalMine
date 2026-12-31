// configure.mjs changes a setting where it stands: every other byte of the person's file stays. The cells run through the script
// itself, in a made-up project and a made-up home inside one temp folder, and each asks the bytes of the file (and of its .bak).
// A kill, a refused rename, a full disk or a file saved by somebody else is made by a preload in the child, never by a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG_SCHEMA } from './config-schema.mjs';
import { removeTree } from './test-sandbox.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const MARK = String.fromCharCode(0xfeff);
const EOLS = [['LF', '\n'], ['CRLF', '\r\n']];
const lines = (eol, ...all) => all.join(eol);

// What the child is told to do to itself, by the environment. Every counter is of this one child's own calls.
const PRELOAD = `'use strict';
const fs = require('node:fs');
const write = fs.writeFileSync;
const rename = fs.renameSync;
const env = process.env;
let writes = 0;
let renames = 0;
const stop = () => process.kill(process.pid, 'SIGKILL');
const open = fs.openSync;
let opens = 0;
fs.openSync = function (p, ...rest) {
  if (env.T_SAVE_AT_OPEN && p === env.T_SAVE_FILE && String(++opens) === env.T_SAVE_AT_OPEN) write.call(this, p, env.T_SAVE_TEXT);
  return open.call(this, p, ...rest);
};
const fail = (code) => { const e = new Error(code + ': made by the test'); e.code = code; throw e; };
fs.writeFileSync = function (file, ...rest) {
  if (typeof file !== 'number') return write.call(this, file, ...rest);
  writes++;
  if (env.T_KILL_AT_WRITE === String(writes)) stop();
  if (env.T_FAIL_WRITE === String(writes)) fail('ENOSPC');
  const out = write.call(this, file, ...rest);
  if (env.T_SAVE_AT_WRITE === String(writes)) write.call(this, env.T_SAVE_FILE, env.T_SAVE_TEXT);
  return out;
};
fs.renameSync = function (from, to) {
  renames++;
  if (env.T_KILL_AT_RENAME === String(renames)) stop();
  if (env.T_FAIL_RENAME === String(renames)) fail('EPERM');
  const out = rename.call(this, from, to);
  if (env.T_SAVE_AFTER_RENAME === String(renames)) write.call(this, env.T_SAVE_FILE, env.T_SAVE_TEXT);
  return out;
};
`;

function sandbox(t, folder = 'work') {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-cfg-edit-'));
  t.after(() => removeTree(dir));
  const home = path.join(dir, 'home');
  const work = path.join(dir, folder);
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(work, '.git'), { recursive: true });
  const preload = path.join(dir, 'preload.cjs');
  fs.writeFileSync(preload, PRELOAD);
  const file = path.join(work, '.claude', 'coal', 'coalmine.json');
  return { dir, home, work, preload, file, bak: `${file}.bak`, globalFile: path.join(home, '.claude', '.coalmine.json') };
}
function put(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return text;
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
function run(sb, args, extra = {}) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: sb.home, USERPROFILE: sb.home, TEMP: sb.dir, TMP: sb.dir, TMPDIR: sb.dir,
    GIT_CEILING_DIRECTORIES: sb.dir,
    NODE_OPTIONS: `--require "${sb.preload.split(path.sep).join('/')}"`,
    ...extra,
  };
  return spawnSync(process.execPath, [CONFIGURE, ...args], { cwd: sb.work, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 4 * 1048576, env });
}
const said = (r) => `exit ${r.status}\n${r.stdout}\n${r.stderr}`;
function ran(sb, args, extra) {
  const r = run(sb, args, extra);
  assert.equal(r.status, 0, said(r));
  return r;
}
// a run that left the file alone: exit 1, one sentence on stderr that holds `words`, and no claim of an update
function left(r, words) {
  assert.equal(r.status, 1, said(r));
  assert.ok(r.stderr.includes(words), `wanted: ${words}\n${said(r)}`);
  assert.doesNotMatch(r.stdout, /Successfully updated/);
}

// The words around a setting, with a value changed and with a setting not there yet.
const WORDS = [
  ['a line comment on its own line', ['{', '  // about it', '  "language": "en"', '}', ''], ['{', '  // about it', '  "language": "th"', '}', ''], ['{', '  // about it', '  "language": "en",', '  "updateMode": "remind"', '}', '']],
  ['a block comment over lines', ['{', '  /* about it', '     and more */', '  "language": "en"', '}', ''], ['{', '  /* about it', '     and more */', '  "language": "th"', '}', ''], ['{', '  /* about it', '     and more */', '  "language": "en",', '  "updateMode": "remind"', '}', '']],
  ['a comment behind the value itself', ['{', '  "language": "en" /* one */,', '  "defaultTier": "auto"', '}', ''], ['{', '  "language": "th" /* one */,', '  "defaultTier": "auto"', '}', ''], ['{', '  "language": "en" /* one */,', '  "defaultTier": "auto",', '  "updateMode": "remind"', '}', '']],
  ['a comment behind the last value', ['{', '  "language": "en" // one, two', '}', ''], ['{', '  "language": "th" // one, two', '}', ''], ['{', '  "language": "en", // one, two', '  "updateMode": "remind"', '}', '']],
  ['a comment after the last setting', ['{', '  "language": "en"', '  // the end of it', '}', ''], ['{', '  "language": "th"', '  // the end of it', '}', ''], ['{', '  "language": "en",', '  // the end of it', '  "updateMode": "remind"', '}', '']],
  ['a comment outside the braces', ['// mine', '{', '  "language": "en"', '}', '/* also mine */', ''], ['// mine', '{', '  "language": "th"', '}', '/* also mine */', ''], ['// mine', '{', '  "language": "en",', '  "updateMode": "remind"', '}', '/* also mine */', '']],
];
for (const [name, before, set, added] of WORDS) {
  for (const [label, eol] of EOLS) {
    test(`${name}, ${label}: a value changed, every other byte stays`, (t) => {
      const sb = sandbox(t);
      put(sb.file, lines(eol, ...before));
      ran(sb, ['--language', 'th']);
      assert.equal(textOf(sb.file), lines(eol, ...set));
    });
    test(`${name}, ${label}: a setting not there yet is added, every other byte stays`, (t) => {
      const sb = sandbox(t);
      put(sb.file, lines(eol, ...before));
      ran(sb, ['--update-mode', 'remind']);
      assert.equal(textOf(sb.file), lines(eol, ...added));
    });
  }
}
test('the mark at the head stays', (t) => {
  const sb = sandbox(t);
  put(sb.file, `${MARK}{\n  "language": "en"\n}\n`);
  ran(sb, ['--language', 'th']);
  assert.deepEqual(fs.readFileSync(sb.file), Buffer.from(`${MARK}{\n  "language": "th"\n}\n`, 'utf8'));
});

// The whole commented template the room ships, each setting of the schema one at a time.
const TEMPLATE = fs.readFileSync(path.join(repo, 'platform-configs', '.coalmine.json'), 'utf8');
function another(spec, now) {
  if (spec.type === 'bool') return { arg: String(!now), value: !now };
  if (spec.type === 'int') return { arg: String(now + 1), value: now + 1 };
  if (spec.type === 'strArr') return { arg: 'zz', value: ['zz'] };
  const v = spec.values.find((x) => x !== String(now).toLowerCase());
  return { arg: v, value: spec.titleCase && v !== 'auto' ? v[0].toUpperCase() + v.slice(1) : v };
}
test('in the whole commented template, each setting is changed alone and nothing else moves', (t) => {
  const failed = [];
  for (const spec of CONFIG_SCHEMA) {
    const sb = sandbox(t);
    const global = spec.globalOnly === true;
    const at = global ? sb.globalFile : sb.file;
    put(at, TEMPLATE);
    const start = TEMPLATE.indexOf(`\n  "${spec.key}": `) + `\n  "${spec.key}": `.length;
    assert.ok(start > `\n  "${spec.key}": `.length, `the template holds ${spec.key}`);
    let end = TEMPLATE.indexOf('\n', start);
    while (end > start && ' ,\r'.includes(TEMPLATE[end - 1])) end--;
    const { arg, value } = another(spec, JSON.parse(TEMPLATE.slice(start, end)));
    const eol = TEMPLATE.includes('\r\n') ? '\r\n' : '\n';
    const want = TEMPLATE.slice(0, start) + JSON.stringify(value, null, 2).split('\n').join(`${eol}  `) + TEMPLATE.slice(end);
    const r = run(sb, [`--${spec.key}`, arg, ...(global ? ['--global'] : [])]);
    if (r.status !== 0 || textOf(at) !== want) failed.push(spec.key);
  }
  assert.deepEqual(failed, [], `${failed.length} of ${CONFIG_SCHEMA.length} settings`);
});
test('several settings in one run, in a file with a comment', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  // mine\n  "language": "en",\n  "defaultTier": "auto"\n}\n');
  ran(sb, ['--language', 'th', '--defaultTier', 'light', '--update-mode', 'remind']);
  assert.equal(textOf(sb.file), '{\n  // mine\n  "language": "th",\n  "defaultTier": "Light",\n  "updateMode": "remind"\n}\n');
});

// A file configure wrote itself comes out byte for byte as today.
test('a file configure wrote comes out as it always did, set and added, list and plain', (t) => {
  const sb = sandbox(t);
  const wrote = (o) => `${JSON.stringify(o, null, 2)}\n`;
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), wrote({ language: 'th' }));
  ran(sb, ['--disable', 'rot-canary,drift-canary']);
  assert.equal(textOf(sb.file), wrote({ language: 'th', disabledCanaries: ['rot-canary', 'drift-canary'] }));
  ran(sb, ['--language', 'en', '--update-mode', 'remind']);
  assert.equal(textOf(sb.file), wrote({ language: 'en', disabledCanaries: ['rot-canary', 'drift-canary'], updateMode: 'remind' }));
  ran(sb, ['--disable', 'scale-canary']);
  assert.equal(textOf(sb.file), wrote({ language: 'en', disabledCanaries: ['scale-canary'], updateMode: 'remind' }));
  ran(sb, ['--disable', '']);
  assert.equal(textOf(sb.file), wrote({ language: 'en', disabledCanaries: [], updateMode: 'remind' }));
});

// A value with a comment in it is not changed by a run.
const COMMENTED = '{\n  "disabledCanaries": [\n    "rot-canary" // too noisy here\n  ]\n}\n';
const BROKEN = '{ "language": "en", }\n';
const refused = (file, names) => `Error: ${file} holds a comment inside the value of ${names}, so nothing was written. Change it by hand, or move the comment out of the value first.`;
test('a list with a comment is not changed: nothing is written, and one line names the setting and the file', (t) => {
  const sb = sandbox(t);
  put(sb.file, COMMENTED);
  const r = run(sb, ['--disable', 'drift-canary']);
  left(r, refused(sb.file, 'disabledCanaries'));
  assert.equal(r.stderr.trim().split('\n').length, 1, said(r));
  assert.equal(textOf(sb.file), COMMENTED);
  assert.equal(textOf(sb.bak), null);
});
test('with a .bak made by hand, a changed value with a comment is refused and both files stay', (t) => {
  const sb = sandbox(t);
  put(sb.file, COMMENTED);
  const earlier = put(sb.bak, '{ "language": "th" }\n');
  left(run(sb, ['--disable', 'drift-canary']), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.bak), earlier);
  assert.equal(textOf(sb.file), COMMENTED);
});
test('a refused change of a list leaves a .bak that holds another list', (t) => {
  const sb = sandbox(t);
  put(sb.bak, COMMENTED);
  const now = put(sb.file, '{\n  "disabledCanaries": [\n    "drift-canary" // a new note\n  ]\n}\n');
  left(run(sb, ['--disable', 'scale-canary']), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.bak), COMMENTED);
  assert.equal(textOf(sb.file), now);
});
test('a refused change leaves an earlier .bak as it is', (t) => {
  const sb = sandbox(t);
  put(sb.file, COMMENTED);
  const earlier = put(sb.bak, '{ "language": "th" }\n');
  left(run(sb, ['--disable', 'drift-canary'], { T_FAIL_WRITE: '2' }), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.bak), earlier);
});
test('a value that is no list and holds a comment is not changed', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, '{\n  "language": { "a": 1 /* mine */ }\n}\n');
  left(run(sb, ['--language', 'th']), refused(sb.file, 'language'));
  assert.equal(textOf(sb.file), before);
  assert.equal(textOf(sb.bak), null);
});
test('of two settings asked for, one with a comment, none is written; two with comments are both named', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, COMMENTED);
  left(run(sb, ['--language', 'th', '--disable', 'drift-canary']), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.file), before);
  const both = put(sb.file, '{\n  "language": { "a": 1 /* x */ },\n  "disabledCanaries": [\n    "rot-canary" // y\n  ]\n}\n');
  left(run(sb, ['--language', 'th', '--disable', 'drift-canary']), refused(sb.file, 'language and of disabledCanaries'));
  assert.equal(textOf(sb.file), both);
});
// Past the size the tool reads, nothing is written.
const big = (file, bytes = 1048576 - 10) => {
  const frame = (note) => `{\n  "note": "${note}",\n  "language": "en"\n}\n`;
  const room = bytes - Buffer.byteLength(frame(''));
  return put(file, frame(String.fromCharCode(0x0e01).repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3)));
};
test('a file of exactly the size the tool reads is changed', (t) => {
  const sb = sandbox(t);
  const before = big(sb.file, 1048576);
  assert.equal(Buffer.byteLength(before), 1048576);
  ran(sb, ['--language', 'th']);
  assert.ok(textOf(sb.file) === before.replace('"en"', '"th"'), 'the file holds the new value and every other byte');
});
test('a change that would pass the size the tool reads writes nothing', (t) => {
  const sb = sandbox(t);
  const before = big(sb.file);
  left(run(sb, ['--update-mode', 'remind']), `${sb.file} would be larger than 1048576 bytes; nothing was written.`);
  assert.equal(textOf(sb.file), before);
  assert.equal(textOf(sb.bak), null);
});
test('a move home that would pass the size the tool reads writes nothing', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  const before = big(legacy);
  left(run(sb, ['--update-mode', 'remind']), `${sb.file} would be larger than 1048576 bytes; nothing was written.`);
  assert.equal(textOf(legacy), before);
  assert.equal(textOf(sb.file), null);
  assert.equal(textOf(`${legacy}.bak`), null);
});
test('a move home with a comment in a changed list still goes to .bak whole', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  put(legacy, COMMENTED);
  put(`${legacy}.bak`, '{ "language": "th" }\n');
  const r = ran(sb, ['--disable', 'drift-canary']);
  assert.equal(textOf(`${legacy}.bak`), COMMENTED);
  assert.ok(r.stderr.includes(`your comment inside disabledCanaries goes with the old list; your file as it was goes to ${legacy}.bak; it replaces an earlier backup`), said(r));
});
// Stopped at each step, the file stands whole at its name.
for (const [step, env] of [
  ['while the new text is written beside', { T_KILL_AT_WRITE: '1' }],
  ['after the last look, before the rename', { T_KILL_AT_RENAME: '1' }],
]) {
  test(`a run stopped ${step} leaves the file whole`, (t) => {
    const sb = sandbox(t);
    const before = put(sb.file, '{\n  "language": "en"\n}\n');
    const r = run(sb, ['--language', 'th'], env);
    assert.notEqual(r.status, 0, said(r));
    assert.equal(textOf(sb.file), before);
    assert.equal(textOf(sb.bak), null);
  });
}
test('a run stopped before the copy of a broken file takes its name leaves no half copy', (t) => {
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  const r = run(sb, ['--language', 'th'], { T_KILL_AT_RENAME: '1' });
  assert.notEqual(r.status, 0, said(r));
  assert.equal(textOf(sb.file), BROKEN);
  assert.equal(textOf(sb.bak), null);
});

test('of two equal names the last is set and both stay', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "language": "en",\n  "language": "ja"\n}\n');
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "language": "en",\n  "language": "th"\n}\n');
});

// The old names are renamed where they stand, and the value in force does not move.
const OLD = [['conductor', 'enableConductor', 'false'], ['disable', 'disabledCanaries', '["rot-canary"]'], ['mode', 'rotCanaryMode', '"off"'], ['antivirusStalenessDays', 'ruleRevalidateDays', '7']];
for (const [old, name, value] of OLD) {
  test(`${old} alone, and twice, is renamed to ${name} where it stands`, (t) => {
    const sb = sandbox(t);
    put(sb.file, `{\n  // kept\n  "${old}": ${value}, // and this\n  "language": "en"\n}\n`);
    ran(sb, ['--language', 'th']);
    assert.equal(textOf(sb.file), `{\n  // kept\n  "${name}": ${value}, // and this\n  "language": "th"\n}\n`);
    put(sb.file, `{ "${old}": ${value}, "language": "en", "${old}": ${value} }\n`);
    ran(sb, ['--language', 'th']);
    assert.equal(textOf(sb.file), `{ "${name}": ${value}, "language": "th", "${name}": ${value} }\n`);
  });
}
// Where an old name stands beside its new one, the old one is touched only by a run that sets that very setting.
const BOTH = [['conductor', 'enableConductor', 'false', 'true'], ['disable', 'disabledCanaries', '["scale-canary"]', '["rot-canary"]'], ['mode', 'rotCanaryMode', '"off"', '"auto"'], ['antivirusStalenessDays', 'ruleRevalidateDays', '7', '30']];
for (const [old, name, was, now] of BOTH) {
  test(`${old} beside ${name} with another value: a run that sets another setting leaves both, every byte`, (t) => {
    const sb = sandbox(t);
    put(sb.file, `{\n  "${old}": ${was}, // old\n  "${name}": ${now},\n  "language": "en"\n}\n`);
    ran(sb, ['--language', 'th']);
    assert.equal(textOf(sb.file), `{\n  "${old}": ${was}, // old\n  "${name}": ${now},\n  "language": "th"\n}\n`);
    assert.equal(textOf(sb.bak), null);
  });
}
test('beside a new one that is null, a run that sets another setting leaves both', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "mode": "off",\n  "rotCanaryMode": null\n}\n');
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "mode": "off",\n  "rotCanaryMode": null,\n  "language": "th"\n}\n');
});
test('a run that sets the setting gives both names the value asked for', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "conductor": false, // old\n  "enableConductor": false\n}\n');
  ran(sb, ['--enableConductor', 'true']);
  assert.equal(textOf(sb.file), '{\n  "conductor": true, // old\n  "enableConductor": true\n}\n');
});
test('a comment in the old list of an old name refuses the change and names the old name', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, '{\n  "disable": [\n    "rot-canary" // mine\n  ],\n  "disabledCanaries": []\n}\n');
  left(run(sb, ['--disable', '']), refused(sb.file, 'disable'));
  assert.equal(textOf(sb.bak), null);
  assert.equal(textOf(sb.file), before);
});
test('a comment under an old name alone refuses a change of that setting and names the old name', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, '{\n  "disable": [\n    "rot-canary" // mine\n  ]\n}\n');
  left(run(sb, ['--disable', 'drift-canary']), refused(sb.file, 'disable'));
  assert.equal(textOf(sb.file), before);
});
test('the three names nobody reads are left where they stand', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "branchPrefix": "x",\n  "tempSweepProbability": 1,\n  "pullRequestRemote": "o",\n  "language": "en"\n}\n');
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "branchPrefix": "x",\n  "tempSweepProbability": 1,\n  "pullRequestRemote": "o",\n  "language": "th"\n}\n');
});

test('an old project file moves home with its words, and stands at .bak as it was', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  const before = put(legacy, '// mine\n{\n  "language": "en" // here\n}\n');
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '// mine\n{\n  "language": "th" // here\n}\n');
  assert.equal(textOf(`${legacy}.bak`), before);
  assert.equal(textOf(legacy), null);
});

test('malformed is backed up and rebuilt; a wrong root too; not UTF-8 is refused', (t) => {
  for (const before of ['{ "language": "en", }\n', '["en"]\n']) {
    const sb = sandbox(t);
    put(sb.file, before);
    const r = run(sb, ['--language', 'th']);
    assert.equal(r.status, 1, said(r));
    assert.equal(textOf(sb.bak), before);
    assert.equal(textOf(sb.file), '{\n  "language": "th"\n}\n');
  }
  const sb = sandbox(t);
  const bytes = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]);
  put(sb.file, bytes);
  left(run(sb, ['--language', 'th']), 'nothing was written');
  assert.deepEqual(fs.readFileSync(sb.file), bytes);
});

test('a rename that is refused leaves the file, one sentence', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, '{\n  "language": "en"\n}\n');
  const r = run(sb, ['--language', 'th'], { T_FAIL_RENAME: '1' });
  left(r, 'could not be replaced (EPERM): another process may hold it open.');
  assert.equal(textOf(sb.file), before);
  assert.equal(r.stderr.trim().split('\n').length, 1, said(r));
});
test('refused after the copy of a broken file, the sentence names the copy and does not say nothing was written; the next run goes through', (t) => {
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  const r = run(sb, ['--language', 'th'], { T_FAIL_RENAME: '2' });
  left(r, `${sb.bak} holds the same text`);
  assert.ok(!/nothing was written/i.test(r.stderr), said(r));
  assert.equal(textOf(sb.file), BROKEN);
  assert.equal(textOf(sb.bak), BROKEN);
  const next = run(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "language": "th"\n}\n', said(next));
});

test('--global through a link: the file behind is changed, the link stays, no .bak', (t) => {
  const sb = sandbox(t);
  const real = path.join(sb.home, 'dotfiles.json');
  put(real, COMMENTED);
  fs.mkdirSync(path.dirname(sb.globalFile), { recursive: true });
  try { fs.symlinkSync(real, sb.globalFile, 'file'); } catch (e) { t.skip(`no file symlink on this volume (${e.code})`); return; }
  ran(sb, ['--language', 'th', '--global']);
  assert.ok(fs.lstatSync(sb.globalFile).isSymbolicLink());
  assert.equal(textOf(real), '{\n  "disabledCanaries": [\n    "rot-canary" // too noisy here\n  ],\n  "language": "th"\n}\n');
  assert.equal(textOf(`${sb.globalFile}.bak`), null);
});

test('the new text and the copy of a broken file take the mode of the file', (t) => {
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  fs.chmodSync(sb.file, 0o600);
  if ((fs.statSync(sb.file).mode & 0o777) !== 0o600) { t.skip('this volume keeps no owner-only mode'); return; }
  run(sb, ['--language', 'th']);
  assert.equal(fs.statSync(sb.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(sb.bak).mode & 0o777, 0o600);
});
test('an edit keeps the mode of the settings file', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "language": "en"\n}\n');
  fs.chmodSync(sb.file, 0o600);
  if ((fs.statSync(sb.file).mode & 0o777) !== 0o600) { t.skip('this volume keeps no owner-only mode'); return; }
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "language": "th"\n}\n');
  assert.equal(fs.statSync(sb.file).mode & 0o777, 0o600);
});
test('a move home keeps the mode of the settings file', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  const before = put(legacy, '{\n  "language": "en"\n}\n');
  fs.chmodSync(legacy, 0o600);
  if ((fs.statSync(legacy).mode & 0o777) !== 0o600) { t.skip('this volume keeps no owner-only mode'); return; }
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), '{\n  "language": "th"\n}\n');
  assert.equal(textOf(`${legacy}.bak`), before);
  assert.equal(fs.statSync(sb.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(`${legacy}.bak`).mode & 0o777, 0o600);
});

test('--global: a list with a comment is not changed, and the file and an earlier .bak stay', (t) => {
  const sb = sandbox(t);
  put(sb.globalFile, COMMENTED);
  const earlier = put(`${sb.globalFile}.bak`, '{ "language": "th" }\n');
  left(run(sb, ['--disable', 'drift-canary', '--global']), refused(sb.globalFile, 'disabledCanaries'));
  assert.equal(textOf(sb.globalFile), COMMENTED);
  assert.equal(textOf(`${sb.globalFile}.bak`), earlier);
});
test('a change refused for a comment leaves a broken .bak as it is', (t) => {
  const sb = sandbox(t);
  put(sb.file, COMMENTED);
  const broken = put(sb.bak, '{ "language": "th", \n');
  left(run(sb, ['--disable', 'drift-canary']), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.file), COMMENTED);
  assert.equal(textOf(sb.bak), broken);
});

test('a value the file holds already leaves every byte, a comment in it too, and makes no .bak', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, COMMENTED);
  ran(sb, ['--disable', 'rot-canary']);
  assert.equal(textOf(sb.file), before);
  assert.equal(textOf(sb.bak), null);
});
test('a default asked for and not there is added, and of two settings only the other one changes', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "language":"en"\n}\n');
  ran(sb, ['--language', 'en', '--update-mode', 'remind']);
  assert.equal(textOf(sb.file), '{\n  "language":"en",\n  "updateMode": "remind"\n}\n');
});
test('an old project file that holds the value still moves home', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  const before = put(legacy, '{ "language": "th" } // mine\n');
  ran(sb, ['--language', 'th']);
  assert.equal(textOf(sb.file), before);
  assert.equal(textOf(`${legacy}.bak`), before);
});

// A temp file an earlier run left is named by one sentence and not touched.
const note = (tmp) => `Note: ${tmp} is from another CoalMine run, stopped or still at work. It is not your file. Delete it if no other CoalMine run is at work.`;
test('leftovers beside the file and beside .bak are named and left, with the file there or not', (t) => {
  for (const present of [true, false]) {
    const sb = sandbox(t);
    const tmp = `${sb.file}.coalmine-tmp-4242`;
    const bakTmp = `${sb.bak}.coalmine-tmp-7`;
    put(tmp, 'half');
    put(bakTmp, 'half');
    put(`${sb.file}.coalmine-tmp-notes`, 'mine');
    if (present) put(sb.file, '{\n  "language": "en"\n}\n');
    const r = ran(sb, ['--language', 'th']);
    assert.ok(r.stderr.includes(note(tmp)), said(r));
    assert.ok(r.stderr.includes(note(bakTmp)), said(r));
    assert.ok(!r.stderr.includes('tmp-notes'), said(r));
    assert.equal(textOf(tmp), 'half');
    assert.equal(textOf(bakTmp), 'half');
  }
});
test('a leftover beside the file behind a link is named', (t) => {
  const sb = sandbox(t);
  const real = path.join(sb.home, 'dot', 'dotfiles.json');
  put(real, '{\n  "language": "en"\n}\n');
  fs.mkdirSync(path.dirname(sb.globalFile), { recursive: true });
  try { fs.symlinkSync(real, sb.globalFile, 'file'); } catch (e) { t.skip(`no file symlink on this volume (${e.code})`); return; }
  put(`${real}.coalmine-tmp-9`, 'half');
  const r = ran(sb, ['--language', 'th', '--global']);
  assert.ok(r.stderr.includes(note(`${fs.realpathSync.native(real)}.coalmine-tmp-9`)), said(r));
});

// The words where the tool leaves the file alone.
test('a broken file saved by another after the copy is left as it is', (t) => {
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  const other = '{ "language": "ja" }\n';
  const r = run(sb, ['--language', 'th'], { T_SAVE_AT_WRITE: '2', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  left(r, `Error: ${sb.file} changed while this ran, so it was left as it is. Run it again. ${sb.bak} holds it as it was read.`);
  assert.equal(textOf(sb.file), other);
  assert.equal(textOf(sb.bak), BROKEN);
});
test('the file saved by another between the read and the last look, with no copy', (t) => {
  const sb = sandbox(t);
  put(sb.file, '{\n  "language": "en"\n}\n');
  const other = '{ "language": "ja" }\n';
  const r = run(sb, ['--language', 'th'], { T_SAVE_AT_WRITE: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  left(r, `Error: ${sb.file} changed while this ran, so it was left as it is. Run it again.`);
  assert.ok(!r.stderr.includes('holds it as it was read'), said(r));
  assert.equal(textOf(sb.file), other);
  assert.deepEqual(fs.readdirSync(path.dirname(sb.file)), ['coalmine.json'], 'no temp is left');
});
test('a full disk says the file was left as it is, and names the copy only where one was made', (t) => {
  const plain = sandbox(t);
  const before = put(plain.file, '{\n  "language": "en"\n}\n');
  const a = run(plain, ['--language', 'th'], { T_FAIL_WRITE: '1' });
  left(a, `${plain.file} could not be written (ENOSPC), so it was left as it is.`);
  assert.ok(!a.stderr.includes('holds the same text'), said(a));
  assert.equal(textOf(plain.file), before);
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  const b = run(sb, ['--language', 'th'], { T_FAIL_WRITE: '2' });
  left(b, `${sb.file} could not be written (ENOSPC), so it was left as it is. ${sb.bak} holds the same text.`);
  assert.equal(textOf(sb.file), BROKEN);
});
test('two runs: a file changed right after this run wrote it is read back, and the run says the value is not in force', (t) => {
  for (const other of ['{ "language": "ja" }\n', '{ half a file']) {
    const sb = sandbox(t);
    put(sb.file, '{\n  "language": "en"\n}\n');
    const r = run(sb, ['--language', 'th'], { T_SAVE_AFTER_RENAME: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
    left(r, `Error: ${sb.file} was changed by another program right after this run wrote it, and language is not in force there. Run it again.`);
    assert.equal(textOf(sb.file), other);
  }
});
test('a move home where a file appears at the new home says that file, and leaves both', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.work, '.coalmine.json');
  const before = put(legacy, '{ "language": "en" }\n');
  const other = '{ "language": "ja" }\n';
  const r = run(sb, ['--language', 'th'], { T_SAVE_AT_WRITE: '1', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  left(r, `Error: ${sb.file} changed while this ran, so it was left as it is. Run it again.`);
  assert.equal(textOf(sb.file), other);
  assert.equal(textOf(legacy), before);
});

test('a broken file saved by another before the first write is seen before it is copied', (t) => {
  const sb = sandbox(t);
  put(sb.file, BROKEN);
  const other = '{ "language": "ja" }\n';
  const r = run(sb, ['--language', 'th'], { T_SAVE_AT_OPEN: '2', T_SAVE_FILE: sb.file, T_SAVE_TEXT: other });
  left(r, `Error: ${sb.file} changed while this ran; run it again. Nothing was written.`);
  assert.equal(textOf(sb.bak), null);
  assert.equal(textOf(sb.file), other);
});
test('a backup of a malformed file that cannot be written stops the run, and the file stays', (t) => {
  const sb = sandbox(t);
  const before = put(sb.file, BROKEN);
  left(run(sb, ['--language', 'th'], { T_FAIL_WRITE: '1' }), `Error: ${sb.bak} could not be written`);
  assert.equal(textOf(sb.file), before);
});
test('a folder name with $& in it stands as it is in the sentence of a refused rename', (t) => {
  const sb = sandbox(t, 'a$&b');
  put(sb.file, BROKEN);
  left(run(sb, ['--language', 'th'], { T_FAIL_RENAME: '2' }), `${sb.bak} holds the same text`);
});

test('of two copies of a list, only a comment in the one in force refuses the change', (t) => {
  const sb = sandbox(t);
  const earlier = put(sb.bak, '{ "language": "th" }\n');
  put(sb.file, '{\n  "disabledCanaries": [\n    "rot-canary" // mine\n  ],\n  "disabledCanaries": []\n}\n');
  ran(sb, ['--disable', 'drift-canary']);
  assert.equal(textOf(sb.file), '{\n  "disabledCanaries": [\n    "rot-canary" // mine\n  ],\n  "disabledCanaries": [\n    "drift-canary"\n  ]\n}\n');
  const before = put(sb.file, '{\n  "disabledCanaries": [],\n  "disabledCanaries": [\n    "rot-canary" // mine\n  ]\n}\n');
  left(run(sb, ['--disable', 'drift-canary']), refused(sb.file, 'disabledCanaries'));
  assert.equal(textOf(sb.file), before);
  assert.equal(textOf(sb.bak), earlier);
});
for (const value of ['1e999', '-0']) {
  test(`an old name alone that holds ${value}: a run that sets another setting keeps the value's bytes`, (t) => {
    const sb = sandbox(t);
    put(sb.file, `{\n  "antivirusStalenessDays": ${value}, // old\n  "language": "en"\n}\n`);
    ran(sb, ['--language', 'th']);
    assert.equal(textOf(sb.file), `{\n  "ruleRevalidateDays": ${value}, // old\n  "language": "th"\n}\n`);
  });
}
