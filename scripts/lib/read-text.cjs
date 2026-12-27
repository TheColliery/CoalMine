// One strict text decoder for the hooks and the scripts (CommonJS, builtins only, pure: no file system call).
// Bytes in, a value out: under a cap, no content of a Buffer or Uint8Array makes it throw. A refusal is a value
// the caller must handle (`{ text: null, why }`): `why` is one of DECODE_REFUSALS. Pass a cap: with none, a file
// too long for one string throws. A value that is not bytes throws, so a missing file never reads as a broken one.
// A file is written back only when it decoded, and a backup copies the bytes. The text no longer says whether a
// mark was taken off: a caller that must put it back looks at the first three bytes.
// Limits: UTF-16 with no byte order mark and no NUL cannot be told from UTF-8 and is read as UTF-8. Between
// `utf-16` and `nul-byte` the name is a best guess, the refusal is not.
'use strict';

const { isUtf8 } = require('node:buffer');

const DECODE_REFUSALS = Object.freeze(['too-large', 'utf-16', 'nul-byte', 'not-utf-8']);

function refuse(why) {
  return { text: null, why };
}

// The bytes as a view: a Buffer shares the caller's memory, a Uint8Array keeps its offset and length.
function asView(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// Every NUL sits at an even index, or every NUL at an odd index, in an even-length file: taken as UTF-16 without a mark.
function nulsAreUtf16(view) {
  if (view.length % 2 !== 0) return false;
  let even = true;
  let odd = true;
  for (let i = 0; i < view.length; i++) {
    if (view[i] !== 0) continue;
    if (i % 2 === 0) odd = false;
    else even = false;
    if (!even && !odd) return false;
  }
  return true;
}

// `{ text, why: null }` when the bytes decode, else `{ text: null, why }`. The cap is judged on the length
// before anything is decoded. A UTF-8 byte order mark is taken off the bytes, once.
function decodeText(bytes, maxBytes) {
  if (typeof maxBytes === 'number' && bytes.byteLength > maxBytes) return refuse('too-large');
  const view = asView(bytes);
  if (view.length >= 2) {
    const first = view[0];
    const second = view[1];
    if ((first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff)) return refuse('utf-16');
  }
  if (view.includes(0)) return nulsAreUtf16(view) ? refuse('utf-16') : refuse('nul-byte');
  if (!isUtf8(view)) return refuse('not-utf-8');
  const hasMark = view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf;
  return { text: (hasMark ? view.subarray(3) : view).toString('utf8'), why: null };
}

// The text split on CRLF, a lone CR or a lone LF. A trailing end leaves a final empty line.
function splitLines(text) {
  return text.split(/\r\n|\r|\n/);
}

module.exports = { decodeText, splitLines, DECODE_REFUSALS };
