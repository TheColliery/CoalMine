// Rows 1 and 2 of the marker page, one cell per text, asked of the one function: uninstall takes each of OURS out and every
// own byte stays, in the plain shape and in a formatter's shape (a blank line after START, blanks at the line ends, wrapped lines).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uninstallText, installText } from './trigger-file.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIST = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'trigger-block-texts.json'), 'utf8'));
const marksOf = (text) => (text.includes('# COALMINE:START')
  ? { start: '# COALMINE:START', end: '# COALMINE:END' }
  : { start: '<!-- COALMINE:START -->', end: '<!-- COALMINE:END -->' });
const KEEP_ABOVE = '  keep above  \n';
const KEEP_BELOW = '  keep below\n';
const EXPECT = KEEP_ABOVE + KEEP_BELOW;

test('the list is the sixty', () => { assert.equal(LIST.length, 60); });
const plain = (text) => text;
const formatted = (text) => { const l = text.split('\n'); return [l[0], '', ...l.slice(1).map((x) => x + '   ')].join('\n'); };
for (const [row, shape] of [['1', plain], ['2', formatted]]) {
  LIST.forEach((r, i) => {
    test(`row ${row} text ${i + 1}: uninstall takes it out and leaves every own byte (${r.file} ${r.first})`, () => {
      const got = uninstallText(KEEP_ABOVE + shape(r.text) + '\n' + KEEP_BELOW, marksOf(r.text));
      assert.equal(got.text, EXPECT);
      assert.deepEqual(got.places, []);
    });
  });
}

test('install over an older text puts this version\'s text in its place and changes no other byte', () => {
  const r = LIST[0];
  const m = marksOf(r.text);
  const file = KEEP_ABOVE + r.text + '\n' + KEEP_BELOW;
  const got = installText(file, { ...m, block: LIST[LIST.length - 1].text, whole: LIST[LIST.length - 1].text });
  assert.equal(got.text, KEEP_ABOVE + LIST[LIST.length - 1].text + '\n' + KEEP_BELOW);
});

const H = { start: '# COALMINE:START', end: '# COALMINE:END' };
const OURS = LIST.find((r) => r.text.startsWith('# COALMINE:START')).text;
const inst = (text) => installText(text, { ...H, block: OURS, whole: OURS });
const kinds = (places) => places.map((p) => p.kind + p.a + (p.b ? '-' + p.b : '')).join(' ');

test('install adds the section beside a marker that stands alone, and names it', () => {
  const got = inst('# COALMINE:START\nmine\n');
  assert.equal(got.did, 'appended');
  assert.equal(got.text, '# COALMINE:START\nmine\n\n' + OURS + '\n');
  assert.equal(kinds(got.places), 'D1');
});

test('our own section is no place; a START above it and an END below it are both alone', () => {
  assert.deepEqual(inst('mine\n').places, []);
  const file = '# COALMINE:START\n' + OURS + '\n# COALMINE:END\n';
  assert.equal(kinds(inst(file).places), 'D' + file.trimEnd().split('\n').length + ' D1');
});

test('a whole-line pair with its blanks taken out, or nothing but blanks, is ours; two markers in one sentence are not', () => {
  const tight = OURS.replace('# COALMINE:START', '#COALMINE:START').replace('# COALMINE:END', '#COALMINE:END');
  assert.equal(uninstallText('a\n' + tight + '\nb\n', H).text, 'a\nb\n');
  assert.equal(uninstallText('a\n# COALMINE:START\n  \n# COALMINE:END\nb\n', H).text, 'a\nb\n');
  const sentence = 'see # COALMINE:START # COALMINE:END here\n';
  const got = uninstallText(sentence, H);
  assert.equal(got.text, sentence);
  assert.equal(kinds(got.places), 'F1');
});

test('the places come from the bottom of the file up, the highest line number first; A for the topmost kept pair, one F a line', () => {
  const file = '# COALMINE:START\nx\n# COALMINE:END\n# COALMINE:START\ny\n# COALMINE:END\n';
  const got = inst(file);
  assert.equal(got.did, 'kept');
  assert.equal(got.text, file);
  assert.equal(kinds(got.places), 'C4-6 A1-3');
  const two = uninstallText('# COALMINE:START and # COALMINE:START\n' + file, H);
  assert.equal(kinds(two.places), 'C5-7 C2-4 F1');
});

test('the added section keeps today\'s separator: nothing for an empty or blank file, one or two line ends otherwise', () => {
  assert.equal(inst('').text, OURS + '\n');
  assert.equal(inst('  \n').text, '  \n' + OURS + '\n');
  assert.equal(inst('a').text, 'a\n\n' + OURS + '\n');
  assert.equal(inst('a\n').text, 'a\n\n' + OURS + '\n');
});

const inFile = (...mid) => 'x\n\n' + mid.join('') + '\n\ny\n';
test('two sections, one or two blank lines between: only the one blank line right above a section goes', () => {
  assert.equal(uninstallText(inFile(OURS, '\n\n', OURS), H).text, 'x\n\ny\n');
  assert.equal(uninstallText(inFile(OURS, '\n\n\n', OURS), H).text, 'x\n\n\ny\n');
});

