// The one decoder, run through the file both ways: require (createRequire) and import (ESM). Every row of FORMS must
// give the same answer through both, and that answer must be the row's own.
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FORMS } from './read-text-forms.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(REPO, 'hooks', '_shared', 'read-text.cjs');
const viaRequire = createRequire(import.meta.url)(LIB);
const viaImport = await import(pathToFileURL(LIB).href);

for (const row of FORMS) {
  test(`decodeText: ${row.name}`, () => {
    const a = viaRequire.decodeText(row.bytes, row.cap);
    const b = viaImport.decodeText(row.bytes, row.cap);
    assert.deepStrictEqual(a, row.want, 'through require');
    assert.deepStrictEqual(b, row.want, 'through import');
    assert.deepStrictEqual(a, b, 'require and import give the same answer');
  });
}

test('decodeText: a refusal is a value, never a throw, for a Buffer or a Uint8Array', () => {
  assert.doesNotThrow(() => viaRequire.decodeText(Buffer.from([0xff, 0xfe, 0x00]), 1));
  assert.deepStrictEqual(viaRequire.decodeText(new Uint8Array(0), 0), { text: '', why: null });
});

test('splitLines: CRLF, a lone CR and a lone LF each end a line', () => {
  assert.deepStrictEqual(viaRequire.splitLines('a\r\nb\rc\nd'), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(viaImport.splitLines('a\r\nb\rc\nd'), ['a', 'b', 'c', 'd']);
});

test('splitLines: a text with no line end is one line, and a trailing end leaves an empty last line', () => {
  assert.deepStrictEqual(viaRequire.splitLines('abc'), ['abc']);
  assert.deepStrictEqual(viaRequire.splitLines('a\n'), ['a', '']);
  assert.deepStrictEqual(viaRequire.splitLines(''), ['']);
});

test('a value that is not bytes, or not a text, is the caller\'s mistake and throws', () => {
  assert.throws(() => viaRequire.decodeText(null), TypeError);
  assert.throws(() => viaRequire.decodeText('abc'), TypeError);
  assert.throws(() => viaRequire.splitLines(null), TypeError);
});

test('DECODE_REFUSALS names exactly the four refusals, frozen, the same through both ways', () => {
  assert.deepStrictEqual([...viaRequire.DECODE_REFUSALS], ['too-large', 'utf-16', 'nul-byte', 'not-utf-8']);
  assert.deepStrictEqual([...viaImport.DECODE_REFUSALS], [...viaRequire.DECODE_REFUSALS]);
  assert.ok(Object.isFrozen(viaRequire.DECODE_REFUSALS));
});

// Two copies of one decoder stand here: hooks/_shared/ ships with the plugin, scripts/lib/ serves the scripts copied from the canon. A fix that reached one alone would leave the other behind.
test('the decoder beside the canon scripts is the shipped one, byte for byte', () => {
  assert.ok(fs.readFileSync(LIB).equals(fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'read-text.cjs'))));
});
