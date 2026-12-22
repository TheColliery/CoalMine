// 36a pass 2 (T-36a-2, class 1): no house label in shipped prose or in a quoted string a hook prints, and a code file's
// label-bearing lines may only fall. Controls prove each shape catches its own label and nothing ordinary, and that the allow
// list names real standards only. Zero-dep (node:test + node:assert + the scanner in shipped-labels.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHAPES, COMMENT_ONLY_SHAPES, ALLOW, shapeOf, scanShipped } from './shipped-labels.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// THE RATCHET: each code file's label-bearing line count. A count may only FALL. Raising one is the finding; lowering one, in
// the same change that retires its labels, is the expected move. A file not listed here may hold no label-bearing line.
const RATCHET = {
  'alt/powershell/rot-canary-stop.ps1': 13,
  'alt/powershell/rot-canary-touch.ps1': 12,
  'hooks/_shared/debug-hatch-sweep.js': 1,
  'hooks/_shared/debug-hatch.js': 1,
  'hooks/_shared/markers-append.js': 2,
  'hooks/_shared/markers-write.js': 1,
  'hooks/_shared/markers.js': 2,
  'hooks/_shared/node-config.js': 30,
  'hooks/_shared/ps-config.ps1': 11,
  'hooks/coalmine-conductor.js': 43,
  'hooks/rot-canary-stop.js': 72,
  'hooks/rot-canary-touch.js': 44,
  'plugin/hooks/coalmine-conductor.js': 43,
  'plugin/hooks/rot-canary-stop.js': 72,
  'plugin/hooks/rot-canary-touch.js': 44,
};

// One planted line per shape, which the shape must catch and no other shape may claim first. The review code is a comment-only shape.
const CONTROLS = {
  'queue row': 'see CWK-057 for the clamp',
  'owner card': 'owner card BB-531 covers it',
  'board or campaign number': 'Board #89 decided it',
  'room ticket': 'ticket T-36a-3 is open',
  'CodeRabbit ticket': 'CodeRabbit ticket t422 was pressed',
  'round tag': 'fixed in R14 last round',
  'owner sheet': 'listed on the owner sheet',
  'sheet code': 'sheet row AW-5 says so',
  'review code': 'M1 is the reviewer note',
};

test('36a pass 2: every label shape catches its own planted control', () => {
  for (const [name, text] of Object.entries(CONTROLS)) {
    const isComment = name === 'review code';
    assert.equal(shapeOf(text, isComment), name, `control for "${name}" must be caught as "${name}"`);
  }
  const declared = [...SHAPES, ...COMMENT_ONLY_SHAPES].map((s) => s.name).sort();
  assert.deepEqual(Object.keys(CONTROLS).sort(), declared, 'every declared shape has exactly one control');
});

test('36a pass 2: ordinary prose and the allow-listed standard names are not labels', () => {
  assert.equal(shapeOf('Read the file and return the summary.', false), null);
  assert.equal(shapeOf('Encode the text as UTF-8, not UTF-16, and hash it with SHA-256.', false), null, 'standard names pass');
  assert.equal(shapeOf('Log injection is CWE-117; dates are ISO-8601.', false), null, 'CWE and ISO identifiers pass');
  assert.equal(shapeOf('UTF-8 is not a label, but CWK-057 is', false), 'queue row', 'an allowed token does not hide a real label on the same line');
  for (const a of ALLOW) assert.ok(a.reason.length > 0, 'every allow-list entry names its reason');
});

test('36a pass 2: no house label in shipped prose or in a quoted string a hook prints', () => {
  const { zero } = scanShipped(repo);
  const list = zero.map((z) => `${z.file}:${z.line} [${z.shape}] ${z.text.trim().slice(0, 100)}`).join('\n');
  assert.equal(zero.length, 0, `house labels in shipped prose or code strings:\n${list}`);
});

test('36a pass 2: a code file holds no more label-bearing lines than the ratchet allows', () => {
  const { counts } = scanShipped(repo);
  const over = Object.entries(counts)
    .filter(([file, n]) => n > (RATCHET[file] ?? 0))
    .map(([file, n]) => `${file}: ${n} label-bearing lines, the ratchet allows ${RATCHET[file] ?? 0}`);
  assert.deepEqual(over, [], `the ratchet rose:\n${over.join('\n')}`);
});

test('36a pass 2: the scan catches a label planted in shipped prose and in a quoted code string', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-36a-labels-'));
  try {
    fs.mkdirSync(path.join(dir, 'skills', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'x', 'SKILL.md'), 'Ordinary line.\nSee CWK-057 for the rule.\n');
    fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'hooks', 'h.js'), "const msg = 'see CWK-057';\n// a comment with CWK-057 only\n");
    const { zero, counts } = scanShipped(dir);
    assert.deepEqual(zero.map((z) => `${z.file}:${z.line}`), ['hooks/h.js:1', 'skills/x/SKILL.md:2'], 'walk order: hooks before skills');
    assert.equal(counts['hooks/h.js'], 1, 'the quoted-string line is a zero, so only the comment line counts toward the ratchet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
