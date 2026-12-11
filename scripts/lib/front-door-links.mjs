// front-door-links.mjs -- every outward http(s) link of a front-door markdown file answers, at the page it names.
//
// WHY: a room's link-check.yml checks the links INSIDE the repository (relative paths, anchors); nothing read the links that leave it. That class
// slipped past every room for weeks: six READMEs said their GitBook page was "publishing soon" while the page was live, one Docs link answered 404,
// and one redirected to the docs root with the tool's own page dropped. A visitor reads the README before anything else, so its outward links are
// claims the repository makes. They are checked on every change to a front door and on a weekly clock: a page rots while the README stands still.
//
// A FINDING: a final status outside 2xx after at most MAX_HOPS redirects · no answer (a network error, a timeout) · HTTP 429 (reported, never retried),
// each except an image's host trouble (the WARNING below)
// · a redirect chain whose final path lost the last segment of a link TWO OR MORE segments deep (docs.example/tools/x -> docs.example/, the deep link
// lost; a one-segment link may land on a site root, the shape of a stable entry link) · a "publishing soon" or "coming soon" note on the line of a link
// whose page answers.
// A WARNING, never a finding: an IMAGE destination (`![alt](url)`) whose host times out, answers a 5xx, answers 408
// (the host's own request timeout) or answers 429 after the retry. An image says nothing about the repository and only its host's transport can fail, so a slow host must not turn a run red; an
// image that answers any other 4xx (a 404, a 403, a 410), or whose host name does not resolve, refuses the connection or shows a bad certificate, is still a finding, and so is every link.
// A NAMED LIMIT of that rule: "times out" is read from the error's code (TIMEOUT_NAMES). When a host has several addresses and every attempt fails,
// Node raises an aggregate whose code is its FIRST error's (lib/internal/errors.js, `this.code = errors[0]?.code`), so a slow host on a runner with no
// route for the first address family can arrive as ENETUNREACH and fail the run as a host that is gone. The engine does not open the aggregate.
// NOT a finding: a link inside a fenced code block or an inline code span (an example, not a claim) · a mailto:, a relative path, a bare anchor (the
// room's own link check) · a host on the caller's skip list (a placeholder or a host that refuses robots), whether the link names it or a redirect leads into it · a redirect to a sign-in page whose query
// names the asked page (GitHub's /login?return_to=<the page>: a wall in front of the page, not a page that is gone).
// Zero dependencies (Phoenix #2): global fetch. Requests run one at a time with a timeout each, and ONE retry after a pause when the answer was
// no answer, a 5xx or a 408, so a weekly run never hammers a docs host. Every link is fetched once per run, however many lines name it.
export const MAX_HOPS = 5;
export const DEFAULT_TIMEOUT_MS = 10000;
export const DEFAULT_RETRY_MS = 2000;
export const USER_AGENT = 'TheColliery-front-door-links/1 (+https://thecolliery.org)';
const SOON = /\b(?:publishing|coming)\s+soon\b/i;
const RETURN_PARAMS = ['return_to', 'next', 'redirect', 'returnTo'];

const segments = (u) => u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } });

