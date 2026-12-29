// A trigger file's rule, one question for both commands. Pure: text in, the new text and the places out; no file, no print.
// OURS: (1) the stretch from a START text to the next END text, wherever on their lines the two stand, that with blanks taken
// out is one of the sixty (isCoalMineBlock); (2) a PAIR of whole-line markers, blanks taken out of the markers too, whose text
// is one of the sixty or has nothing but blanks between them. A MARKER is a whole line that, blanks taken out, is exactly START
// or END. A PAIR is a START marker and the next marker below it, when that one is an END and nothing OURS stands between the two;
// every other marker is ALONE. Bytes outside what is ours are sliced from the text, never rebuilt from split lines.
import { isCoalMineBlock } from './trigger-block-texts.mjs';

const strip = (s) => String(s).replace(/\s+/g, '');

// Each line: from (first character), to (its content end, before the line break), next (after the break).
export function lines(text) {
  const out = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '\n' && c !== '\r') continue;
    const next = c === '\r' && text[i + 1] === '\n' ? i + 2 : i + 1;
    out.push({ from, to: i, next });
    from = next;
    i = next - 1;
  }
  out.push({ from, to: text.length, next: text.length });
  return out;
}

// The index of the line that holds idx.
const lineIndex = (L, idx) => {
  let k = 0;
  while (k + 1 < L.length && L[k + 1].from <= idx) k++;
  return k;
};

// Whole-line markers: { kind, at (first non-blank), stop (after the last non-blank) }.
function markerLines(text, { start, end }) {
  const out = [];
  for (const l of lines(text)) {
    const body = text.slice(l.from, l.to);
    const t = strip(body);
    const kind = t === strip(start) ? 'START' : t === strip(end) ? 'END' : null;
    if (!kind) continue;
    out.push({ kind, at: l.from + body.length - body.trimStart().length, stop: l.from + body.trimEnd().length });
  }
  return out;
}

// The OURS stretches [{ s, stop }] of a text, in order, none overlapping.
function oursOf(text, { start, end }, marks) {
  const found = [];
  const isEmpty = (block) => strip(block) === strip(start) + strip(end);
  for (let s = text.indexOf(start); s >= 0; s = text.indexOf(start, s + start.length)) {
    const e = text.indexOf(end, s + start.length);
    if (e < 0) continue;
    const block = text.slice(s, e + end.length);
    if (!isEmpty(block) && isCoalMineBlock(block)) found.push({ s, stop: e + end.length });
  }
  for (let i = 0; i + 1 < marks.length; i++) {
    const a = marks[i], b = marks[i + 1];
    if (a.kind === 'START' && b.kind === 'END' && isCoalMineBlock(text.slice(a.at, b.stop))) found.push({ s: a.at, stop: b.stop });
  }
  found.sort((x, y) => x.s - y.s || y.stop - x.stop);
  const out = [];
  for (const f of found) if (!out.length || f.s >= out[out.length - 1].stop) out.push(f);
  return out;
}

// The text read once: what is OURS, the pairs that are not (FOREIGN), and the markers that stand ALONE.
export function classify(text, markers) {
  const marks = markerLines(text, markers);
  const ours = oursOf(text, markers, marks);
  const inOurs = (idx) => ours.some(({ s, stop }) => idx >= s && idx < stop);
  const items = [...marks.filter((m) => !inOurs(m.at)), ...ours.map((o) => ({ kind: 'OURS', at: o.s }))].sort((x, y) => x.at - y.at);
  const pairs = [], alone = [];
  let open = null;
  for (const m of items) {
    if (m.kind === 'END' && open) { pairs.push({ a: open.at, b: m.at }); open = null; continue; }
    if (open) alone.push(open.at);
    open = null;
    if (m.kind === 'START') open = m;
    else if (m.kind === 'END') alone.push(m.at);
  }
  if (open) alone.push(open.at);
  return { ours, pairs, alone };
}

