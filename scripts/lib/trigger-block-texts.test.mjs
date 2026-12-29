// The text between CoalMine's two markers in a platform config: the list of texts CoalMine wrote, the user's own lines, the
// blank and reflowed forms a formatter leaves, and the installer's refusal of a block it does not know. Each installer cell runs
// the real installer on a made-up home and project, inside the system temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSandboxed, removeTree } from './test-sandbox.mjs';
import { isCoalMineBlock, LIST_SIZE } from './trigger-block-texts.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL = path.join(REPO, 'scripts', 'install.mjs');
const FIX = path.join(REPO, 'scripts', 'lib', 'fixtures');
const OLD = fs.readFileSync(path.join(FIX, 'clinerules-block-v3.28.18.txt'), 'utf8').replace(/\n$/, '');
const LIST = JSON.parse(fs.readFileSync(path.join(FIX, 'trigger-block-texts.json'), 'utf8'));
const NOTE_2 = fs.readFileSync(path.join(FIX, 'trigger-note-2.txt'), 'utf8').replace(/\n$/, '');
const NOTE_1 = '  Only if a CoalMine older than 3.29.0 was ever installed for this project:';
const block = (file) => {
  const t = fs.readFileSync(path.join(REPO, 'platform-configs', file), 'utf8').replace(/\r\n/g, '\n');
  const h = t.includes('# COALMINE:START') && !t.includes('<!-- COALMINE:START');
  const s = h ? '# COALMINE:START' : '<!-- COALMINE:START -->', e = h ? '# COALMINE:END' : '<!-- COALMINE:END -->';
  return t.slice(t.indexOf(s), t.indexOf(e) + e.length);
};
const CLINE = block('clinerules.template');
const OLD39 = LIST.find((r) => r.file === 'platform-configs/clinerules.template' && r.tags.includes('v3.9.2')).text;
const FILE = '.clinerules';

test('the four current platform blocks are on the list, and the list has exactly 60 texts', () => {
  assert.equal(LIST_SIZE, 60);
  assert.equal(LIST.length, 60);
  assert.equal(LIST_SIZE, 60, 'the list reads 60 rows: if it moved, say so in the test and in the module comment as well');
  for (const f of ['clinerules.template', 'copilot-instructions.template', 'cursor.mdc.template', 'windsurf.md.template']) {
    assert.equal(isCoalMineBlock(block(f)), true, f + ': not on the list. Add its row to trigger-block-texts.mjs, its text to fixtures/trigger-block-texts.json, and the two counts (LIST_SIZE here and 60 in this test)');
  }
});

test('a block with a line of the user between the markers is not CoalMine\'s; a blank block is', () => {
  assert.equal(isCoalMineBlock(CLINE.replace('# COALMINE:START', '# COALMINE:START\nmy own line')), false);
  assert.equal(isCoalMineBlock('# COALMINE:START\n\n# COALMINE:END'), true);
  assert.equal(isCoalMineBlock('<!-- COALMINE:START -->\n<!-- COALMINE:END -->'), true);
});

test('an older released text, with CRLF, is CoalMine\'s; a word changed by hand is not', () => {
  assert.equal(isCoalMineBlock(OLD.replace(/\n/g, '\r\n')), true);
  assert.equal(isCoalMineBlock(CLINE.replace('CoalMine', 'Coalmine')), false);
});

test('every text on the list: a line of the user put into it is not on the list', () => {
  let n = 0;
  for (const r of LIST) {
    const marker = r.text.startsWith('<!--') ? '<!-- COALMINE:START -->' : '# COALMINE:START';
    assert.equal(isCoalMineBlock(r.text), true, r.file + ' ' + r.first);
    assert.equal(isCoalMineBlock(r.text.replace(marker, marker + '\nmy own line')), false, r.file + ' ' + r.first);
    n++;
  }
  assert.equal(n, 60);
});

function project(t, existing) {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-block-'));
  t.after(() => removeTree(sb));
  const home = path.join(sb, 'home'), proj = path.join(sb, 'proj');
  fs.mkdirSync(home); fs.mkdirSync(proj);
  if (existing !== undefined) fs.writeFileSync(path.join(proj, FILE), existing);
  return { home, proj };
}
const run = (p, target = 'cline') => spawnSandboxed(process.execPath, [INSTALL, target], { cwd: p.proj, sandboxDir: p.home });
const read = (p) => fs.readFileSync(path.join(p.proj, FILE), 'utf8');

test('an older block is updated to this version\'s text, with CRLF, and the install exits 0', (t) => {
  const p = project(t, ('Own rule above.\r\n' + OLD + '\r\n').replace(/\n/g, '\r\n'));
  const r = run(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /updated .*\.clinerules/);
  assert.ok(read(p).includes(CLINE));
});

