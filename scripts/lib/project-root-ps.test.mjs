// The PowerShell hooks name the same project folder as the Node hooks for the same start: hooks/_shared/ps-config.ps1 against
// hooks/_shared/node-config.js. Every row of one table is asked of both real partials, and each answer is compared, by real path,
// with the folder the rule names. One child per side answers the whole table. Zero-dep (node:test).
// A row with a .git above the start folder needs an owner read: it stays out where the platform reports an owner, because
// the PowerShell side reads none and names the start folder there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PS_LIB = path.join(repo, 'hooks', '_shared', 'ps-config.ps1');
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
const PS = ['powershell.exe', 'pwsh'].find((exe) => spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', 'exit 7'], { stdio: 'ignore', timeout: 60000 }).status === 7);
const NO_PS = PS ? false : 'no PowerShell on this machine';
const HAS_OWNER = typeof process.getuid === 'function';
const MARKERS = ['.claude/coal/coalmine.json', '.agents/coal/coalmine.json', '.gemini/coal/coalmine.json', '.claude/.coalmine.json', '.coalmine.json'];

const ASK_PS = [
  'param([string]$Lib, [string]$Rows, [string]$Out)',
  '. $Lib',
  '$answers = foreach ($r in (Get-Content -LiteralPath $Rows -Raw -Encoding UTF8 | ConvertFrom-Json)) {',
  '  $env:USERPROFILE = $r.home',
  '  if ($r.opened) { $env:CLAUDE_PROJECT_DIR = $r.opened } else { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue }',
  '  Set-Location -LiteralPath $r.start',
  '  Find-GitRoot',
  '}',
  'Set-Location -LiteralPath (Split-Path $Rows -Parent)',
  '[System.IO.File]::WriteAllText($Out, (ConvertTo-Json @($answers)))',
  '',
].join('\n');

const ASK_NODE = [
  "const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  'const answers = rows.map((r) => {',
  '  process.env.HOME = r.home; process.env.USERPROFILE = r.home;',
  '  if (r.opened) process.env.CLAUDE_PROJECT_DIR = r.opened; else delete process.env.CLAUDE_PROJECT_DIR;',
  '  return findGitRoot(r.start);',
  '});',
  'fs.writeFileSync(process.argv[3], JSON.stringify(answers));',
  '',
].join('\n');

const read = (...parts) => fs.readFileSync(path.join(repo, ...parts), 'utf8');

// root/home-folder-name is the home folder, with its global config; root itself holds a config, above home.
function layout(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-root-ps-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  const file = (...p) => { const f = path.join(root, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); return f; };
  const home = dir('home-folder-name');
  file('home-folder-name', '.claude', '.coalmine.json');
  file('.coalmine.json');
  return { root, home, dir, file };
}

// Asks both sides and compares each answer with the row's `want`.
function compare(root, rows) {
  const at = (n) => path.join(root, n);
  fs.writeFileSync(at('rows.json'), JSON.stringify(rows));
  fs.writeFileSync(at('ask.ps1'), ASK_PS);
  fs.writeFileSync(at('ask.cjs'), [
    "const os = require('os');",
    'const projectRoot = ((module) => {', read('scripts', 'lib', 'project-root.js'), 'return module.exports;', '})({ exports: {} });',
    "const fs = require('fs');", "const path = require('path');",
    read('hooks', '_shared', 'node-config.js'), ASK_NODE,
  ].join('\n'));
  const node = spawnSync(process.execPath, [at('ask.cjs'), at('rows.json'), at('node.json')], { encoding: 'utf8', timeout: 60000 });
  assert.equal(node.status, 0, node.stderr);
  const ps = spawnSync(PS, [...PS_ARGS, '-File', at('ask.ps1'), '-Lib', PS_LIB, '-Rows', at('rows.json'), '-Out', at('ps.json')], { encoding: 'utf8', timeout: 120000 });
  assert.equal(ps.status, 0, ps.stderr);
  const real = (p) => fs.realpathSync.native(p);
  const answers = (f) => JSON.parse(fs.readFileSync(at(f), 'utf8').replace(/^\uFEFF/, '')).map(real);
  const want = rows.map((r) => [r.name, real(r.want)]);
  assert.deepEqual(answers('node.json').map((a, i) => [rows[i].name, a]), want, 'the Node answers');
  assert.deepEqual(answers('ps.json').map((a, i) => [rows[i].name, a]), want, 'the PowerShell answers');
}

test('the PowerShell and Node hooks name the same project folder for the same start', { skip: NO_PS }, (t) => {
  const { root, home, dir, file } = layout(t);
  const inHome = (...p) => dir('home-folder-name', ...p);
  const rows = [];
  const row = (name, start, want, extra = {}) => rows.push({ name, start, want, home, ...extra });

  inHome('git', '.git');
  row('inside home: a .git above the start', inHome('git', 'src', 'deep'), inHome('git'));
  MARKERS.forEach((m, i) => {
    file('home-folder-name', `marker-${i}`, ...m.split('/'));
    row(`inside home: ${m} above the start`, inHome(`marker-${i}`, 'sub'), inHome(`marker-${i}`));
  });
  row('inside home: no marker', inHome('bare', 'sub'), inHome('bare', 'sub'));
  row('a start at home, which holds the global config', home, home);
  row('inside home: the host names a folder above the start', inHome('git', 'src'), inHome('git'), { opened: inHome('git', 'src') });

  row('outside home: a config above the start', dir('out', 'bare'), dir('out', 'bare'));
  dir('out', 'git', '.git');
  row('outside home: a .git in the start folder', dir('out', 'git'), dir('out', 'git'));
  row('outside home: the host names a folder above the start', dir('out', 'opened', 'src'), dir('out', 'opened'), { opened: dir('out', 'opened') });
  row('outside home: the host names another folder', dir('out', 'bare'), dir('out', 'bare'), { opened: dir('out', 'other') });
  dir('home-folder-name-2', '.git');
  row('outside home: a folder whose name only begins like home', dir('home-folder-name-2'), dir('home-folder-name-2'));
  if (!HAS_OWNER) {
    dir('above', '.git');
    row('outside home: a .git above the start, no owner to read', dir('above', 'sub'), dir('above', 'sub'));
  }
  for (const h of ['relhome', './././']) row(`no home (${h}): the host names a folder above the start`, dir('out', 'opened', 'src'), dir('out', 'opened'), { home: h, opened: dir('out', 'opened') });
  compare(root, rows);
});

test('home or the start spelled through a link: both sides name the same folder', { skip: NO_PS }, (t) => {
  const { root, home, dir } = layout(t);
  const link = path.join(root, 'home-link');
  try { fs.symlinkSync(home, link, 'junction'); } catch (err) { t.skip('no link can be made on this volume: ' + err.code); return; }
  dir('home-folder-name', 'git', '.git');
  const start = dir('home-folder-name', 'git', 'src');
  const want = path.join(home, 'git');
  compare(root, [
    { name: 'home given by the link', home: link, start, want },
    { name: 'the start given through the link', home, start: path.join(link, 'git', 'src'), want },
  ]);
});

test('home given by its 8.3 name: both sides name the same folder', { skip: NO_PS }, (t) => {
  const { root, home, dir } = layout(t);
  const script = path.join(root, 'short.ps1');
  fs.writeFileSync(script, 'param([string]$Dir)\n[Console]::Out.Write((New-Object -ComObject Scripting.FileSystemObject).GetFolder($Dir).ShortPath)\n');
  const short = (spawnSync(PS, [...PS_ARGS, '-File', script, '-Dir', home], { encoding: 'utf8', timeout: 60000 }).stdout || '').trim();
  if (!/~\d/.test(path.basename(short))) { t.skip('this volume gives the folder no 8.3 name'); return; }
  dir('home-folder-name', 'git', '.git');
  compare(root, [{ name: 'home given by its 8.3 name', home: short, start: dir('home-folder-name', 'git', 'src'), want: path.join(home, 'git') }]);
});

test('a home folder at the top of a disk counts as no home: both sides apply the outside-home rule', { skip: NO_PS }, (t) => {
  const { root, dir, file } = layout(t);
  const top = path.parse(root).root;
  const rows = [];
  const row = (name, start, want) => rows.push({ name, start, want, home: top });
  file('out', 'cfg', '.coalmine.json');
  row('a config above the start does not mark the project', dir('out', 'cfg', 'sub'), dir('out', 'cfg', 'sub'));
  dir('out', 'own', '.git');
  row('a .git in the start folder marks it', dir('out', 'own'), dir('out', 'own'));
  if (!HAS_OWNER) {
    dir('out', 'above', '.git');
    row('a .git above the start, no owner to read', dir('out', 'above', 'sub'), dir('out', 'above', 'sub'));
  }
  compare(root, rows);
});

test('a folder the host named at the top of a disk is still the start: both sides keep it for a working folder below it', { skip: NO_PS }, (t) => {
  const { root, home, dir } = layout(t);
  const top = path.parse(root).root;
  compare(root, [{ name: 'outside home, the host named the top of the disk', start: dir('out', 'sub'), want: top, home, opened: top }]);
});
