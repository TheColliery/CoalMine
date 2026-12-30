// Change one top-level setting of a JSON-with-comments text where it stands. Text in, text out: no file is read or written here, and
// no list of settings is known. Every other byte of the text stays as it was.
//
// The text is read once, left to right: strings are skipped whole, line and block comments are skipped, and only the settings of the
// root object are recorded, each with the place of its name and of its value. So a nested name, a line inside a comment or a name
// inside a string is never read as a setting, and the work grows with the length of the text and no faster.
// JSON.parse keeps the LAST of several settings with one name, so the one set is the last. Every edit ends in a check of the value in
// force, so a text that would leave another one there is never handed back.
//
// An optional counter, `{ steps }`, receives one step per character visit.
import { isDeepStrictEqual } from 'node:util';
import { stripJsonc } from './jsonc.mjs';

const isLineBreak = (c) => c === '\n' || c === '\r' || c === String.fromCharCode(0x2028) || c === String.fromCharCode(0x2029);
const isMark = (text) => text.charCodeAt(0) === 0xfeff;
const read = (text) => JSON.parse(stripJsonc(isMark(text) ? text.slice(1) : text));

// { close, props }: `close` is the place of the root object's closing brace (-1 where there is none), `props` its settings in order.
// A text that stops making sense yields the settings read so far; assertEffective is what rejects it.
function scan(text, counter) {
  const n = text.length;
  let steps = 0;
  // The index of the next character that is not white space or inside a comment (n when there is none).
  const trivia = (from) => {
    let p = from;
    for (;;) {
      steps++;
      const c = text[p];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { p++; continue; }
      if (c === '/' && text[p + 1] === '/') {
        p += 2;
        while (p < n && !isLineBreak(text[p])) { p++; steps++; }
        continue;
      }
      if (c === '/' && text[p + 1] === '*') {
        p += 2;
        while (p < n && !(text[p] === '*' && text[p + 1] === '/')) { p++; steps++; }
        p = Math.min(n, p + 2);
        continue;
      }
      return p;
    }
  };
  // The index after the closing quote of the string that opens at `from` (n when it never closes).
  const stringEnd = (from) => {
    let p = from + 1;
    while (p < n) {
      steps++;
      const c = text[p];
      if (c === '\\') p += 2;
      else if (c === '"') return p + 1;
      else p++;
    }
    return n;
  };
  // The index after the value that starts at `from`.
  const valueEnd = (from) => {
    let p = from;
    const c = text[p];
    if (c === '"') return stringEnd(p);
    if (c === '{' || c === '[') {
      let depth = 0;
      while (p < n) {
        steps++;
        const d = text[p];
        if (d === '"') { p = stringEnd(p); continue; }
        if (d === '/' && (text[p + 1] === '/' || text[p + 1] === '*')) { p = trivia(p); continue; }
        if (d === '{' || d === '[') depth++;
        else if (d === '}' || d === ']') { depth--; if (depth === 0) return p + 1; }
        p++;
      }
      return n;
    }
    // a number, true, false or null: it runs to the next separator
    while (p < n) {
      steps++;
      const d = text[p];
      if (d === ',' || d === '}' || d === ']' || d === ' ' || d === '\t' || d === '\n' || d === '\r' || d === '/') break;
      p++;
    }
    return p;
  };

  const props = [];
  let close = -1;
  let i = trivia(isMark(text) ? 1 : 0);
  if (text[i] === '{') {
    i++;
    for (;;) {
      i = trivia(i);
      if (i >= n) break;
      if (text[i] === '}') { close = i; break; }
      if (text[i] === ',') { i++; continue; }
      if (text[i] !== '"') break; // not a name: the text is malformed, stop reading
      const keyStart = i;
      const keyEnd = stringEnd(i);
      let key;
      try { key = JSON.parse(text.slice(keyStart, keyEnd)); } catch { break; }
      i = trivia(keyEnd);
      if (text[i] !== ':') break;
      i = trivia(i + 1);
      if (i >= n) break;
      const end = valueEnd(i);
      props.push({ key, keyStart, keyEnd, start: i, end });
      i = end;
    }
  }
  if (counter) counter.steps += steps;
  return { close, props };
}

// The settings of the root object, in order: [{ key, keyStart, keyEnd, start, end }], the value being text.slice(start, end).
export function findTopLevelProps(text, counter) {
  return scan(text, counter).props;
}

// Throws unless `text` parses and the value JSON.parse keeps for `key` equals `jsonValue`.
export function assertEffective(text, key, jsonValue) {
  assertValue(text, key, JSON.parse(jsonValue), jsonValue);
}

// The same check against a value already parsed: -0 and 1e999 do not come back the same from JSON.stringify.
function assertValue(text, key, requested, shown) {
  const parsed = read(text); // throws if the text is not JSON once the comments are gone
  if (!parsed || typeof parsed !== 'object' || !Object.prototype.hasOwnProperty.call(parsed, key) || !isDeepStrictEqual(parsed[key], requested)) {
    throw new Error(`the edit to "${key}" did not take effect: the value in force after it is ${JSON.stringify(parsed && parsed[key])}, not the requested ${shown}`);
  }
}

