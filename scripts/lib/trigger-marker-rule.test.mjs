// Rows 3 to 8 of the marker page, through the installer in a made-up project with a made-up home: what is one of the sixty
// texts goes or is updated, whatever else stands at a marker stays and is named with a way that ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSandboxed, removeTree } from './test-sandbox.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const INSTALL = path.join(REPO, 'scripts', 'install.mjs');
const fix = (name) => fs.readFileSync(path.join(HERE, 'fixtures', name), 'utf8');
const LIST = JSON.parse(fix('trigger-block-texts.json'));

const AGENTS = {
  cline: { file: '.clinerules', tpl: 'clinerules.template', S: '# COALMINE:START', E: '# COALMINE:END' },
  windsurf: { file: path.join('.windsurf', 'rules', 'coalmine-trigger.md'), tpl: 'windsurf.md.template', S: '<!-- COALMINE:START -->', E: '<!-- COALMINE:END -->' },
};
const template = (a) => fs.readFileSync(path.join(REPO, 'platform-configs', AGENTS[a].tpl), 'utf8').replace(/\r\n/g, '\n').trim();
const blockOf = (a) => { const t = template(a), g = AGENTS[a]; return t.slice(t.indexOf(g.S), t.indexOf(g.E) + g.E.length); };
const B = blockOf('cline');
const OLDER = LIST.find((r) => r.file === 'platform-configs/clinerules.template' && r.tags.includes('v3.9.2')).text;
const lineCount = (s) => s.split('\n').length;

const LINE = {
  A: (a, b) => `lines ${a} to ${b}, from one CoalMine marker to the other, are not a text CoalMine wrote, so the file was left as it is.`,
  C: (a, b) => `lines ${a} to ${b}, from one CoalMine marker to the other, are not a text CoalMine wrote, so they were left.`,
  D: (n) => `line ${n} is a CoalMine marker without its other half, so nothing beside it was touched.`,
  F: (n) => `line ${n} still holds "`,
};

