// front-door-links.mjs -- every outward http(s) link of a front-door markdown file answers, at the page it names.
//
// WHY: a room's link-check.yml checks the links INSIDE the repository (relative paths, anchors); nothing read the links that leave it. That class
// slipped past every room for weeks: six READMEs said their GitBook page was "publishing soon" while the page was live, one Docs link answered 404,
// and one redirected to the docs root with the tool's own page dropped. A visitor reads the README before anything else, so its outward links are
// claims the repository makes. They are checked on every change to a front door and on a weekly clock: a page rots while the README stands still.
//
// WHOM IT ASKS: only a host on scripts/lib/link-hosts.mjs, at every hop of a redirect. A host that is not there, or is closed there, is NOT ASKED: its links are
// returned as `notChecked`, by name, and never fail the run. A github.com page is never fetched either: the link is answered by GitHub's REST API (apiRouteOf below).
//
// A FINDING: a final status outside 2xx after at most MAX_HOPS redirects · no answer (a network error, a timeout) · HTTP 429 (reported, never retried),
// each except an image's host trouble (the WARNING below)
// · a redirect chain whose final path lost the last segment of a link TWO OR MORE segments deep (docs.example/tools/x -> docs.example/, the deep link
// lost; a one-segment link may land on a site root, the shape of a stable entry link) · a "publishing soon" or "coming soon" note on the line of a link
// whose page answers.
// A WARNING, never a finding: an IMAGE destination (`![alt](url)`) whose host, after the one retry, times out, answers a 5xx or answers 408
// (the host's own request timeout), or answers 429, which is never retried. An image says nothing about the repository and only its host's transport can fail, so a slow host must not turn a run red; an
// image that answers any other 4xx (a 404, a 403, a 410), or whose host name does not resolve, refuses the connection or shows a bad certificate, is still a finding, and so is every link.
// A NAMED LIMIT of that rule: "times out" is read from the error's code (TIMEOUT_NAMES). When a host has several addresses and every attempt fails,
// Node raises an aggregate whose code is its FIRST error's (lib/internal/errors.js, `this.code = errors[0]?.code`), so a slow host on a runner with no
// route for the first address family can arrive as ENETUNREACH and fail the run as a host that is gone. The engine does not open the aggregate.
// NOT a finding: a link inside a fenced or an indented code block or an inline code span (an example, not a claim) · a mailto:, a relative path, a bare anchor (the
// room's own link check) · a host on the caller's skip list (a placeholder or a host that refuses robots), whether the link names it or a redirect leads into it · a redirect to a sign-in page whose query
// names the asked page in one of the four parameters of RETURN_PARAMS (GitHub's /login?return_to=<the page>: a wall in front of the page, not a page that is gone).
// Zero dependencies (Phoenix #2): global fetch. Requests run one at a time with a timeout each, and ONE retry after a pause when the answer was
// no answer, a 5xx or a 408, so a weekly run never hammers a docs host. Every link is fetched once per run, however many lines name it.
import { createHash } from 'node:crypto';
import { LINK_HOSTS } from './link-hosts.mjs';

export const MAX_HOPS = 5;
export const DEFAULT_TIMEOUT_MS = 10000;
export const DEFAULT_RETRY_MS = 2000;
export const USER_AGENT = 'TheColliery-front-door-links/1 (+https://thecolliery.org)';
const SOON = /\b(?:publishing|coming)\s+soon\b/i;
const RETURN_PARAMS = ['return_to', 'next', 'redirect', 'returnTo'];

const segments = (u) => u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } });

// The white space a text opens with, in columns (a tab runs to the next multiple of four, counted from the column `from` the text starts in), and what follows it.
const leadOf = (s, from = 0) => {
  let col = from;
  let i = 0;
  for (; i < s.length; i++) {
    if (s[i] === ' ') col++;
    else if (s[i] === '\t') col += 4 - (col % 4);
    else break;
  }
  return { ind: col - from, rest: s.slice(i) };
};
const LIST_MARK = /^([-+*]|[0-9]{1,9}[.)])(?:([ \t]+)|$)/;
const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^(`{3,}|~{3,})[ \t]*$/;

/** The prose of a markdown text, line by line: [{ raw, line, n, deep }] where `deep` says that the line stands four columns or more past its item (it may be code: scripts/lib/link-check.mjs asks), `n` is the 1-based line number, `raw` the line as written and `line` the same with each inline code span replaced
 * by one backtick, `open` says that a run of backticks on it is closed by none; a fenced block is skipped whole, and so is each line of an indented one (four columns in, behind a blank line, where nothing above can make it text). Shared by the reader and by the test's reference reader, so what counts as code is decided in one place.
 * A fence is read relative to the list item it sits in (CommonMark): its opener and closer sit at most three spaces past the item's content column, so a fenced sample under "1. Install" is
 * code at four spaces in, and a line less indented than that column ends the item and, with it, an unclosed fence.
 * Two named approximations, so that no link is lost to them: an indented line behind a list item or a footnote that may still hold it, in a raw HTML block or with no blank line before it is read as text, code or not;
 * and one list mark is read per line. A line of a raw HTML block opens no fence, unless that block opens behind a list mark. A list mark opens an item wherever it stands, so a numbered line that goes on with a paragraph and holds a fence opens that fence. */
export function proseLines(text, counter) {
  const out = [];
  let fence = null; // while inside a fenced block: its character, the length of its opener and the content column of the item it sits in (0 at the top level)
  let behindBlank = true; // is the line before blank, the start of the text, or indented code?
  let held = false; // may a list item or a footnote opened above still hold this line? Then an indented line is read as text
  let html = null; // the end of the raw HTML block that is open (a blank line does not end it), or null
  const items = []; // the content columns of the list items the current line sits in, outermost first
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const { ind, rest } = leadOf(raw);
    const blank = rest === '';
    if (fence) {
      if (blank || ind >= fence.base) {
        // a closing fence is at most three spaces past the item's column, of the opener's own character, at least as long, with nothing after it
        const close = FENCE_CLOSE.exec(rest);
        if (!blank && ind - fence.base <= 3 && close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
        continue;
      }
      fence = null; // the line is less indented than the item the fence sat in: the item is over, and the fence with it; this line is read below
    }
    if (blank) behindBlank = true;
    else {
      if (behindBlank && ind === 0) held = false; // behind a blank line, a line at the margin ends every item
      if (behindBlank && !held && !html && ind >= 4) continue; // indented code, where nothing above can make it text
      const opens = /^<(?:(pre|script|style|textarea)\b|!--)/i.exec(rest);
      if (opens && !html) html = opens[1] ? /<\/(?:pre|script|style|textarea)>/i : { test: (s) => s.includes('-->') }; // CommonMark ends a comment block at these three signs and at nothing else, --!> included
      if (html?.test(rest)) html = null;
      held ||= LIST_MARK.test(rest) || /^\[\^[^\]]+\]:/.test(rest);
      behindBlank = false;
    }
    if (!blank) while (items.length && ind < items[items.length - 1]) items.pop();
    const base = items.length ? items[items.length - 1] : 0;
    let at = ind;
    let body = rest;
    const mark = !blank && ind - base <= 3 ? LIST_MARK.exec(rest) : null;
    if (mark) {
      const inner = leadOf(rest.slice(mark[1].length), ind + mark[1].length);
      const gap = inner.rest === '' ? 1 : inner.ind; // an item with nothing behind its mark starts one column after it
      items.push(ind + mark[1].length + (gap >= 5 ? 1 : gap)); // five columns or more after the marker: the item starts one column after it and the rest is an indented code block
      at = ind + mark[1].length + gap;
      body = inner.rest;
    }
    const open = !blank && !html && at - (mark ? items[items.length - 1] : base) <= 3 ? FENCE_OPEN.exec(body) : null;
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) { fence = { ch: open[1][0], len: open[1].length, base: mark ? items[items.length - 1] : base }; continue; }
    const runs = { open: false };
    out.push({ raw, line: maskCodeSpans(raw, counter, runs), open: runs.open, n: i + 1, deep: !blank && at - (items.length ? items[items.length - 1] : 0) > 3 });
  }
  return out;
}

const nameOf = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase(); // a reference's name, as it is compared
/** The outward links of a markdown text: [{ url, line, lineText }], fenced blocks and inline code spans skipped, fragments kept on `url` for the report.
 * `counter`, when given, receives the work, not a clock: `steps`, one per position the reader visits and one per character that an autolink run, a destination or a definition reads, and `spans`, one per character read to close a code span. */
export function extractLinks(text, counter) {
  const out = [];
  const prose = proseLines(text, counter), uses = new Map(); // a reference's name -> is every use of it a picture?
  for (const { line } of prose) for (const m of line.matchAll(/(!?)\[([^[\]]*)\](?:\[([^[\]]*)\])?(?![(:])/g)) { const k = nameOf(m[3] || m[2]); uses.set(k, m[1] === '!' && !escaped(line, m.index) && uses.get(k) !== false); }
  // a definition may run over the end of a line (its name, its address, its title), so a line that opens like one is read with the three behind it. A title that is still open there, with more lines to come,
  // is taken for one that closes: a name too many only has more addresses asked
  const plain = (i) => prose[i].line.replace(/^(?: {0,4}>)*[ \t]*/, '');
  const defined = new Set(prose.flatMap(({ n }, i) => {
    let t = plain(i);
    if (t[0] !== '[') return [];
    const goesOn = (k) => prose[i + k]?.n === n + k && plain(i + k) !== '';
    let k = 1;
    for (; k <= 3 && goesOn(k); k++) t += '\n' + plain(i + k);
    if (counter) counter.steps += t.length;
    const d = WHOLE_DEFINITION.exec(t) ?? (k > 3 && goesOn(k) ? OPEN_DEFINITION.exec(t) : null);
    return d && d[1].trim() ? [nameOf(d[1])] : [];
  }));
  for (const { raw, line, n } of prose) {
    // a markdown link or image destination, an autolink, an HTML href, and an address with no mark around it (a reference definition's among them)
    const images = [];
    const def = DEFINITION.exec(line);
    linkUrls(line, counter, images, defined).forEach((url, k) => out.push({ url, line: n, lineText: raw, image: images[k] || (k === 0 && def !== null && uses.get(nameOf(def[1])) === true) }));
  }
  return out;
}

// A code span is a run of backticks closed by the next run of the SAME length (CommonMark); each span is replaced by one backtick so the text around it does not join. A run with no closer
// is literal text, and so is a backtick behind a backslash, outside a span. A span is read within one line, as a link is: one that runs over a line break is not seen.
const maskCodeSpans = (line, counter, runs) => {
  let out = '';
  let i = 0;
  const last = new Map(); // where the last run of each length begins, so that no run is looked for that is not there
  for (const m of line.matchAll(/`+/g)) last.set(m[0].length, m.index);
  while (i < line.length) {
    if (line[i] === BACKSLASH) { out += line.slice(i, i + 2); i += 2; continue; }
    if (line[i] !== '`') { out += line[i++]; continue; }
    let n = 0;
    while (line[i + n] === '`') n++;
    let j = i + n;
    let close = -1;
    while ((last.get(n) ?? -1) >= j && j < line.length && close < 0) {
      let m = 0;
      while (line[j + m] === '`') m++;
      if (counter) counter.spans = (counter.spans ?? 0) + (m || 1);
      if (m === 0) { j++; continue; }
      if (m === n) close = j; else j += m;
    }
    if (close < 0) { runs.open = true; out += line.slice(i, i + n); i += n; } else { out += '`'; i = close + n; }
  }
  return out;
};
// A markdown link destination starting at the `]` at p: `(` and an http(s) address read to a space, a `>` or the parenthesis that closes the link; a `(` inside the address is matched by
// its own `)` (CommonMark allows balanced parentheses), so `item(v2)` is not cut at its first `)`. An unbalanced `(` runs the address to the end of its line.
const markdownDest = (line, p, opened) => {
  if (line[p + 1] !== '(') return null;
  const s = p + 2;
  const scheme = line.startsWith('https://', s) ? 8 : line.startsWith('http://', s) ? 7 : 0;
  if (!scheme) return null;
  let depth = 0;
  let e = s + scheme;
  while (e < line.length && !/[\s>]/.test(line[e])) {
    if (line[e] === '(') depth++;
    else if (line[e] === ')') { if (depth === 0) break; depth--; }
    e++;
  }
  return { url: line.slice(s, e), end: opened && depth === 0 ? titleEnd(line, e, ')') : e }; // an address that is only http:// or https:// is a link too, and a finding
};
// The title behind an address, in its three forms (CommonMark, link titles), from the white space before it: its text is no place for a link. Read within one line; one that is not closed is no title. Behind a `]` that closes no link of this
// line (linkUrls) it is text, and an address in it a link: a link whose text began on the line before has the addresses of its title asked too, never the other way round.
const TITLE = /[ \t]+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))[ \t]*/y;
const titleEnd = (line, p, close) => { TITLE.lastIndex = p; const m = TITLE.exec(line); return m && (close ? line[TITLE.lastIndex] === close : TITLE.lastIndex === line.length) ? TITLE.lastIndex : p; };
// Is the `(` behind the ] at p the rest of a whole link: an address (any, or none), a title or none, and the parenthesis that closes it? One that is still open where the line ends may be, so it counts as one:
// a link around it is then none, and its title is read. An address holds at most 32 open parentheses, as GitHub's own reader has it, which also keeps this read short.
const CLOSES = /[ \t]*\)/y;
const wholeLink = (line, p, counter) => {
  let e = p + 2;
  while (line[e] === ' ' || line[e] === '\t') e++;
  if (line[e] === '<') {
    for (e++; e < line.length && line[e] !== '>' && line[e] !== '<'; e++) { if (counter) counter.steps++; if (line[e] === BACKSLASH) e++; }
    if (line[e] !== '>') return false;
    e++;
  } else {
    let depth = 0;
    for (; e < line.length && !/\s/.test(line[e]); e++) {
      if (counter) counter.steps++;
      if (line[e] === BACKSLASH) e++;
      else if (line[e] === '(') { if (++depth > 32) return false; } else if (line[e] === ')' && depth-- === 0) break;
    }
    if (depth > 0) return false;
  }
  if (e >= line.length) return true;
  CLOSES.lastIndex = e;
  return CLOSES.test(line) || titleEnd(line, e, ')') > e;
};
const HREF_DEST = /href=["'](https?:\/\/[^"']*)["']/y;
// An address with no mark around it is a link too on GitHub: at the start of a line, or after a white space or one of `*_~(`, up to a white space or a `<`, without the punctuation that ends
// the sentence, a closing parenthesis it did not open, or an entity at its end (GFM, extended autolinks). A reference definition's address is one of these.
const bareAddress = (line, p, counter) => {
  const from = p + (line.startsWith('https://', p) ? 8 : line.startsWith('http://', p) ? 7 : 0);
  if (from === p || (p > 0 && !/[\s*_~(]/.test(line[p - 1])) || !/^[\p{L}\p{N}]/u.test(line.slice(from, from + 2))) return null;
  let e = from, open = 0;
  for (; e < line.length && line[e] !== '<' && line[e] !== '`' && !/\s/.test(line[e]) && !line.startsWith('](', e); e++) open += line[e] === '(' ? 1 : line[e] === ')' ? -1 : 0;
  const end = e;
  if (counter) counter.steps += end - p;
  for (;;) {
    if (e > from && '?!.,:*_~\'"'.includes(line[e - 1])) e--;
    else if (e > from && line[e - 1] === ')' && open < 0) { e--; open++; }
    else if (e > from && line[e - 1] === ';' && /&[a-z0-9]{1,31};$/i.test(line.slice(Math.max(from, e - 33), e))) e = line.lastIndexOf('&', e - 1);
    else break;
  }
  return e > from ? { url: line.slice(p, e), end } : null;
};
// `[name]: ` at the start of a line: what follows, up to a white space, is the address of a reference, as written
const DEFINITION = /^(?: {0,4}>)* {0,4}\[(?!\^)((?:[^\]\\]|\\.)+)\]:[ \t]*/;
// A definition with nothing left out: its name, an address, a title or none, and the end of a line (CommonMark, link reference definitions). What only opens like one defines nothing.
const WHOLE_DEFINITION = /^\[(?!\^)((?:[^[\]\\]|\\[^])+)\]:[ \t]*(?:\n[ \t]*)?(?:<(?:[^<>\n\\]|\\.)*>|[^\s<]\S*)(?:[ \t]+(?:"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\((?:[^()\\]|\\[^])*\)))?[ \t]*(?:\n|$)/;
// The same with a title that has not closed where the text ends
const OPEN_DEFINITION = /^\[(?!\^)((?:[^[\]\\]|\\[^])+)\]:[ \t]*(?:\n[ \t]*)?(?:<(?:[^<>\n\\]|\\.)*>|[^\s<]\S*)[ \t]+(?:"(?:[^"\\]|\\[^])*|'(?:[^'\\]|\\[^])*|\((?:[^()\\]|\\[^])*)$/;
// The label behind a reference's text, `[name]` or `[]`
const LABEL = /\[((?:[^[\]\\]|\\.)*)\]/y;
const isStop = (c) => c === undefined || c === '>' || /\s/.test(c);
// CommonMark reads a character after an ODD run of backslashes as text, so `\![x](u)` is a bang and a link, and
// `\\![x](u)` is a backslash and an image. The backslash is built from its code point, so no tool on the way can halve it.
const BACKSLASH = String.fromCharCode(92);
const escaped = (line, i) => { let n = 0; while (i - 1 - n >= 0 && line[i - 1 - n] === BACKSLASH) n++; return n % 2 === 1; };