test('a released text from before 3.28.18 (3.9.2) is updated, and the install exits 0', (t) => {
  const p = project(t, 'Head.\n' + OLD39 + '\n');
  const r = run(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(read(p).includes(CLINE));
});

test('the same text with a blank line after its first marker, with blanks at the line ends, or hard-wrapped at 80: updated, exit 0', (t) => {
  const lines = CLINE.split('\n');
  const blank = [lines[0], '', ...lines.slice(1)].join('\n');
  const trailing = lines.map((l) => l + '   ').join('\n');
  const wrapped = lines.flatMap((l) => {
    const out = [];
    let rest = l;
    while (rest.length > 80) { const cut = rest.lastIndexOf(' ', 80); const at = cut > 0 ? cut : 80; out.push(rest.slice(0, at)); rest = rest.slice(at).replace(/^ /, ''); }
    out.push(rest);
    return out;
  }).join('\n');
  const copilot = block('copilot-instructions.template');
  const longDash = copilot.replace(/-{3,}/g, (m) => m + '-'.repeat(9));
  assert.notEqual(longDash, copilot, 'the copilot block must carry a dash run to lengthen');
  assert.equal(isCoalMineBlock(longDash), true, 'a longer dash run is the same block: formOf reads a run of three or more as three');
  for (const [name, text] of [['blank', blank], ['trailing', trailing], ['wrapped', wrapped]]) {
    assert.equal(isCoalMineBlock(text), true, name);
    const p = project(t, 'Head.\n' + text + '\n');
    const r = run(p);
    assert.equal(r.status, 0, name + ' ' + r.stdout + r.stderr);
    assert.ok(read(p).includes(CLINE), name);
  }
});

test('one added word, or one line taken out of the block: kept, the file byte for byte, exit 1', (t) => {
  const lines = CLINE.split('\n');
  const added = CLINE.replace('CoalMine', 'CoalMine extra');
  const taken = [lines[0], ...lines.slice(2)].join('\n');
  for (const text of [added, taken]) {
    const before = 'Head.\n' + text + '\n';
    const p = project(t, before);
    const r = run(p);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(read(p), before);
  }
});

test('a line of the user inside the block: the file is left byte for byte, once named, exit 1', (t) => {
  const before = 'Head.\n' + CLINE.replace('# COALMINE:START', '# COALMINE:START\nmy own line') + '\n';
  const p = project(t, before);
  const r = run(p);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(read(p), before);
  assert.equal(r.stdout.split('is not one CoalMine wrote').length - 1 + r.stderr.split('is not one CoalMine wrote').length - 1, 1);
});

test('the same file with that line moved out and the space between the markers empty: updated, the line kept, exit 0', (t) => {
  const p = project(t, 'my own line\n# COALMINE:START\n# COALMINE:END\n');
  const r = run(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const got = read(p);
  assert.ok(got.includes('my own line') && got.includes(CLINE));
});

test('an end marker deleted by hand, with the user\'s lines under the old block: the first install adds a block at the foot, the second keeps the file byte for byte and says so, exit 1', (t) => {
  const noEnd = CLINE.slice(0, CLINE.lastIndexOf('# COALMINE:END'));
  const p = project(t, noEnd + 'my own line\n');
  const first = run(p);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const afterFirst = read(p);
  assert.ok(afterFirst.endsWith(CLINE + '\n') || afterFirst.includes(CLINE));
  const second = run(p);
  assert.equal(second.status, 1, second.stdout + second.stderr);
  assert.equal(read(p), afterFirst);
  assert.match(second.stdout + second.stderr, /is not one CoalMine wrote/);
});

test('the note prints its two lines, the second letter for letter as the README gives it', (t) => {
  const p = project(t);
  const r = run(p);
  const out = r.stdout + r.stderr;
  assert.ok(out.includes(NOTE_1), out);
  assert.ok(out.includes(NOTE_2), out);
  const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
  assert.ok(readme.includes(NOTE_1.trim()) && readme.includes(NOTE_2.trim()), 'README must hold both note lines');
  const inst = fs.readFileSync(INSTALL, 'utf8');
  assert.ok(inst.includes('`' + NOTE_2.trim()) || inst.includes(NOTE_2.trim()), 'installer must hold the second line');
});

test('Cursor and Copilot through the installer: each is written from its template, exit 0', (t) => {
  for (const [target, file, tpl] of [['cursor', path.join('.cursor', 'rules', 'coalmine-trigger.mdc'), 'cursor.mdc.template'], ['copilot', path.join('.github', 'copilot-instructions.md'), 'copilot-instructions.template']]) {
    const p = project(t);
    const r = run(p, target);
    assert.equal(r.status, 0, target + ' ' + r.stdout + r.stderr);
    assert.ok(fs.readFileSync(path.join(p.proj, file), 'utf8').includes(block(tpl)), target);
  }
});

test('all with one kept file: that file is left byte for byte and exit 1, the other agents are still written', (t) => {
  const cursorFile = path.join('.cursor', 'rules', 'coalmine-trigger.mdc');
  const before = 'Head.\n' + block('cursor.mdc.template').replace('# COALMINE:START', '# COALMINE:START\nmy own line').replace('<!-- COALMINE:START -->', '<!-- COALMINE:START -->\nmy own line') + '\n';
  const p = project(t);
  fs.mkdirSync(path.join(p.proj, '.cursor', 'rules'), { recursive: true });
  fs.mkdirSync(path.join(p.proj, '.github'));
  fs.writeFileSync(path.join(p.proj, cursorFile), before);
  const r = run(p, 'all');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(p.proj, cursorFile), 'utf8'), before);
  assert.ok(fs.existsSync(path.join(p.proj, '.github', 'copilot-instructions.md')), 'copilot must still be written');
});
