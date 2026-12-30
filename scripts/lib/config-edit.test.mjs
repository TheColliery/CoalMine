// config-edit.mjs changes one setting of a JSON-with-comments text where it stands. Every cell here compares whole texts, byte for
// byte: the text before and the text after are equal but for the value set, the name renamed, or the one line added.
// The random files are drawn with a fixed seed; the expected text is built by the generator itself, never by the module under test,
// and the same checker is shown to fail on three planted faults.
// Zero-dep (node:test + built-ins); no clock decides a cell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as edit from './config-edit.mjs';
import { stripJsonc } from './jsonc.mjs';

const BOM = String.fromCharCode(0xfeff);
const EOLS = [['LF', '\n'], ['CRLF', '\r\n']];
const lines = (eol, ...all) => all.join(eol);
const parse = (text) => JSON.parse(stripJsonc(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));

// The words around a setting. Each case names the file, the file after `a` is set to 2, and the file after `b` is added.
const WORDS = [
  ['a line comment on its own line',
    ['{', '  // about a', '  "a": 1', '}', ''],
    ['{', '  // about a', '  "a": 2', '}', ''],
    ['{', '  // about a', '  "a": 1,', '  "b": true', '}', '']],
  ['a block comment over lines',
    ['{', '  /* about a', '     and more */', '  "a": 1', '}', ''],
    ['{', '  /* about a', '     and more */', '  "a": 2', '}', ''],
    ['{', '  /* about a', '     and more */', '  "a": 1,', '  "b": true', '}', '']],
  ['a comment behind the value itself',
    ['{', '  "a": 1 /* one */,', '  "c": 3', '}', ''],
    ['{', '  "a": 2 /* one */,', '  "c": 3', '}', ''],
    ['{', '  "a": 1 /* one */,', '  "c": 3,', '  "b": true', '}', '']],
  ['a comment behind the last value',
    ['{', '  "a": 1 // one, two', '}', ''],
    ['{', '  "a": 2 // one, two', '}', ''],
    ['{', '  "a": 1, // one, two', '  "b": true', '}', '']],
  ['a comment after the last setting, before the brace',
    ['{', '  "a": 1', '  // the end of it', '}', ''],
    ['{', '  "a": 2', '  // the end of it', '}', ''],
    ['{', '  "a": 1,', '  // the end of it', '  "b": true', '}', '']],
  ['a comment outside the braces',
    ['// head "a": 9 }', '{', '  "a": 1', '}', '/* tail { */', ''],
    ['// head "a": 9 }', '{', '  "a": 2', '}', '/* tail { */', ''],
    ['// head "a": 9 }', '{', '  "a": 1,', '  "b": true', '}', '/* tail { */', '']],
];
for (const [name, before, set, added] of WORDS) {
  for (const [label, eol] of EOLS) {
    test(`${name}, ${label}: a value is set and every other byte stays`, () => {
      assert.equal(edit.setKeyInText(lines(eol, ...before), 'a', '2'), lines(eol, ...set));
    });
    test(`${name}, ${label}: a setting not there yet is added as the last`, () => {
      assert.equal(edit.addKeyInText(lines(eol, ...before), 'b', 'true'), lines(eol, ...added));
    });
  }
}