/** The URLs of one line, in its four shapes, read left to right in one pass; a failed autolink run is skipped, because a < inside it stops at the same character.
 * `images`, when given, receives one boolean per URL: true for a markdown IMAGE destination (`![alt](url)`), whose [ follows a ! (a badge wrapped in a
 * link gives its image first, then the link). `defined` holds the names the page defines: a reference to one is a link, and so none stands around it. */
export function linkUrls(line, counter, images, defined = new Set()) {
  const urls = [];
  const brackets = []; // one entry per open [: does it open an image?
  // a link holds no other link (CommonMark), so once one closes, every [ that is open around it opens none: those below `dead`. `opened` is the last ] that closes a link or an image.
  let dead = 0, opened = -1, bracket = -1; // `bracket`: the last [ or ] read
  let skipAutolinkUntil = -1, bareUntil = -1;
  const address = DEFINITION.exec(line)?.[0].length ?? -1;
  let p = 0;
  while (p < line.length) {
    if (counter) counter.steps++;
    let hit = null;
    if (line[p] === '[' && !escaped(line, p)) { brackets.push(p > 0 && line[p - 1] === '!' && !escaped(line, p - 1)); bracket = p; }
    if (line[p] === ']') {
      let image = false;
      if (brackets.length && !escaped(line, p)) {
        image = brackets.pop();
        const at = brackets.length;
        if (image || at >= dead) opened = p;
        dead = !image && line[p + 1] === '(' && wholeLink(line, p, counter) ? at : Math.min(dead, at);
        const own = line[bracket] === '[' ? line.slice(bracket + 1, p) : ''; // a text with a bracket in it is no name
        if (counter) counter.steps += own.length;
        bracket = p;
        LABEL.lastIndex = p + 1;
        const label = LABEL.exec(line);
        if (defined.has(nameOf(label && label[1].trim() ? label[1] : own))) { if (!image) dead = at; if (label) { p = LABEL.lastIndex; continue; } }
      }
      const d = markdownDest(line, p, opened === p);
      if (d) hit = { url: d.url, end: d.end, image };
    } else if (p === address && /^https?:\/\//.test(line.slice(p, p + 8))) {
      let e = p;
      while (e < line.length && !/\s/.test(line[e])) e++;
      hit = { url: line.slice(p, e), end: titleEnd(line, e) };
    } else if (line[p] === 'h') {
      HREF_DEST.lastIndex = p;
      const m = HREF_DEST.exec(line);
      hit = m ? { url: m[1], end: p + m[0].length } : p < bareUntil ? null : bareAddress(line, p, counter);
      if (hit && !m) { bareUntil = hit.end; hit.end = p + 1; } // read on from inside it: a link of another shape there is not lost to it
    } else if (line[p] === '<' && p >= skipAutolinkUntil) {
      const prefix = line.startsWith('https://', p + 1) ? 8 : line.startsWith('http://', p + 1) ? 7 : 0;
      if (prefix) {
        const from = p + 1 + prefix;
        let e = from;
        while (e < line.length && !isStop(line[e])) { e++; if (counter) counter.steps++; }
        if (line[e] === '>') hit = { url: line.slice(p + 1, e), end: p === address ? titleEnd(line, e + 1) : opened === p - 2 && line[p - 1] === '(' ? titleEnd(line, e + 1, ')') : e + 1 };
        else skipAutolinkUntil = e;
      }
    }
    if (hit) { urls.push(hit.url); if (images) images.push(hit.image === true); p = hit.end; } else p++;
  }
  return urls;
}