const lineStart = (text, at) => (at > 0 ? text.lastIndexOf('\n', at - 1) + 1 : 0);
// The line end that closes the line holding `at`; where that line is the last, the one before it; LF where there is none.
function lineEndAt(text, at) {
  let nl = text.indexOf('\n', at);
  if (nl < 0) nl = text.lastIndexOf('\n', at);
  return nl > 0 && text[nl - 1] === '\r' ? '\r\n' : '\n';
}
// What stands before `at` on its own line, the mark at the head left out.
function beforeOnLine(text, at) {
  const from = lineStart(text, at);
  return text.slice(from === 0 && isMark(text) ? 1 : from, at);
}
const BLANK = /^[ \t\r]*$/;
// Does the name at `at` begin its line? Only the blanks before it are read back, so that a long line costs no more than a short one.
function beginsLine(text, at, counter) {
  let p = at - 1;
  while (text[p] === ' ' || text[p] === '\t' || text[p] === '\r') p--;
  if (counter) counter.steps += at - p;
  return p < 0 || text[p] === '\n' || (p === 0 && isMark(text));
}
// A value of more than one line takes the setting's indent on each line after the first, and the file's line end.
const laidOut = (jsonValue, indent, eol) => jsonValue.split('\n').join(eol + indent);

// Rewrite the value in force of `key` to `jsonValue` (JSON text). Returns the new text, or null where the name does not stand there.
export function setKeyInText(text, key, jsonValue, counter) {
  const hit = scan(text, counter).props.findLast((p) => p.key === key); // the last one is the one JSON.parse keeps
  if (!hit) return null;
  const indent = /^[ \t]*/.exec(beforeOnLine(text, hit.keyStart))[0];
  const result = text.slice(0, hit.start) + laidOut(jsonValue, indent, lineEndAt(text, hit.keyStart)) + text.slice(hit.end);
  assertEffective(result, key, jsonValue);
  return result;
}

// Add a setting that does not stand there yet, as the last one. Throws where the name stands already or the root is no object.
// A lone CR is no line end here: in a file of lone CR the setting goes on the brace's line.
export function addKeyInText(text, key, jsonValue, counter) {
  const { close, props } = scan(text, counter);
  if (close < 0) throw new Error('the text holds no object at its root');
  if (props.some((p) => p.key === key)) throw new Error(`"${key}" stands already`);
  const last = props[props.length - 1];
  const head = last ? `${text.slice(0, last.end)},` : '';
  const tail = last ? last.end : 0;
  let result;
  if (!text.slice(openingBrace(text), close).includes('\n')) {
    let at = close;
    while (text[at - 1] === ' ' || text[at - 1] === '\t') at--;
    const setting = ` ${JSON.stringify(key)}: ${JSON.stringify(JSON.parse(jsonValue))}`; // on that line, a list too
    result = head + text.slice(tail, at) + setting + (!last && text[at] === '}' ? ' ' : '') + text.slice(at);
  } else {
    const begins = props.findLast((p) => beginsLine(text, p.keyStart, counter));
    const indent = begins ? beforeOnLine(text, begins.keyStart) : '  ';
    const eol = lineEndAt(text, last ? last.end : close);
    const line = `${indent}${JSON.stringify(key)}: ${laidOut(jsonValue, indent, eol)}`;
    const own = BLANK.test(beforeOnLine(text, close));
    const at = own ? lineStart(text, close) : close;
    result = head + text.slice(tail, at) + (own ? '' : eol) + line + eol + text.slice(at);
  }
  assertEffective(result, key, jsonValue);
  return result;
}

// The place of the root's opening brace: the first one that stands outside every comment.
function openingBrace(text) {
  let p = isMark(text) ? 1 : 0;
  for (;;) {
    if (text[p] === '/' && text[p + 1] === '/') { while (p < text.length && !isLineBreak(text[p])) p++; continue; }
    if (text[p] === '/' && text[p + 1] === '*') { const end = text.indexOf('*/', p + 2); p = end < 0 ? text.length : end + 2; continue; }
    if (p >= text.length || text[p] === '{') return p;
    p++;
  }
}

// Rename EVERY setting called `from`, the name alone, so the last one stays the last and the value in force does not move.
// Returns the new text, or null where no setting is called `from`. Where a setting called `to` stands too, the last of both is in
// force afterwards: give both the same value first.
export function renameKeyInText(text, from, to, counter) {
  const { props } = scan(text, counter);
  if (!props.some((p) => p.key === from)) {
    read(text);
    return null;
  }
  const name = JSON.stringify(to);
  let result = '';
  let copied = 0;
  for (const p of props) {
    if (p.key !== from) continue;
    result += text.slice(copied, p.keyStart) + name;
    copied = p.keyEnd;
  }
  result += text.slice(copied);
  const winner = props.findLast((p) => p.key === from || p.key === to);
  const value = text.slice(winner.start, winner.end);
  assertValue(result, to, read(`[${value}]`)[0], value);
  return result;
}

// Is there a comment inside the value of this name that setKeyInText replaces, the last one?
export function valueHoldsComment(text, key, counter) {
  const hit = scan(text, counter).props.findLast((p) => p.key === key);
  if (!hit) return false;
  const value = text.slice(hit.start, hit.end);
  return stripJsonc(value) !== value;
}