function project(t, agent, content) {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-marker-'));
  t.after(() => removeTree(sb));
  const home = path.join(sb, 'home'), proj = path.join(sb, 'proj');
  fs.mkdirSync(home); fs.mkdirSync(proj);
  const file = path.join(proj, AGENTS[agent].file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (content !== undefined) fs.writeFileSync(file, content);
  return { home, proj, file, agent };
}
const run = (p, cmd) => spawnSandboxed(process.execPath, [INSTALL, ...(cmd === 'uninstall' ? ['--uninstall'] : []), p.agent], { cwd: p.proj, sandboxDir: p.home });
const out = (r) => r.stdout + r.stderr;
const read = (p) => fs.readFileSync(p.file, 'utf8');
const has = (r, ...wanted) => { for (const w of wanted) assert.ok(out(r).includes(w), `missing: ${w}\n${out(r)}`); };
const noPlaces = (r) => assert.ok(!/\[kept\]|still holds "/.test(out(r)), out(r));

// Row 3: uninstall, kept whole, line C with its numbers, exit 1, no .bak.
const [first, second, ...rest] = B.split('\n');
const variants = {
  'own line in one place (html file)': ['windsurf', () => { const l = blockOf('windsurf').split('\n'); return [l[0], l[1], 'my own line', ...l.slice(2)].join('\n'); }],
  'own line in one place': ['cline', () => [first, second, 'my own line', ...rest].join('\n')],
  'own lines in two places': ['cline', () => [first, 'my first line', second, ...rest.slice(0, -1), 'my second line', rest[rest.length - 1]].join('\n')],
  'one of our lines gone': ['cline', () => [first, ...rest].join('\n')],
  'one word of ours changed': ['cline', () => B.replace('CoalMine', 'Coalmine')],
  'own lines only between the markers': ['cline', () => [first, 'my own line', 'my other line', rest[rest.length - 1]].join('\n')],
};
for (const [name, [agent, make]] of Object.entries(variants)) {
  test(`row 3 uninstall keeps the pair: ${name}`, (t) => {
    const text = 'head\n' + make() + '\ntail\n';
    const p = project(t, agent, text);
    const r = run(p, 'uninstall');
    assert.equal(r.status, 1, out(r));
    assert.equal(read(p), text);
    has(r, LINE.C(2, lineCount(text) - 2));
    assert.ok(!fs.existsSync(p.file + '.bak'));
  });
}

// Row 4: sentences, bare-blank markers, indented markers, a section that 3.29.0 wrote into a sentence, words behind END.
const sentence = 'see # COALMINE:START and # COALMINE:END here\n';
const above = 'see # COALMINE:START here\n\n' + B + '\n';
const wordy = '# COALMINE:START one\nmine\n# COALMINE:END two\n';
const changed = '## # COALMINE:START\nchanged by hand\n## # COALMINE:END\n';
const cells = [
  ['4.1 a sentence with both markers: install adds the section', 'install', sentence, (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).startsWith(sentence) && read(p).includes(B)); }],
  ['4.1 a sentence with both markers: uninstall leaves it and names it', 'uninstall', sentence, (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), sentence); has(r, LINE.F(1)); }],
  ['4.2 a START in a sentence above a true section: install', 'install', above, (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), above); noPlaces(r); }],
  ['4.2 a START in a sentence above a true section: uninstall names it', 'uninstall', above, (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).startsWith('see # COALMINE:START here\n')); assert.ok(!read(p).includes(B)); has(r, LINE.F(1)); }],
  ['4.3 marker lines with one word more: install adds', 'install', wordy, (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).startsWith(wordy) && read(p).includes(B)); }],
  ['4.3 marker lines with one word more: uninstall leaves them and names', 'uninstall', wordy, (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), wordy); has(r, LINE.F(1)); }],
  ['4.4 a changed section of ours behind ##: uninstall names it', 'uninstall', changed, (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), changed); has(r, LINE.F(1)); }],
  ['4.5 markers without their blanks around own lines: line C', 'uninstall', '#COALMINE:START\nmine\n#COALMINE:END\n', (p, r) => { assert.equal(r.status, 1, out(r)); has(r, LINE.C(1, 3)); assert.equal(read(p), '#COALMINE:START\nmine\n#COALMINE:END\n'); }],
  ['4.6 indented marker lines around our text: the section goes, no blank line of theirs is left', 'uninstall', 'head\n' + B.split('\n').map((l) => '  ' + l).join('\n') + '\ntail\n', (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), 'head\ntail\n'); }],
  ['4.7 written by 3.29.0 into a sentence, words around: install', 'install', fix('sentence-3290-both.txt'), (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).includes('note before ') && read(p).includes(' note behind')); }],
  ['4.7 written by 3.29.0 into a sentence, words around: uninstall leaves the words', 'uninstall', fix('sentence-3290-both.txt'), (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), 'note before  note behind\n'); }],
  ['4.7 written by 3.29.0 into a sentence, words before START: install', 'install', fix('sentence-3290-before.txt'), (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).includes('note before ')); }],
  ['4.7 written by 3.29.0 into a sentence, words before START: uninstall leaves the words', 'uninstall', fix('sentence-3290-before.txt'), (p, r) => { assert.equal(r.status, 0, out(r)); assert.equal(read(p), 'note before \n'); }],
  ['4.8 own words behind END: install', 'install', OLDER + ' my words\n', (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).includes(' my words') && read(p).includes(B)); }],
  ['4.8 own words behind END: uninstall keeps them', 'uninstall', OLDER + ' my words\n', (p, r) => { assert.equal(r.status, 0, out(r)); assert.ok(read(p).includes(' my words') && !read(p).includes('CoalMine')); }],
];
for (const [name, cmd, content, check] of cells) {
  test(`row ${name}`, (t) => { const p = project(t, 'cline', content); check(p, run(p, cmd)); });
}