// A line's indentation in columns (a tab runs to the next multiple of four) and what follows it.
const leadOf = (s) => {
  let col = 0;
  let i = 0;
  for (; i < s.length; i++) {
    if (s[i] === ' ') col++;
    else if (s[i] === '\t') col += 4 - (col % 4);
    else break;
  }
  return { ind: col, rest: s.slice(i) };
};
const LIST_MARK = /^([-+*]|[0-9]{1,9}[.)])(?:([ \t]+)|$)/;
const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^(`{3,}|~{3,})[ \t]*$/;

/** The prose of a markdown text, line by line: [{ raw, line, n }] where `n` is the 1-based line number, `raw` the line as written and `line` the same with each inline code span replaced
 * by one backtick; a fenced block is skipped whole. Shared by the reader and by the test's reference reader, so what counts as code is decided in one place.
 * A fence is read relative to the list item it sits in (CommonMark): its opener and closer sit at most three spaces past the item's content column, so a fenced sample under "1. Install" is
 * code at four spaces in, and a line less indented than that column ends the item and, with it, an unclosed fence. A named approximation: a lazy continuation line (less indented than its item,
 * still part of its paragraph) ends the item here, which only ever leaves a later fence read against a smaller column. */
export function proseLines(text) {
  const out = [];
  let fence = null; // while inside a fenced block: its character, the length of its opener and the content column of the item it sits in (0 at the top level)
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
    if (!blank) while (items.length && ind < items[items.length - 1]) items.pop();
    const base = items.length ? items[items.length - 1] : 0;
    let at = ind;
    let body = rest;
    const mark = !blank && ind - base <= 3 ? LIST_MARK.exec(rest) : null;
    if (mark) {
      const gap = mark[2] === undefined ? 1 : mark[2].length;
      const w = gap >= 5 ? 1 : gap; // five spaces or more after the marker: the item starts one space after it and the rest is an indented code block
      items.push(ind + mark[1].length + w);
      at = ind + mark[1].length + w;
      body = rest.slice(mark[1].length + (mark[2] === undefined ? 0 : w));
      if (gap >= 5) body = ' '.repeat(gap - 1) + body;
      const inner = leadOf(body);
      at += inner.ind;
      body = inner.rest;
    }
    const open = !blank && at - (mark ? items[items.length - 1] : base) <= 3 ? FENCE_OPEN.exec(body) : null;
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) { fence = { ch: open[1][0], len: open[1].length, base: mark ? items[items.length - 1] : base }; continue; }
    out.push({ raw, line: maskCodeSpans(raw), n: i + 1 });
  }
  return out;
}

/** The outward links of a markdown text: [{ url, line, lineText }], fenced blocks and inline code spans skipped, fragments kept on `url` for the report.
 * `counter`, when given, receives `steps`: one per position the reader visits and one per character an autolink run reads (the work, not a clock). */
export function extractLinks(text, counter) {
  const out = [];
  for (const { raw, line, n } of proseLines(text)) {
    // a markdown link or image destination, an autolink, an HTML href: the three shapes a front door uses
    const images = [];
    linkUrls(line, counter, images).forEach((url, k) => out.push({ url, line: n, lineText: raw, image: images[k] }));
  }
  return out;
}

// A code span is a run of backticks closed by the next run of the SAME length (CommonMark); each span is replaced by one backtick so the text around it does not join. A run with no closer
// is literal text. A span is read within one line, as a link is: one that runs over a line break is not seen.
const maskCodeSpans = (line) => {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') { out += line[i++]; continue; }
    let n = 0;
    while (line[i + n] === '`') n++;
    let j = i + n;
    let close = -1;
    while (j < line.length && close < 0) {
      if (line[j] !== '`') { j++; continue; }
      let m = 0;
      while (line[j + m] === '`') m++;
      if (m === n) close = j; else j += m;
    }
    if (close < 0) { out += line.slice(i, i + n); i += n; } else { out += '`'; i = close + n; }
  }
  return out;
};
// A markdown link destination starting at the `]` at p: `(` and an http(s) address read to a space, a `>` or the parenthesis that closes the link; a `(` inside the address is matched by
// its own `)` (CommonMark allows balanced parentheses), so `item(v2)` is not cut at its first `)`. An unbalanced `(` runs the address to the end of its line.
const markdownDest = (line, p) => {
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
  return e > s + scheme ? { url: line.slice(s, e), end: e } : null;
};
const HREF_DEST = /href=["'](https?:\/\/[^"']+)["']/y;
const isStop = (c) => c === undefined || c === '>' || /\s/.test(c);
// CommonMark reads a character after an ODD run of backslashes as text, so `\![x](u)` is a bang and a link, and
// `\\![x](u)` is a backslash and an image. The backslash is built from its code point, so no tool on the way can halve it.
const BACKSLASH = String.fromCharCode(92);
const escaped = (line, i) => { let n = 0; while (i - 1 - n >= 0 && line[i - 1 - n] === BACKSLASH) n++; return n % 2 === 1; };

/** The URLs of one line's three shapes, read left to right in one pass; a failed autolink run is skipped, because a < inside it stops at the same character.
 * `images`, when given, receives one boolean per URL: true for a markdown IMAGE destination (`![alt](url)`), whose [ follows a ! (a badge wrapped in a
 * link gives its image first, then the link). */
export function linkUrls(line, counter, images) {
  const urls = [];
  const brackets = []; // one entry per open [: does it open an image?
  let skipAutolinkUntil = -1;
  let p = 0;
  while (p < line.length) {
    if (counter) counter.steps++;
    let hit = null;
    if (line[p] === '[') brackets.push(p > 0 && line[p - 1] === '!' && !escaped(line, p - 1));
    else if (line[p] === ']') {
      const image = brackets.pop() === true;
      const d = markdownDest(line, p);
      if (d) hit = { url: d.url, end: d.end, image };
    } else if (line[p] === 'h') {
      HREF_DEST.lastIndex = p;
      const m = HREF_DEST.exec(line);
      if (m) hit = { url: m[1], end: p + m[0].length };
    } else if (line[p] === '<' && p >= skipAutolinkUntil) {
      const prefix = line.startsWith('https://', p + 1) ? 8 : line.startsWith('http://', p + 1) ? 7 : 0;
      if (prefix) {
        const from = p + 1 + prefix;
        let e = from;
        while (e < line.length && !isStop(line[e])) { e++; if (counter) counter.steps++; }
        if (e > from && line[e] === '>') hit = { url: line.slice(p + 1, e), end: e + 1 };
        else skipAutolinkUntil = e;
      }
    }
    if (hit) { urls.push(hit.url); if (images) images.push(hit.image === true); p = hit.end; } else p++;
  }
  return urls;
}

