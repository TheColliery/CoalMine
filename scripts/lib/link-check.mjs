#!/usr/bin/env node
// link-check.mjs -- every link inside the repository leads to something a reader of a clone has: a tracked file or folder, and the heading an anchor names.
//
// WHY: a markdown linter reads the format, not where a link goes. scripts/front-door-links.mjs asks the links that leave the repository; this one reads those that stay in it.
//
// WHAT IS A LINK HERE: a destination in `[text](x)` or `![alt](x)` (angle brackets, a title, balanced parentheses and backslashes read as CommonMark reads them), a reference
// definition (`[name]: x`), and an HTML `href` or `src`. A title that does not end on its line may end on the next, so its link is read. Code is an example, not a link: fenced and indented blocks and inline spans are not read, but an indented one where a list item, a footnote or raw HTML may still hold the line is: its links are asked, its ids and headings are no anchors. An address with a scheme, or one that starts with //,
// leaves the repository and is not judged here. A path that starts with / starts at the repository's top.
// A FINDING: a target that is not there, that lies outside the repository, or that git does not track (a clone does not have it; a name that differs in case only is one of these) · an anchor
// that is no heading and no `id` or `name` of its markdown target · a file that cannot be read, or is not UTF-8 text. It is a finding by name, never a file with no links.
// ANCHORS are compared as GitHub makes them: the heading's rendered text in lower case, every character but letters, marks, digits, connectors, spaces and hyphens dropped, each space a
// hyphen, and a repeated one numbered. A picture's words are no part of it.
// NOT SEEN: a character written by a name other than amp, lt, gt, quot, apos and nbsp (`&eacute;`; its number is read); a destination on another line than its `](`, or one that nests more
// than PARENS_MAX parentheses; a link whose text runs into a line that begins with a list's number other than 1, or on from a line with a backtick that nothing there closes (one inside a tag, an address or a title counts as such a one); the outer of two links where plain brackets stand behind the inner one, `[a [b](x) and [c] d](y)`; a reference that has no definition; an anchor into a folder or into a file that is not markdown; a heading inside a list item, or an
// underlined one of more than one line; that an attribute's value began on the line before (the rest of it is read as if it stood alone);
// an attribute's value without quotes on a later line of its tag, so an `href` or `src` there is not asked; that an `id` or `name` stands in a link's title (it counts as an anchor, so a link to it passes); an emoji name between colons in a heading, or an underscore of an emphasis that touches a link, a picture, an address or a code span there, or a link in a link there. A heading longer than HEADING_MAX characters gets no anchor and is not counted for the number of a repeated one, and a finding on an
// anchor of its file names it.
// Where there is no git, or no repository, only the presence of the target is asked, and a line says so. A git that fails in another way ends the run.
//
// Usage:   node scripts/lib/link-check.mjs [--skip=<folder>]... [<file.md> ...]      no file named: every tracked markdown file (*.md in any case), but those under a skipped folder
// Example: node scripts/lib/link-check.mjs --skip=plugin --skip=scripts/fixtures
// Exit:    0 every link leads somewhere · 1 a finding, or nothing to read · 64 usage error
// Needs scripts/front-door-links.mjs, scripts/lib/front-door-links.mjs, scripts/lib/link-hosts.mjs and scripts/lib/read-text.cjs beside it. Zero dependencies.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule, printable, readBounded } from '../front-door-links.mjs';
import { proseLines } from './front-door-links.mjs';
import { decodeText } from './read-text.cjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const USAGE = 'usage: ' + SELF + ' [--skip=<folder>]... [<file.md> ...] | -h\n  checks that every link inside the repository leads to a tracked file or folder, and to the heading it names\n'
  + '  no file named: every tracked markdown file\n  example: ' + SELF + ' --skip=plugin\n  exit 0 every link leads somewhere · 1 a finding, or nothing to read · 64 usage error';