// The places of a text after the edits (the edits' numbers are those of the old text): kept pairs, lone markers and (uninstall)
// each line that still holds the START text and is no marker. The places are told from the bottom of the file up, the highest
// line number first, and what stands inside a kept pair is not told apart: the pair's own line speaks of all that is between its
// two markers, and the next uninstall names what is left.
function placesOf(out, { pairs, alone }, edits, { start, end, topmostIsA = false, withF = false }) {
  const L = lines(out);
  const lineNo = (idx) => {
    let shift = 0;
    for (const e of edits) if (e.b <= idx) shift += e.repl.length - (e.b - e.a);
    return lineIndex(L, idx + shift) + 1;
  };
  const places = [
    ...pairs.map((p, i) => ({ kind: topmostIsA && i === 0 ? 'A' : 'C', a: lineNo(p.a), b: lineNo(p.b) })),
    ...alone.map((idx) => ({ kind: 'D', a: lineNo(idx) })),
  ].sort((x, y) => y.a - x.a);
  if (!withF) return places;
  const found = [];
  L.forEach((l, k) => {
    const body = out.slice(l.from, l.to);
    const t = strip(body);
    if (body.includes(start) && t !== strip(start) && t !== strip(end)) found.push({ kind: 'F', a: k + 1 });
  });
  const apart = found.filter((f) => !places.some((p) => p.b && f.a > p.a && f.a < p.b));
  return places.concat(apart).sort((x, y) => y.a - x.a);
}

const apply = (text, e) => text.slice(0, e.a) + e.repl + text.slice(e.b);

// Install: every OURS stretch gets this version's block in its place and no other byte changes. Nothing OURS and a FOREIGN pair:
// the text stays byte for byte. Nothing OURS and no pair: the whole template is added at the foot, once.
export function installText(text, { start, end, block, whole }) {
  const markers = { start, end };
  const c = classify(text, markers);
  const edits = [];
  let out = text, did;
  if (c.ours.length) {
    did = 'updated';
    for (const { s, stop } of [...c.ours].reverse()) edits.push({ a: s, b: stop, repl: block });
    for (const e of edits) out = apply(out, e);
  } else if (c.pairs.length) {
    did = 'kept';
  } else {
    did = 'appended';
    const sep = text.trim().length === 0 ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
    out = text + sep + whole + '\n';
  }
  return { text: out, did, places: placesOf(out, c, edits, { ...markers, topmostIsA: did === 'kept' }) };
}

// One OURS stretch as an edit: the whole lines it stood on when nothing else stands there, otherwise the stretch alone, and each
// of its two lines that is left blank goes too. The one blank line right above goes with the section where the START line goes
// whole and a blank line or the file's end stands right below.
function cutOf(text, { s, stop }) {
  const L = lines(text);
  const ls = lineIndex(L, s), le = lineIndex(L, stop - 1);
  const before = text.slice(L[ls].from, s), after = text.slice(stop, L[le].to);
  if (strip(before) === '' && strip(after) === '') {
    let a = L[ls].from;
    const above = ls > 0 ? L[ls - 1] : null;
    const below = L[le + 1];
    const belowBlank = !below || strip(text.slice(below.from, below.to)) === '';
    if (above && strip(text.slice(above.from, above.to)) === '' && belowBlank) a = above.from;
    return [{ a, b: L[le].next, repl: '' }];
  }
  // A line left with only blanks goes with the section: an indent before the START goes; blanks behind the END go, but the line
  // end stays, so a person's words before the START keep their own line.
  if (ls !== le && strip(before) === '') return [{ a: L[ls].from, b: stop, repl: '' }];
  if (ls !== le && strip(after) === '') return [{ a: s, b: L[le].to, repl: '' }];
  return [{ a: s, b: stop, repl: '' }];
}

// Uninstall: every OURS stretch is taken out, whole, from the bottom up, each judged on the text as it was read.
export function uninstallText(text, markers) {
  const c = classify(text, markers);
  const edits = [];
  let out = text;
  for (const found of [...c.ours].reverse()) {
    for (const e of cutOf(text, found)) { edits.push(e); out = apply(out, e); }
  }
  return { text: out, did: c.ours.length > 0, places: placesOf(out, c, edits, { ...markers, withF: true }) };
}