const errorName = (e) => (e && (e.name === 'TimeoutError' ? 'timeout' : e.cause?.code || e.code || e.name)) || 'error';
// Why a link was not checked, in the words the run prints
const NOT_ASKED = {
  unread: 'this host has not been read',
  closed: 'this check does not ask this host',
  robots: 'the robots file of this host is not the one it was read with, or did not answer',
  route: 'the REST API has no answer for this kind of page',
  refused: 'the REST API does not answer for this page (HTTP 403)',
  moved: 'the REST API names another address for this page (it has moved), and that one is not asked',
  issue: 'the REST API says this number is an issue, not a pull request',
  pull: 'the REST API says this number is a pull request, not an issue',
};

const ROBOTS_MAX_BYTES = 524288; // RFC 9309 section 2.5 asks a reader to take at least 500 KiB
/** Is the host's robots file, byte for byte, the one whose sha256 its line keeps? Read once a run (`cache`), before the first question; any answer but a whole 200 is a no. */
const robotsSame = (fetchFn, host, sha256, timeoutMs, cache) => {
  if (!cache.has(host)) cache.set(host, (async () => {
    try {
      const r = await fetchFn(`https://${host}/robots.txt`, { method: 'GET', redirect: 'manual', headers: { 'user-agent': USER_AGENT, accept: 'text/plain,*/*;q=0.8' }, signal: AbortSignal.timeout(timeoutMs) });
      const hash = createHash('sha256'); let size = 0;
      for await (const part of r.body ?? []) { size += part.length; if (r.status !== 200 || size > ROBOTS_MAX_BYTES) return false; hash.update(part); }
      return r.status === 200 && hash.digest('hex') === sha256;
    } catch { return false; }
  })());
  return cache.get(host);
};