const HEADING_MAX = 1000; // the patterns that render a heading read it more than once
// what binds before a link or an emphasis in a heading, the first in the line first, as CommonMark reads it: an escaped character, a code span (a run of backticks that closes none is text), an address in angle brackets, and raw HTML (a comment, a closing tag, or an
// opening one whose attributes are well formed: `<main / lens>` is none, and GitHub keeps its letters)
const TAG = /<https?:[^<>\s]+>|<\/[a-z][a-z0-9-]*\s*>|<[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/iy;
const BINDS = new RegExp(/\\([^])|(`+)(?!`)([^]*?[^`])\2(?!`)|`+|<(https?:[^<>\s]+)>|<!--[^]*?-->/.source + '|' + TAG.source, 'gi');
const PARENS_MAX = 32; // as in cmark; it also bounds what a line of open parentheses costs
const LEAVES = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const SPACE = /[\0-\x20]/; // what ends a destination: a no-break space is a character of it
const TITLE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)/y;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u{a0}' };

const isBlank = (c) => c === ' ' || c === '\t';
const unescape = (s) => s.replace(/\\(.)/gsu, (all, c) => (PUNCT.includes(c) ? c : all));
const entities = (s) => s.replace(/&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]+));/gi, (all, hex, dec, name) => {
  if (name) return Object.hasOwn(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()] : all;
  const cp = hex ? parseInt(hex, 16) : Number(dec);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
});
const percent = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// the destination that starts at i, or null: { to, end } with `end` past it
function destination(line, i) {
  if (line[i] === '<') {
    for (let e = i + 1; e < line.length && line[e] !== '<'; e++) {
      if (line[e] === '\\') e++;
      else if (line[e] === '>') return { to: line.slice(i + 1, e), end: e + 1 };
    }
    return null;
  }
  let depth = 0, e = i;
  for (; e < line.length && !SPACE.test(line[e]); e++) {
    if (line[e] === '\\' && e + 1 < line.length && !SPACE.test(line[e + 1])) e++;
    else if (line[e] === '(') { if (++depth > PARENS_MAX) return null; } else if (line[e] === ')' && depth-- === 0) break;
  }
  return { to: line.slice(i, e), end: e };
}
// the rest of a link whose ( is at i, or null: { to, title, end, whole } with `title` past the destination and `end` past its ), or past the destination when the title may end on another line; `whole` is true where its ) is on this line
function linkAt(line, i) {
  let e = i + 1;
  while (isBlank(line[e])) e++;
  const d = destination(line, e);
  if (!d) return null;
  e = d.end;
  while (isBlank(line[e])) e++;
  if (e > d.end && e < line.length && `"'(`.includes(line[e])) {
    TITLE.lastIndex = e;
    if (!TITLE.test(line)) return { to: d.to, title: d.end, end: d.end };
    e = TITLE.lastIndex;
    while (isBlank(line[e])) e++;
  }
  return e >= line.length ? { to: d.to, title: d.end, end: e } : line[e] === ')' ? { to: d.to, title: d.end, end: e + 1, whole: true } : null;
}
// the lines whose headings and ids count: proseLines without its indented blocks (a sample in a list item makes no anchor), which begin after an empty line or another such block (inside a paragraph the same line is text)
function textLines(text) {
  let last = 0, code = true; // could an indented block begin on the next line?
  return proseLines(text).filter((l) => {
    const block = l.deep && (code || l.n !== last + 1);
    last = l.n;
    code = block || !l.raw.trim();
    return !block;
  });
}
// the values of the named attributes of one line of HTML, never from within another value of that line. Inside a tag that opens on this line, quoted or not; on the other lines of a tag, quoted ones only
function attributes(line, names) {
  const out = [];
  const inTag = new RegExp(`(?<=[\\s"'])(?:${names})\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))|"[^"]*"|'[^']*'`, 'gi');
  const rest = line.replace(/<[a-z](?:[^"'>]|"[^"]*"|'[^']*')*/gi, (tag) => {
    for (const m of tag.matchAll(inTag)) { const v = m[1] ?? m[2] ?? m[3]; if (v !== undefined) out.push(v); }
    return ' ';
  });
  const at = new RegExp(`((?<![\\w-])(?:${names})\\s*)?=\\s*(["'])`, 'gi'); // any other quoted value is stepped over
  for (let m; (m = at.exec(rest));) {
    const end = rest.indexOf(m[2], at.lastIndex);
    if (end < 0) break; // an open quote: nothing after it is an attribute either
    if (m[1]) out.push(rest.slice(at.lastIndex, end));
    at.lastIndex = end + 1;
  }
  return out;
}

// a heading's line, and a line that begins another block or underlines the text above: neither goes on with the paragraph before it
const ATX = /^(?: {0,4}>)* *#{1,6}(?:[ \t]|$)/;
const BLOCK = /^(?: {0,4}>)* *(?:#{1,6}(?:[ \t]|$)|[-+*][ \t]|\d{1,9}[.)][ \t]|(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$|(?:=+|-+)[ \t]*$)/;

/** The destinations of a markdown text, as written but for escapes and entities: [{ to, line }]. */
export function links(text) {
  const out = [];
  let quotes = 0, ends = false; // how deep the line above is quoted, and whether it ends its paragraph
  let open = [], off = 0, last = 0; // brackets still open, true for a picture's: a link's text may begin on a line above, in one paragraph. It holds no other link, so the first `off` of them begin none
  for (const { line, open: unclosed, n } of proseLines(text)) { // every line that may be text: a link is never lost to a sample
    const add = (to) => out.push({ to: entities(unescape(to)), line: n });
    const quote = /^(?: {0,4}>)*/.exec(line)[0], deep = quote.split('>').length;
    if (n !== last + 1 || !line.slice(quote.length).trim() || deep > quotes || ends || BLOCK.test(line)) { open = []; off = 0; }
    last = n; quotes = deep;
    ends = ATX.test(line) || unclosed; // a backtick that nothing closes may begin a code span that ends on a later line
    const def = /^(?: {0,4}>)* {0,4}\[(?!\^)(?:[^\]\\]|\\.)+\]:[ \t]*/.exec(line);
    if (def && def[0].length < line.length) {
      const d = destination(line, def[0].length);
      if (d) add(d.to);
      const rest = d ? line.slice(d.end).trim() : '';
      TITLE.lastIndex = 0;
      if (TITLE.test(rest) && TITLE.lastIndex === rest.length) continue; // a whole definition: its title is no link
    }
    let html = '', from = 0; // html: the line without the links' titles
    for (let p = 0; p < line.length; p++) {
      TAG.lastIndex = p;
      if (line[p] === '\\') p++;
      else if (line[p] === '<' && TAG.test(line)) p = TAG.lastIndex - 1; // a bracket in a tag or an address is none of a link's
      else if (line[p] === '!' && line[p + 1] === '[') { open.push(true); p++; }
      else if (line[p] === '[') open.push(false);
      else if (line[p] === ']' && open.length) {
        const picture = open.pop(), dead = !picture && open.length < off;
        off = Math.min(off, open.length);
        if (line[p + 1] !== '(' || dead) continue;
        const l = linkAt(line, p + 1);
        if (!l) continue;
        add(l.to);
        if (!picture && l.whole) off = open.length; // one that may end on another line switches nothing off: better one address too many than one unread
        html += line.slice(from, l.title);
        from = l.end;
        p = l.end - 1;
      }
    }
    for (const to of attributes(html + line.slice(from), 'href|src')) add(to);
  }
  return out;
}

// each link as its text, the inner one first; a picture gives none, GitHub's anchor leaves its words out
function unlinked(s) {
  for (let was; was !== s;) {
    was = s;
    let out = '', last = 0;
    for (const m of was.matchAll(/(?:(?<!\\)!)?(?<!\\)\[((?:[^[\]\\]|\\[^])*)\]/g)) {
      const i = m.index + m[0].length;
      if (m.index < last) continue;
      const l = was[i] === '(' ? linkAt(was, i) : null;
      const end = l?.whole ? l.end : was[i] === '[' ? was.indexOf(']', i) + 1 : 0;
      if (end) { out += was.slice(last, m.index) + (m[0][0] === '!' ? '' : m[1]); last = end; }
    }
    s = out + was.slice(last);
  }
  return s;
}

// a heading's source as the text GitHub shows for it. A code span keeps its text as it is, so one private character stands for it, in a link's text too; an escaped _ or * is a character, not the mark of an
// emphasis, so it steps aside while the marks are taken out; an escaped < opens no tag, and an escaped backslash escapes nothing. Each is a private character until the links are taken out, and so is a tag: the text on its two sides does not touch
const HELD = 0xf0000;
function rendered(source) {
  const spans = [];
  source = source.replace(/[\u{f0000}-\u{f0404}]/gu, '\u{f0405}'); // the private characters used below (an icon of some fonts is one) give way to one that is not: it still parts the text on its two sides, and no anchor has it
  const shown = ([all, escaped, , code, address]) => {
    if (escaped) return { _: '\u{f0400}', '*': '\u{f0401}', '<': '\u{f0402}', '\\': '\u{f0403}' }[escaped] ?? all;
    return code ? String.fromCodePoint(HELD + spans.push(/^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code) - 1) : address ?? (all[0] === '`' ? all : '\u{f0404}');
  };
  let s = '', last = 0;
  for (const m of source.matchAll(BINDS)) { s += source.slice(last, m.index) + shown(m); last = m.index + m[0].length; }
  s += source.slice(last);
  const t = unescape(unlinked(s)).replace(/(^|[^\p{L}\p{M}\p{N}_])(_+)(?=\S)([^]*?\S)\2(?![\p{L}\p{N}_])/gu, '$1$3');
  return entities(t.replace(/[\u{f0400}-\u{f0404}]/gu, (c) => ['_', '*', '<', '\\', ''][c.codePointAt(0) - 0xf0400])).replace(/[\u{f0000}-\u{f03ff}]/gu, (c) => spans[c.codePointAt(0) - HELD] ?? '');
}
const slug = (s) => [...rendered(s)].map((c) => c.toLowerCase()).join('').replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control} -]/gu, '').replaceAll(' ', '-');