// Row 5: two sections.
test('row 5 two sections of ours, the lower one older: install updates both', (t) => {
  const p = project(t, 'cline', 'a\n' + B + '\nb\n' + OLDER + '\nc\n');
  const r = run(p, 'install');
  assert.equal(r.status, 0, out(r));
  assert.equal(read(p), 'a\n' + B + '\nb\n' + B + '\nc\n');
  noPlaces(r);
});
test('row 5 two sections of ours, the lower one older: uninstall takes both', (t) => {
  const p = project(t, 'cline', 'a\n' + B + '\nb\n' + OLDER + '\nc\n');
  const r = run(p, 'uninstall');
  assert.equal(r.status, 0, out(r));
  assert.equal(read(p), 'a\nb\nc\n');
  noPlaces(r);
});
const foreign = '# COALMINE:START\nmy own line\n# COALMINE:END';
test('row 5 one of ours and one foreign: install updates ours and names the other', (t) => {
  const p = project(t, 'cline', OLDER + '\nmid\n' + foreign + '\n');
  const r = run(p, 'install');
  assert.equal(r.status, 0, out(r));
  assert.equal(read(p), B + '\nmid\n' + foreign + '\n');
  has(r, LINE.C(lineCount(B) + 2, lineCount(B) + 4));
});
test('row 5 one of ours and one foreign: uninstall takes ours and names the other with its new number', (t) => {
  const p = project(t, 'cline', B + '\nmid\n' + foreign + '\n');
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  assert.equal(read(p), 'mid\n' + foreign + '\n');
  has(r, LINE.C(2, 4));
});

// Row 6: lone markers. Each scenario asks install twice (or once) and uninstall.
const S = '# COALMINE:START', E = '# COALMINE:END';
test('row 6 END above START: install twice gives one section', (t) => {
  const p = project(t, 'cline', E + '\nmid\n' + S + '\n');
  run(p, 'install');
  const once = read(p);
  const r = run(p, 'install');
  assert.equal(r.status, 0, out(r));
  assert.equal(read(p), once);
  assert.equal(once.split(B).length - 1, 1);
});
test('row 6 END above START: uninstall takes the section and names two lines from the bottom of the file up', (t) => {
  const p = project(t, 'cline', E + '\nmid\n' + S + '\n');
  run(p, 'install');
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  assert.equal(read(p), E + '\nmid\n' + S + '\n');
  assert.ok(out(r).indexOf(LINE.D(3)) >= 0 && out(r).indexOf(LINE.D(3)) < out(r).indexOf(LINE.D(1)), out(r));
});
for (const [which, text, at] of [['END', S + '\nmid\n', 1], ['START', 'mid\n' + E + '\n', 2]]) {
  test(`row 6 ${which} gone: install twice, the second updates the lower section and names the lone line`, (t) => {
    const p = project(t, 'cline', text);
    run(p, 'install');
    const once = read(p);
    const r = run(p, 'install');
    assert.equal(r.status, 0, out(r));
    assert.equal(read(p), once);
    has(r, LINE.D(at));
  });
  test(`row 6 ${which} gone: uninstall names one line`, (t) => {
    const p = project(t, 'cline', text);
    run(p, 'install');
    const r = run(p, 'uninstall');
    assert.equal(r.status, 1, out(r));
    assert.equal(read(p), text);
    has(r, LINE.D(at));
  });
}
test('row 6 nothing of ours, one foreign pair and one lone marker: both named at install', (t) => {
  const p = project(t, 'cline', foreign + '\nmid\n' + S + '\n');
  const r = run(p, 'install');
  assert.equal(r.status, 1, out(r));
  has(r, LINE.A(1, 3), LINE.D(5));
});
for (const cmd of ['install', 'uninstall']) {
  test(`row 6 a lone START above our section and a lone END below it are both alone: ${cmd}`, (t) => {
    const p = project(t, 'cline', S + '\n' + B + '\n' + E + '\n');
    const r = run(p, cmd);
    assert.equal(r.status, cmd === 'install' ? 0 : 1, out(r));
    const last = cmd === 'install' ? lineCount(B) + 2 : 2;
    has(r, LINE.D(1), LINE.D(last));
  });
}

