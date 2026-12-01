// r30a c157 item 2 (R-045, R-046; powershell/runtime.md #Requires and the ASCII-or-BOM rule): each shipped .ps1 under alt/powershell
// starts with `#Requires -Version 5.1` as its first code line (outside the ps-config region, which build-plugin syncs), and holds only
// ASCII bytes, or starts with the UTF-8 BOM. Windows PowerShell 5.1 reads a BOM-less file as the ANSI code page, so a non-ASCII em
// dash in a comment is decoded as mojibake there; the floor is the whole file, not the one line the reader happened to see.
// The synced fragment (hooks/_shared/ps-config.ps1) is checked for ASCII too: its bytes land in the two shipped files.
// Zero-dep (node:test + built-ins); no clock, no network, no child process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHIPPED = ['alt/powershell/rot-canary-stop.ps1', 'alt/powershell/rot-canary-touch.ps1'];
const FRAGMENT = 'hooks/_shared/ps-config.ps1';
const REQUIRES = '#Requires -Version 5.1';
const BOM = [0xef, 0xbb, 0xbf];

function bytesOf(rel) {
  return fs.readFileSync(path.join(repo, rel));
}

function firstLine(buf) {
  const start = buf.length >= 3 && BOM.every((b, i) => buf[i] === b) ? 3 : 0;
  const text = buf.subarray(start).toString('utf8');
  return text.split('\n').map((l) => l.replace(/\r$/, '')).find((l) => l.trim() !== '') ?? '';
}

function nonAsciiLines(buf) {
  const lines = [];
  let line = 1;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) line++;
    else if (buf[i] >= 0x80) { lines.push(line); while (i + 1 < buf.length && buf[i + 1] !== 0x0a) i++; }
  }
  return [...new Set(lines)];
}

for (const rel of SHIPPED) {
  test(`${rel}: the first code line is #Requires -Version 5.1, so a 5.1 host refuses an older one at once`, () => {
    const got = firstLine(bytesOf(rel));
    assert.equal(got, REQUIRES, `first code line is ${JSON.stringify(got)}`);
  });

  test(`${rel}: every byte is below 0x80, or the file starts with the UTF-8 BOM (EF BB BF)`, () => {
    const buf = bytesOf(rel);
    const hasBom = buf.length >= 3 && BOM.every((b, i) => buf[i] === b);
    const lines = nonAsciiLines(buf);
    assert.ok(hasBom || lines.length === 0, `no BOM, and non-ASCII bytes on line(s) ${lines.join(', ')}`);
  });
}

test(`${FRAGMENT}: its bytes are below 0x80 (they are synced into the two shipped files)`, () => {
  const lines = nonAsciiLines(bytesOf(FRAGMENT));
  assert.deepEqual(lines, [], `non-ASCII bytes on line(s) ${lines.join(', ')}`);
});

// Positive control: the reader really flags a non-ASCII byte, and reports its line.
test('the ASCII reader flags a non-ASCII byte on its own line (control)', () => {
  assert.deepEqual(nonAsciiLines(Buffer.from('a\n# — x\nb\n', 'utf8')), [2]);
  assert.deepEqual(nonAsciiLines(Buffer.from('ok\n', 'utf8')), []);
});