/** The anchors of a markdown text: its headings', as GitHub numbers them, and the `id` and `name` attributes in it. `tooLong` is the line of its first heading past HEADING_MAX. */
export function anchors(text) {
  const out = new Set(), count = new Map();
  let before = null; // the line above, when it can be the text of an underlined heading
  for (const { raw, line, n } of textLines(text)) {
    const body = raw.replace(/^(?: {0,4}>)+ ?/, '').replace(/^ {1,3}(?! )/, '').trimEnd();
    const atx = /^#{1,6}(?=[ \t]|$)/.exec(body);
    const under = before && before.n === n - 1 && !before.follows && /^(?:=+|-+)$/.test(body);
    const source = atx ? body.slice(atx[0].length).replace(/(?<=^|[ \t])#+$/, '').trim() : under ? before.body.trim() : '';
    if (source.length > HEADING_MAX) out.tooLong ??= atx ? n : before.n;
    else if (atx || under) {
      const base = slug(source);
      let name = base;
      while (count.has(name)) { count.set(base, count.get(base) + 1); name = `${base}-${count.get(base)}`; }
      count.set(name, 0);
      out.add(name);
    }
    for (const id of attributes(line, 'id|name')) out.add(entities(id));
    before = body && !atx && !under ? { body, n, follows: before?.n === n - 1 } : null;
  }
  return out;
}

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // as in secret-gate.mjs: git is looked for on PATH, never beside the files

// what git tracks from the repository's top: { root, files, folders }, { why } where only the disk can be asked, or a throw
function trackedFiles() {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))), LC_ALL: 'C', LANGUAGE: 'C' };
  const git = (...a) => {
    const r = spawnSync('git', a, { encoding: 'utf8', env, timeout: 60000, maxBuffer: 256 << 20 });
    if (r.status === 0) return r.stdout;
    if (r.error?.code === 'ENOENT') return { why: 'git is not here' };
    if (/not a git repository \(or any /.test(r.stderr)) return { why: 'this folder is not in a git repository' };
    throw new Error(`git ${a[0]} failed: ${r.error?.code ?? (r.stderr.split('\n')[0] || `exit ${r.status}`)}`);
  };
  const up = git('rev-parse', '--show-cdup');
  if (up.why) return up;
  const root = path.resolve(up.trim() || '.');
  const files = new Map(git('ls-files', '-s', '-z', '--full-name', '--', ':/').split('\0').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), l.slice(0, 6)]));
  const folders = new Set(['']);
  for (const f of files.keys()) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) folders.add(f.slice(0, i));
  return { root, files, folders };
}

