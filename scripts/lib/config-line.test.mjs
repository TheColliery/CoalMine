// The shared config-reads line says which keys are read from the global config only, in every copy the room ships.
// Zero-dep (node:test). Reads the live tree and never writes it. Red until the header's wording is in the tree.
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