// The shapes with no usual place for a new line.
const ADDING = [
  ['an empty object', '{}', '{ "b": 2 }'],
  ['an empty object with a blank in it', '{ }\n', '{ "b": 2 }\n'],
  ['one line', '{ "a": 1 }', '{ "a": 1, "b": 2 }'],
  ['one line with no blanks', '{"a":1}', '{"a":1, "b": 2}'],
  ['one line with a comment behind the value', '{ "a": 1 /* c */ }', '{ "a": 1, /* c */ "b": 2 }'],
  ['one line with a comment and no setting', '{ /* c */ }', '{ /* c */ "b": 2 }'],
  ['an indented brace', '  {\n    "a": 1\n  }\n', '  {\n    "a": 1,\n    "b": 2\n  }\n'],
  ['comments only', '{\n  // nothing yet\n}\n', '{\n  // nothing yet\n  "b": 2\n}\n'],
  ['mixed line ends, the last setting on a CRLF line', '{\n  "c": 0,\r\n  "a": 1\r\n}\n', '{\n  "c": 0,\r\n  "a": 1,\r\n  "b": 2\r\n}\n'],
  ['mixed line ends, the last setting on an LF line', '{\r\n  "a": 1\n}\r\n', '{\r\n  "a": 1,\n  "b": 2\n}\r\n'],
  ['a brace behind the last value', '{\n  "a": 1}\n', '{\n  "a": 1,\n  "b": 2\n}\n'],
  ['a brace behind a comment', '{\n  "a": 1\n  /* c */ }\n', '{\n  "a": 1,\n  /* c */ \n  "b": 2\n}\n'],
  ['a brace on the line of the only setting', '{ "c": 0,\n  "a": 1 }\n', '{ "c": 0,\n  "a": 1, \n  "b": 2\n}\n'],
  ['no setting begins a line', '{ "a": 1\n}\n', '{ "a": 1,\n  "b": 2\n}\n'],
  ['tabs', '{\n\t"a": 1\n}\n', '{\n\t"a": 1,\n\t"b": 2\n}\n'],
  ['the mark at the head', `${BOM}{\n  "a": 1\n}\n`, `${BOM}{\n  "a": 1,\n  "b": 2\n}\n`],
];
for (const [name, before, added] of ADDING) {
  test(`${name}: the new setting goes in by the bytes`, () => {
    assert.equal(edit.addKeyInText(before, 'b', '2'), added);
  });
}
test('a list added to an object of one line stays on that line', () => {
  assert.equal(edit.addKeyInText('{ "a": 1 }', 'b', JSON.stringify(['x', 'y'], null, 2)), '{ "a": 1, "b": ["x","y"] }');
});
test('a name that stands already is not added a second time', () => {
  assert.throws(() => edit.addKeyInText('{ "a": 1 }', 'a', '2'), /stands already/);
});
test('a text whose root is not an object is not added to', () => {
  for (const text of ['[1]', '"a"', '{ "a": 1', '']) assert.throws(() => edit.addKeyInText(text, 'b', '2'), /no object|SyntaxError|JSON/, text);
});

// The right one of the names that look alike.
test('a name inside a string, inside a comment and in a nested object is passed over', () => {
  const before = '{\n  "s": "\\"a\\": 9, // no }",\n  // "a": 8\n  "n": { "a": 7 },\n  "a": 1\n}\n';
  assert.equal(edit.setKeyInText(before, 'a', '2'), before.replace('"a": 1', '"a": 2'));
});
test('a name written with an escape is that name', () => {
  const before = '{\n  "\\u0061": 1\n}\n';
  assert.equal(edit.setKeyInText(before, 'a', '2'), '{\n  "\\u0061": 2\n}\n');
});
test('of two equal names the last is set and both stay', () => {
  assert.equal(edit.setKeyInText('{ "a": 1, "c": 0, "a": 3 }', 'a', '2'), '{ "a": 1, "c": 0, "a": 2 }');
});
test('a name that does not stand there answers null', () => {
  assert.equal(edit.setKeyInText('{ "c": { "a": 1 } }', 'a', '2'), null);
});

// A value that would not be in force is not handed back.
test('the check throws where the value in force is not the one asked, or the text does not parse', () => {
  assert.throws(() => edit.assertEffective('{ "a": 2, "a": 1 }', 'a', '2'), /did not take effect/);
  assert.throws(() => edit.assertEffective('{ "c": 1 }', 'a', '2'), /did not take effect/);
  assert.throws(() => edit.assertEffective('{ "a": 2, }', 'a', '2'), SyntaxError);
  assert.doesNotThrow(() => edit.assertEffective(`${BOM}{ "a": [1, /* c */ 2] }`, 'a', '[1,2]'));
});
test('an edit of a text that does not parse throws instead of answering', () => {
  assert.throws(() => edit.setKeyInText('{ "a": 1, }', 'a', '2'), SyntaxError);
  assert.throws(() => edit.addKeyInText('{ "a": 1, }', 'b', '2'), SyntaxError);
  assert.throws(() => edit.renameKeyInText('{ "a": 1, }', 'a', 'b'), SyntaxError);
});

// A value of more than one line takes the setting's own indent and the file's line end.
test('a list under four blanks in a CRLF file keeps the indent and the line ends', () => {
  const before = '{\r\n    "c": 0,\r\n    "a": ["x"]\r\n}\r\n';
  const list = JSON.stringify(['y', 'z'], null, 2);
  assert.equal(edit.setKeyInText(before, 'a', list), '{\r\n    "c": 0,\r\n    "a": [\r\n      "y",\r\n      "z"\r\n    ]\r\n}\r\n');
  assert.equal(edit.addKeyInText(before, 'b', list), '{\r\n    "c": 0,\r\n    "a": ["x"],\r\n    "b": [\r\n      "y",\r\n      "z"\r\n    ]\r\n}\r\n');
});