const relative = (root, at) => path.relative(root, at).split(path.sep).join('/');
const isMarkdown = (f) => /\.md$/i.test(f);

/** Reads the files (paths from the working folder) and judges their links: { findings: [{ file, line, to, message }], links, read }. `git` is what trackedFiles answers. */
export function checkFiles(files, git) {
  const findings = [], texts = new Map(), known = new Map();
  const root = git.root ?? path.resolve('.');
  let total = 0, read = 0;
  const textOf = (at) => {
    if (!texts.has(at)) {
      let r;
      try { r = decodeText(readBounded(at)); } catch (e) { r = { why: e.code || e.message }; }
      texts.set(at, r.why ? { why: r.why } : { text: r.text });
    }
    return texts.get(at);
  };
  const anchorsOf = (at) => { if (!known.has(at)) known.set(at, anchors(textOf(at).text)); return known.get(at); };
  const judge = (from, to) => {
    const hash = to.indexOf('#');
    const anchor = hash < 0 ? '' : percent(to.slice(hash + 1));
    let name = percent(hash < 0 ? to : to.slice(0, hash));
    let at = from;
    if (name) {
      const place = (s) => (s.startsWith('/') ? path.join(root, s) : path.resolve(path.dirname(from), s));
      if (!fs.existsSync(place(name)) && name.includes('?')) name = name.slice(0, name.indexOf('?')); // `x.png?raw=true`: the page's own question, not the name
      at = name ? place(name) : from;
      const rel = relative(root, at);
      const outside = (r) => r === '..' || r.startsWith('../') || path.isAbsolute(r);
      if (outside(rel)) return 'leads outside the repository';
      let real;
      try { real = relative(fs.realpathSync.native(root), fs.realpathSync.native(at)); } catch (e) {
        return ['ENOENT', 'ENOTDIR'].includes(e.code) ? `there is no ${rel || '.'}` : `${rel} cannot be followed (${e.code})`;
      }
      if (git.files && !git.files.has(rel) && !git.folders.has(rel)) return `${rel} is here, but git does not track it under that name, so a clone does not have it`;
      // the disk may write the same name in another case, and then no part of the path is a symlink
      const same = (s) => s.normalize().toLowerCase(), linked = (_, i, parts) => fs.lstatSync(path.join(root, ...parts.slice(0, i + 1))).isSymbolicLink();
      if (real !== rel && (same(real) !== same(rel) || rel.split('/').some(linked))) {
        if (outside(real)) return `${rel} is a symlink that leads outside the repository`;
        if (git.files && !git.files.has(real) && !git.folders.has(real)) return `${rel} is a symlink to ${real}, which git does not track, so a clone does not have it`;
      }
    }
    if (!anchor || anchor.toLowerCase() === 'top' || !isMarkdown(at) || !fs.statSync(at).isFile()) return null;
    const { why } = textOf(at);
    if (why) return `${relative(root, at)} cannot be read (${why})`;
    const has = anchorsOf(at);
    return has.has(anchor) ? null : `no heading of ${relative(root, at)} has the anchor #${anchor}${has.tooLong ? ` (its heading on line ${has.tooLong} is longer than ${HEADING_MAX} characters and was not read)` : ''}`;
  };
  for (const file of files) {
    const at = path.resolve(file);
    const { text, why } = textOf(at);
    if (why) { findings.push({ file, line: 0, to: '', message: `cannot be read (${why}), so its links are not checked` }); continue; }
    read++;
    for (const { to, line } of links(text)) {
      if (LEAVES.test(to)) continue;
      total++;
      const message = judge(at, to);
      if (message) findings.push({ file, line, to, message });
    }
  }
  return { findings, links: total, read };
}