// Row 7: the ways, followed from the printed words alone. Lines are moved as printed; the printed order is followed.
function follow(text, output, ownLines, place) {
  let lines = text.split('\n');
  const found = [...output.matchAll(/\[kept\] [^:]+: (?:lines (\d+) to (\d+), from one CoalMine marker to the other, are not a text CoalMine wrote, so (the file was left|they were left)|line (\d+) is a CoalMine marker)/g)];
  for (const m of found) {
    if (m[4] !== undefined) { lines.splice(Number(m[4]) - 1, 1); continue; }
    const a = Number(m[1]) - 1, b = Number(m[2]) - 1;
    const own = lines.slice(a + 1, b).filter((l) => ownLines.includes(l));
    const tail = lines.slice(b + 1);
    const middle = m[3] === 'the file was left' ? [lines[a], lines[b]] : [];
    const moved = place === 'below' ? [...own, ...tail] : [...tail.filter((l, i) => !(i === tail.length - 1 && l === '')), ...own, ''];
    lines = [...lines.slice(0, a), ...middle, ...moved];
  }
  return lines.join('\n');
}
function endsClean(t, cmd, text, ownLines, place) {
  const p = project(t, 'cline', text);
  const first = run(p, cmd);
  assert.equal(first.status, 1, out(first));
  fs.writeFileSync(p.file, follow(read(p), out(first), ownLines, place));
  const next = run(p, cmd);
  assert.equal(next.status, 0, out(next));
  assert.ok(!/\[kept\]/.test(out(next)), out(next));
  for (const own of ownLines) assert.ok(read(p).includes(own), `own line lost: ${own}\n${read(p)}`);
}
const pairOf = (line) => `${S}\n${line}\n${E}`;
for (const [name, cmd, text, own, place] of [
  ['A, own line moved below the lower marker', 'install', 'head\n' + pairOf('own one') + '\nfoot\n', ['own one', 'head', 'foot'], 'below'],
  ['A, own line moved to the foot', 'install', 'head\n' + pairOf('own one') + '\nfoot\n', ['own one', 'head', 'foot'], 'foot'],
  ['C, own line moved below the lower marker', 'uninstall', 'head\n' + pairOf('own one') + '\nfoot\n', ['own one', 'head', 'foot'], 'below'],
  ['C, own line moved to the foot', 'uninstall', 'head\n' + pairOf('own one') + '\nfoot\n', ['own one', 'head', 'foot'], 'foot'],
  ['two C lines', 'uninstall', pairOf('own one') + '\nmid\n' + pairOf('own two') + '\n', ['own one', 'own two', 'mid'], 'below'],
  ['two D lines', 'uninstall', E + '\nmid\n' + S + '\nend\n', ['mid', 'end'], 'below'],
  ['a D above a C', 'uninstall', E + '\nmid\n' + pairOf('own one') + '\n', ['mid', 'own one'], 'below'],
]) {
  test(`row 7 the way ends: ${name}`, (t) => endsClean(t, cmd, text, own, place));
}

