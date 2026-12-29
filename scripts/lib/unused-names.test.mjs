// Tests for unused-names.mjs: each planted name is found, each clean piece is quiet, and no file of ours names a thing once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unusedNames, filesOf } from './unused-names.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const T = '`', D = '$';
const cry = { 'an import': "import os from 'node:os';\n", 'one name of an import list': "import { a, lost } from './x.mjs';\na();\n", 'import * as': "import * as lost from './x.mjs';\n", 'import x as lost': "import { a as lost } from './x.mjs';\n", 'an import over two lines': "import {\n  a,\n  lost,\n} from './x.mjs';\na();\n", 'const': 'const lost = 1;\n', 'function': 'function lost() {}\n', 'async function': 'async function lost() {}\n', 'class': 'class Lost {}\n', 'destructured': 'const { a, lost } = f();\na();\n', 'destructured with a new name': 'const { a: lost } = f();\n', 'array pattern': 'const [a, lost] = f();\na();\n', 'inside a function': 'export function f() {\n  const lost = 1;\n  return 2;\n}\n',
  'named only in a comment': 'const lost = 1; // lost\n/* lost */\n', 'named only in a string': "const lost = 1;\nf('lost', \"lost\");\n", 'named only in template text': `const lost = 1;\nf(${T}lost ${D}{f()} lost${T});\n`, 'named only in a regex': 'const lost = 1;\nf(/lost["\'`]/);\n', 'named only as a property': 'const lost = 1;\nf.lost(); g?.lost;\n', 'after a regex with a quote in a class': "const re = /['\"]/;\nre.test(x);\nconst lost = 1;\n", 'after a division': 'const a = b / c / d;\na();\nconst lost = 1;\n' };
const quiet = { 'used in a template': `const a = 1;\nf(${T}x ${D}{a} y${T});\n`, 'used in a template inside a template': `const a = 1;\nf(${T}x ${D}{g(${T}${D}{a}${T})} y${T});\n`, 'used by spread': 'const a = [];\nf(...a);\n', 'shorthand': 'const a = 1;\nf({ a });\n', 'exported': 'export const a = 1;\nexport function b() {}\nexport default class C {}\n', 'exported by a list': 'const a = 1;\nexport { a };\n', 'a function expression': 'x.y = function named() {};\nreturnIt(function other() {});\n', 'an underscore name': 'const _x = 1;\n', 'used in the default of a pattern': 'const d = 1;\nconst { a = d } = f();\na();\n', 'a dynamic import': "const { a } = await import('./x.mjs');\na();\n", 'typeof': 'const a = 1;\nif (typeof a === "x") f();\n', 'code in a string': "f('const lost = 1;');\n", 'a $ name': 'const $a = 1;\nf($a);\n' };

test('each planted name is found, and only the planted name', () => {
  for (const [k, s] of Object.entries(cry)) {
    const u = unusedNames(s).map((x) => x.name.toLowerCase());
    assert.equal(u.length, 1, k + ': ' + JSON.stringify(u));
    assert.ok(['lost', 'os'].includes(u[0]), k + ': ' + u[0]);
  }
});

test('each clean piece is quiet', () => {
  for (const [k, s] of Object.entries(quiet)) assert.deepEqual(unusedNames(s), [], k);
});

test('no file of ours names a thing once and never again', () => {
  const found = [];
  for (const f of filesOf(REPO)) for (const u of unusedNames(fs.readFileSync(f, 'utf8'))) found.push(path.relative(REPO, f).replace(/\\/g, '/') + ':' + u.line + ' ' + u.name);
  assert.deepEqual(found, []);
});

test('a name holding a dollar sign is counted as itself', () => {
  assert.deepEqual(unusedNames('const a$b = 1;\n').map((x) => x.name), ['a$b']);
  assert.deepEqual(unusedNames('const a$b = 1;\nf(a$b);\n'), []);
});

test('a text that is only a #! line with no line end answers with an empty list', () => {
  assert.deepEqual(unusedNames('#!/usr/bin/env node'), []);
});