function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) { console.log(USAGE); return 0; }
  const skip = [], named = [];
  for (const a of argv) {
    if (/^--skip=./.test(a)) skip.push(a.slice('--skip='.length).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, ''));
    else if (a.startsWith('-')) { console.error(`link-check: unknown flag ${JSON.stringify(a)}\n${USAGE}`); return 64; }
    else named.push(a);
  }
  if (skip.length && named.length) { console.error(`link-check: --skip goes with no named file\n${USAGE}`); return 64; }
  const git = trackedFiles();
  if (git.why) console.log(`link-check: ${git.why}, so a target is asked for on the disk only`);
  let files = named, left = 0;
  if (!named.length) {
    if (!git.files) { console.error('link-check: with no git to list them, name the files to read'); return 1; }
    const all = [...git.files].filter(([f, mode]) => isMarkdown(f) && mode !== '120000').map(([f]) => f); // a link's target is read under its own name
    const kept = all.filter((f) => !skip.some((s) => f.startsWith(`${s}/`)));
    left = all.length - kept.length;
    files = kept.map((f) => path.relative('.', path.join(git.root, f)));
    if (!files.length) { console.error(`link-check: no markdown file to read (${left} under a skipped folder)`); return 1; }
  }
  const r = checkFiles(files, git);
  for (const f of r.findings) console.log(`FAIL ${printable(f.file)}${f.line ? `:${f.line}` : ''}: ${f.to ? `${printable(f.to)}: ` : ''}${printable(f.message)}`);
  console.log(`${r.findings.length} finding(s); ${r.links} link(s) in ${r.read} of ${files.length} file(s)${left ? `, ${left} more under a skipped folder` : ''}`);
  return r.findings.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`link-check: ${printable(e && e.message ? e.message : e)}`); process.exitCode = 1; } }
