// A user's text file that is not plain UTF-8 is never written back changed. configure.mjs refuses it by name (exit 1, nothing written, no
// backup); install.mjs keeps a user's own git hook as the bytes it was (the backup is those bytes, the restore puts them back); the trigger config
// is refused by name on install and on uninstall; a file that starts with the UTF-8 mark gets the mark back when it is rewritten.
// Spawns the real scripts in a sandbox under the OS temp folder: HOME, USERPROFILE and TEMP point there, every GIT_* name is removed from the
// child, the fixture project is a git repository inside the sandbox, and every child has a heap cap and a timeout. Zero-dep (node:test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitEnv } from './git-env.mjs';
import { FORMS } from './read-text-forms.mjs';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIGURE = path.join(repo, 'scripts', 'configure.mjs');
const INSTALL = path.join(repo, 'scripts', 'install.mjs');
const TIMEOUT_MS = 60000;
const HEAP = '--max-old-space-size=512';
const MARK = Buffer.from([0xef, 0xbb, 0xbf]);
const BAD = Buffer.from([0xe9]); // one byte that is not UTF-8 (Latin-1 e with acute)
const CONFIG_BODY = Buffer.from('{ "autoScanFileCap": 7 }\n', 'utf8');
const START = '<!-- COALMINE:START -->';
const END = '<!-- COALMINE:END -->';

function sandbox(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-text-write-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(home);
  fs.mkdirSync(proj);
  const env = { ...gitEnv(root), HOME: home, USERPROFILE: home, TEMP: root, TMP: root, TMPDIR: root };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  delete env.CLAUDE_PROJECT_DIR;
  const init = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'init', '-q'], { cwd: proj, env: gitEnv(root), encoding: 'utf8', timeout: TIMEOUT_MS });
  assert.equal(init.status, 0, 'the fixture project is a git repository');
  return { root, home, proj, env, globalFile: path.join(home, '.claude', '.coalmine.json') };
}

function writeBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function configure(sb, args, cwd = sb.proj) {
  return spawnSync(process.execPath, [HEAP, CONFIGURE, ...args], { cwd, env: sb.env, encoding: 'utf8', timeout: TIMEOUT_MS });
}

function installer(sb, args) {
  return spawnSync(process.execPath, [HEAP, INSTALL, ...args], { cwd: sb.proj, env: sb.env, encoding: 'utf8', timeout: TIMEOUT_MS });
}

// The reason in words, as the refusal prints it (the decoder's own code is not shown to the user).
const WORDS = {
  'utf-16': 'it looks like UTF-16, or it holds NUL bytes',
  'nul-byte': 'it holds NUL bytes',
  'not-utf-8': 'it holds a byte that is not UTF-8',
};

// One stderr line that names the file and the reason the decoder gave.
function assertRefusedByName(r, file, why) {
  const lines = r.stderr.trim().split(/\r?\n/);
  assert.equal(lines.length, 1, `one stderr line: ${r.stdout}${r.stderr}`);
  assert.ok(lines[0].includes(path.basename(file)), `the line names the file: ${lines[0]}`);
  assert.ok(lines[0].includes(`is not plain UTF-8 text (${WORDS[why]})`), `the line gives the reason: ${lines[0]}`);
}

// Cell 1: every refused form, in the global config and in the project config, is refused by name with its bytes unchanged and no backup.
for (const row of FORMS.filter((r) => r.want.why !== null && r.want.why !== 'too-large')) {
  test(`configure refuses ${row.name} in the global and the project config: exit 1, bytes unchanged, no backup`, (t) => {
    const sb = sandbox(t);
    writeBytes(sb.globalFile, row.bytes);
    const g = configure(sb, ['--global', '--update-mode', 'remind']);
    assert.equal(g.status, 1, `exit 1 for the global file: ${g.stdout}${g.stderr}`);
    assert.deepEqual(fs.readFileSync(sb.globalFile), row.bytes, 'the global file keeps its bytes');
    assert.equal(fs.existsSync(sb.globalFile + '.bak'), false, 'no global backup');
    assertRefusedByName(g, sb.globalFile, row.want.why);

    const projFile = path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    writeBytes(projFile, row.bytes);
    const p = configure(sb, ['--update-mode', 'remind']);
    assert.equal(p.status, 1, `exit 1 for the project file: ${p.stdout}${p.stderr}`);
    assert.deepEqual(fs.readFileSync(projFile), row.bytes, 'the project file keeps its bytes');
    assert.equal(fs.existsSync(projFile + '.bak'), false, 'no project backup');
    assertRefusedByName(p, projFile, row.want.why);
  });
}