test('each setting is found with the place of its name and of its value', () => {
  const text = `${BOM}{ "a" : [1], /* x */ "b":"}" }`;
  assert.deepEqual(edit.findTopLevelProps(text).map((p) => [p.key, text.slice(p.keyStart, p.keyEnd), text.slice(p.start, p.end)]), [['a', '"a"', '[1]'], ['b', '"b"', '"}"']]);
});
test('a rename changes the names alone, every one of them, and the value in force does not move', () => {
  const before = '{\n  "old": 1, // first\n  "c": 0,\n  "old": 2 // last\n}\n';
  assert.equal(edit.renameKeyInText(before, 'old', 'new'), '{\n  "new": 1, // first\n  "c": 0,\n  "new": 2 // last\n}\n');
  assert.equal(edit.renameKeyInText(before, 'absent', 'new'), null);
});
test('a comment inside the value in force of the name is seen, and no other comment is', () => {
  assert.equal(edit.valueHoldsComment('{ "a": [1, // one\n 2] }', 'a'), true);
  assert.equal(edit.valueHoldsComment('{ "a": { /* x */ }, "a": [] }', 'a'), false);
  assert.equal(edit.valueHoldsComment('{ "a": ["//", "/*"] /* behind */, "b": [/* b */] }', 'a'), false);
  assert.equal(edit.valueHoldsComment('{ "c": 1 }', 'a'), false);
});
test('the work grows with the text and no faster', () => {
  const steps = (n) => {
    const counter = { steps: 0 };
    edit.findTopLevelProps(`{${' \n'.repeat(n)}/* ${'*'.repeat(n)} */ "a": [${'"[",'.repeat(n)}0] }`, counter);
    return counter.steps;
  };
  assert.ok(steps(4000) < 2.2 * steps(2000), `${steps(4000)} against ${steps(2000)}`);
});

// A file is built from parts; the generator writes the file and, from the same parts, the file that must come out.
const SEED = 65110;
const FILES = 1500;
function rng(seed) {
  let s = seed >>> 0;
  return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
}
function draw(r) {
  const pick = (all) => all[r(all.length)];
  const some = () => r(3) === 0;
  const oneLine = r(5) === 0;
  const mixed = r(5) === 0;
  const fileEol = pick(['\n', '\r\n']);
  const eol = () => (mixed ? pick(['\n', '\r\n']) : fileEol);
  const indent = pick(['  ', '    ', '\t', '']);
  const brace = pick(['', '  ']);
  const bom = some() ? BOM : '';
  const note = () => pick(['// n "k1": 0 }', '/* n, */', '/* { "old": 1 */']);
  const inline = () => pick(['/* n */', '/* "k1": [ */']);
  const names = [];
  const count = r(5);
  for (let i = 0; i < count; i++) names.push(pick(['k1', 'k2', 'old', 'old', 'deep']));
  const value = () => pick(['1', 'true', '"a // b }"', '[]', '["x"]', oneLine ? '[1, /* in */ 2]' : '[\n1, // in\n2\n]', '{ "k1": 3, "old": 4 }']);
  const props = names.map((key) => ({ key, written: key === 'k1' && some() ? '"\\u006b1"' : JSON.stringify(key), text: value(), eol: eol() }));
  // the file: parts[] holds each byte run; a setting's name and value are parts of their own
  const parts = [];
  const push = (text, tag) => parts.push({ text, tag });
  push(bom);
  if (some()) push(`${note()}${eol()}`);
  push(brace);
  push('{');
  if (oneLine) {
    props.forEach((p, i) => {
      push(' ');
      if (some()) push(`${inline()} `);
      p.indent = brace;
      push(p.written, `name${i}`);
      push(': ');
      push(p.text, `value${i}`);
      push(i < props.length - 1 ? ',' : '', `comma${i}`);
      if (some()) push(` ${inline()}`);
    });
    if (props.length) push(' ');
  } else {
    push(eol());
    props.forEach((p, i) => {
      if (some()) push(`${indent}${note()}${eol()}`);
      p.indent = indent;
      push(indent);
      push(p.written, `name${i}`);
      push(': ');
      p.text = p.text.split('\n').join(`${p.eol}${indent}`);
      push(p.text, `value${i}`);
      push(i < props.length - 1 ? ',' : '', `comma${i}`);
      if (some()) push(` ${note()}`);
      push(p.eol);
    });
    if (some()) push(`${indent}${note()}${eol()}`);
    push(brace);
  }
  push('}');
  if (some()) push(`${eol()}${note()}`);
  if (r(2)) push(eol());
  return { parts, props, oneLine, indent: props.length ? indent : '  ' };
}
const join = (parts) => parts.map((p) => p.text).join('');
const replaced = (parts, changes) => parts.map((p) => (p.tag in changes ? { ...p, text: changes[p.tag] } : p));

