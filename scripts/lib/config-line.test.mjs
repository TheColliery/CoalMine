// The shared config-reads line says which keys are read from the global config only, in every copy the room ships.
// Zero-dep (node:test). Reads the live tree and never writes it. Red until the header's wording is in the tree.
// Code comments in hooks/ and alt/ are outside this pin on purpose: their wording goes to the chief first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadShared, renderSkillMd } from './render.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NEW = 'and `disabledCanaries` union-merges (a project adds, never drops); `scanExcludePaths` comes from the global config only.';
const OLD = '`scanExcludePaths`/`disabledCanaries` union-merge (a project adds, never drops)';
const CUT = 'A bare project read is ABSENT on a machine configured only globally, so it silently yields defaults.';
const count = (text, needle) => text.split(needle).length - 1;
const configLine = (text) => text.split('\n').find((l) => l.startsWith('**Config reads')) ?? '';

const SOURCES = ['skills/_shared/language-header.md', 'commands/stats.md', 'commands/update.md'].map((p) => path.join(repo, p));
const SHIPPED = [
  ...fs.readdirSync(path.join(repo, 'plugin', 'skills')).filter((n) => fs.existsSync(path.join(repo, 'plugin', 'skills', n, 'SKILL.md')))
    .map((n) => path.join(repo, 'plugin', 'skills', n, 'SKILL.md')),
  path.join(repo, 'plugin', 'commands', 'stats.md'),
  path.join(repo, 'plugin', 'commands', 'update.md'),
];

// (e) walks the live tree for every text file a user or an agent reads that names the key. Plain fs reads, sorted with the
// default comparator, no git spawn.
const TEXT_ROOTS = ['platform-configs', 'skills', 'commands', path.join('plugin', 'skills'), path.join('plugin', 'commands')];
const TEXT_FILES = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md'];
const KEY = 'scanExcludePaths';
const PC = path.join(repo, 'platform-configs');
const rel = (f) => path.relative(repo, f);

function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const TEXT_SET = (() => {
  const files = [];
  for (const r of TEXT_ROOTS) {
    const d = path.join(repo, r);
    if (fs.existsSync(d)) files.push(...walk(d));
  }
  for (const f of TEXT_FILES) files.push(path.join(repo, f));
  return files
    .filter((f) => fs.existsSync(f))
    .map((f) => ({ file: f, text: fs.readFileSync(f, 'utf8') }))
    .filter((e) => e.text.includes(KEY))
    .map((e) => e.file)
    .sort();
})();
const text = (f) => fs.readFileSync(f, 'utf8');

test('(a) the three sources hold the new sentence once, the old clause never, and an identical config-reads line', () => {
  const texts = SOURCES.map((f) => fs.readFileSync(f, 'utf8'));
  texts.forEach((t, i) => {
    assert.equal(count(t, NEW), 1, `${path.basename(SOURCES[i])} holds the new sentence once`);
    assert.equal(count(t, OLD), 0, `${path.basename(SOURCES[i])} holds the old clause zero times`);
  });
  const lines = texts.map(configLine);
  assert.ok(lines[0].length > 0, 'the config-reads line is present');
  assert.equal(lines[1], lines[0], 'commands/stats.md carries the same config-reads line');
  assert.equal(lines[2], lines[0], 'commands/update.md carries the same config-reads line');
});

test('(b) every SKILL.md that carries the shared language header renders the new sentence once and the old clause never', () => {
  const sh = loadShared(path.join(repo, 'skills', '_shared'));
  const skillsDir = path.join(repo, 'skills');
  let marked = 0;
  for (const name of fs.readdirSync(skillsDir).filter((n) => !n.startsWith('_'))) {
    const file = path.join(skillsDir, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    if (!fs.readFileSync(file, 'utf8').includes('<!-- SHARED:LANGUAGE_HEADER -->')) continue;
    marked += 1;
    const out = renderSkillMd(path.join(skillsDir, name), sh);
    assert.equal(count(out, NEW), 1, `${name} renders the new sentence once`);
    assert.equal(count(out, OLD), 0, `${name} renders the old clause zero times`);
  }
  assert.ok(marked > 0, 'the live tree has at least one marker-bearing skill');
});

test('(c) every shipped skill and command copy holds the new sentence once and the old clause never', () => {
  assert.equal(SHIPPED.length, 11, 'the shipped copies are the nine skills and the two commands');
  for (const f of SHIPPED) {
    const t = fs.readFileSync(f, 'utf8');
    assert.equal(count(t, NEW), 1, `${path.relative(repo, f)} holds the new sentence once`);
    assert.equal(count(t, OLD), 0, `${path.relative(repo, f)} holds the old clause zero times`);
  }
});

test('(d) the removed bare-read sentence is in none of the sources or the shipped copies', () => {
  for (const f of [...SOURCES, ...SHIPPED]) {
    assert.equal(count(fs.readFileSync(f, 'utf8'), CUT), 0, `${path.relative(repo, f)} does not carry the bare-read sentence`);
  }
});

const OLD_MERGE_PHRASINGS = [
  /scanExcludePaths`?\/`?disabledCanaries`? union-merge/,
  /Global \+ project layers UNION/,
  /project may only ADD exclusions/,
];

test('(e1) the derived set holds every platform-configs file that names the key, and it is not empty', () => {
  const direct = fs.readdirSync(PC)
    .map((n) => path.join(PC, n))
    .filter((f) => fs.statSync(f).isFile() && text(f).includes(KEY));
  assert.ok(direct.length >= 5, `${direct.length} platform-configs files name ${KEY}; at least 5 expected`);
  for (const f of direct) assert.ok(TEXT_SET.includes(f), `${rel(f)} is in the derived set`);
  assert.ok(TEXT_SET.length > 0, 'the derived set is not empty');
});

test('(e2) no shipped template or doc says a project scanExcludePaths list is merged', () => {
  for (const f of TEXT_SET) {
    const t = text(f);
    for (const re of OLD_MERGE_PHRASINGS) assert.doesNotMatch(t, re, `${rel(f)} carries an old merge phrasing (${re})`);
  }
});

const BT_CLAUSE = '`disabledCanaries` union-merges (a project adds, never drops); `scanExcludePaths` comes from the global config only';
const PLAIN_CLAUSE = 'disabledCanaries union-merges (a project adds, never drops); scanExcludePaths comes from the global config only';

test('(e3) every shipped template states once that scanExcludePaths comes from the global config only', () => {
  const templates = TEXT_SET.filter((f) => f.startsWith(PC + path.sep) && f.endsWith('.template'));
  assert.ok(templates.length > 0, 'the derived set holds at least one template');
  for (const f of templates) {
    const n = count(text(f), BT_CLAUSE) + count(text(f), PLAIN_CLAUSE);
    assert.equal(n, 1, `${rel(f)} holds the new clause once, in the backtick form or, where its line has no backticks, plain`);
  }
});

test('(e4) the shipped .coalmine.json says only the list in the global config applies, once', () => {
  const f = path.join(PC, '.coalmine.json');
  assert.equal(count(text(f), 'Only the list in your GLOBAL config'), 1, `${rel(f)} holds the global-only sentence once`);
});