test('sections that follow each other, two or three in a row, are each judged on the text as it was read', () => {
  assert.equal(uninstallText(inFile(OURS, '\n', OURS), H).text, 'x\n\n\ny\n');
  assert.equal(uninstallText(inFile(OURS, '\n', OURS, '\n', OURS), H).text, 'x\n\n\ny\n');
  assert.equal(uninstallText(inFile(OURS, '\n\n', OURS, '\n\n', OURS), H).text, 'x\n\ny\n');
});

test('a D above a sentence that holds START: F is printed first, and following both in that order each number was right', () => {
  const got = uninstallText('# COALMINE:END\nsee # COALMINE:START here\n', H);
  assert.equal(kinds(got.places), 'F2 D1');
  const rows = got.text.split('\n');
  for (const p of got.places) rows.splice(p.a - 1, 1);
  assert.equal(rows.join('\n'), '');
});

test('the line numbers of an install are those of the file after the run, when the old text had another number of lines', () => {
  const old = LIST.find((r) => r.file.includes('clinerules') && r.tags.includes('v3.0.0') && r.text.split('\n').length === 25).text;
  const tpl = fs.readFileSync(path.join(HERE, '..', '..', 'platform-configs', 'clinerules.template'), 'utf8').replace(/\r\n/g, '\n').trim();
  const block = tpl.slice(tpl.indexOf(H.start), tpl.indexOf(H.end) + H.end.length);
  const n = block.split('\n').length;
  assert.notEqual(n, 25);
  const got = installText(old + '\nmid\n# COALMINE:START\nmine\n# COALMINE:END\n', { ...H, block, whole: tpl });
  assert.equal(got.did, 'updated');
  assert.equal(kinds(got.places), `C${n + 2}-${n + 4}`);
});

// The printed places, followed by the number alone: from the bottom of the file up, the highest line number first, and what
// stands inside a kept pair is not told apart.
const blanks = (l) => (l ?? '').replace(/\s/g, '');
const tagsOf = (s) => s.match(/own \d+;/g) || [];
// Acts at each number as it is printed and counts the numbers that did not point at what they name. The own lines carry a tag.
function follow(text, places, m, { takeF = false, beside = false, ours = new Set() } = {}) {
  const rows = text.split('\n');
  const isS = (l) => blanks(l) === blanks(m.start), isE = (l) => blanks(l) === blanks(m.end), isM = (l) => isS(l) || isE(l);
  const mine = (l) => l !== undefined && !isM(l) && ours.has(l.trim());
  const taken = [];
  let wrong = 0;
  for (const p of places) {
    const i = p.a - 1, j = p.b - 1;
    if (!(p.b ? isS(rows[i]) && isE(rows[j]) : p.kind === 'F' ? (rows[i] ?? '').includes(m.start) : isM(rows[i]))) wrong++;
    if (p.kind === 'F') {
      if (takeF) { taken.push(...tagsOf(rows[i] ?? '')); rows.splice(i, 1); }
    } else if (p.kind === 'D') {
      let from = i, to = i + 1;
      if (beside) { while (mine(rows[from - 1])) from--; while (mine(rows[to])) to++; }
      rows.splice(from, to - from);
    } else {
      const own = rows.slice(i + 1, j).filter((l) => tagsOf(l).length);
      if (p.kind === 'A') rows.splice(i + 1, j - i, rows[j], ...own);
      else rows.splice(i, j - i + 1, ...own);
    }
  }
  return { text: rows.join('\n'), wrong, taken };
}

const ROW1 = '# COALMINE:START\nown 1;\nsee # COALMINE:START own 2;\nown 3;\n# COALMINE:END\nown 4;\n';
test('row 1: a line that holds START inside a kept pair is not told apart: the pair is the one line', () => {
  const got = uninstallText(ROW1, H);
  assert.equal(kinds(got.places), 'C1-5');
  assert.equal(got.text, ROW1);
});

test('row 2: an edited section joined to the end of an own line inside a kept pair is not told apart', () => {
  const l = OURS.split('\n');
  const edited = [l[0], l[1], 'own 9;', ...l.slice(2)].join('\n');
  const file = '# COALMINE:START\nown 1;\nown 2; ' + edited + '\nown 3;\n# COALMINE:END\n';
  const end = 2 + edited.split('\n').length;
  assert.equal(kinds(uninstallText(file, H).places), `D${end + 2} C1-${end}`);
});

test('row 3: row 1 followed by the number alone, line by line as printed, keeps every own line, and the next run names the line with its number then', () => {
  const first = uninstallText(ROW1, H);
  const done = follow(first.text, first.places, H, { takeF: true });
  assert.equal(done.wrong, 0);
  assert.deepEqual(tagsOf(done.text).sort(), tagsOf(ROW1).sort());
  assert.equal(kinds(uninstallText(done.text, H).places), 'F2');
});