// One drawn file, three acts. Returns the names of the acts whose text is not the expected one.
function judge(file, ops) {
  const { parts, props, oneLine } = file;
  const before = join(parts);
  const wrong = [];
  const list = '[\n  "y",\n  "z"\n]';
  const tried = (name, run, want) => { try { if (run() !== want) wrong.push(name); } catch { wrong.push(name); } };
  // set: the last of the name, the value alone
  for (const key of new Set(props.map((p) => p.key))) {
    const i = props.map((p) => p.key).lastIndexOf(key);
    const json = list.split('\n').join(`${props[i].eol}${props[i].indent}`);
    // in a one-line file the line of the setting ends where the text after the brace ends it
    const lineEol = oneLine ? (/\r\n|\n/.exec(before.slice(join(parts.slice(0, parts.findIndex((p) => p.text === '{'))).length))?.[0] ?? /\r\n|\n/.exec(before)?.[0] ?? '\n') : props[i].eol;
    const oneLineJson = list.split('\n').join(`${lineEol}${props[i].indent}`);
    tried('set', () => ops.setKeyInText(before, key, list), join(replaced(parts, { [`value${i}`]: oneLine ? oneLineJson : json })));
  }
  // rename: every one of the old name, the name alone
  const old = Object.fromEntries(props.map((p, i) => [`name${i}`, '"new"']).filter((_, i) => props[i].key === 'old'));
  tried('rename', () => ops.renameKeyInText(before, 'old', 'new'), Object.keys(old).length ? join(replaced(parts, old)) : null);
  // add: one comma behind the last value, one setting before the brace
  const comma = props.length ? { [`comma${props.length - 1}`]: ',' } : {};
  const after = replaced(parts, comma);
  const head = join(after);
  const braceAt = after.slice(0, after.findLastIndex((p) => p.text === '}')).reduce((n, p) => n + p.text.length, 0);
  let want;
  if (oneLine) {
    let at = braceAt;
    while (head[at - 1] === ' ') at--;
    want = `${head.slice(0, at)} "add": 2${!props.length && head[at] === '}' ? ' ' : ''}${head.slice(at)}`;
  } else {
    const last = props.at(-1);
    const end = last ? last.eol : (/\r\n|\n/.exec(head.slice(braceAt))?.[0] ?? head.slice(0, braceAt).match(/\r\n|\n/g).at(-1));
    const start = head.lastIndexOf('\n', braceAt - 1) + 1;
    want = `${head.slice(0, start)}${file.indent}"add": 2${end}${head.slice(start)}`;
  }
  tried('add', () => ops.addKeyInText(before, 'add', '2'), want);
  return wrong;
}
function sweep(ops) {
  const r = rng(SEED);
  const failed = { set: 0, add: 0, rename: 0 };
  for (let n = 0; n < FILES; n++) {
    const file = draw(r);
    parse(join(file.parts)); // the generator writes only files that read
    for (const act of judge(file, ops)) failed[act]++;
  }
  return failed;
}

