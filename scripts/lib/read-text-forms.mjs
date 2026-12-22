// The rows every reader of lib/read-text.cjs is tested against: bytes, the cap (or none), and the answer that row must give.
const U = (s) => Buffer.from(s, 'utf8');
const B = (...n) => Buffer.from(n);
const BOM = B(0xef, 0xbb, 0xbf);
// Node has no utf16be encoding: swap each little-endian pair.
const U16BE = (s) => { const le = Buffer.from(s, 'utf16le'); for (let i = 0; i + 1 < le.length; i += 2) { const t = le[i]; le[i] = le[i + 1]; le[i + 1] = t; } return le; };
const TEXT_ROW = (name, bytes, text, cap) => ({ name, bytes, cap, want: { text, why: null } });
const REFUSED_ROW = (name, bytes, why, cap) => ({ name, bytes, cap, want: { text: null, why } });

export const FORMS = [
  TEXT_ROW('plain', U('hello'), 'hello'),
  TEXT_ROW('the mark', Buffer.concat([BOM, U('hello')]), 'hello'),
  TEXT_ROW('the mark twice, one comes off', Buffer.concat([BOM, BOM, U('x')]), '\uFEFFx'),
  TEXT_ROW('only the mark', BOM, ''),
  TEXT_ROW('CRLF', U('a\r\nb'), 'a\r\nb'),
  TEXT_ROW('lone CR', U('a\rb'), 'a\rb'),
  TEXT_ROW('mixed line ends', U('a\r\nb\rc\nd'), 'a\r\nb\rc\nd'),
  REFUSED_ROW('UTF-16 LE with mark', Buffer.concat([B(0xff, 0xfe), Buffer.from('A', 'utf16le')]), 'utf-16'),
  REFUSED_ROW('UTF-16 BE with mark', Buffer.concat([B(0xfe, 0xff), U16BE('A')]), 'utf-16'),
  REFUSED_ROW('UTF-16 LE without mark', Buffer.from('AB', 'utf16le'), 'utf-16'),
  REFUSED_ROW('UTF-16 BE without mark', U16BE('AB'), 'utf-16'),
  REFUSED_ROW('UTF-16 LE Thai with a line end, with mark', Buffer.concat([B(0xff, 0xfe), Buffer.from('ไทย\r\n', 'utf16le')]), 'utf-16'),
  REFUSED_ROW('UTF-16 LE Thai with a line end, without mark', Buffer.from('ไทย\r\n', 'utf16le'), 'utf-16'),
  REFUSED_ROW('UTF-16 LE Thai with mark, no NUL in it', Buffer.concat([B(0xff, 0xfe), Buffer.from('ไทย', 'utf16le')]), 'utf-16'),
  REFUSED_ROW('UTF-16 BE Thai with mark, no NUL in it', Buffer.concat([B(0xfe, 0xff), U16BE('ไทย')]), 'utf-16'),
  REFUSED_ROW('UTF-16 BE Thai with a line end, without mark', U16BE('ไทย\r\n'), 'utf-16'),
  TEXT_ROW('the stated limit: UTF-16 with no mark and no NUL reads as UTF-8', Buffer.from('ไ', 'utf16le'), 'D\x0e'),
  REFUSED_ROW('NULs at even and odd places in an even length', B(0x61, 0x00, 0x62, 0x00, 0x00, 0x63), 'nul-byte'),
  REFUSED_ROW('the stated limit: one NUL in an even length has the name of UTF-16', B(0x61, 0x62, 0x63, 0x00), 'utf-16'),
  TEXT_ROW('Thai with a line end', U('ชาติ\r\nไทย'), 'ชาติ\r\nไทย'),
  REFUSED_ROW('one bad byte at the start', B(0xff, 0x61, 0x62), 'not-utf-8'),
  REFUSED_ROW('one bad byte in the middle', B(0x61, 0xff, 0x62), 'not-utf-8'),
  REFUSED_ROW('one bad byte at the end', B(0x61, 0x62, 0xff), 'not-utf-8'),
  REFUSED_ROW('a cut multi-byte character', B(0x61, 0xe0, 0xb8), 'not-utf-8'),
  REFUSED_ROW('an encoded surrogate', B(0xed, 0xa0, 0x80), 'not-utf-8'),
  TEXT_ROW('a real U+FFFD, valid UTF-8, kept', U('\uFFFD'), '\uFFFD'),
  REFUSED_ROW('one NUL in plain text', B(0x61, 0x00, 0x62), 'nul-byte'),
  TEXT_ROW('empty', Buffer.alloc(0), ''),
  TEXT_ROW('exactly the cap', U('abcd'), 'abcd', 4),
  REFUSED_ROW('one byte over the cap', U('abcde'), 'too-large', 4),
  REFUSED_ROW('over the cap and not UTF-8: too-large wins', B(0xff, 0xff, 0xff, 0xff, 0xff), 'too-large', 4),
  TEXT_ROW('a Uint8Array view with an offset', new Uint8Array([9, 9, 0x61, 0x62, 9]).subarray(2, 4), 'ab'),
  REFUSED_ROW('the UTF-8 mark followed by a bad byte', B(0xef, 0xbb, 0xbf, 0xff), 'not-utf-8'),
  REFUSED_ROW('two bytes of the UTF-8 mark', B(0xef, 0xbb), 'not-utf-8'),
  REFUSED_ROW('the mark counted inside the cap', B(0xef, 0xbb, 0xbf, 0x61, 0x62), 'too-large', 4),
];