test('row 4: pairs, lone markers and lines with START are one list, the highest line number first', () => {
  const file = ['see # COALMINE:START', '# COALMINE:START', 'see # COALMINE:START', 'own 1;', '# COALMINE:END', '# COALMINE:START',
    'see # COALMINE:START', '# COALMINE:START', 'own 2;', '# COALMINE:END', ''].join('\n');
  const got = uninstallText(file, H);
  assert.equal(kinds(got.places), 'C8-10 F7 D6 C2-5 F1');
  const done = follow(got.text, got.places, H);
  assert.equal(done.wrong, 0);
  assert.deepEqual(tagsOf(done.text).sort(), tagsOf(file).sort());
});

test('row 5: a line with START right above a kept pair and one right below it are both told', () => {
  const file = 'see # COALMINE:START\n# COALMINE:START\nown 1;\n# COALMINE:END\nsee # COALMINE:START\n';
  assert.equal(kinds(uninstallText(file, H).places), 'F5 C2-4 F1');
});

// Row 7: random files of every mixture of marks, both marker kinds, LF and CRLF, from a fixed seed.
const SEED = 90210, FILES = 200;
const KINDS = ['platform-configs/clinerules.template', 'platform-configs/windsurf.md.template'].map((tpl) => {
  const whole = fs.readFileSync(path.join(HERE, '..', '..', tpl), 'utf8').replace(/\r\n/g, '\n').trim();
  const m = whole.includes(H.start) ? H : marksOf(whole);
  const block = whole.slice(whole.indexOf(m.start), whole.indexOf(m.end) + m.end.length);
  const texts = [...LIST.map((r) => r.text).filter((s) => marksOf(s).start === m.start), block];
  return { m, block, whole, texts, ours: new Set(texts.flatMap((s) => s.split('\n').map((x) => x.trim()))) };
});
function randomFiles() {
  let seed = SEED, n = 0;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 8) / 0x7fffff;
  const pick = (a) => a[Math.min(a.length - 1, Math.floor(rnd() * a.length))];
  return Array.from({ length: FILES }, () => {
    const k = pick(KINDS), { start: S, end: E } = k.m;
    const piece = () => {
      const b = pick(k.texts), w = b.split('\n'), o = `own ${++n};`, ed = [...w.slice(0, 2), o, ...w.slice(2)].join('\n');
      return pick([() => o, () => o, () => '', () => S, () => E, () => `see ${S} ${o}`, () => o + ' ' + ed, () => b, () => ed, () => ed,
        () => w.slice(0, -1).join('\n'), () => `${S}\n${o}\n${E}`, () => `${b} ${S}`, () => `${b} ${ed}`, () => `${o} ${b}`])();
    };
    const text = Array.from({ length: 1 + Math.floor(rnd() * 6) }, piece).join('\n') + '\n';
    return { ...k, text: rnd() < 0.5 ? text : text.replace(/\n/g, '\r\n') };
  });
}
// Each file, uninstall and install, the follower that takes a line F and the one that leaves it, the one that also takes the
// lines of ours beside a lone marker and the one that does not; run again until no A, C or D is printed, four times at most.
function walkAll(turned) {
  const total = { walks: 0, places: 0, wrong: 0, lost: 0, unended: 0 };
  for (const f of randomFiles()) {
    const commands = [(t) => uninstallText(t, f.m), (t) => installText(t, { ...f.m, block: f.block, whole: f.whole })];
    for (const command of commands) for (const takeF of [false, true]) for (const beside of [false, true]) {
      let got = command(f.text), text = got.text, runs = 0;
      const taken = new Set();
      for (;;) {
        total.places += got.places.length;
        const done = follow(text, turned ? [...got.places].reverse() : got.places, f.m, { takeF, beside, ours: f.ours });
        total.wrong += done.wrong;
        done.taken.forEach((t) => taken.add(t));
        text = done.text;
        if (!got.places.some((p) => p.kind !== 'F')) break;
        if (++runs > 4) { total.unended++; break; }
        got = command(text);
        text = got.text;
      }
      const left = new Set(tagsOf(text));
      total.walks++;
      total.lost += tagsOf(f.text).filter((t) => !left.has(t) && !taken.has(t)).length;
    }
  }
  return total;
}

test(`row 7: ${FILES} random files from seed ${SEED}, followed by the number alone: each number is right, it ends, no own line goes`, () => {
  const got = walkAll(false);
  assert.ok(got.places > FILES, JSON.stringify(got));
  assert.deepEqual({ wrong: got.wrong, lost: got.lost, unended: got.unended }, { wrong: 0, lost: 0, unended: 0 }, `seed ${SEED}, ${FILES} files, ${JSON.stringify(got)}`);
});

test(`row 7 control: the same ${FILES} files followed in the turned order lose own lines`, () => {
  const got = walkAll(true);
  assert.ok(got.lost > 0 && got.wrong > 0, `seed ${SEED}, ${FILES} files, ${JSON.stringify(got)}`);
});