// The three planted faults, each the module's own answer spoiled the way a plausible slip would spoil it.
const FAULTS = {
  'the comma behind the comment': { ...edit, addKeyInText: (text, key, json) => {
    const out = edit.addKeyInText(text, key, json);
    return out.replace(/,( (?:\/\/[^\r\n]*|\/\*.*?\*\/))(?=\r?\n)/, '$1,');
  } },
  'the last of two old names renamed alone': { ...edit, renameKeyInText: (text, from, to) => {
    const hit = edit.findTopLevelProps(text).filter((p) => p.key === from).at(-1);
    return hit ? `${text.slice(0, hit.keyStart)}${JSON.stringify(to)}${text.slice(hit.keyEnd)}` : null;
  } },
  'the new line right before the brace character': { ...edit, addKeyInText: (text, key, json) => {
    const out = edit.addKeyInText(text, key, json);
    return out.replace(/([ \t]+)("add": 2\r?\n)([ \t]+)\}/, '$3$1$2}');
  } },
};
test('random files, only the value set, the name renamed or the line added differs; three planted faults are seen', (t) => {
  const real = sweep(edit);
  const planted = Object.entries(FAULTS).map(([name, ops]) => [name, Object.values(sweep(ops)).reduce((a, b) => a + b, 0)]);
  const said = `seed ${SEED}, ${FILES} files; failed ${JSON.stringify(real)}; planted faults seen ${JSON.stringify(Object.fromEntries(planted))}`;
  t.diagnostic(said);
  assert.deepEqual(real, { set: 0, add: 0, rename: 0 }, said);
  for (const [name, seen] of planted) assert.ok(seen > 0, `${name} was not seen: ${said}`);
});

test('adding a setting where many share one line grows with the text and no faster', () => {
  const steps = (n) => {
    const counter = { steps: 0 };
    edit.addKeyInText(`{${Array.from({ length: n }, (_, i) => `"k${i}":1`).join(',')}\n}`, 'zz', '2', counter);
    return counter.steps;
  };
  const [small, large] = [steps(2000), steps(4000)];
  assert.ok(large < 2.2 * small, `${large} steps against ${small}`);
});
test('a file with no setting, or with its last one on the last line, keeps its CRLF', () => {
  assert.equal(edit.addKeyInText('{\r\n  // x\r\n}\r\n', 'b', '2'), '{\r\n  // x\r\n  "b": 2\r\n}\r\n');
  assert.equal(edit.addKeyInText('{\r\n  "a": 1 }', 'b', '2'), '{\r\n  "a": 1, \r\n  "b": 2\r\n}');
});
test('a comment only in the last of two values of a name is seen', () => {
  assert.equal(edit.valueHoldsComment('{ "a": [], "a": [1 /* x */] }', 'a'), true);
});
test('a bracket in a comment inside a value does not end the value', () => {
  assert.equal(edit.setKeyInText('{ "a": [1 /* ] } */], "c": 1 }', 'a', '2'), '{ "a": 2, "c": 1 }');
});
test('the new line takes the indent of the last setting that begins a line', () => {
  assert.equal(edit.addKeyInText('{\n    "a": 1,\n  "c": 2\n}', 'b', '3'), '{\n    "a": 1,\n  "c": 2,\n  "b": 3\n}');
});
test('only a comment inside the value in force is seen', () => {
  assert.equal(edit.valueHoldsComment('{ "a": [1 /* x */], "a": [] }', 'a'), false);
  assert.equal(edit.valueHoldsComment('{ "a": [], "a": [1 /* x */] }', 'a'), true);
  assert.equal(edit.valueHoldsComment('{ "a": [/* x */], "a": [/* y */] }', 'a'), true);
});
test('under an old name and its new one, the value in force of each is asked', () => {
  const text = '{ "old": [1 /* x */], "new": [2 /* y */], "old": [], "new": [] }';
  assert.equal(edit.valueHoldsComment(text, 'old'), false);
  assert.equal(edit.valueHoldsComment(text, 'new'), false);
  assert.equal(edit.valueHoldsComment(edit.renameKeyInText('{ "old": [1 /* x */], "old": [] }', 'old', 'new'), 'new'), false);
});
for (const value of ['-0', '1e999', '-1e999', '[-0, 1]', '[1e999]', '[-1e999]']) {
  test(`${value} under an old name is renamed, every other byte kept`, () => {
    const before = `{\n  // kept\n  "old": ${value}, // and this\n  "c": 0\n}\n`;
    assert.equal(edit.renameKeyInText(before, 'old', 'new'), before.replace('"old"', '"new"'));
  });
}
for (const value of ['-0', '1e999']) {
  test(`${value} as the last of two values of an old name is renamed with the other`, () => {
    assert.equal(edit.renameKeyInText(`{ "old": 1, "old": ${value} }\n`, 'old', 'new'), `{ "new": 1, "new": ${value} }\n`);
  });
}