// Cell 2 (main's case): valid JSON with one non-UTF-8 byte inside a string value is refused, not rewritten.
test('configure refuses a valid JSON config with one non-UTF-8 byte inside a string: exit 1, bytes unchanged', (t) => {
  const sb = sandbox(t);
  const bytes = Buffer.concat([Buffer.from('{ "autoScanFileCap": 7, "note": "caf', 'utf8'), BAD, Buffer.from('" }\n', 'utf8')]);
  writeBytes(sb.globalFile, bytes);
  const r = configure(sb, ['--global', '--file-cap', '9']);
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(sb.globalFile), bytes, 'the file keeps its bytes, the 0xE9 byte included');
  assert.equal(fs.existsSync(sb.globalFile + '.bak'), false, 'no backup is made of a refused file');
});

// Cell 3: the legacy project config with a bad byte is refused: not moved aside, nothing written, no new config.
test('configure refuses a legacy project config with one non-UTF-8 byte: not moved, nothing written', (t) => {
  const sb = sandbox(t);
  const legacy = path.join(sb.proj, '.claude', '.coalmine.json');
  const bytes = Buffer.concat([Buffer.from('{ "autoScanFileCap": 7, "note": "caf', 'utf8'), BAD, Buffer.from('" }\n', 'utf8')]);
  writeBytes(legacy, bytes);
  const r = configure(sb, ['--file-cap', '9']);
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.ok(fs.existsSync(legacy), 'the legacy file is not moved');
  assert.deepEqual(fs.readFileSync(legacy), bytes, 'the legacy file keeps its bytes');
  assert.equal(fs.existsSync(legacy + '.bak'), false, 'no backup of the legacy file');
  assert.equal(fs.existsSync(path.join(sb.proj, '.claude', 'coal', 'coalmine.json')), false, 'no new config is written');
});