// Row 8: the blank line above, byte for byte after install, install, uninstall, the last line, an earlier .bak.
test('row 8 own text right below END: the blank line above the section stays', (t) => {
  const p = project(t, 'cline', 'head\n\n' + B + '\nbelow\n');
  run(p, 'uninstall');
  assert.equal(read(p), 'head\n\nbelow\n');
});
const own = '  first line\nmore\n\n\n';
for (const [name, bytes] of [['LF', own], ['CRLF', own.replace(/\n/g, '\r\n')], ['UTF-8 mark', String.fromCharCode(0xfeff) + own]]) {
  test(`row 8 install, install, uninstall leaves the file as it was, byte for byte: ${name}`, (t) => {
    const p = project(t, 'cline', bytes);
    run(p, 'install');
    run(p, 'install');
    const r = run(p, 'uninstall');
    assert.equal(r.status, 0, out(r));
    assert.equal(read(p), bytes);
  });
}
test('row 8 the last line says the trigger file is not cleared where a [kept] line was printed', (t) => {
  const p = project(t, 'cline', 'head\n' + foreign + '\n');
  const r = run(p, 'uninstall');
  has(r, 'the trigger file is not cleared, see above.');
  assert.ok(!out(r).includes('cleared configs'));
});
test('row 8 the last line says the trigger file is not cleared where the run refused it (an oversized file is refused, exit 1, the refusal line stands)', (t) => {
  const p = project(t, 'cline', 'head\n' + 'x'.repeat(4 * 1024 * 1024 + 16) + '\n');
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  has(r, 'the trigger file is not cleared, see above.');
  assert.ok(!out(r).includes('cleared configs'));
});
test('row 8 the last line says cleared configs where nothing was kept', (t) => {
  const p = project(t, 'cline', 'head\n' + B + '\n');
  has(run(p, 'uninstall'), 'and cleared configs.');
});
test('row 8 nothing taken: an earlier .bak stands untouched', (t) => {
  const p = project(t, 'cline', 'head\n' + foreign + '\n');
  fs.writeFileSync(p.file + '.bak', 'earlier\n');
  run(p, 'uninstall');
  assert.equal(fs.readFileSync(p.file + '.bak', 'utf8'), 'earlier\n');
});

test('row 1 of the numbers: a START line inside a kept pair prints the pair alone, exit 1, the file as it was', (t) => {
  const text = S + '\nown\nsee ' + S + ' own\nown\n' + E + '\nown\n';
  const p = project(t, 'cline', text);
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  has(r, LINE.C(1, 5));
  assert.ok(!out(r).includes(LINE.F(3)), out(r));
  assert.equal(read(p), text);
});

test('the lines A, C and D, word for word with their numbers', (t) => {
  const pair = project(t, 'cline', S + '\nmine\n' + E + '\n');
  has(run(pair, 'install'), "lines 1 to 3, from one CoalMine marker to the other, are not a text CoalMine wrote, so the file was left as it is. To get this version's text: copy your own lines from between the two markers to below line 3, delete what is between the two markers, keep the two marker lines, and run this again.");
  has(run(pair, 'uninstall'), 'lines 1 to 3, from one CoalMine marker to the other, are not a text CoalMine wrote, so they were left. Copy your own lines from between the two markers to below line 3, then delete lines 1 to 3.');
  const lone = project(t, 'cline', 'mine\n' + S + '\n');
  has(run(lone, 'uninstall'), 'line 2 is a CoalMine marker without its other half, so nothing beside it was touched. Delete that line, and the lines CoalMine wrote right beside it, up to the next marker or the first line that you wrote; what you wrote stays.');
});

// Answers with no test of their own: a trigger file that is not UTF-8, and a folder where its .bak would go. Each says the file is not cleared and exits 1.
test('row 8 the last line says the trigger file is not cleared where the file is not UTF-8', (t) => {
  const p = project(t, 'cline', Buffer.concat([Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from(B + '\n')]));
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  has(r, 'the trigger file is not cleared, see above.');
  assert.ok(!out(r).includes('cleared configs'), out(r));
});
test('row 8 the last line says the trigger file is not cleared where a folder stands at its .bak', (t) => {
  const p = project(t, 'cline', B + '\n');
  fs.mkdirSync(p.file + '.bak');
  const r = run(p, 'uninstall');
  assert.equal(r.status, 1, out(r));
  has(r, 'the trigger file is not cleared, see above.');
  assert.ok(!out(r).includes('cleared configs'), out(r));
});