/** Follow the chain by hand: { status, finalUrl, hops } or { status: 0, error, finalUrl } when nothing answered. Never throws.
 * A hop into a host on `skipHosts` (lower-case) is not fetched: the chain stops there with { skippedHost, finalUrl }, because the caller's skip list
 * names hosts this check must never ask, and a redirect is the asked server's choice, not the caller's. */
export async function probe(fetchFn, url, { timeoutMs = DEFAULT_TIMEOUT_MS, maxHops = MAX_HOPS, skipHosts = [] } = {}) {
  let u = url;
  for (let hops = 0; ; hops++) {
    let r;
    try {
      r = await fetchFn(u, { method: 'GET', redirect: 'manual', headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      return { status: 0, error: (e && (e.name === 'TimeoutError' ? 'timeout' : e.cause?.code || e.code || e.name)) || 'error', finalUrl: u, hops };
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
// No answer or a 5xx: the answers the REST fallback below answers for. A 408 is retried too (`retryable`) but is never sent to the API.
const transient = (r) => r.status === 0 || (r.status >= 500 && r.status < 600);
const retryable = (r) => transient(r) || r.status === 408;

export const API_HOST = 'https://api.github.com';
const API_HOSTNAME = new URL(API_HOST).hostname;
/** The REST route that answers for a github.com page that is a bare repository (/owner/repo), a bare account (/owner) or a file (/owner/repo/blob/<ref>/<path>, asked of
 * the contents API at that ref; the page's query and fragment are not the file), or null for any other page: an issue, a release or a tree has no REST twin here, so its
 * anonymous answer stands. A ref with a slash in it reads as ref plus path, so the API answers 404 and the link stays a finding, as its 5xx would have. */
// github.com's own top-level routes: a one- or two-segment path that starts with one of these is a product page (/pricing, /sponsors/<user>, /orgs/<org>, /topics/<topic>), never an account or a
// repository, so the REST API has no twin for it and its anonymous answer stands. THE LIST IS OURS AND INCOMPLETE: GitHub publishes no list of its reserved names (searched 2026-11-17; the lists on the
// web are third-party), so these are the product routes the house has seen. The two ways it can be wrong are not alike. A name that is here and is a real account or organisation (a second route
// called community was removed for that reason: github.com/community is an organisation) only loses the REST fallback for that link, whose anonymous answer stands, so a 504 stays a finding.
// A name that is missing from it costs a REST answer for a path that is not a repository: a false 404 is then a finding for a link that may be fine, and a false 2xx hides a dead page. So the list
// errs toward length, and a link to a missing name is added here with a test.
export const RESERVED_ROUTES = new Set(['about', 'account', 'advisories', 'apps', 'assets', 'codespaces', 'collections', 'contact', 'copilot', 'customer-stories', 'dashboard', 'discussions',
  'education', 'enterprise', 'events', 'explore', 'features', 'git-guides', 'github-copilot', 'home', 'issues', 'join', 'login', 'logout', 'marketplace', 'mcp', 'mobile', 'models', 'new', 'notifications', 'orgs',
  'organizations', 'partners', 'premium-support', 'pricing', 'pulls', 'readme', 'resources', 'search', 'security', 'sessions', 'settings', 'signup', 'site', 'sitemap', 'solutions', 'sponsors', 'stars', 'status', 'team',
  'topics', 'trending', 'users', 'watching', 'why-github']);
export function apiRouteOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname.toLowerCase() !== 'github.com') return null;
  // T-29sw-1: an explicit non-default port has no REST twin and its page can never be fetched; the URL parser drops a default port, so port is '' for it
  // (:443 on https, :80 on http; :80 on https and any port on http but 80 are not). A link with userinfo (https://user@github.com/...) is NOT refused here, and need not
  // be: the real fetch refuses it before any connection, so with a token the API clears it, which is right for a reader (a browser opens that page); without a token
  // the same link stays a finding. An inconsistency named, not a dead page hidden.
  if (u.port !== '') return null;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.length && RESERVED_ROUTES.has(segs[0].toLowerCase())) return null;
  if (segs.length === 1 && /^[A-Za-z0-9-]+$/.test(segs[0])) return `/users/${segs[0]}`;
  const repo = segs.length >= 2 && /^[A-Za-z0-9._-]+$/.test(segs[0]) && /^[A-Za-z0-9._-]+$/.test(segs[1]);
  if (repo && segs.length === 2) return `/repos/${segs[0]}/${segs[1]}`;
  if (repo && segs.length >= 5 && segs[2] === 'blob') {
    // the ref is a query value: decoded once, then percent-encoded, so a plus sign in a branch name reaches the API as %2B (a form decoder reads a bare + as a space) and a ref written with an
    // encoded slash (release%2Fv1) stays one ref. A ref that holds a slash, written plainly (feature/x), cannot be told from the start of the path: it is read as ref `feature` and path `x/...`,
    // the API answers 404, and that 404 is taken as the page's answer, a named limit of this fallback (it runs only when the anonymous answer stayed 5xx and a token is set).
    let ref;
    try { ref = encodeURIComponent(decodeURIComponent(segs[3])); } catch { return null; }
    return `/repos/${segs[0]}/${segs[1]}/contents/${segs.slice(4).join('/')}?ref=${ref}`;
  }
  return null;
}
/** GitHub's own word in the incident of 2026-11-09 (05:59Z, "Increased timeouts due to surge in anonymous users"; update 08:16Z): "Logged-in users and authenticated requests are
 * unaffected." So a github.com repository, account or file link whose anonymous answer stayed 5xx after the retry is asked once of the REST API with the caller's token: a 2xx or a 404 there
 * is the page's real answer. Anything else (the API's own 5xx, a 401 or 403, no answer, a redirect) returns null and the anonymous answer stands: a 504 that persists stays a finding.
 * The token goes to the one fixed API host, in a header, never into a URL, and a redirect is not followed with it. */
export async function viaApi(fetchFn, target, token, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const route = apiRouteOf(target.href);
  if (!route || !token) return null;
  let r;
  try {
    r = await fetchFn(API_HOST + route, { method: 'GET', redirect: 'manual', headers: { 'user-agent': USER_AGENT, accept: 'application/vnd.github+json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch { return null; }
  try { await r.body?.cancel(); } catch { /* the body is not the answer */ }
  if ((r.status >= 200 && r.status < 300) || r.status === 404) return { status: r.status, finalUrl: target.href, hops: 0, viaApi: true };
  return null;
}

/**
 * Check the outward links of named texts. `files` = [{ name, text }]. Returns { findings: [{ file, line, url, message }], warnings: [same shape], links: n }
 * with one fetch per distinct URL per run. `skipHosts` is an array of host names (lower-case) to leave alone, reported as skipped.
 * An IMAGE destination whose host timed out (any name in TIMEOUT_NAMES), answered a 5xx, a 408 or a 429 after the retry is a WARNING, never a finding (main's
 * ruling); any other no-answer (a name that does not resolve, a refused connection, a bad certificate) is a finding: a badge image says
 * nothing about the repository (shields.io answers 200 for a repository that does not exist, measured 2026-11-27), so only its transport can fail, and a
 * slow badge host turned rooms red with nothing broken in them. An image that answers any other 4xx, and every link, still fail the run.
 */
export async function checkFiles(files, { fetchFn = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, retryMs = DEFAULT_RETRY_MS, maxHops = MAX_HOPS, skipHosts = [], token = '', sleepFn = sleep } = {}) {
  const findings = [];
  const warnings = [];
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
        result = await probe(fetchFn, target.href, { timeoutMs, maxHops, skipHosts });
        if (retryable(result)) { await sleepFn(retryMs); result = await probe(fetchFn, target.href, { timeoutMs, maxHops, skipHosts }); }
        // the REST fallback asks api.github.com: a caller who put that host on the skip list has said this check must never ask it
        if (transient(result) && token && !skipHosts.includes(API_HOSTNAME)) result = (await viaApi(fetchFn, target, token, timeoutMs)) || result;
        seen.set(target.href, result);
      }
      if (result.skippedHost) { skipped.push(link.url); continue; }
      const message = judge(link, result);
      if (!message) continue;
      // Only a host that times out, answers a 5xx, answers 408 or answers 429 is trouble an image may ride out. A name that does
      // not resolve, a refused connection or a bad certificate says the host is gone or broken, so the image fails the run like a link.
      const hostTrouble = (result.status === 0 && TIMEOUT_NAMES.test(result.error)) || (result.status >= 500 && result.status < 600) || result.status === 408 || result.status === 429;
      (link.image && hostTrouble ? warnings : findings).push({ file: name, line: link.line, url: link.url, message });
    }
  }
  return { findings, warnings, links, fetched: seen.size, skipped };
}
