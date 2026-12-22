// The one sentence a refused text file gets, in configure.mjs and install.mjs: the file's name, why the decoder refused it, and the way out.
const REASON_WORDS = new Map([
  ['utf-16', 'it looks like UTF-16, or it holds NUL bytes'],
  ['nul-byte', 'it holds NUL bytes'],
  ['not-utf-8', 'it holds a byte that is not UTF-8'],
]);

export function notPlainText(file, why, wayOut = '') {
  const reason = REASON_WORDS.get(why) ?? why;
  return `${file} is not plain UTF-8 text (${reason})${wayOut ? ' ' + wayOut : ''}`;
}