/** Follow the chain by hand: { status, finalUrl, hops } or { status: 0, error, finalUrl } when nothing answered. Never throws.
 * A hop into a host on `skipHosts` (lower-case) is not fetched: the chain stops there with { skippedHost, finalUrl }, because the caller's skip list
 * names hosts this check must never ask, and a redirect is the asked server's choice, not the caller's. The same holds, at the first address and at every hop,
 * for `hosts`, the list of the hosts that were read: only an `open` or an `own` one is fetched, an `api` one ends the chain with { api: true, finalUrl }
 * for the caller to ask its REST API, and any other with { notAsked, finalUrl }, the reason in words. An open host whose line keeps the hash of its robots file (`robots`) is asked only
 * while that file is the same; `robots` here is the run's own memory of those answers. */
export async function probe(fetchFn, url, { timeoutMs = DEFAULT_TIMEOUT_MS, maxHops = MAX_HOPS, skipHosts = [], hosts = LINK_HOSTS, robots = new Map() } = {}) {
  let u = url;
  for (let hops = 0; ; hops++) {
    const { host } = new URL(u), row = hosts.get(host), verdict = row?.verdict;
    if (verdict === 'api') return { api: true, finalUrl: u, hops };
    if (verdict !== 'open' && verdict !== 'own') return { notAsked: verdict === 'closed' ? NOT_ASKED.closed : NOT_ASKED.unread, finalUrl: u, hops };
    if (row.robots !== undefined && !await robotsSame(fetchFn, host, row.robots, timeoutMs, robots)) return { notAsked: NOT_ASKED.robots, finalUrl: u, hops };
    let r;
    try {
      r = await fetchFn(u, { method: 'GET', redirect: 'manual', headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      return { status: 0, error: errorName(e), finalUrl: u, hops };
    }
    try { await r.body?.cancel(); } catch { /* the body is not the answer */ }
    const location = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
    if (!location) return { status: r.status, finalUrl: u, hops };
    if (hops >= maxHops) return { status: r.status, error: `more than ${maxHops} redirects`, finalUrl: u, hops };
    let next;
    try { next = new URL(location, u); } catch { return { status: r.status, error: `a redirect to an unreadable location (${location})`, finalUrl: u, hops }; }
    // a redirect to an address that is not a web page (data:, javascript:, ftp:) is a refusal, never a hop: its "answer" would be judged as the page's
    if (next.protocol !== 'http:' && next.protocol !== 'https:') return { status: r.status, error: `a redirect to an address that is not a web address (${next.protocol})`, finalUrl: u, hops };
    if (skipHosts.includes(next.hostname.toLowerCase())) return { status: r.status, skippedHost: next.hostname.toLowerCase(), finalUrl: next.href, hops: hops + 1 };
    u = next.href;
  }
}

/** One message for a link given its probe result, or null when the link is fine. */
export function judge(link, result) {
  const asked = new URL(link.url);
  asked.hash = '';
  if (result.status === 0) return `no answer (${result.error})`;
  if (result.error) return `${result.error} (last at ${result.finalUrl})`;
  if (result.status === 429) return 'HTTP 429, rate limited: not retried, read it by hand';
  if (result.status < 200 || result.status >= 300) return `HTTP ${result.status}${result.finalUrl !== asked.href ? ` after a redirect to ${result.finalUrl}` : ''}`;
  const final = new URL(result.finalUrl);
  if (final.protocol !== 'http:' && final.protocol !== 'https:') return `the final address is not a web address (${final.protocol})`;
  // a sign-in wall that names the asked page in a recognised return parameter (GitHub's /login?return_to=<the page>, a ?next=...) stands in front of the page, not instead of it; a query that
  // only contains the asked URL (a site search page, a "?q=<the page>") is a page that is gone
  const sameAsked = (v) => { try { return new URL(v).href === asked.href; } catch { return false; } };
  const wall = RETURN_PARAMS.some((k) => final.searchParams.getAll(k).some(sameAsked));
  const segs = segments(asked);
  if (segs.length >= 2 && !wall) {
    const last = segs[segs.length - 1];
    if (!segments(final).includes(last)) return `redirected to ${result.finalUrl}, which dropped "${last}": the page the link names is not there`;
  }
  if (SOON.test(link.lineText)) return `the page answers HTTP ${result.status}, so the "publishing soon" note beside the link is stale`;
  return null;
}

// A timeout reaches the engine under several names: the abort signal's own (`timeout`), undici's connect, headers and body
// timeouts (its connect timeout defaults to 10 s, the engine's own figure, so a room that raises FRONT_DOOR_LINKS_TIMEOUT_MS meets it first) and the
// system's ETIMEDOUT. Each is the one cause the ruling names. EAI_AGAIN (a name that does not resolve right now) is not one of them.
// Node's own connect timeout too; when address-family selection has tried every address and holds no error, lib/net.js
// (v22.x and v24.x) destroys the socket with ERR_SOCKET_CONNECTION_TIMEOUT. The pattern is anchored: a code that only contains a name is no timeout.
const TIMEOUT_NAMES = /^(timeout|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT|ETIMEDOUT|ERR_SOCKET_CONNECTION_TIMEOUT)$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryable = (r) => r.status === 0 || (r.status >= 500 && r.status < 600) || r.status === 408;

export const API_HOST = 'https://api.github.com';
const API_HOSTNAME = new URL(API_HOST).hostname;
// github.com's own top-level routes: a one- or two-segment path that starts with one of these is a product page (/pricing, /sponsors/<user>, /orgs/<org>, /topics/<topic>), never an account or a
// repository, so it has no route here and is not checked. THE LIST IS OURS AND INCOMPLETE: GitHub publishes no list of its reserved names (searched 2026-11-17; the lists on the
// web are third-party), so these are the product routes the house has seen. The two ways it can be wrong are not alike. A name that is here and is a real account or organisation (a second route
// called community was removed for that reason: github.com/community is an organisation) only leaves that link not checked. A name that is missing from it is asked as an account: a false 404 is
// then a finding for a link that may be fine, and a false 2xx hides a dead page. So the list errs toward length, and a link to a missing name is added here with a test.
export const RESERVED_ROUTES = new Set(['about', 'account', 'advisories', 'apps', 'assets', 'codespaces', 'collections', 'contact', 'copilot', 'customer-stories', 'dashboard', 'discussions',
  'education', 'enterprise', 'events', 'explore', 'features', 'git-guides', 'github-copilot', 'home', 'issues', 'join', 'login', 'logout', 'marketplace', 'mcp', 'mobile', 'models', 'new', 'notifications', 'orgs',
  'organizations', 'partners', 'premium-support', 'pricing', 'pulls', 'readme', 'resources', 'search', 'security', 'sessions', 'settings', 'signup', 'site', 'sitemap', 'solutions', 'sponsors', 'stars', 'status', 'team',
  'topics', 'trending', 'users', 'watching', 'why-github']);
// A page of a repository that stands whenever the repository does, and the four a repository can switch off (the page then answers 404), each with the field that says so
const REPO_PAGES = new Set(['actions', 'activity', 'branches', 'commits', 'forks', 'graphs', 'labels', 'milestones', 'network', 'pulls', 'pulse', 'releases', 'security', 'stargazers', 'tags', 'watchers']);
const SWITCHED_PAGES = { discussions: 'has_discussions', issues: 'has_issues', pulls: 'has_pull_requests', wiki: 'has_wiki' };
/** The REST route that answers for a github.com page, or null for a page the API has no twin for (a product page, one discussion, one wiki page, a compare view).
 * A path with a tail its route does not cover (`/pull/5/files`, `/security/policy/x`) is another page, so it has no route: a page nobody was asked about is never a page that answers.
 * The page's query and fragment are not the page. A blob or a tree link asks the contents API at its ref: the ref is a query value, decoded once and then percent-encoded, so a plus sign in a
 * branch name reaches the API as %2B (a form decoder reads a bare + as a space) and a ref written with an encoded slash (release%2Fv1) stays one ref. A ref that holds a slash, written
 * plainly (feature/x), cannot be told from the start of the path: `refParts` says how many parts the ref takes, and viaApi asks with more of them where the first answer is a 404. */
export function apiRouteOf(url, refParts = 1) {
  let u;
  try { u = new URL(url); } catch { return null; }
  // an explicit port other than the scheme's own is another server, and so is a look-alike host; the URL parser drops a default port
  if (u.host !== 'github.com') return null;
  const segs = u.pathname.split('/').filter(Boolean);
  if (!segs.length || RESERVED_ROUTES.has(segs[0].toLowerCase())) return null;
  if (segs.length === 1) return /^[A-Za-z0-9-]+$/.test(segs[0]) ? `/users/${segs[0]}` : null;
  // a name of dots only would climb out of /repos in the API's own URL (the parser has already resolved a written one)
  if (![segs[0], segs[1]].every((s) => /^[A-Za-z0-9._-]+$/.test(s) && !/^[.]+$/.test(s))) return null;
  const repo = `/repos/${segs[0]}/${segs[1]}`;
  const [, , page, a, ...rest] = segs;
  if (!page) return repo;
  if (page === 'blob' || page === 'tree') {
    const parts = a ? [a, ...rest] : [];
    if (parts.length < refParts + (page === 'blob' ? 1 : 0)) return null;
    let ref;
    try { ref = encodeURIComponent(decodeURIComponent(parts.slice(0, refParts).join('/'))); } catch { return null; }
    return `${repo}/contents${parts.slice(refParts).map((s) => '/' + s).join('')}?ref=${ref}`;
  }
  if ((page === 'issues' || page === 'pull') && /^[0-9]+$/.test(a ?? '') && !rest.length) return `${repo}/issues/${a}`;
  if (page === 'commit' && /^[0-9a-f]{7,40}$/i.test(a ?? '') && !rest.length) return `${repo}/commits/${a}`;
  if (page === 'releases' && a === 'latest' && !rest.length) return `${repo}/releases/latest`;
  // a tag with no Release has a page there too, so the tag is what is asked
  if (page === 'releases' && a === 'tag' && rest.length) return `${repo}/git/ref/tags/${rest.join('/')}`;
  if (page === 'actions' && a === 'workflows' && rest.length) return rest.length === 1 || (rest.length === 2 && rest[1] === 'badge.svg') ? `${repo}/actions/workflows/${rest[0]}` : null;
  if (page === 'security' && a === 'advisories' && rest.length === 1 && /^GHSA(-[0-9a-z]{4}){3}$/i.test(rest[0])) return `${repo}/security-advisories/${rest[0]}`;
  // the private reporting form is there only while the repository has it switched on, and has a question of its own
  if (page === 'security' && a === 'advisories' && rest.join('/') === 'new') return `${repo}/private-vulnerability-reporting`;
  if (page === 'security' && a === 'advisories' && !rest.length) return repo;
  if (page === 'issues' && a === 'new' && (!rest.length || rest.join() === 'choose')) return repo;
  if (!rest.length && ((page === 'network' && ['members', 'dependencies'].includes(a)) || (page === 'graphs' && a === 'contributors') || (page === 'security' && a === 'policy'))) return repo;
  return !a && (REPO_PAGES.has(page) || Object.hasOwn(SWITCHED_PAGES, page)) ? repo : null;
}
/** Ask GitHub's REST API for a github.com page: the same result shape as probe. A 2xx is the page's answer;
 * a 404 is a page that is not there; a page its repository has switched off is an error; a rate limit is a 429. Three answers are about something else than the page asked, so the page is not checked:
 * any other 403 (the API does not answer for this page to this caller), a redirect (it has moved, and nothing is known of it where it went), and a number of the other kind (the API answers for an
 * issue and for a pull request at one address, and says which it is; what the site does with such a link GitHub's documentation does not say, searched 2026-12-25). Anything else keeps its status, a finding. THREE RAILS HOLD THE TOKEN: it goes to the one fixed API host, in a header and never in a URL, and no redirect is followed with
 * it. With no token the same question is asked without one. A page only the token's owner can see answers here as it does for that owner: the workflow's own token sees its own repository only. */
const CONTENTS = /^\/repos\/[^/]+\/[^/]+\/contents[/?]/;
const REF_PARTS_MAX = 4; // the parts of a branch name that are tried, ours
export async function viaApi(fetchFn, href, token, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const route = apiRouteOf(href);
  if (!route) return { notAsked: NOT_ASKED.route, what: href, finalUrl: href, hops: 0 };
  const done = (o) => ({ finalUrl: href, hops: 0, ...o });
  const headers = { 'user-agent': USER_AGENT, accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  let r, body = null;
  const [, , page] = new URL(href).pathname.split('/').filter(Boolean);
  const field = Object.hasOwn(SWITCHED_PAGES, page ?? '') && route.split('/').length === 4 ? SWITCHED_PAGES[page] : null;
  const kind = /^\/repos\/[^/]+\/[^/]+\/issues\/[0-9]+$/.test(route) ? page : null; // 'issues' or 'pull', as the link names it
  const form = /^\/repos\/[^/]+\/[^/]+\/private-vulnerability-reporting$/.test(route);
  try {
    r = await fetchFn(API_HOST + route, { method: 'GET', redirect: 'manual', headers, signal: AbortSignal.timeout(timeoutMs) });
    if ((field || kind || form) && r.status === 200) body = await r.json();
  } catch (e) { return done({ status: 0, error: errorName(e) }); }
  try { await r.body?.cancel(); } catch { /* the body is not the answer, or it was read */ }
  // a branch may have a slash in its name, and the address does not say where the name ends: a page that is not there is asked again with one part more in the name
  if (r.status === 404 && CONTENTS.test(route)) {
    for (let n = 2; n <= REF_PARTS_MAX; n++) {
      const again = apiRouteOf(href, n);
      if (!again) break;
      try {
        const other = await fetchFn(API_HOST + again, { method: 'GET', redirect: 'manual', headers, signal: AbortSignal.timeout(timeoutMs) });
        try { await other.body?.cancel(); } catch { /* the body is not the answer */ }
        if (other.status !== 404) { r = other; break; } // a refusal, a limit or a fault of the service is no page that is gone
      } catch (e) { return done({ status: 0, error: errorName(e) }); }
    }
  }
  if (field && body?.[field] === false) return done({ status: 404, error: `the repository has its ${page} switched off` });
  if (form && body?.enabled === false) return done({ status: 404, error: 'the repository has its private reporting form switched off' });
  if (kind && r.status === 200 && Boolean(body?.pull_request) !== (kind === 'pull')) return done({ notAsked: kind === 'pull' ? NOT_ASKED.issue : NOT_ASKED.pull, what: href, asked: true });
  if (r.status === 301 || r.status === 307 || r.status === 308) return done({ notAsked: NOT_ASKED.moved, what: href, asked: true });
  if (r.status === 403) return r.headers.get('x-ratelimit-remaining') === '0' || r.headers.get('retry-after') ? done({ status: 429 }) : done({ notAsked: NOT_ASKED.refused, what: href, asked: true });
  return done({ status: r.status });
}

/**
 * Check the outward links of named texts. `files` = [{ name, text }]. Returns { findings: [{ file, line, url, message }], warnings: [same shape],
 * notChecked: [{ file, line, url, what, why }] (`what` is the host, or the one page the API has no answer for), links: n, fetched: n }, with one fetch per distinct URL per run. `hosts` is the list of the hosts that were read (link-hosts.mjs). `skipHosts` is an array of host names (lower-case) to leave alone, reported as skipped.
 * An IMAGE destination whose host timed out (any name in TIMEOUT_NAMES), answered a 5xx or a 408, each after the retry, or a 429, which is never retried, is a WARNING, never a finding (main's
 * ruling); any other no-answer (a name that does not resolve, a refused connection, a bad certificate) is a finding: a badge image says
 * nothing about the repository (shields.io answers 200 for a repository that does not exist, measured 2026-11-27), so only its transport can fail, and a
 * slow badge host turned rooms red with nothing broken in them. An image that answers any other 4xx, and every link, still fail the run.
 */
export async function checkFiles(files, { fetchFn = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, retryMs = DEFAULT_RETRY_MS, maxHops = MAX_HOPS, skipHosts = [], hosts = LINK_HOSTS, token = '', sleepFn = sleep } = {}) {
  const findings = [];
  const warnings = [];
  const notChecked = [];
  const robots = new Map(); // a host's robots file is read once a run
  const ask = async (href) => {
    const r = await probe(fetchFn, href, { timeoutMs, maxHops, skipHosts, hosts, robots });
    if (!r.api) return r;
    if (skipHosts.includes(API_HOSTNAME)) return { skippedHost: API_HOSTNAME, finalUrl: r.finalUrl, hops: r.hops };
    return { ...await viaApi(fetchFn, r.finalUrl, token, timeoutMs), hops: r.hops };
  };
  const seen = new Map();
  const skipped = [];
  let links = 0;
  for (const { name, text } of files) {
    for (const link of extractLinks(text)) {
      links++;
      let target;
      try { target = new URL(link.url); target.hash = ''; } catch { findings.push({ file: name, line: link.line, url: link.url, message: 'not a readable URL' }); continue; }
      if (skipHosts.includes(target.hostname.toLowerCase())) { skipped.push(link.url); continue; }
      let result = seen.get(target.href);
      if (!result) {
        result = await ask(target.href);
        if (retryable(result)) { await sleepFn(retryMs); result = await ask(target.href); }
        seen.set(target.href, result);
      }
      if (result.skippedHost) { skipped.push(link.url); continue; }
      if (result.notAsked) { notChecked.push({ file: name, line: link.line, url: link.url, what: result.what ?? new URL(result.finalUrl).host, why: result.notAsked }); continue; }
      const message = judge(link, result);
      if (!message) continue;
      // Only a host that times out, answers a 5xx, answers 408 or answers 429 is trouble an image may ride out. A name that does
      // not resolve, a refused connection or a bad certificate says the host is gone or broken, so the image fails the run like a link.
      const hostTrouble = (result.status === 0 && TIMEOUT_NAMES.test(result.error)) || (result.status >= 500 && result.status < 600) || result.status === 408 || result.status === 429;
      (link.image && hostTrouble ? warnings : findings).push({ file: name, line: link.line, url: link.url, message });
    }
  }
  // a link nobody was asked about is not a fetch; one that was asked and led into a host that is not asked is, and so is one whose answer was about something else
  return { findings, warnings, notChecked, links, fetched: [...seen.values()].filter((r) => (!r.hops && !r.asked ? !r.notAsked && !r.skippedHost : true)).length, skipped };
}