// Cell 4: a malformed config that decodes and starts with the UTF-8 mark: its backup is the original bytes, mark included.
test('configure backs up a malformed config that starts with the UTF-8 mark as the original bytes, mark included', (t) => {
  const sb = sandbox(t);
  const bytes = Buffer.concat([MARK, Buffer.from('{ not json\n', 'utf8')]);
  writeBytes(sb.globalFile, bytes);
  const r = configure(sb, ['--global', '--file-cap', '9']);
  assert.equal(r.status, 1, `a malformed config exits 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(sb.globalFile + '.bak'), bytes, 'the backup equals the original bytes, the mark included');
});

// Cell 5: a valid config that starts with the UTF-8 mark works.
test('configure reads a valid config that starts with the UTF-8 mark and writes the new value: exit 0', (t) => {
  const sb = sandbox(t);
  writeBytes(sb.globalFile, Buffer.concat([MARK, CONFIG_BODY]));
  const r = configure(sb, ['--global', '--file-cap', '9']);
  assert.equal(r.status, 0, `exit 0: ${r.stdout}${r.stderr}`);
  assert.equal(JSON.parse(fs.readFileSync(sb.globalFile, 'utf8')).autoScanFileCap, 9, 'the new value is written');
});

// Cell 6: a user's own git hook with one non-UTF-8 byte is backed up as those bytes, and uninstall puts those bytes back.
test('install backs up a user pre-commit hook with one non-UTF-8 byte as the original bytes, and uninstall restores them', (t) => {
  const sb = sandbox(t);
  const hookPath = path.join(sb.proj, '.git', 'hooks', 'pre-commit');
  const hook = Buffer.concat([Buffer.from('#!/bin/sh\necho mine\n# caf', 'utf8'), BAD, Buffer.from('\nexit 0\n', 'utf8')]);
  writeBytes(hookPath, hook);
  const skills = path.join(sb.root, 'skills');
  const inst = installer(sb, [skills]);
  assert.equal(inst.status, 0, `install passes: ${inst.stdout}${inst.stderr}`);
  assert.deepEqual(fs.readFileSync(hookPath + '.pre-coalmine'), hook, 'the backup equals the original bytes');
  const un = installer(sb, ['--uninstall', skills]);
  assert.equal(un.status, 0, `uninstall passes: ${un.stdout}${un.stderr}`);
  assert.deepEqual(fs.readFileSync(hookPath), hook, 'the restored hook equals the original bytes');
  assert.equal(fs.existsSync(hookPath + '.pre-coalmine'), false, 'the backup is consumed');
});

// Cell 7: the trigger config. Uninstall refuses a file whose user text is not UTF-8 by name; a file that starts with the mark keeps it.
const TRIGGER = path.join('.cursor', 'rules', 'coalmine-trigger.mdc');
const triggerBody = (lead) => Buffer.concat([lead, Buffer.from(`${START}\nCoalMine block\n${END}\n`, 'utf8')]);

test('uninstall refuses a trigger config whose user text is not UTF-8: exit 1, bytes unchanged, no backup, one line naming it', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.proj, TRIGGER);
  const bytes = triggerBody(Buffer.concat([Buffer.from('user note caf', 'utf8'), BAD, Buffer.from('\n', 'utf8')]));
  writeBytes(file, bytes);
  const r = installer(sb, ['--uninstall', 'cursor']);
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(file), bytes, 'the trigger config keeps its bytes');
  assert.equal(fs.existsSync(file + '.bak'), false, 'no backup is made of a refused file');
  assert.match(r.stdout + r.stderr, /coalmine-trigger\.mdc.*not plain UTF-8 text/, 'one line names the file and the refusal');
});

test('uninstall rewrites a trigger config that starts with the UTF-8 mark with the mark still on it', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.proj, TRIGGER);
  writeBytes(file, triggerBody(Buffer.concat([MARK, Buffer.from('user note\n', 'utf8')])));
  const r = installer(sb, ['--uninstall', 'cursor']);
  assert.equal(r.status, 0, `uninstall passes: ${r.stdout}${r.stderr}`);
  const after = fs.readFileSync(file);
  assert.deepEqual(after.subarray(0, 3), MARK, 'the rewritten file starts with the UTF-8 mark');
  assert.equal(after.toString('utf8', 3).includes(START), false, 'the CoalMine block is gone');
});

test('install refuses a trigger config whose user text is not UTF-8: exit 1, bytes unchanged', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.proj, TRIGGER);
  const bytes = Buffer.concat([Buffer.from('user note caf', 'utf8'), BAD, Buffer.from('\n', 'utf8')]);
  writeBytes(file, bytes);
  const r = installer(sb, ['cursor']);
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(file), bytes, 'the trigger config keeps its bytes');
  assert.match(r.stdout + r.stderr, /not plain UTF-8 text/, 'the refusal is reported');
});

// A preload that makes another writer save over the config right after its first read: the change lands between the read and the first write.
function racingPreload(sb, target, other) {
  const file = path.join(sb.root, 'racing-preload.mjs');
  fs.writeFileSync(file, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    `const TARGET = path.resolve(${JSON.stringify(target)});`,
    `const OTHER = Buffer.from(${JSON.stringify(other.toString('base64'))}, 'base64');`,
    'const realOpen = fs.openSync;',
    'const realClose = fs.closeSync;',
    'const readFds = new Set();',
    'let fired = false;',
    'fs.openSync = function (p, flags, ...rest) {',
    '  const fd = realOpen.call(fs, p, flags, ...rest);',
    "  const readOnly = typeof flags === 'number' ? (flags & 3) === 0 : flags === 'r';",
    "  if (!fired && readOnly && typeof p === 'string' && path.resolve(p) === TARGET) readFds.add(fd);",
    '  return fd;',
    '};',
    'fs.closeSync = function (fd) {',
    '  const wasRead = readFds.delete(fd);',
    '  realClose.call(fs, fd);',
    '  if (wasRead && !fired) { fired = true; fs.writeFileSync(TARGET, OTHER); }',
    '};',
    '',
  ].join('\n'));
  return pathToFileURL(file).href;
}

const BAD_OPTIONS = [['--bogus', 'x'], ['--file-cap', 'nope']];
for (const [scope, cfgArgs] of [['global', ['--global']], ['project', []]]) {
  for (const opt of BAD_OPTIONS) {
    test(`configure judges ${opt.join(' ')} before the ${scope} config is read: exit 1, bytes unchanged, no backup`, (t) => {
      const sb = sandbox(t);
      const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
      const bytes = Buffer.from('{ not json\n', 'utf8');
      writeBytes(file, bytes);
      const r = configure(sb, [...cfgArgs, ...opt]);
      assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
      assert.deepEqual(fs.readFileSync(file), bytes, 'the config keeps its bytes');
      assert.equal(fs.existsSync(file + '.bak'), false, 'no backup is written');
    });
  }

  test(`configure refuses a malformed ${scope} config whose backup holds other bytes: exit 1, both files keep their bytes, one line names the backup`, (t) => {
    const sb = sandbox(t);
    const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    const bak = file + '.bak';
    const bytes = Buffer.from('{ not json\n', 'utf8');
    const other = Buffer.from('{ "autoScanFileCap": 3 }\n', 'utf8');
    writeBytes(file, bytes);
    writeBytes(bak, other);
    const r = configure(sb, [...cfgArgs, '--file-cap', '9']);
    assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
    assert.deepEqual(fs.readFileSync(file), bytes, 'the config keeps its bytes');
    assert.deepEqual(fs.readFileSync(bak), other, 'the backup keeps its bytes');
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `one stderr line: ${r.stdout}${r.stderr}`);
    assert.ok(lines[0].includes(bak), `the line names the backup: ${lines[0]}`);
  });

  test(`configure rebuilds a malformed ${scope} config whose backup already holds the same bytes: exit 1, backup equal`, (t) => {
    const sb = sandbox(t);
    const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    const bytes = Buffer.from('{ not json\n', 'utf8');
    writeBytes(file, bytes);
    writeBytes(file + '.bak', bytes);
    const r = configure(sb, [...cfgArgs, '--file-cap', '9']);
    assert.equal(r.status, 1, `a malformed config exits 1: ${r.stdout}${r.stderr}`);
    assert.deepEqual(fs.readFileSync(file + '.bak'), bytes, 'the backup equals the original bytes');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).autoScanFileCap, 9, 'the config is rebuilt with the new value');
  });

  test(`configure refuses a malformed ${scope} config whose backup cannot be written: exit 1, the config keeps its bytes, one line names the backup`, (t) => {
    const sb = sandbox(t);
    const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    const bytes = Buffer.from('{ not json\n', 'utf8');
    writeBytes(file, bytes);
    fs.mkdirSync(file + '.bak');
    const r = configure(sb, [...cfgArgs, '--file-cap', '9']);
    assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
    assert.deepEqual(fs.readFileSync(file), bytes, 'the config keeps its bytes');
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `one stderr line: ${r.stdout}${r.stderr}`);
    assert.ok(lines[0].includes(file + '.bak'), `the line names the backup: ${lines[0]}`);
  });

  test(`configure stops when the ${scope} config changes between its first read and its first write: exit 1, the other bytes stay, no backup, one line says it changed`, (t) => {
    const sb = sandbox(t);
    const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    writeBytes(file, CONFIG_BODY);
    const other = Buffer.from('{ "autoScanFileCap": 3 }\n', 'utf8');
    const url = racingPreload(sb, file, other);
    const r = spawnSync(process.execPath, [HEAP, '--import', url, CONFIGURE, ...cfgArgs, '--file-cap', '9'], { cwd: sb.proj, env: sb.env, encoding: 'utf8', timeout: TIMEOUT_MS });
    assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
    assert.deepEqual(fs.readFileSync(file), other, 'the other bytes stay');
    assert.equal(fs.existsSync(file + '.bak'), false, 'no backup is written');
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `one stderr line: ${r.stdout}${r.stderr}`);
    assert.match(lines[0], /changed while this ran; run it again\. Nothing was written\./);
  });
}

// The refusal's words, in configure and in install: the reason in words, then the way out.
const INSTALL_WAY_OUT = '-- save it as UTF-8 text with no NUL byte in it and re-run; the file is left as it is.';
const CONFIGURE_WAY_OUT = '-- save it as UTF-8 text with no NUL byte in it, or move it away to start a new config, and re-run; nothing was written.';
const WORD_ROWS = ['UTF-16 LE with mark', 'one NUL in plain text', 'one bad byte in the middle'];
for (const row of FORMS.filter((r) => WORD_ROWS.includes(r.name))) {
  test(`refusal words for ${row.name}: configure and install print the reason in words and the way out`, (t) => {
    const sb = sandbox(t);
    writeBytes(sb.globalFile, row.bytes);
    const g = configure(sb, ['--global', '--file-cap', '9']);
    const gLine = g.stderr.trim();
    assert.ok(gLine.includes(`is not plain UTF-8 text (${WORDS[row.want.why]}) ${CONFIGURE_WAY_OUT}`), `configure words: ${gLine}`);

    const file = path.join(sb.proj, TRIGGER);
    writeBytes(file, row.bytes);
    const i = installer(sb, ['cursor']);
    assert.ok((i.stdout + i.stderr).includes(`  [refused] ${TRIGGER} is not plain UTF-8 text (${WORDS[row.want.why]}) ${INSTALL_WAY_OUT}`), `install words: ${i.stdout}${i.stderr}`);
  });
}

// A user's hook is judged on its bytes: a header line that names CoalMine does not make a file with a bad byte, or one that starts with the mark, ours.
for (const [name, lead, tailBytes] of [['one non-UTF-8 byte', Buffer.alloc(0), BAD], ['the UTF-8 mark', MARK, Buffer.alloc(0)]]) {
  const body = Buffer.concat([lead, Buffer.from('# CoalMine notes of mine', 'utf8'), tailBytes, Buffer.from('\nexit 0\n', 'utf8')]);
  test(`install backs up a user hook with ${name} whose first line names CoalMine, and uninstall restores it`, (t) => {
    const sb = sandbox(t);
    const hookPath = path.join(sb.proj, '.git', 'hooks', 'pre-commit');
    writeBytes(hookPath, body);
    const skills = path.join(sb.root, 'skills');
    const inst = installer(sb, [skills]);
    assert.ok(fs.existsSync(hookPath + '.pre-coalmine'), `a backup is made: ${inst.stdout}${inst.stderr}`);
    assert.deepEqual(fs.readFileSync(hookPath + '.pre-coalmine'), body, 'the backup equals the original bytes');
    const un = installer(sb, ['--uninstall', skills]);
    assert.equal(un.status, 0, `uninstall passes: ${un.stdout}${un.stderr}`);
    assert.deepEqual(fs.readFileSync(hookPath), body, 'the restored hook equals the original bytes');
  });

  test(`uninstall keeps a backup with ${name} whose first line names CoalMine`, (t) => {
    const sb = sandbox(t);
    const backup = path.join(sb.proj, '.git', 'hooks', 'pre-commit.pre-coalmine');
    writeBytes(backup, body);
    const un = installer(sb, ['--uninstall', path.join(sb.root, 'skills')]);
    assert.equal(un.status, 1, `a kept backup exits 1: ${un.stdout}${un.stderr}`);
    assert.ok(fs.existsSync(backup), 'the backup is not discarded');
    assert.deepEqual(fs.readFileSync(backup), body, 'the backup keeps its bytes');
  });
}

for (const [name, userText] of [['appends to', 'user note\n'], ['updates the block of', `user note\n${START}\nan older block\n${END}\n`]]) {
  test(`install ${name} a trigger config that starts with the UTF-8 mark and the mark stays`, (t) => {
    const sb = sandbox(t);
    const file = path.join(sb.proj, TRIGGER);
    writeBytes(file, Buffer.concat([MARK, Buffer.from(userText, 'utf8')]));
    const r = installer(sb, ['cursor']);
    assert.equal(r.status, 0, `install passes: ${r.stdout}${r.stderr}`);
    const after = fs.readFileSync(file);
    assert.deepEqual(after.subarray(0, 3), MARK, 'the file starts with the mark');
    assert.ok(after.toString('utf8', 3).startsWith('user note\n'), 'the user text follows the one mark');
    assert.ok(after.includes(START), 'the CoalMine block is there');
    assert.ok(!after.includes('an older block'), 'an older block is replaced');
  });
}

test('configure refuses a malformed config whose backup is larger than it reads: exit 1, both files keep their bytes', (t) => {
  const sb = sandbox(t);
  const bytes = Buffer.from('{ not json\n', 'utf8');
  const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
  writeBytes(sb.globalFile, bytes);
  writeBytes(sb.globalFile + '.bak', big);
  const r = configure(sb, ['--global', '--file-cap', '9']);
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(sb.globalFile), bytes, 'the config keeps its bytes');
  assert.ok(fs.readFileSync(sb.globalFile + '.bak').equals(big), 'the backup keeps its bytes');
});

test('configure stops when a config appears after it found none: exit 1, the new file stays', (t) => {
  const sb = sandbox(t);
  fs.mkdirSync(path.dirname(sb.globalFile), { recursive: true });
  const preload = path.join(sb.root, 'appearing-preload.mjs');
  // the first lstat of the global config that finds nothing is the read; another writer saves the file right after it
  fs.writeFileSync(preload, [
    "import fs from 'node:fs';",
    `const TARGET = ${JSON.stringify(sb.globalFile)};`,
    'const real = fs.lstatSync;',
    'let fired = false;',
    'fs.lstatSync = function (p, ...rest) {',
    '  try { return real.call(fs, p, ...rest); }',
    `  catch (e) { if (!fired && p === TARGET) { fired = true; fs.writeFileSync(TARGET, ${JSON.stringify(CONFIG_BODY.toString('utf8'))}); } throw e; }`,
    '};',
    '',
  ].join('\n'));
  const r = spawnSync(process.execPath, [HEAP, '--import', pathToFileURL(preload).href, CONFIGURE, '--global', '--file-cap', '9'], { cwd: sb.proj, env: sb.env, encoding: 'utf8', timeout: TIMEOUT_MS });
  assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
  assert.deepEqual(fs.readFileSync(sb.globalFile), CONFIG_BODY, 'the file that appeared keeps its bytes');
  assert.match(r.stderr, /changed while this ran; run it again\. Nothing was written\./);
});

for (const [scope, cfgArgs] of [['global', ['--global']], ['project', []]]) {
  test(`configure refuses a folder at the ${scope} config path and says what to do`, (t) => {
    const sb = sandbox(t);
    const file = scope === 'global' ? sb.globalFile : path.join(sb.proj, '.claude', 'coal', 'coalmine.json');
    fs.mkdirSync(file, { recursive: true });
    const r = configure(sb, [...cfgArgs, '--file-cap', '9']);
    assert.equal(r.status, 1, `exit 1: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /A folder is there: move it away and re-run\./);
  });
}

test('uninstall leaves a hook the user wrote after install when it starts with the UTF-8 mark and its first line names CoalMine', (t) => {
  const sb = sandbox(t);
  const hookPath = path.join(sb.proj, '.git', 'hooks', 'pre-commit');
  const skills = path.join(sb.root, 'skills');
  const inst = installer(sb, [skills]);
  assert.equal(inst.status, 0, `the install exits 0: ${inst.stdout}${inst.stderr}`);
  const mine = Buffer.concat([MARK, Buffer.from('# CoalMine notes of mine\nexit 0\n', 'utf8')]);
  writeBytes(hookPath, mine);
  const un = installer(sb, ['--uninstall', skills]);
  // A hook the user wrote is not CoalMine's to remove: it is kept, and the uninstall exits 0.
  assert.equal(un.status, 0, `the uninstall keeps the hook and exits 0: ${un.stdout}${un.stderr}`);
  assert.ok(fs.existsSync(hookPath), `the hook is not removed: ${un.stdout}${un.stderr}`);
  assert.deepEqual(fs.readFileSync(hookPath), mine, 'the hook keeps its bytes');
});
