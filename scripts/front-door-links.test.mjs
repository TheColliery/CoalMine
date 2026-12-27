// Front-door links: the outward links of a front door answer at the page they name. Hermetic: a node:http server on the loopback
// stands in for every host, real fetch runs against it, and the CLI is spawned against a fixture that names it. No real network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import * as engine from './lib/front-door-links.mjs';
import { LINK_HOSTS, VERDICTS } from './lib/link-hosts.mjs';

const { USER_AGENT, probe: probeListed, judge, checkFiles: checkListed, apiRouteOf, viaApi } = engine;
// The two readers walk a text in loops of their own, and no timer runs inside such a loop: with an ending line gone the file would run until something outside stops it. node:vm ends one, and the test then fails by its name
const BOX = vm.createContext({ go: null }), RUN = new vm.Script('go()');
const ending = (read) => (...args) => { BOX.go = () => read(...args); return RUN.runInContext(BOX, { timeout: 20000 }); };
const extractLinks = ending(engine.extractLinks), proseLines = ending(engine.proseLines);

// Most rows below are about what the engine does with an answer, so they run with every host open (github.com keeps its REST route); the rows on the list itself hand in their own, or the real one.
const ANY_HOST = { get: (h) => ({ verdict: h === 'github.com' ? 'api' : 'open' }) };
const probe = (fetchFn, url, o) => probeListed(fetchFn, url, { hosts: ANY_HOST, ...o });
const checkFiles = (files, o) => checkListed(files, { hosts: ANY_HOST, ...o });
// The command line file reads the list beside it and takes no other, so it runs from a copy whose list opens this file's own loopback server and nothing more.
// The real path, because a temp folder can be spelled two ways (a Windows short name, macOS's /private) and some rows below switch the resolving off.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const COPY_BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-cli-'));
process.once('exit', () => fs.rmSync(COPY_BOX, { recursive: true, force: true }));
const COPY = fs.realpathSync.native(COPY_BOX);
fs.mkdirSync(path.join(COPY, 'lib'));
for (const f of ['front-door-links.mjs', 'lib/front-door-links.mjs', 'lib/read-text.cjs']) fs.copyFileSync(path.join(HERE, f), path.join(COPY, f));
const listFor = (hosts) => `export const LINK_HOSTS = new Map(${JSON.stringify(hosts.map(([h, verdict]) => [h, { verdict, read: '2026-01-01' }]))});\n`;
fs.writeFileSync(path.join(COPY, 'lib', 'link-hosts.mjs'), listFor([]));
const CLI = path.join(COPY, 'front-door-links.mjs');
let server; let base; let flakyHits = 0;
const routes = (req, res) => {
  const u = new URL(req.url, 'http://x');
  const redirect = (to) => { res.writeHead(302, { location: to }); res.end(); };
  const ok = () => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>page</html>'); };
  switch (u.pathname) {
    case '/': case '/ok': case '/tools': case '/other/page': case '/docs/tools/x/index': return ok();
    case '/missing': res.writeHead(404); return res.end();
    case '/moved': return redirect('/ok');
    case '/tools/x': return redirect('/tools');               // the deep link lost (C9, CoalMine's docs page)
    case '/deep/page': return redirect('/other/page');        // kept: the page survives a move
    case '/docs/tools/x': return redirect('/docs/tools/x/index'); // kept: the final path still holds the segment
    case '/root1': return redirect('/');                      // a one-segment link may land on a root (a stable entry link)
    case '/loop': return redirect('/loop');
    case '/flaky': flakyHits++; if (flakyHits % 2 === 1) { res.writeHead(503); return res.end(); } return ok();
    case '/limited': res.writeHead(429); return res.end();
    case '/always-503': res.writeHead(503); return res.end(); // a host that never recovers within the retry

    case '/bad-location': res.writeHead(302, { location: 'http://' }); return res.end();
    default: res.writeHead(404); return res.end();
  }
};
before(async () => {
  server = http.createServer(routes);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(COPY, 'lib', 'link-hosts.mjs'), listFor([[new URL(base).host, 'open'], ['closed.example', 'closed']]));
});
after(() => { server.closeAllConnections?.(); server.close(); });
// No assertion in this file depends on how fast the loopback server answers: a loaded windows runner answered a probe late and the 300 ms clock then in use
// read it as no answer (CoalMine run 64c3ffb and twice more, CoalWash 3 of 4 pushes). Every real-server probe gets a clock far beyond any load (the file's own
// clock still catches a true hang), and the timeout itself is proved against a fetch that NEVER answers and only honours the abort signal, so it fires on time
// whatever the box is doing.
const LONG = { timeoutMs: 60000, retryMs: 10 };
// A fetch that answers only when probe's own signal aborts it. If no abort reaches it, it fails the case at its own assertion (a named error in
// slow.error) after a bound it owns, never at the runner's deadline. The bound is a ceiling for a regression, never a measured time.
// The ceiling timer is NOT unref'd: AbortSignal.timeout's own timer is unref'd, so with this one
// unref'd too nothing holds the event loop and the process ends with the case unsettled (exit 13) instead of failing at its line. The abort, which
// is due at 300 ms and cancels this timer, always runs before the 3 s ceiling even when a loaded runner stalls the loop past both (timers run in expiry order).
const neverAnswers = (u, o) => new Promise((_, reject) => {
  const own = setTimeout(() => reject(Object.assign(new Error('no abort reached the fetch'), { name: 'NoAbortReachedFetch' })), 3000);
  o.signal.addEventListener('abort', () => { clearTimeout(own); reject(o.signal.reason); });
});

test('extractLinks: markdown links, autolinks and HTML hrefs are read with their line; fenced blocks, inline code, relative paths, mailto and titled links behave', () => {
  const text = [
    '# T', '**Docs:** [a](https://a.example/tools/x "Title") *(publishing soon)*', 'see <https://b.example/p> and <a href="https://c.example/">c</a>',
    '```', '[no](https://fenced.example/)', '```', 'inline `[no](https://code.example/)` here, [rel](docs/x.md), [m](mailto:x@y), ![img](https://d.example/i.png)',
  ].join('\n');
  const links = extractLinks(text);
  assert.deepEqual(links.map((l) => [l.url, l.line]), [['https://a.example/tools/x', 2], ['https://b.example/p', 3], ['https://c.example/', 3], ['https://d.example/i.png', 7]]);
  assert.match(links[0].lineText, /publishing soon/);
  assert.deepEqual(extractLinks('```\n[x](https://x.example)\n'), [], 'an unclosed fence hides the rest');
});

test('extractLinks: an address with no mark around it is a link, cut where GitHub cuts it, and hides no other link', () => {
  for (const [text, want] of [
    ['see https://a.example/c. And (https://b.example/d), **http://c.example**', ['https://a.example/c', 'https://b.example/d', 'http://c.example']],
    ['[r]: https://a.example/x "title"', ['https://a.example/x']],
    ['> [r]: https://a.example/file.', ['https://a.example/file.']],
    ['[r]: https://', ['https://']],
    ['https://a.example/x<br>', ['https://a.example/x']],
    ['https://a.example/c(d)). https://a.example/?x=1&amp;&quot; <b>https://a.example/e</b>', ['https://a.example/c(d)', 'https://a.example/?x=1']],
    ['[see https://a.example/1](https://b.example/2) [https://c.example](https://d.example)', ['https://a.example/1', 'https://b.example/2', 'https://d.example']],
    ['https://a.example/x"href="https://b.example/y"', ['https://a.example/x"href="https://b.example/y', 'https://b.example/y']],
    ['xhttps://a.example "https://a.example" https://... https://<host>/x https://{host}/x https://*.example/x `https://a.example`', []],
  ]) assert.deepEqual(extractLinks(text).map((l) => l.url), want, text);
});

test('probe: follows a chain by hand and reports the final status and URL; a loop, a timeout and an unreadable location are errors, never throws', async () => {
  assert.deepEqual(await probe(fetch, `${base}/moved`, LONG), { status: 200, finalUrl: `${base}/ok`, hops: 1 });
  assert.deepEqual(await probe(fetch, `${base}/missing`, LONG), { status: 404, finalUrl: `${base}/missing`, hops: 0 });
  const loop = await probe(fetch, `${base}/loop`, LONG);
  assert.match(loop.error, /more than 5 redirects/);
  const slow = await probe(neverAnswers, 'http://never.example/', { timeoutMs: 300, retryMs: 10 });
  assert.equal(slow.status, 0); assert.equal(slow.error, 'timeout');
  const dead = await probe(fetch, 'http://127.0.0.1:1/x', LONG);
  assert.equal(dead.status, 0); assert.ok(dead.error, 'a refused connection names its error');
  assert.match((await probe(fetch, `${base}/bad-location`, LONG)).error, /unreadable location/);
});

test('judge: the C9 shapes are findings (a 404, a dropped deep link, a stale publishing-soon note, no answer, a 429); a kept redirect, a root landing and a live page are not', () => {
  const link = (url, lineText = '') => ({ url, line: 1, lineText });
  assert.match(judge(link('https://h/tools/x'), { status: 404, finalUrl: 'https://h/tools/x', hops: 0 }), /^HTTP 404$/);
  assert.match(judge(link('https://h/tools/x'), { status: 404, finalUrl: 'https://h/gone', hops: 1 }), /HTTP 404 after a redirect to https:\/\/h\/gone/);
  assert.match(judge(link('https://h/tools/x'), { status: 200, finalUrl: 'https://h/tools', hops: 1 }), /dropped "x"/);
  assert.match(judge(link('https://h/docs/tools/x'), { status: 200, finalUrl: 'https://d/', hops: 1 }), /dropped "x"/, 'the stable-link shape that loses its deep path');
  assert.equal(judge(link('https://h/docs'), { status: 200, finalUrl: 'https://d/', hops: 1 }), null, 'a one-segment link may land on a root');
  assert.equal(judge(link('https://g/space/tools/x'), { status: 200, finalUrl: 'https://d/tools/x', hops: 1 }), null, 'a custom-domain redirect keeps the page');
  assert.equal(judge(link('https://h/Tools/X'), { status: 200, finalUrl: 'https://h/tools/x/', hops: 1 }), null, 'case and a trailing slash do not matter');
  assert.equal(judge(link('https://h/docs/tools/x'), { status: 200, finalUrl: 'https://h/docs/tools/x/index', hops: 1 }), null, 'a page that moved under its own name keeps the segment');
  const walled = 'https://github.com/o/r/security/advisories/new';
  assert.equal(judge(link(walled), { status: 200, finalUrl: `https://github.com/login?return_to=${encodeURIComponent(walled)}`, hops: 1 }), null, 'a sign-in wall that names the page is not a dropped page');
  assert.match(judge(link(walled), { status: 200, finalUrl: 'https://github.com/login', hops: 1 }), /dropped "new"/, 'a sign-in page that names nothing is');
  assert.match(judge(link('https://h/tools/x', '**Docs:** [x](https://h/tools/x) *(publishing soon)*'), { status: 200, finalUrl: 'https://h/tools/x', hops: 0 }), /publishing soon.*stale/);
  assert.match(judge(link('https://h/tools/x', '*(Coming Soon)*'), { status: 200, finalUrl: 'https://h/tools/x', hops: 0 }), /stale/);
  assert.equal(judge(link('https://h/tools/x', '*(publishing soon)*'), { status: 200, finalUrl: 'https://h/tools', hops: 1 }).includes('dropped'), true, 'the dropped page outranks the note');
  assert.match(judge(link('https://h/'), { status: 0, error: 'timeout', finalUrl: 'https://h/' }), /no answer \(timeout\)/);
  assert.match(judge(link('https://h/'), { status: 429, finalUrl: 'https://h/', hops: 0 }), /rate limited/);
  assert.equal(judge(link('https://h/ok#frag'), { status: 200, finalUrl: 'https://h/ok', hops: 0 }), null, 'a fragment is not part of the page');
});

test('checkFiles: one fetch per distinct URL, a transient answer gets ONE retry, a skipped host is counted and not fetched, findings carry file and line', async () => {
  flakyHits = 0;
  const text = [`[a](${base}/ok)`, `[b](${base}/ok#x) and [c](${base}/missing)`, `[d](${base}/flaky)`, `[e](${base}/tools/x) *(publishing soon)*`, '[s](https://skip.example/p)', '[z](http://127.0.0.1:1/dead)'].join('\n');
  let calls = 0;
  const counting = (u, o) => { calls++; return fetch(u, o); };
  const r = await checkFiles([{ name: 'README.md', text }], { ...LONG, fetchFn: counting, skipHosts: ['skip.example'] });
  assert.equal(r.links, 7); assert.equal(r.fetched, 5, 'ok and ok#x are one fetch; the skipped host and nothing else is left out'); assert.deepEqual(r.skipped, ['https://skip.example/p']);
  assert.equal(flakyHits, 2, 'the 503 was retried once and answered');
  assert.equal(calls, 5 + 1 + 1 + 1, 'five distinct pages, one hop for the redirect, one retry for the 503 and one for the dead host: a line that repeats a URL costs no fetch');
  assert.deepEqual(r.findings.map((f) => [f.file, f.line, f.message.replace(/\(.*\)/, '(...)')]), [
    ['README.md', 2, 'HTTP 404'],
    ['README.md', 4, `redirected to ${base}/tools, which dropped "x": the page the link names is not there`],
    ['README.md', 6, 'no answer (...)'],
  ]);
  assert.deepEqual((await checkFiles([{ name: 'x', text: '[u](https://%zz/)' }], LONG)).findings.map((f) => f.message), ['not a readable URL']);
});

// The child is awaited, never spawnSync: the server it fetches from lives in THIS process, and a synchronous wait would starve it (measured: every
// request timed out). The spawn carries its own timeout, as every spawn in a test must.
// The child's environment is named keys and a sandbox for HOME and the temp folders, never a copy of the operator's own.
const CHILD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-home-'));
after(() => fs.rmSync(CHILD_HOME, { recursive: true, force: true }));
const childEnv = (extra = {}) => ({
  ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'PATHEXT', 'ComSpec'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
  FRONT_DOOR_LINKS_TIMEOUT_MS: '60000', FRONT_DOOR_LINKS_RETRY_MS: '10', ...extra,
  HOME: CHILD_HOME, USERPROFILE: CHILD_HOME, TEMP: CHILD_HOME, TMP: CHILD_HOME, TMPDIR: CHILD_HOME,
});
// A git child gets its own environment: the same named system keys, no system config, a search that stops at `ceiling`, and the sandbox home. Nothing a caller hands it is spread in,
// so no GIT_ name of the operator (a hook exports GIT_DIR and GIT_INDEX_FILE) can reach it.
const gitEnv = (ceiling = CHILD_HOME) => ({
  ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'PATHEXT', 'ComSpec'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: ceiling,
  HOME: CHILD_HOME, USERPROFILE: CHILD_HOME, TEMP: CHILD_HOME, TMP: CHILD_HOME, TMPDIR: CHILD_HOME,
});
const run = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--max-old-space-size=512', CLI, ...args], { timeout: 60000, env: childEnv(env) });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});

test('a link whose address is only http:// or https:// is a finding, in each shape a link has', async () => {
  const text = '[a](https://)\n![b](http://)\n<https://>\n<a href="http://">x</a>\nthe word https:// alone is no link\n';
  const r = await checkFiles([{ name: 'x', text }], { ...LONG, fetchFn: () => assert.fail('nothing to fetch') });
  assert.deepEqual(r.findings.map((f) => [f.line, f.url, f.message]), [[1, 'https://'], [2, 'http://'], [3, 'https://'], [4, 'http://']].map((f) => [...f, 'not a readable URL']));
  assert.equal(r.links, 4);
});

test('CLI: FAIL lines name file, line, url and why, the summary line always prints, exit 1 on a finding, 0 on a clean file, 1 on an unreadable file, 64 on a usage error, 0 on -h', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const bad = path.join(dir, 'README.md'); const good = path.join(dir, 'SECURITY.md');
    fs.writeFileSync(bad, `# x\n[a](${base}/missing)\n[b](${base}/tools/x) *(publishing soon)*\n`);
    fs.writeFileSync(good, `[a](${base}/ok)\n[r](${base}/root1)\n[d](${base}/deep/page)\n`);
    const r = await run([bad, good]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stdout.split(/\r?\n/).includes(`FAIL ${bad}:2: ${base}/missing: HTTP 404`), r.stdout);
    assert.match(r.stdout, /:3: .*dropped "x"/);
    assert.match(r.stdout, /^2 finding\(s\); 5 link\(s\) in 2 of 2 file\(s\), 5 fetched$/m);
    const ok = await run([good]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^0 finding\(s\); 3 link\(s\) in 1 of 1 file\(s\), 3 fetched$/m);
    const skip = await run(['--skip-host=127.0.0.1', good]);
    assert.equal(skip.status, 0); assert.match(skip.stdout, /0 fetched, 3 skipped by host/);
    const missing = await run([path.join(dir, 'nope.md')]);
    assert.equal(missing.status, 1); assert.match(missing.stdout, /^FAIL .*nope\.md: cannot be read \(ENOENT\)$/m); assert.match(missing.stdout, /^1 finding\(s\)/m);
    assert.equal((await run(['--bogus', good])).status, 64); assert.equal((await run([])).status, 64);
    const h = await run(['-h']); assert.equal(h.status, 0); assert.match(h.stdout, /^usage:/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the autolink alternative of the link regex was quadratic on a repeated <https:// run with no closing >. The
// witness counts the work the reader does (one count per position it visits and per character a run scan reads): no clock.
// The reference reader keeps the old three-way regex alternation and takes what is code from the engine's own proseLines, so the differential tests the one-pass link reader and nothing else.
const OLD_extractLinks = (text) => {
  const out = [];
  for (const { raw, line, n } of proseLines(text)) {
    for (const m of line.matchAll(/\]\((https?:\/\/[^\s)>]+)|<(https?:\/\/[^\s>]+)>|href=["'](https?:\/\/[^"']+)["']/g)) out.push({ url: m[1] || m[2] || m[3], line: n, lineText: raw });
  }
  return out;
};
const simplify = (links) => links.map((l) => [l.url, l.line]);
// The two readers agree on every address with no ')' inside it. Where an address holds balanced parentheses (a shields.io badge whose label is "validated_(plugin_folder_...)") the old alternation stops at the first ')', while the
// one-pass reader balances them (tested by name elsewhere). A file in a room's own tree can hold such an address, so the tree-wide comparison allows exactly that difference and nothing else: same count, same line, and an unequal
// url only when the old one holds a '(' and is the one-pass url cut at its first ')'. A url with no ')' has no cut.
const cutAsOld = (url) => { const close = url.indexOf(')'); return close === -1 ? null : url.slice(0, close); };
const sameLinks = (mine, old) => mine.length === old.length && mine.every(([url, line], i) => line === old[i][1] && (url === old[i][0] || (old[i][0].includes('(') && old[i][0] === cutAsOld(url))));
// The old alternation never read an address with no mark around it, nor one that is only http:// or https://, so such a link more on the one-pass side is left out before the two are compared, and only as often as the line does hold the address that way outside its code spans.
const bareTimes = (url, line) => { if (/^https?:\/\/$/.test(url)) return Infinity; let times = 0; for (let at = line.indexOf(url); at >= 0; at = line.indexOf(url, at + 1)) if (at === 0 || (/[\s*_~(]/.test(line[at - 1]) && !line.startsWith('](', at - 2))) times++; return times; };
const marked = (text, old) => {
  let i = 0;
  const prose = new Map(proseLines(text).map((l) => [l.n, l.line]));
  const left = new Map(); // an address of a line -> how often it was left out
  return simplify(extractLinks(text).filter((l) => {
    if (i < old.length && sameLinks(simplify([l]), [old[i]])) { i++; return true; }
    const k = `${l.line} ${l.url}`, n = left.get(k) ?? 0;
    left.set(k, n + 1);
    return n >= bareTimes(l.url, prose.get(l.line));
  }));
};
test('the comparison lets no second marked link pass as one with no mark', () => {
  const text = '[x](https://a.example) [y](https://a.example)', old = simplify(OLD_extractLinks(text)).slice(0, 1);
  for (const more of ['', ' https://a.example', ' ` https://a.example `']) assert.equal(sameLinks(marked(text + more, old), old), false, more);
  assert.equal(sameLinks(marked('[x](https://a.example) https://a.example', old), old), true);
});
const readersAgree = (text) => { const old = simplify(OLD_extractLinks(text)); return sameLinks(marked(text, old), old); };

// The files the tree-wide comparison reads: what git tracks, so the verdict is the same on every box. A walk of the disk reads every ignored scratch file too (CoalWash: 2,018 markdown files on disk, 19 tracked), and a clone
// of the same commit then passes on one machine and fails on another. The stated fallback: where the root is no git tree, or git is absent or answers an error, walk the disk (no dot folder, no node_modules). Git's search upward stops at the root's parent (GIT_CEILING_DIRECTORIES), so a root with no .git of its own is not read from the tree around it.
const walkMarkdown = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') || e.name === 'node_modules' ? [] : e.isDirectory() ? walkMarkdown(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
const markdownToRead = (root) => {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z', '--', '*.md'], { encoding: 'utf8', timeout: 30000, env: gitEnv(path.dirname(root)) });
  if (r.error || r.status !== 0) return { source: 'walk', files: walkMarkdown(root) };
  return { source: 'git', files: r.stdout.split('\0').filter(Boolean).map((f) => path.join(root, f)).filter((f) => fs.existsSync(f)) };
};

test('the link reader does linear work on the repeated <https:// shapes: steps per character stay bounded, and doubling the text at most doubles the steps', () => {
  const shapes = { repeatedAutolink: (n) => '<https://x'.repeat(n), openAutolink: (n) => '<https://' + 'a'.repeat(n), bare: (n) => '(https://x'.repeat(n), bareEnd: (n) => 'https://x' + '&amp;)'.repeat(n) };
  for (const [name, make] of Object.entries(shapes)) {
    const at = (n) => { const c = { steps: 0 }; const text = make(n); extractLinks(text, c); return { chars: text.length, steps: c.steps }; };
    const small = at(1000), big = at(2000);
    assert.ok(big.steps > 0, `${name}: the reader counts its work`);
    assert.ok(big.steps / big.chars <= 6, `${name}: steps per character ${big.steps / big.chars}`);
    assert.ok(big.steps / small.steps <= 2.2, `${name}: doubling the text took ${big.steps / small.steps} times the steps`);
  }
});

test('positive control: a counted stand-in that rescans from every < is quadratic on the same shape, so the count tells the two apart', () => {
  const naive = (text) => {
    let steps = 0;
    for (let p = 0; p < text.length; p++) {
      if (text[p] !== '<') continue;
      let e = p + 1;
      while (e < text.length && !/[\s>]/.test(text[e])) { e++; steps++; }
    }
    return steps;
  };
  const a = naive('<https://x'.repeat(1000)), b = naive('<https://x'.repeat(2000));
  assert.ok(b / a >= 3, `doubling took ${b / a} times the steps`);
});

test('the one-pass reader returns the same links as the old alternation on every markdown file in this tree and on 3000 seeded texts', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { files } = markdownToRead(root);
  assert.ok(files.length > 0, 'the walk found the markdown');
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(readersAgree(text), f);
  }
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  // no bare '](' or ')' piece: the old alternation stops an address at its first ')', the reader balances parentheses (tested by name above), and the two agree only where no '(' sits inside an address
  const pieces = ['<', '>', 'https://', 'http://', 'x', ' ', 'href="', "href='", '"', "'", '`', '\n', '\t', '<https://a.b/c>', '](https://d.e)'];
  for (let i = 0; i < 3000; i++) {
    let s = '';
    const n = Math.floor(rnd() * 40);
    for (let j = 0; j < n; j++) s += pieces[Math.floor(rnd() * pieces.length)];
    const old = simplify(OLD_extractLinks(s));
    assert.deepEqual(marked(s, old), old, JSON.stringify(s));
  }
});

// A room whose README holds a badge address with parentheses inside it (CoalLedger's Antigravity badge; the first re-copy of the canon was blocked by it in CoalBoard, CoalHearth and CoalLedger): the tree-wide comparison above
// used to demand equal urls, which the old alternation cannot give there. The fixture is that line. RED before: the strict comparison fails on it; the allowance holds it, and still refuses a real disagreement.
test('the tree-wide comparison of the two readers allows an address with parentheses inside it, and only that difference', () => {
  const badge = '![Antigravity: validated (plugin folder + directory install, agy 1.4.12)](https://img.shields.io/badge/Antigravity-validated_(plugin_folder_%2B_directory_install%2C_agy_1.4.12)-brightgreen)\n';
  assert.notDeepEqual(simplify(extractLinks(badge)), simplify(OLD_extractLinks(badge)), 'the premise: the strict comparison fails on this line');
  assert.equal(readersAgree(badge), true, 'the allowed difference');
  assert.equal(readersAgree('see [x](https://ex.test/a) and [y](https://ex.test/b)\n'), true, 'no parenthesis: equal as before');
  assert.equal(readersAgree('[x](https://ex.test/a(b)c)\n'), true, 'a prefix with a parenthesis is the allowance');
  assert.equal(readersAgree('[x](https://ex.test/a(b)c)\n[y](https://ex.test/zzz)\n'), true, 'and the next link still compares');
});

// The allowance has rows that must be FALSE: with only true rows asserted, four mutants of the function all survived.
test('the allowance of the tree-wide comparison refuses a real disagreement: a link more on one side, equal urls on different lines, an unequal url that is no prefix, a prefix whose longer url holds no parenthesis', () => {
  const a = 'https://ex.test/a';
  assert.equal(sameLinks([[a, 1]], [[a, 1]]), true, 'the control: one equal link');
  assert.equal(sameLinks([[a, 1], [a + '2', 2]], [[a, 1]]), false, 'a link more on one side');
  assert.equal(sameLinks([[a, 1]], [[a, 1], [a + '2', 2]]), false, 'a link more on the other side');
  assert.equal(sameLinks([[a, 1]], [[a, 2]]), false, 'equal urls on different lines');
  assert.equal(sameLinks([['https://ex.test/b(c)d', 1]], [[a, 1]]), false, 'an unequal url that is not a prefix');
  assert.equal(sameLinks([[a + 'x', 1]], [[a, 1]]), false, 'a prefix whose longer url holds no parenthesis');
  assert.equal(sameLinks([[a + '(b)c', 1]], [[a + '(b', 1]]), true, 'the one allowed difference: the old reader stops at the first closing parenthesis');
  assert.equal(sameLinks([[a + '(b(c))d', 1]], [[a + '(b(c', 1]]), true, 'the same with nested parentheses');
  assert.equal(sameLinks([[a + '(b)c', 1]], [[a, 1]]), false, 'a prefix shorter than that cut');
  assert.equal(sameLinks([[a + '(bc', 1]], [[a + '(b', 1]]), false, 'a url with an opening parenthesis and no closing one has no cut');
  assert.equal(sameLinks([[a + ')b', 1]], [[a, 1]]), false, 'a cut with no opening parenthesis before it');
});

// The tree-wide leg reads what git tracks (so a box's ignored scratch files do not change the verdict) and walks the disk only where the root is no git tree.
const GIT_PROBE = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 10000, env: gitEnv() });
test('the tree-wide leg reads the tracked markdown files only, and falls back to a walk of the disk where the root is no git tree', { skip: GIT_PROBE.status !== 0 && 'no git on this machine' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-md-'));
  try {
    fs.writeFileSync(path.join(dir, 'tracked.md'), '[x](https://ex.test/a)\n');
    fs.writeFileSync(path.join(dir, 'ignored.md'), '[x](https://ex.test/b)\n');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.md\n');
    const names = (r) => r.files.map((f) => path.basename(f)).sort();
    const noTree = markdownToRead(dir);
    assert.equal(noTree.source, 'walk', 'no git tree: the fallback');
    assert.deepEqual(names(noTree), ['ignored.md', 'tracked.md'], 'the walk reads both');
    const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 30000, env: gitEnv(path.dirname(dir)) });
    assert.equal(git('init', '-q').status, 0);
    assert.equal(git('add', '--', 'tracked.md', '.gitignore').status, 0);
    const tree = markdownToRead(dir);
    assert.equal(tree.source, 'git', 'a git tree: the tracked list');
    assert.deepEqual(names(tree), ['tracked.md'], 'the ignored file is not read');
    fs.rmSync(path.join(dir, 'tracked.md'));
    assert.deepEqual(markdownToRead(dir).files, [], 'a tracked file deleted from the disk is not read');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A root that holds no .git of its own but sits INSIDE another git tree (a temp folder under a home folder kept in git; a copy of a room put untracked inside another checkout) is not a git tree for this leg: git's search upward
// stops at the root's parent (GIT_CEILING_DIRECTORIES, as the gate's test does), so the leg walks the disk there and reads the root's own markdown, not the outer tree's tracked list.
test('a root with no .git that sits inside another git tree is walked, not read from the outer tree (the ceiling stops git\'s search at the root\'s parent) -- RED before 2026-12-03', { skip: GIT_PROBE.status !== 0 && 'no git on this machine' }, () => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-outer-'));
  try {
    assert.equal(spawnSync('git', ['-C', outer, 'init', '-q'], { encoding: 'utf8', timeout: 30000, env: gitEnv(path.dirname(outer)) }).status, 0);
    const inner = path.join(outer, 'inner'); fs.mkdirSync(inner);
    fs.writeFileSync(path.join(inner, 'a.md'), '[x](https://ex.test/a)\n');
    const r = markdownToRead(inner);
    assert.equal(r.source, 'walk', 'the outer tree is not this root\'s tree');
    assert.deepEqual(r.files.map((f) => path.basename(f)), ['a.md'], 'the root\'s own markdown is read');
  } finally { fs.rmSync(outer, { recursive: true, force: true }); }
});

// ---- the redirect chain honours the skip list, a control character never reaches a FAIL line raw, and a named file is read only as a
// regular file under a byte bound. Each was RED on the code before it.
test('checkFiles: a redirect into a skipped host is not followed -- that host is never fetched and the link counts as skipped', async () => {
  const asked = [];
  const fake = async (u) => {
    const host = new URL(u).hostname;
    asked.push(host);
    return host === 'start.example' ? new Response(null, { status: 302, headers: { location: 'https://SKIP.example/landing' } }) : new Response('page', { status: 200 });
  };
  const r = await checkFiles([{ name: 'README.md', text: '[a](https://start.example/x)' }], { ...LONG, fetchFn: fake, skipHosts: ['skip.example'] });
  assert.deepEqual(asked, ['start.example'], 'the skipped host was never asked');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.skipped, ['https://start.example/x']);
});

const CONTROL = (s) => Array.from(s).filter((ch) => { const c = ch.codePointAt(0); return (c < 0x20 && c !== 0x0a && c !== 0x0d) || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029; });

test('CLI: a control character in a link is written as its code point on the FAIL line, so no line can be forged or erased', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const f = path.join(dir, 'README.md');
    // ESC [2K erases the terminal line, CSI (C1) does the same in one byte: both are built from code points, so no escape travels through a tool.
    fs.writeFileSync(f, `[a](${base}/missing${String.fromCharCode(0x1b)}[2K${String.fromCharCode(0x9b)}forged)\n`);
    const r = await run([f]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.deepEqual(CONTROL(r.stdout), [], 'no raw control character on stdout');
    const bs = String.fromCharCode(92);
    assert.ok(r.stdout.includes(`${bs}u{1b}[2K${bs}u{9b}forged`), r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: a named file of exactly the byte bound is read; one past it, or one that is not a regular file, is a FAIL line, never read', async () => {
  const bound = 4 * 1024 * 1024; // the test's own number: one taken from the CLI would follow a wrong one
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const big = path.join(dir, 'README.md');
    fs.writeFileSync(big, 'x'.repeat(bound));
    const at = await run([big]);
    assert.deepEqual([at.status, at.stdout.trim()], [0, '0 finding(s); 0 link(s) in 1 of 1 file(s), 0 fetched'], at.stderr);
    fs.appendFileSync(big, 'x');
    const r = await run([big, dir]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    assert.ok(lines.some((l) => l.startsWith('FAIL ') && l.endsWith(`README.md: cannot be read (${bound + 1} bytes, past the byte bound of ${bound})`)), r.stdout);
    assert.match(r.stdout, /^FAIL .*: cannot be read \((not a regular file|EISDIR)\)$/m);
    assert.match(r.stdout, /^2 finding\(s\)/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A named file is opened before any check of its name, a link is refused rather than followed, and a pipe never holds the open.
// The link and pipe legs need a file symlink and a real FIFO; each skips visibly where the account or the volume cannot make one, decided by PROBING the capability (AGENTS.md Hard-won lessons: never by process.platform).
test('CLI: a named file that is a symlink is refused, never followed -- where a file symlink can be made', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    fs.writeFileSync(path.join(dir, 'real.md'), `[a](${base}/ok)\n`);
    const link = path.join(dir, 'README.md');
    try { fs.symlinkSync(path.join(dir, 'real.md'), link, 'file'); } catch { t.skip('this account cannot make a file symlink here'); return; }
    const r = await run([link]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stdout.split(/\r?\n/).some((l) => l.startsWith('FAIL ') && l.endsWith('README.md: cannot be read (not a regular file)')), r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: a named file that is a pipe is refused at once, never waited on -- where mkfifo exists', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const fifo = path.join(dir, 'README.md');
    const mk = spawnSync('mkfifo', [fifo], { timeout: 10000, env: childEnv() });
    // the probe: a mkfifo that runs AND leaves a real FIFO (Node's own lstat says so). A mkfifo of an emulation layer (Git Bash on Windows) answers 0 and leaves a plain file.
    if (mk.status !== 0 || !fs.lstatSync(fifo, { throwIfNoEntry: false })?.isFIFO()) { t.skip('this machine cannot make a real FIFO here (no mkfifo, or one that leaves no pipe)'); return; }
    const r = await run([fifo]);
    assert.equal(r.status, 1, 'the child ended on its own, refusing the pipe: ' + r.stdout + r.stderr);
    assert.ok(r.stdout.split(/\r?\n/).some((l) => l.startsWith('FAIL ') && l.endsWith('README.md: cannot be read (not a regular file)')), r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A file that grows after its size check: a preload makes fstat report 0 bytes for every regular file, standing in for a writer that appends after the
// check. The read itself must stop at the bound plus one byte; a read to the end of the file would take it all.
test('CLI: a named file that grows past the byte bound after its size check is a FAIL line: the read stops at the bound', async () => {
  const bound = Number(/^const MAX_FILE_BYTES = ([0-9]+);/m.exec(fs.readFileSync(CLI, 'utf8'))?.[1]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const big = path.join(dir, 'README.md');
    fs.writeFileSync(big, 'x'.repeat(bound + 1));
    const preload = path.join(dir, 'size-zero.preload.mjs');
    fs.writeFileSync(preload, [
      "import fs from 'node:fs';",
      'const orig = fs.fstatSync;',
      "fs.fstatSync = function (...a) { const s = orig.apply(this, a); if (s.isFile()) Object.defineProperty(s, 'size', { value: 0 }); return s; };",
    ].join('\n'));
    const r = await run([big], { NODE_OPTIONS: '--import ' + pathToFileURL(preload).href });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^FAIL .*README\.md: cannot be read \(more than \d+ bytes by the read/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The open lands on another regular file than the one the name holds (a swap between the open and the check, or a redirected open): the reader compares
// the descriptor with the name (dev and ino) and refuses before any read, the readChangelog shape. A preload opens an empty file for this one name.
test('CLI: a named file whose open lands on another file than its name holds is a FAIL line, never read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
    fs.writeFileSync(path.join(dir, 'other.md'), '');
    const preload = path.join(dir, 'redirect.preload.mjs');
    fs.writeFileSync(preload, [
      "import fs from 'node:fs';",
      'const orig = fs.openSync;',
      "fs.openSync = function (p, ...rest) { return orig.call(this, String(p).endsWith('README.md') ? String(p).slice(0, -'README.md'.length) + 'other.md' : p, ...rest); };",
    ].join('\n'));
    const r = await run([path.join(dir, 'README.md')], { NODE_OPTIONS: '--import ' + pathToFileURL(preload).href });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^FAIL .*README\.md: cannot be read \(changed between the check and the read/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// GitHub's incident of 2026-11-09 answered anonymous requests 504 for 4.7 minutes while "authenticated requests are unaffected"; the one retry after 2 s did not span it and 17 front-door links went red.
const apiStub = (web, api) => { const calls = []; return { calls, fetchFn: async (url, init) => { const u = String(url); calls.push({ u, auth: init.headers.authorization }); const s = u.startsWith('https://api.github.com/') ? api(u) : web(u); return { status: s, headers: { get: () => null }, body: null }; } }; };
const oneLink = (u) => [{ name: 'README.md', text: `[x](${u})\n` }];
const REPO = 'https://github.com/TheColliery/CoalMine';
const apiAnswer = (status, { headers = {}, json = {} } = {}) => { const calls = []; return { calls, fetchFn: async (url, init) => { calls.push({ u: String(url), redirect: init.redirect, auth: init.headers.authorization }); return { status, headers: new Headers(headers), body: null, json: async () => json }; } }; };
const ghCheck = (m, u, o) => checkFiles(oneLink(u), { fetchFn: m.fetchFn, retryMs: 0, token: 'fake-token', ...o });

test('a github.com link is answered by the REST API and its page is never fetched, with a token and without one', async () => {
  for (const [u, route] of [[REPO, '/repos/TheColliery/CoalMine'], ['https://github.com/TheColliery', '/users/TheColliery'], [REPO + '/blob/main/README.md#top', '/repos/TheColliery/CoalMine/contents/README.md?ref=main']]) {
    for (const token of ['fake-token', '']) {
      const m = apiAnswer(200); const r = await ghCheck(m, u, { token });
      assert.deepEqual([r.findings, r.notChecked, r.fetched], [[], [], 1]);
      assert.deepEqual(m.calls.map((c) => [c.u, c.auth]), [['https://api.github.com' + route, token ? 'Bearer fake-token' : undefined]]);
    }
  }
});

test('the token goes to the one API host only, in a header and never in an address, and no redirect is followed with it', async () => {
  const m = apiAnswer(301, { headers: { location: 'https://elsewhere.example/' }, json: { has_issues: false } });
  const r = await checkFiles([{ name: 'R.md', text: [REPO, 'https://github.com.evil.example/a/b', 'https://api.github.com/repos/a/b', 'https://github.com:8443/a/b', 'https://gist.github.com/a'].map((u) => `[x](${u})\n`).join('') }], { fetchFn: async (u, i) => (String(u).startsWith('https://api.github.com/repos/TheColliery') ? m.fetchFn(u, i) : (m.calls.push({ u: String(u), auth: i.headers.authorization }), new Response('x'))), retryMs: 0, token: 'fake-token' });
  assert.deepEqual([r.findings, r.notChecked.map((x) => [x.what, x.why])], [[], [[REPO, 'the REST API names another address for this page (it has moved), and that one is not asked']]]);
  const held = m.calls.filter((c) => c.auth);
  assert.deepEqual(held, [{ u: 'https://api.github.com/repos/TheColliery/CoalMine', redirect: 'manual', auth: 'Bearer fake-token' }]);
  assert.ok(m.calls.length === 5 && m.calls.every((c) => !c.u.includes('fake-token')), JSON.stringify(m.calls));
});

test('what the REST API says is what the link gets: a 404, a refused token, a rate limit and a server error are findings, a 403 about the page alone is not checked', async () => {
  for (const [status, o, message, asked] of [[404, {}, /^HTTP 404$/, 1], [401, {}, /^HTTP 401$/, 1], [429, {}, /^HTTP 429/, 1], [403, { headers: { 'x-ratelimit-remaining': '0' } }, /^HTTP 429/, 1], [403, { headers: { 'retry-after': '60' } }, /^HTTP 429/, 1], [503, {}, /^HTTP 503$/, 2], [408, {}, /^HTTP 408$/, 2]]) {
    const m = apiAnswer(status, o); const r = await ghCheck(m, REPO);
    assert.match(r.findings[0]?.message ?? '', message, String(status)); assert.equal(m.calls.length, asked, status + ': only no answer, a 5xx and a 408 are asked twice');
  }
  const r = await ghCheck(apiAnswer(403, { headers: { 'x-ratelimit-remaining': '4999' } }), REPO + '/actions/workflows/ci.yml');
  assert.deepEqual([r.findings, r.notChecked.map((x) => [x.what, x.why])], [[], [[REPO + '/actions/workflows/ci.yml', 'the REST API does not answer for this page (HTTP 403)']]]);
  const dead = await checkFiles(oneLink(REPO), { retryMs: 0, fetchFn: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } });
  assert.equal(dead.findings[0].message, 'no answer (ECONNREFUSED)');
  const image = await checkFiles([{ name: 'R.md', text: `![ci](${REPO}/actions/workflows/ci.yml/badge.svg)` }], { retryMs: 0, fetchFn: apiAnswer(503).fetchFn });
  assert.deepEqual([image.findings, image.warnings.length], [[], 1], 'an image keeps its own rule');
});

test('a page that has moved is not checked, whatever kind of page it is: the API did not answer for it', async () => {
  for (const status of [301, 302, 307, 308]) for (const page of ['', '/issues', '/wiki', '/blob/main/gone.md', '/pull/5', '/releases/tag/v9']) {
    const m = apiAnswer(status, { headers: { location: 'https://api.github.com/repositories/1' }, json: { has_issues: false, has_wiki: false } }); const r = await ghCheck(m, REPO + page);
    if (status === 302) { assert.match(r.findings[0]?.message ?? '', /^HTTP 302$/, page); continue; } // no answer the API documents for a move
    assert.deepEqual([r.findings, r.fetched, r.notChecked.map((x) => x.what), m.calls.length], [[], 1, [REPO + page], 1], status + page);
  }
});

test('a number is the page the link names only when the API says which kind it is: a pull link to an issue, and an issue link to a pull request, are not checked', async () => {
  const pr = { number: 5, pull_request: { url: 'x' } }, issue = { number: 5 };
  for (const [page, json, why] of [['/pull/5', pr, null], ['/issues/5', issue, null], ['/pull/5', issue, 'the REST API says this number is an issue, not a pull request'], ['/issues/5', pr, 'the REST API says this number is a pull request, not an issue'], ['/pull/5', null, 'the REST API says this number is an issue, not a pull request']]) {
    const m = apiAnswer(200, { json }); const r = await ghCheck(m, REPO + page);
    assert.deepEqual([r.findings, r.fetched, r.notChecked.map((x) => [x.what, x.why])], [[], 1, why ? [[REPO + page, why]] : []], page + JSON.stringify(json)); assert.deepEqual(m.calls.map((c) => c.u), ['https://api.github.com/repos/TheColliery/CoalMine/issues/5']);
  }
  assert.equal((await ghCheck(apiAnswer(404, { json: {} }), REPO + '/pull/5')).findings[0].message, 'HTTP 404', 'a number that is not there is a finding still');
  const refused = await ghCheck(apiAnswer(403), REPO + '/pull/5'); assert.deepEqual([refused.fetched, refused.notChecked.length], [1, 1], 'a question that was refused was asked');
});

test('a page a repository can switch off is a finding when it is switched off, and stands when it is on or the API does not say', async () => {
  for (const [page, field] of [['issues', 'has_issues'], ['discussions', 'has_discussions'], ['pulls', 'has_pull_requests'], ['wiki', 'has_wiki']]) {
    const off = await ghCheck(apiAnswer(200, { json: { [field]: false } }), `${REPO}/${page}`);
    assert.match(off.findings[0]?.message ?? '', new RegExp(`the repository has its ${page} switched off`));
    for (const json of [{ [field]: true }, {}, null]) assert.deepEqual((await ghCheck(apiAnswer(200, { json }), `${REPO}/${page}`)).findings, []);
    assert.deepEqual((await ghCheck(apiAnswer(200, { json: { [field]: false } }), REPO)).findings, [], 'the repository itself is not that page');
  }
});

test('the address of the private reporting form is answered by the setting that opens it, never by the repository alone', async () => {
  const FORM = REPO + '/security/advisories/new';
  const off = apiAnswer(200, { json: { enabled: false } });
  assert.match((await ghCheck(off, FORM)).findings[0]?.message ?? '', /private reporting form switched off/);
  assert.deepEqual(off.calls.map((c) => c.u), ['https://api.github.com/repos/TheColliery/CoalMine/private-vulnerability-reporting'], 'one question, and it is that one');
  for (const json of [{ enabled: true }, {}, null]) assert.deepEqual((await ghCheck(apiAnswer(200, { json }), FORM)).findings, []);
  assert.match((await ghCheck(apiAnswer(404), FORM)).findings[0]?.message ?? '', /HTTP 404/);
  const refused = await ghCheck(apiAnswer(403), FORM); assert.deepEqual([refused.findings, refused.notChecked.length], [[], 1], 'a caller the API does not answer: not checked');
  // a repository that has the name of the setting, or of a page with a number, is a repository
  assert.deepEqual((await ghCheck(apiAnswer(200, { json: { enabled: false } }), 'https://github.com/TheColliery/private-vulnerability-reporting')).findings, []);
});

test('a branch with a slash in its name: a file that is not there under the first part is asked again under more of them, and a file that is nowhere is a finding', async () => {
  const ask = async (page, there) => { const asked = []; const m = async (url) => { asked.push(String(url).replace(/^.*\/contents/, '')); return { status: asked.at(-1) === there ? 200 : 404, headers: new Headers(), body: null, json: async () => null }; }; const r = await checkFiles([{ name: 'README.md', text: REPO + page }], { fetchFn: m, retryMs: 0 }); return [r.findings.length, asked]; };
  assert.deepEqual(await ask('/blob/feature/x/docs/a.md', '/docs/a.md?ref=feature%2Fx'), [0, ['/x/docs/a.md?ref=feature', '/docs/a.md?ref=feature%2Fx']]);
  assert.deepEqual(await ask('/tree/feature/x', '?ref=feature%2Fx'), [0, ['/x?ref=feature', '?ref=feature%2Fx']]);
  assert.deepEqual(await ask('/blob/main/a.md', '/a.md?ref=main'), [0, ['/a.md?ref=main']], 'a page that is there is asked once');
  assert.deepEqual(await ask('/blob/main/gone.md', ''), [1, ['/gone.md?ref=main']], 'the last part of a file link is its file');
  assert.deepEqual(await ask('/blob/a/b/c/d/e/f.md', ''), [1, ['/b/c/d/e/f.md?ref=a', '/c/d/e/f.md?ref=a%2Fb', '/d/e/f.md?ref=a%2Fb%2Fc', '/e/f.md?ref=a%2Fb%2Fc%2Fd']]);
});

test('only a page with a number has its answer read for its kind: a repository that is named issues has not', async () => {
  for (const [page, reads] of [['TheColliery/issues/blob/main/README.md', 0], ['TheColliery/issues/pull/7', 1], ['TheColliery/issues', 0]]) {
    let n = 0; const m = async () => ({ status: 200, headers: new Headers(), body: null, json: async () => { n++; return { pull_request: {} }; } });
    const r = await checkFiles([{ name: 'README.md', text: 'https://github.com/' + page }], { fetchFn: m, retryMs: 0 });
    assert.deepEqual([n, r.findings, r.notChecked], [reads, [], []], page);
  }
});

test('apiRouteOf: each kind of github.com page has the route that answers for it, and a page with no twin has none and is not checked', async () => {
  const R = '/repos/TheColliery/CoalMine';
  for (const [page, route] of [['', R], ['/', R], ['/issues', R], ['/issues/new/choose', R], ['/discussions', R], ['/wiki', R], ['/pulls', R], ['/actions', R], ['/releases', R], ['/security', R], ['/security/policy', R], ['/security/advisories', R], ['/security/advisories/new', R + '/private-vulnerability-reporting'],
    ['/network/members', R], ['/stargazers', R], ['/graphs/contributors', R], ['/issues/new', R], ['/network/dependencies', R], ['/issues/42', R + '/issues/42'], ['/issues/42/', R + '/issues/42'], ['/pull/42', R + '/issues/42'], ['/releases/latest', R + '/releases/latest'], ['/releases/tag/v1.0.0', R + '/git/ref/tags/v1.0.0'],
    ['/tree/main', R + '/contents?ref=main'], ['/tree/main/docs/a', R + '/contents/docs/a?ref=main'], ['/blob/main/docs/My%20File.md?plain=1#L3', R + '/contents/docs/My%20File.md?ref=main'], ['/commit/0123abc', R + '/commits/0123abc'],
    ['/actions/workflows/ci.yml', R + '/actions/workflows/ci.yml'], ['/actions/workflows/ci.yml/badge.svg?branch=main', R + '/actions/workflows/ci.yml'], ['/security/advisories/GHSA-abcd-1234-efgh', R + '/security-advisories/GHSA-abcd-1234-efgh']]) assert.strictEqual(apiRouteOf(REPO + page), route, page);
  const none = [...['/discussions/7', '/wiki/Home', '/compare/a...b', '/releases/download/v1/x.zip', '/blob/main', '/blob', '/tree', '/commit/xyz', '/constructor', '/settings/x', '/security/dependabot',
    // a tail behind a page the API answers for is another page: nobody was asked about it
    '/pull/42/files', '/pull/42/not-a-tab', '/issues/42/this-page-does-not-exist', '/issues/new/x', '/issues/new/choose/x', '/network/members/x', '/network/dependencies/x', '/graphs/contributors/x', '/security/policy/x', '/security/advisories/new/x',
    '/security/advisories/GHSA-abcd-1234-efgh/x', '/releases/latest/x', '/commit/0123abc/x', '/actions/workflows/ci.yml/x', '/actions/workflows/ci.yml/badge.svg/x', '/issues/x', '/wiki/x/y', '/pulls/x', '/stargazers/x'].map((p) => REPO + p),
    'https://github.com/', 'https://github.com/pricing', 'https://github.com/sponsors/someone', 'https://github.com/orgs/TheColliery', 'https://github.com/topics/ai', 'https://github.com/Settings', 'https://github.com/a/...', 'https://github.com/a_b',
    'https://gist.github.com/a/b', 'https://github.com.evil.example/a/b', 'https://example.com/a/b', 'https://api.github.com/repos/a/b', 'https://raw.githubusercontent.com/a/b'];
  for (const u of none) assert.strictEqual(apiRouteOf(u), null, u);
  const m = apiAnswer(200); const r = await ghCheck(m, REPO + '/discussions/7');
  assert.deepEqual([m.calls, r.findings, r.fetched, r.notChecked], [[], [], 0, [{ file: 'README.md', line: 1, url: REPO + '/discussions/7', what: REPO + '/discussions/7', why: 'the REST API has no answer for this kind of page' }]]);
});

// ---- the list of hosts that were read ----
const list = (o) => new Map(Object.entries(o).map(([h, verdict]) => [h, { verdict, read: '2026-01-01' }]));
test('only a host on the list is asked: an unread and a closed one are named as not checked, never fail the run, and a broken link on an open host still does', async () => {
  const asked = []; const text = ['https://open.example/gone', 'https://unread.example/a', 'https://unread.example/b', 'https://closed.example/x', 'https://sub.open.example/x', 'https://open.example:8443/x', 'https://own.example/ok'].map((u) => `[x](${u})`).join('\n');
  const r = await checkListed([{ name: 'R.md', text }], { hosts: list({ 'open.example': 'open', 'own.example': 'own', 'closed.example': 'closed', 'odd.example': 'maybe' }), retryMs: 0, fetchFn: async (u) => { asked.push(String(u)); return new Response('x', { status: String(u).endsWith('/gone') ? 404 : 200 }); } });
  assert.deepEqual(asked, ['https://open.example/gone', 'https://own.example/ok']);
  assert.deepEqual(r.findings.map((f) => [f.url, f.message]), [['https://open.example/gone', 'HTTP 404']]);
  assert.deepEqual(r.notChecked.map((x) => [x.line, x.what, x.why]), [[2, 'unread.example', 'this host has not been read'], [3, 'unread.example', 'this host has not been read'], [4, 'closed.example', 'this check does not ask this host'],
    [5, 'sub.open.example', 'this host has not been read'], [6, 'open.example:8443', 'this host has not been read']]);
  assert.equal(r.fetched, 2);
  const odd = await checkListed(oneLink('https://odd.example/'), { hosts: list({ 'odd.example': 'maybe' }), fetchFn: () => assert.fail('a verdict nobody knows opens nothing') });
  assert.equal(odd.notChecked.length, 1);
});

test('a redirect is a new host and meets the same list: into an unread or closed host it is not followed, into github.com the REST API answers it', async () => {
  const hosts = list({ 'open.example': 'open', 'closed.example': 'closed', 'github.com': 'api' });
  for (const to of ['https://unread.example/x', 'https://closed.example/x', 'http://169.254.169.254/x']) {
    const asked = []; const r = await checkListed(oneLink('https://open.example/x'), { hosts, retryMs: 0, fetchFn: async (u) => { asked.push(String(u)); return new Response(null, { status: 302, headers: { location: to } }); } });
    assert.deepEqual([asked, r.findings, r.notChecked[0]?.what, r.fetched], [['https://open.example/x'], [], new URL(to).host, 1], to);
  }
  for (const [status, message] of [[200, undefined], [404, 'HTTP 404 after a redirect to https://github.com/TheColliery']]) {
    const asked = []; const r = await checkListed(oneLink('https://open.example/'), { hosts, retryMs: 0, token: 'fake-token', fetchFn: async (u, i) => { asked.push([String(u), i.headers.authorization]); return String(u).startsWith('https://api.') ? new Response('{}', { status }) : new Response(null, { status: 302, headers: { location: 'https://github.com/TheColliery' } }); } });
    assert.deepEqual([asked, r.findings[0]?.message], [[['https://open.example/', undefined], ['https://api.github.com/users/TheColliery', 'Bearer fake-token']], message]);
  }
});

test('a redirect into a github.com page the REST API has no answer for is one fetch, and the link is not checked', async () => {
  const r = await checkListed(oneLink('https://open.example/'), { hosts: list({ 'open.example': 'open', 'github.com': 'api' }), fetchFn: async () => new Response(null, { status: 302, headers: { location: REPO + '/discussions/7' } }) });
  assert.deepEqual([r.findings, r.fetched, r.notChecked.map((x) => x.what)], [[], 1, [REPO + '/discussions/7']]);
});

const robotsHash = (text) => createHash('sha256').update(text).digest('hex');
test('a host whose line keeps the hash of a robots file is asked only while the file is that one, read once a run before the first question', async () => {
  const FILE = 'Sitemap: https://kept.example/sitemap.xml\n'; const row = { verdict: 'open', read: '2026-01-01', robots: robotsHash(FILE) };
  const go = async (robots, text = '[a](https://kept.example/a) [b](https://kept.example/b) [c](https://open.example/c)', o = {}) => { const asked = []; const r = await checkListed([{ name: 'R.md', text }], { hosts: new Map([['kept.example', row], ['open.example', { verdict: 'open', read: '2026-01-01' }]]), retryMs: 0, fetchFn: async (u, init) => {
    asked.push([String(u), init.redirect, init.headers['user-agent'] === USER_AGENT]); if (String(u).endsWith('/robots.txt')) return robots(); return o.answer ? o.answer(String(u)) : new Response('x'); } }); return { asked: asked.map(([u]) => u), manual: asked.every(([, r, a]) => r === 'manual' && a), r }; };
  const ROBOTS = 'https://kept.example/robots.txt', NOTE = 'the robots file of this host is not the one it was read with, or did not answer';
  const same = await go(() => new Response(FILE)); assert.deepEqual([same.asked, same.manual, same.r.notChecked, same.r.findings, same.r.fetched], [[ROBOTS, 'https://kept.example/a', 'https://kept.example/b', 'https://open.example/c'], true, [], [], 3]);
  for (const [name, robots] of Object.entries({ longer: () => new Response(FILE + '\n'), 'a rule': () => new Response('User-agent: *\nDisallow: /\n'), empty: () => new Response(''), gone: () => new Response(FILE, { status: 404 }), moved: () => new Response(null, { status: 301, headers: { location: '/r.txt' } }), 'an error': () => new Response(FILE, { status: 503 }), 'no answer': () => { throw new TypeError('fetch failed'); },
    'a body that breaks off': () => new Response(new ReadableStream({ pull(c) { c.error(new Error('cut')); } })), 'a body with no end': () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(65536)); } })) })) {
    const x = await go(robots); assert.deepEqual([x.asked, x.r.findings, x.r.notChecked.map((n) => [n.what, n.why])], [[ROBOTS, 'https://open.example/c'], [], [['kept.example', NOTE], ['kept.example', NOTE]]], name);
  }
  // a redirect into the host meets the same question
  const hop = await go(() => new Response('other'), '[c](https://open.example/c)', { answer: () => new Response(null, { status: 302, headers: { location: 'https://kept.example/a' } }) });
  assert.deepEqual([hop.asked, hop.r.notChecked.map((n) => n.what)], [['https://open.example/c', ROBOTS], ['kept.example']]);
});

test('the list itself: every host is written as a URL parser writes it, with a known verdict and the day it was read; the REST API answers for github.com and for nothing else', () => {
  for (const [host, v] of LINK_HOSTS) {
    assert.equal(new URL(`https://${host}/`).host, host); assert.ok(VERDICTS.includes(v.verdict), host);
    assert.match(v.read, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/); assert.equal(new Date(v.read + 'T00:00:00Z').toISOString().slice(0, 10), v.read, host);
    assert.ok(v.robots === undefined || (v.verdict === 'open' && /^[0-9a-f]{64}$/.test(v.robots)), host + ': the hash of a robots file, on an open line only');
  }
  assert.deepEqual([...LINK_HOSTS].filter(([, v]) => v.verdict === 'api').map(([h]) => h), ['github.com']);
  for (const h of ['kolwen.com', 'thecolliery.org']) assert.equal(LINK_HOSTS.get(h)?.verdict, 'own', h);
  for (const [h, v] of LINK_HOSTS) if (v.verdict === 'own') assert.match(h, /^(?:[a-z0-9-]+\.)*(?:kolwen\.com|thecolliery\.org)$/, h + ': the pages of the house stand on its own two names');
  assert.deepEqual([...LINK_HOSTS].filter(([, v]) => v.robots).map(([h]) => h), ['opensource.guide'], 'the one host that is open only while its robots file is the one that was read');
});

// The hosts a reading closed, by name: one word changed in the list would open one of them with every other row green. A host leaves this row only with the reading that opened it.
test('the list holds each host that a reading closed as closed', () => {
  for (const h of ['developers.cloudflare.com', 'docs.github.com', 'img.shields.io', 'www.bestpractices.dev', 'www.gitbook.com']) assert.equal(LINK_HOSTS.get(h)?.verdict, 'closed', h);
});


test('the engine and the command line use the list beside them when they are handed no other', async () => {
  const r = await checkListed(oneLink('https://not-a-listed-host.example/'), { fetchFn: () => assert.fail('asked') });
  assert.equal(r.notChecked.length, 1);
  const p = await probeListed(() => assert.fail('asked'), 'https://not-a-listed-host.example/');
  assert.equal(p.notAsked, 'this host has not been read');
});

test('CLI: the summary counts a named file that cannot be read among the files it was given', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const f = path.join(dir, 'README.md');
    fs.writeFileSync(f, 'words only\n');
    const r = await run([f, path.join(dir, 'nope.md')]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split(/\r?\n/).at(-1), '1 finding(s); 0 link(s) in 1 of 2 file(s), 0 fetched');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: a link that is not checked is one NOTE line per host, counted in the summary and in the count notice, and leaves the exit 0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const f = path.join(dir, 'README.md');
    fs.writeFileSync(f, `[a](${base}/ok)\n![b](https://closed.example/b.svg) ![c](https://closed.example/c.svg)\n[d](https://unread.example/)\n`);
    const r = await run([f], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['::notice title=front-door-links-count::0 finding(s), 0 warning(s), 3 not checked',
      `NOTE not checked: closed.example: this check does not ask this host (2 link(s), the first at ${f}:2: https://closed.example/b.svg)`,
      `NOTE not checked: unread.example: this host has not been read (1 link(s), the first at ${f}:3: https://unread.example/)`,
      '0 finding(s); 4 link(s) in 1 of 1 file(s), 1 fetched, 3 not checked']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: many links into one host are grouped in work that grows with them, not with their square', async () => {
  const src = fs.readFileSync(new URL('./front-door-links.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const step = /    for \(const x of r\.notChecked\) ([^\n]+)\n/.exec(src); assert.ok(step, 'the grouping step is one line of the command');
  // the step itself, over a list whose copies are counted: a copy of a group reads each link in it again
  let reads = 0; class Counted extends Array { *[Symbol.iterator]() { for (let i = 0; i < this.length; i++) { reads++; yield this[i]; } } }
  const groups = new Map(); const set = groups.set.bind(groups); groups.set = (k, v) => set(k, Counted.from({ length: v.length }, (_, i) => v[i]));
  const group = new Function('groups', 'x', step[1]); for (let i = 0; i < 300; i++) group(groups, { what: 'h.example', why: 'w', i });
  assert.deepEqual([groups.size, [...groups.values()][0].length, reads <= 601], [1, 300, true], `${reads} reads for 300 links`);
});

// 2026-11-17 (the m5 review): the list is ours and incomplete, a real organisation called community must keep its REST fallback, and the four routes the review named are reserved. Red-first: against the
// list before that review community is reserved, and home, mcp, sitemap and status are not.
test('apiRouteOf: github.com/community is an organisation (asked of the API), and /home, /mcp, /sitemap and /status are product pages (not asked); the list says it is ours -- RED before 2026-11-17', async () => {
  const { apiRouteOf, RESERVED_ROUTES } = await import('./lib/front-door-links.mjs');
  assert.strictEqual(apiRouteOf('https://github.com/community'), '/users/community');
  assert.strictEqual(apiRouteOf('https://github.com/community/community'), '/repos/community/community');
  for (const u of ['https://github.com/home', 'https://github.com/mcp', 'https://github.com/sitemap', 'https://github.com/status', 'https://github.com/status/incidents']) assert.strictEqual(apiRouteOf(u), null, u);
  assert.ok(!RESERVED_ROUTES.has('community'));
  assert.match(fs.readFileSync(new URL('./lib/front-door-links.mjs', import.meta.url), 'utf8'), /THE LIST IS OURS AND INCOMPLETE/, 'the code says whose list it is');
});

// A badge image says nothing about
// the repository. shields.io answers 200 even for a repository that does not exist (measured 2026-11-27), so a badge can only fail this check on transport,
// and a slow badge host turned rooms red with nothing broken in them (CoalFace run 45917054673, CoalLedger 45924433003, this repo 44878552404). So an IMAGE
// destination whose host gives no answer, a 5xx, a 408 or a 429 is a WARNING that does not fail the run; an image that answers any other 4xx, and every link, still fail it.
const timeoutsFor = (prefixes, table = {}) => async (url) => {
  const u = String(url);
  if (prefixes.some((h) => u.startsWith(h))) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const status = Object.entries(table).find(([h]) => u.startsWith(h))?.[1] ?? 200;
  return { status, headers: { get: () => null }, body: null };
};
const BADGE = 'https://img.shields.io/github/v/tag/TheColliery/CoalLedger?label=version&color=blue';
// Run 48290220503 of TheColliery/.github: a badge host answered HTTP 408 (Request Timeout) from its own side, and the run went red on an image. A 408 is the host's own
// timeout word, the same trouble as a no-answer timeout: it joins the one retry, and on an image after the retry it is a warning. On a link it is still a finding.
// A fetch stub that answers the first `first` calls with the given status and every later call with `then`, and counts the calls.
const sequenceFor = (first, then, n = 1) => {
  const m = { calls: 0 };
  m.fetchFn = async () => { m.calls++; return { status: m.calls <= n ? first : then, headers: { get: () => null }, body: null }; };
  return m;
};
test('checkFiles: an image whose host answers 408 once and then 200 is retried and is neither a finding nor a warning', async () => {
  const m = sequenceFor(408, 200);
  const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(m.calls, 2, 'the 408 got the one retry');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.warnings, []);
});
test('checkFiles: an image whose host answers 408 after the retry is a warning, never a finding, and is asked twice and no more', async () => {
  const m = sequenceFor(408, 408, 99);
  const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(m.calls, 2, 'one retry, not a second');
  assert.deepEqual(r.findings, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message, /HTTP 408/);
});
test('checkFiles: a page LINK that answers 408 after the retry is still a finding', async () => {
  const m = sequenceFor(408, 408, 99);
  const r = await checkFiles([{ name: 'R.md', text: '[docs](https://docs.example.test/page)\n' }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(m.calls, 2, 'the link is retried once as well');
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].message, /^HTTP 408/);
  assert.deepEqual(r.warnings, []);
});
test('checkFiles: an image that answers 404 is asked once and stays a finding; the 408 change reaches no other 4xx', async () => {
  for (const status of [404, 410, 403]) {
    const m = sequenceFor(status, status, 99);
    const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 0 });
    assert.equal(m.calls, 1, `${status} is not retried`);
    assert.equal(r.findings.length, 1, `${status} is a finding`);
    assert.deepEqual(r.warnings, []);
  }
});
// What the 408 rule rules out, each held by a test: the pause before a 408's retry is the same one pause as before a 5xx's, a 408 is tolerated on an image and
// never on a link, whichever host names it, a 408 does not open the REST fallback (that belongs to no answer and a 5xx), and a 429 is reported, never retried.
test('checkFiles: the pause before a 408 is retried is one retryMs, the same as before a 5xx, and no longer', async () => {
  for (const first of [408, 503]) {
    const m = sequenceFor(first, 200);
    const asked = [];
    await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 7777, sleepFn: async (ms) => { asked.push(ms); } });
    assert.deepEqual(asked, [7777], `${first}: one pause of retryMs before the one retry`);
  }
});
// The timers are the runner's mock, so the default pause is read to the millisecond and costs no wall time.
test('checkFiles: with no sleepFn the retry waits on a timer of exactly retryMs: one millisecond short of it there is no second fetch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const m = sequenceFor(503, 200);
  let fetches = 0;
  const fetchFn = (...args) => { fetches++; return m.fetchFn(...args); };
  const done = checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn, retryMs: 7777 });
  await settle();
  assert.equal(fetches, 1, 'the pause is a timer, not a bare tick');
  t.mock.timers.tick(7776);
  await settle();
  assert.equal(fetches, 1, 'the pause is not shorter than retryMs');
  t.mock.timers.tick(1);
  await done;
  assert.equal(fetches, 2);
});
test('checkFiles: a 408 on a LINK is a finding whichever host names it, a badge host included; only an IMAGE of that host is a warning', async () => {
  const m = sequenceFor(408, 408, 99);
  const r = await checkFiles([{ name: 'R.md', text: `[b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].message, /^HTTP 408/);
  assert.deepEqual(r.warnings, []);
});
test('checkFiles: a 429 is asked once and never retried, an image of that host a warning and a link a finding (the header says so; a retry would hammer a host that asked for room)', async () => {
  let m = sequenceFor(429, 200, 99);
  let r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(m.calls, 1, 'an image 429 is asked once');
  assert.deepEqual(r.findings, []);
  assert.equal(r.warnings.length, 1);
  m = sequenceFor(429, 200, 99);
  r = await checkFiles([{ name: 'R.md', text: '[docs](https://docs.example.test/page)\n' }], { fetchFn: m.fetchFn, retryMs: 0 });
  assert.equal(m.calls, 1, 'a link 429 is asked once');
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].message, /rate limited/);
});
test('extractLinks: the address of a reference is an image when every use of it is a picture', () => {
  const kind = (text) => extractLinks(`${text}\n\n[r A]: https://a.example/x.png`).map((l) => l.image);
  assert.deepEqual(['![alt][r a]', '![R  a][]', '![r a]', '[![alt][r a]](#top)', '[text][r a]', '![alt][r a] and [r a]', '[r a] and ![alt][r a]', 'no use'].map(kind), [[true], [true], [true], [true], [false], [false], [false], [false]]);
});

test('extractLinks: an escaped bang before a use of a reference is text, so the use is a link', () => {
  const B = String.fromCharCode(92); const kind = (text) => extractLinks(`${text}\n\n[r a]: https://a.example/x.png`).map((l) => l.image);
  assert.deepEqual([B + '![alt][r a]', B + B + '![alt][r a]', B + '![r a]', B + B + B + '![r a][]'].map(kind), [[false], [true], [false], [false]]);
});

test('extractLinks: an address inside the title of a link, a picture or a definition is part of the title, and the links after it are read', () => {
  const urls = (text) => extractLinks(text).map((l) => l.url); const A = 'https://a.example/x', N = 'https://b.example/next';
  for (const t of ['"see https://t.example/gone"', "'see https://t.example/gone'", '(see https://t.example/gone)', '"a \\" b https://t.example/gone"', '"[x](https://t.example/gone)"', '"<https://t.example/gone>"']) {
    assert.deepEqual(urls(`[x](${A} ${t}) and [y](${N})`), [A, N], t); assert.deepEqual(urls(`![x](${A}  ${t} )\n${N}`), [A, N], t); assert.deepEqual(urls(`[r]: ${A} ${t}`), [A], t);
    assert.deepEqual(urls(`[x](<${A}> ${t}) and [y](${N})`), [A, N], t); assert.deepEqual(urls(`[r]: <${A}> ${t}`), [A], t);
  }
  // a title belongs to a link or a picture that is one: behind a ] that closes nothing, an escaped bracket, a link around a link, or an address no link can have, its words are text
  for (const t of [`](${A} "see ${N}")`, `a](<${A}> "see ${N}")`, `\\[x](${A} "see ${N}")`, `[x\\](${A} "see ${N}")`, `[x\\](<${A}> "see ${N}")`, `[x](${A}( "see ${N}")`, `[o [i](rel) o](${A} "see ${N}")`, `[o [i](rel) o](<${A}> "see ${N}")`, `([x] <${A}> "see ${N}")`]) assert.deepEqual(urls(t), [t.includes('( ') ? A + '(' : A, N], t);
  // and these are links and pictures still
  for (const t of [`[o ![i](rel) o](${A} "see ${N}")`, `![o [i](rel) o](${A} "see ${N}")`, `[i](rel) [x](${A} "see ${N}")`, `[o [i] o](${A} "see ${N}")`, `\\\\[x](${A} "see ${N}")`, `[x\\]](${A} "see ${N}")`, `[a [b](rel)] [x](${A} "see ${N}")`]) assert.deepEqual(urls(t), [A], t);
  // a reference that is defined on the page is a link too, in its three forms, so a link around it is none; one that is not defined is text
  const page = (t, name = 'i') => urls(`${t}\n\n[${name}]: rel`);
  for (const t of ['[i][r]', '[i][]', '[i]', '[I]', '[a [b] c][r]', '[![x](rel)][r]', '[ i ]'].flatMap((x) => [`[o ${x} o](${A} "see ${N}")`, `[o ${x} o](<${A}> "see ${N}")`, `[o ${x}](${A} "see ${N}")`])) assert.deepEqual(page(t, /\[r\]/.test(t) ? 'r' : 'i'), [A, N], t);
  assert.deepEqual(page(`[a][i](${A} "see ${N}")`), [A, N], 'the parenthesis behind a reference is text'); assert.deepEqual(page(`[o [a  B][] o](${A} "see ${N}")`, 'A b'), [A, N], 'a name in other letters and spaces');
  for (const t of ['[i][s]', '[s]', '![i][r]', '![i]', '\\[i\\]', '[i\\]', '[a]', '[]'].map((x) => `[o ${x} o](${A} "see ${N}")`)) assert.deepEqual(page(t, /\[r\]/.test(t) ? 'r' : 'i'), [A], t);
  assert.deepEqual(page(`[i] and [x](${A} "see ${N}")`), [A], 'a reference beside a link is not in it'); assert.deepEqual(page(`[z [o [q] i] o](${A} "see ${N}")`), [A], 'what stands behind a bracket is no name'); assert.deepEqual(page(`![o [i] o](${A} "see ${N}")`), [A], 'a picture may hold one'); assert.deepEqual(page(`[a][s](${A} "see ${N}")`), [A], 'a name that is not defined');
  const work = (n) => { const c = { steps: 0 }; extractLinks('['.repeat(n) + 'i' + ']'.repeat(n), c); return c.steps; };
  assert.ok(work(4000) < 5 * 4000, 'brackets in brackets are read in one pass');
  // what is no title hides nothing
  assert.deepEqual(urls(`<${A}> "see ${N}"`), [A, N]); assert.deepEqual(urls(`as in (<${A}> "see ${N}")`), [A, N]);
  assert.deepEqual(urls(`[x](${A} "see ${N}" two)`), [A, N], 'words behind the title: no link, so its text is text'); assert.deepEqual(urls(`[r]: ${A} "see ${N}" two`), [A, N], 'the same behind a definition');
  assert.deepEqual(urls(`[x](${A}) "see ${N}"`), [A, N]); assert.deepEqual(urls(`[x](${A} "never closed ${N}`), [A, N]); assert.deepEqual(urls(`[x](${A} "one" two ${N})`), [A, N]); assert.deepEqual(urls(`[r]: ${A} "one" ${N}`), [A, N]);
});

test('extractLinks: a definition is one only when it is whole, and an inner link makes the one around it none only when it is whole', () => {
  const A = 'https://a.example/x', N = 'https://b.example/next', urls = (text) => extractLinks(text).map((l) => l.url), title = `(${A} "see ${N}")`;
  const around = (def, name = 'i') => urls(`[o [${name}] o]${title}\n\n${def}`);
  // whole, in the forms a definition has: its name, its address and its title may each run over the end of a line
  for (const [def, name] of [['[i]: rel'], ['[i]: <a b>'], ['[i]:\nrel'], ["[i]: rel 'a title'"], ['[i]: rel "a\ntitle"'], ['[i]: rel\n"a title" and more'], ['> [i]: rel'], ['   [i]: rel  '], ['[two\nwords]: rel', 'two words'], ['[two\n  words]:\n  rel', 'Two  words'], ['> [two\n> words]: rel', 'two words']]) assert.deepEqual(around(def, name), [A, N], JSON.stringify(def));
  // and what only opens like one: words behind the address, nothing at all, a name that never closes, an empty name, a footnote
  for (const [def, name] of [['[i]: rel broken'], ['[i]:'], ['[i]:\n\nrel'], ['[i]: <a'], ['[i]: rel "never closed'], ['[i] : rel'], ['[i\n\n]: rel'], ['[^i]: rel', '^i'], ['text [i]: rel']]) assert.deepEqual(around(def, name), [A], JSON.stringify(def));
  // a title that runs past the lines read with its first one is taken for whole, unless its paragraph ends there
  for (const [a, z] of ['""', "''", '()']) { assert.deepEqual(around(`[i]: rel ${a}one\ntwo\nthree\nfour\nfive${z}`), [A, N], a); assert.deepEqual(around(`[i]: rel ${a}one\ntwo\nthree\nfour\n\nfive${z}`), [A], a + ' a blank line in it'); }
  // a clock, because no count sees a pattern go back: this run of blanks took five seconds when two parts of the pattern could share it, and takes milliseconds now
  for (const t of ['[i]:' + ' '.repeat(60000), '[i]:' + '\t'.repeat(60000) + '\n' + ' '.repeat(60000)]) { const from = performance.now(); extractLinks(t); const ms = performance.now() - from; assert.ok(ms < 2000, `${t.length} characters took ${Math.round(ms)} ms`); }
  const inner = (x) => urls(`[o ${x} o]${title}`);
  for (const x of ['[i](rel)', '[i]()', '[i]( rel )', '[i](<a b>)', '[i](rel "t")', '[i](a(b)c)', '[i](a\\)b)']) assert.deepEqual(inner(x), [A, N], x);
  for (const x of ['[i](unfinished', '[i](a b)', '[i](<a b)', '[i](rel "t)', '[i](a(b)', '[i](rel "t" u)', '[i](' + '('.repeat(33) + ')'.repeat(33) + ')']) assert.deepEqual(inner(x), [A], x);
  assert.deepEqual(urls(`${title.slice(1, -1)} [o [i](rel`), [A, N], 'an end of line in an open link hides nothing');
  const work = (piece) => { const c = { steps: 0 }; extractLinks(piece.repeat(4000), c); return c.steps / (piece.length * 4000); }; // steps for each character
  for (const piece of ['[i](', '[i](<', '[i](a "', '[i](a (', '[i](a(b', '[i]:', '[i\n']) assert.ok(work(piece) <= 80, piece + ' ' + work(piece));
});

test('extractLinks: an indented code block is code, and a line that goes on with a paragraph is not', () => {
  const U = 'https://ex.test/a', urls = (text) => extractLinks(text).map((l) => l.url);
  for (const t of [`    ${U}`, `text\n\n    ${U}`, `text\n\n\t${U}`, `text\n\n    one\n\n    ${U}`]) assert.deepEqual(urls(t), [], JSON.stringify(t));
  // a sample in an item, and one with no blank line before it, is read as text, so that no link is lost to a paragraph that is still open
  for (const t of [`# head\n    ${U}`, `- a\n\n      ${U}`, `-     ${U}`, `\`\`\`\nx\n\`\`\`\n    ${U}`, `---\n    ${U}`, `-   text\n# head\n\n    ${U}`, `-   text\n    \`\`\`\n    x\n    \`\`\`\ntext\n\n    ${U}`]) assert.deepEqual(urls(t), [U], JSON.stringify(t));
  // a link that a reader sees behind a quote, HTML or a footnote in an item -- each lost by one reader or another before 2026-12-25
  for (const t of [`- a\n<b>bold</b> goes on\n\n  second\n\n    ${U}`, `* a\n<br>\n\n    ${U}`, `- > in\nmore\n\n     ${U}`, `[^1]: note\n\n    ${U}`, `> quote\n- item\n  # Heading\noutside\n\n    ~~~\n\n  ${U}`, `<pre>\n\n    ${U}\n</pre>`, `<pre>\n\n    </pre> ${U}`, `<!-- a\n\nb -->\n    ${U}`,
    `<pre>\n<!-- a -->\n\n    ${U}\n</pre>`, `<!-- a\n<pre></pre>\n\n    ${U}\n-->`,
    `<pre>\n\`\`\`\n</pre>\n\n[x](${U})`, `<!-- a\n~~~\n-->\n${U}`]) assert.deepEqual(urls(t), [U], JSON.stringify(t));
  for (const t of [`- a\n\ntext\n\n    ${U}`, `<pre>\na\n</pre>\n\n    ${U}`, `<!-- a -->\n\n    ${U}`, `<!-- a\n<pre>\nb -->\n\n    ${U}`]) assert.deepEqual(urls(t), [], JSON.stringify(t));
  for (const t of [`   ${U}`, `text\n    ${U}`, `text\n    more\n    ${U}`, `- a\n      ${U}`, `- a\n\n    ${U}`, `100. text\n    ${U}`, `10.  \n\t${U}`, `-   text\ngoes on\n\n    ${U}`, `<p>\n    <a href="${U}">x</a>\n</p>`, `| a |\n    ${U}`, `    code\n${U}`]) assert.deepEqual(urls(t), [U], JSON.stringify(t));
});

test('extractLinks: a tab behind a list mark is as wide as the column it stands in, and a line left of an item\'s text ends the item and its fence', () => {
  const U = 'https://ex.test/a', F = '```', urls = (text) => extractLinks(text).map((l) => l.url);
  assert.deepEqual(urls(`-\t${F}\n  ${U}\n`), [U], 'the item starts in column four, so a line two columns in ends it and its fence');
  assert.deepEqual(urls(`-     ${F}\n      ${U}\n`), [U], 'five columns behind the mark the text is code, and opens no fence'); assert.deepEqual(urls(`-\n  ${F}\n ${U}\n`), [U], 'an empty item starts one column behind its mark');
  assert.deepEqual(urls(`-\t${F}\n    ${U}\n    ${F}\n`), [], 'four columns in, the line is in the fence'); assert.deepEqual(urls(`1.\t${F}\n\t${U}\n\t${F}\n`), []);
  for (const m of ['10.', '2)', '0.']) { assert.deepEqual(urls(`text\n${m} ${F}\n${U}\n`), [U], m); assert.deepEqual(urls(`text\n\n${m} ${F}\n    ${U}\n`), [], m + ' behind a blank line'); }
  for (const m of ['1.', '1)', '-', '*', '+']) assert.deepEqual(urls(`text\n${m} ${F}\n    ${U}\n`), [], m);
  assert.deepEqual(urls(`1. a\n2. ${F}\n   ${U}\n`), [], 'the next item of a list cuts into nothing'); assert.deepEqual(urls(`- text\n  7. ${F}\n  ${U}\n`), [U], 'inside an item too');
});

test('extractLinks: a backtick behind a backslash opens no code span, and inside a span a backslash is a letter', () => {
  const U = 'https://ex.test/a', B = '\\', T = '`', urls = (text) => extractLinks(text).map((l) => l.url);
  for (const t of [B + T + T + ' [x](' + U + ') ' + T + T, B + T + ' [x](' + U + ') ' + T, B + B + B + T + ' [x](' + U + ') ' + T]) assert.deepEqual(urls(t), [U], t);
  for (const t of [B + B + T + ' [x](' + U + ') ' + T, T + 'a' + B + T + ' [x](' + U + ')' + T + ' b', T + T + ' ' + B + ' [x](' + U + ') ' + T + T]) assert.deepEqual(urls(t), t.startsWith(T + 'a') ? [U] : [], t);
  const one = { steps: 0, spans: 0 }; extractLinks(T + 'a' + T.repeat(1000) + 'b' + T, one); assert.equal(one.spans, 1003, 'every character that is read counts, those of a run too');
  const runs = T + 'b' + T + ' ' + Array.from({ length: 2800 }, (_, n) => T.repeat(n + 1) + 'a').join(''), c = { steps: 0, spans: 0 }; extractLinks(runs, c); assert.ok(c.spans > 0 && c.spans <= 2 * runs.length, `runs of many lengths: ${c.spans} characters read for ${runs.length}`);
});

test('extractLinks: an image destination is marked as one, a link is not, a badge wrapped in a link gives both', () => {
  const ls = extractLinks(`[![version](${BADGE})](https://github.com/TheColliery/CoalLedger/releases)\n![plain](https://img.example.test/a.png)\n[page](https://docs.example.test/p)\n`);
  assert.deepEqual(ls.map((l) => [l.url, l.image === true]), [
    [BADGE, true], ['https://github.com/TheColliery/CoalLedger/releases', false], ['https://img.example.test/a.png', true], ['https://docs.example.test/p', false],
  ]);
});
test('checkFiles: a badge IMAGE whose host times out is a warning, never a finding', async () => {
  const r = await checkFiles([{ name: 'README.md', text: `[![version](${BADGE})](https://github.com/TheColliery/CoalLedger/releases)\n` }], { fetchFn: timeoutsFor(['https://img.shields.io/']), retryMs: 0 });
  assert.deepEqual(r.findings, [], 'a slow badge host turned the run red');
  assert.equal(r.warnings.length, 1);
  assert.deepEqual([r.warnings[0].file, r.warnings[0].line, r.warnings[0].url], ['README.md', 1, BADGE]);
  assert.match(r.warnings[0].message, /no answer \(timeout\)/);
});
test('checkFiles: an image whose host answers 5xx after the retry, or 429, is a warning; an image that answers 404 is still a finding', async () => {
  for (const status of [503, 504, 429]) {
    const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: timeoutsFor([], { 'https://img.shields.io/': status }), retryMs: 0 });
    assert.deepEqual(r.findings, [], `an image answering ${status} is not a finding`);
    assert.equal(r.warnings.length, 1, `an image answering ${status} is a warning`);
  }
  const r404 = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: timeoutsFor([], { 'https://img.shields.io/': 404 }), retryMs: 0 });
  assert.equal(r404.findings.length, 1);
  assert.match(r404.findings[0].message, /HTTP 404/);
  assert.deepEqual(r404.warnings, []);
});
test('checkFiles: a page LINK whose host times out or answers 503 is still a finding, the same URL as an image beside it notwithstanding', async () => {
  let r = await checkFiles([{ name: 'R.md', text: '[docs](https://docs.example.test/page)\n' }], { fetchFn: timeoutsFor(['https://docs.example.test/']), retryMs: 0 });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].message, /no answer \(timeout\)/);
  assert.deepEqual(r.warnings, []);
  r = await checkFiles([{ name: 'R.md', text: '![i](https://docs.example.test/x)\n[p](https://docs.example.test/x)\n' }], { fetchFn: timeoutsFor([], { 'https://docs.example.test/': 503 }), retryMs: 0 });
  assert.deepEqual(r.findings.map((f) => f.line), [2], 'the link fails; the image beside it at the same URL only warns');
  assert.deepEqual(r.warnings.map((w) => w.line), [1]);
});
test('CLI: an image warning is a WARN line, counted in the summary, and leaves the exit 0; a link at the same failing host still exits 1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const img = path.join(dir, 'README.md');
    fs.writeFileSync(img, `![badge](${base}/always-503)\n[a](${base}/ok)\n`);
    const r = await run([img]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.split(/\r?\n/).includes(`WARN ${img}:1: ${base}/always-503: HTTP 503 (an image: its host's answer says nothing about this repository, so it does not fail the run)`), r.stdout);
    assert.match(r.stdout, /^0 finding\(s\), 1 warning\(s\); 2 link\(s\) in 1 of 1 file\(s\), 2 fetched$/m);
    const link = path.join(dir, 'SECURITY.md');
    fs.writeFileSync(link, `[page](${base}/always-503)\n`);
    const l = await run([link]);
    assert.equal(l.status, 1, l.stdout + l.stderr);
    assert.match(l.stdout, /^FAIL .*SECURITY\.md:1: .*\/always-503: HTTP 503$/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// Only a host that times out, answers a 5xx, answers 408 or answers 429 makes an image a
// warning. A name that does not resolve, a refused connection or a bad certificate says the host is gone or broken, and the run fails on it.
const failsWith = (code) => async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }); };
test('checkFiles: an image whose host name does not resolve, refuses the connection or shows an expired certificate is a finding, never a warning', async () => {
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED']) {
    const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith(code), retryMs: 0 });
    assert.equal(r.findings.length, 1, `an image whose fetch fails with ${code} is a finding`);
    assert.match(r.findings[0].message, new RegExp(`no answer \\(${code}\\)`));
    assert.deepEqual(r.warnings, [], `an image whose fetch fails with ${code} is not a warning`);
  }
});
test('extractLinks: an escaped bang is text, so the link after it is a link, not an image; an escaped backslash before a bang leaves the image', () => {
  const ls = extractLinks('Read this\\![the guide](https://docs.example.test/guide)\nA path \\\\![b](https://img.example.test/b.png)\n');
  assert.deepEqual(ls.map((l) => [l.url, l.image === true]), [['https://docs.example.test/guide', false], ['https://img.example.test/b.png', true]]);
});
test('checkFiles: a link after an escaped bang whose host answers 503 is a finding (the auditor\'s P5)', async () => {
  const r = await checkFiles([{ name: 'R.md', text: 'Read this\\![the guide](https://docs.example.test/guide)\n' }], { fetchFn: timeoutsFor([], { 'https://docs.example.test/': 503 }), retryMs: 0 });
  assert.equal(r.findings.length, 1);
  assert.deepEqual(r.warnings, []);
});
test('CLI under GitHub Actions: each WARN line also goes out as a ::warning annotation naming the file and the line, its values escaped; outside Actions no annotation is printed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const img = path.join(dir, 'a,b.md');
    fs.writeFileSync(img, `x\n![badge](${base}/always-503?q=%41)\n`);
    const esc = (s, prop) => { let o = s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'); if (prop) o = o.replace(/:/g, '%3A').replace(/,/g, '%2C'); return o; };
    const r = await run([img], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    const want = `::warning file=${esc(img, true)},line=2,title=front-door-links::${esc(`${base}/always-503?q=%41: HTTP 503 (an image: its host's answer says nothing about this repository, so it does not fail the run)`)}`;
    assert.ok(lines.includes(want), `missing the annotation line\n${want}\nin\n${r.stdout}`);
    assert.ok(lines.some((l) => l.startsWith('WARN ')), 'the WARN line stays');
    const plain = await run([img]);
    assert.equal(plain.status, 0, plain.stdout + plain.stderr);
    assert.ok(!plain.stdout.includes('::warning'), 'outside GitHub Actions no workflow command is printed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// Three cases. LOW 1: a timeout reaches the engine under several names (the abort signal's own, undici's
// connect, headers and body timeouts, the system's ETIMEDOUT); each is the one cause the ruling names, so each makes an image a warning. A name that
// does not resolve right now (EAI_AGAIN) is not a timeout and still fails.
test('checkFiles: an image whose host times out under any of the timeout family\'s names is a warning; EAI_AGAIN is still a finding', async () => {
  for (const code of ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT']) {
    const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith(code), retryMs: 0 });
    assert.deepEqual(r.findings, [], `an image whose fetch fails with ${code} is not a finding`);
    assert.equal(r.warnings.length, 1, `an image whose fetch fails with ${code} is a warning`);
    assert.match(r.warnings[0].message, new RegExp(`no answer \\(${code}\\)`));
  }
  const again = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith('EAI_AGAIN'), retryMs: 0 });
  assert.equal(again.findings.length, 1, 'EAI_AGAIN is not a timeout');
  assert.deepEqual(again.warnings, []);
});
// LOW 2: the runner's older command parser reads `##[` ANYWHERE in a line (actions/runner ActionCommand.cs, TryParse), so a URL that holds it would turn a
// WARN or FAIL line into a legacy runner command. LOW 3: the annotation's data passes the same printable rule as the plain lines, so no control
// character reaches the log raw.
const BS = String.fromCharCode(92);
test('CLI: a URL holding ##[ never prints ##[ in a WARN, FAIL or ::warning line, and a control character in a URL never reaches the annotation raw', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const ESC = String.fromCharCode(27);
    const img = path.join(dir, 'README.md');
    fs.writeFileSync(img, `![b](${base}/always-503?x=##[error]legacy)\n![c](${base}/always-503?e=${ESC}x)\n[m](${base}/missing?y=##[error]gone)\n`);
    const r = await run([img], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    for (const l of lines) assert.ok(!l.includes('##['), `a line carries ##[: ${l}`);
    assert.ok(lines.some((l) => l.startsWith('WARN ') && l.includes(`#${BS}u{23}[error]legacy`)), 'the WARN line shows the broken mark');
    assert.ok(lines.some((l) => l.startsWith('FAIL ') && l.includes(`#${BS}u{23}[error]gone`)), 'the FAIL line shows the broken mark');
    const notes = lines.filter((l) => l.startsWith('::warning '));
    assert.equal(notes.length, 2, r.stdout);
    for (const l of notes) assert.ok(![...l].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f), `a control character reached the annotation: ${JSON.stringify(l)}`);
    assert.ok(notes.some((l) => l.includes(`${BS}u{1b}x`)), 'the escape character is written as its code point');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// (a) Node's own connect timeout: when address-family selection has tried every address and holds no
// error, net.js destroys the socket with ERR_SOCKET_CONNECTION_TIMEOUT (lib/net.js on v22.x and v24.x, the auditor's reading), a timeout like the others. And
// the family is matched WHOLE: a code that only contains a family name is no timeout.
test('checkFiles: an image whose connect times out in Node\'s own address selection (ERR_SOCKET_CONNECTION_TIMEOUT) is a warning; a code that only CONTAINS a family name is a finding', async () => {
  const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith('ERR_SOCKET_CONNECTION_TIMEOUT'), retryMs: 0 });
  assert.deepEqual(r.findings, [], 'ERR_SOCKET_CONNECTION_TIMEOUT is a timeout');
  assert.equal(r.warnings.length, 1);
  for (const near of ['XETIMEDOUT', 'ETIMEDOUT_X', 'UND_ERR_CONNECT_TIMEOUT_RETRY', 'timeouts']) {
    const n = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith(near), retryMs: 0 });
    assert.equal(n.findings.length, 1, `${near} only contains a family name, so it is a finding`);
    assert.deepEqual(n.warnings, []);
  }
});
// (b) the annotation's file property passes printable too: a file whose name holds ##[ (Windows allows it) never prints the legacy mark on any line.
test('CLI under GitHub Actions: a front door whose file name holds ##[ never prints ##[, the annotation\'s file= included', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const odd = path.join(dir, 'x##[error]y.md');
    fs.writeFileSync(odd, `![b](${base}/always-503)\n`);
    const r = await run([odd], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    for (const l of lines) assert.ok(!l.includes('##['), `a line carries ##[: ${l}`);
    const note = lines.find((l) => l.startsWith('::warning '));
    assert.ok(note, r.stdout);
    assert.ok(note.slice(0, note.indexOf('::', 2)).includes(`x#${BS}u{23}[error]y.md`), `the file property shows the broken mark: ${note}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// (1) The family is matched case-sensitively: the codes are the runtimes' own spellings, and a
// lower-case near miss is no timeout (its case-blind mutant, n4, survived the suite).
test('checkFiles: the timeout family is matched case-sensitively: etimedout is a finding, never a warning -- pins the case (the auditor\'s n4)', async () => {
  const r = await checkFiles([{ name: 'R.md', text: `![b](${BADGE})\n` }], { fetchFn: failsWith('etimedout'), retryMs: 0 });
  assert.equal(r.findings.length, 1, 'etimedout is not ETIMEDOUT');
  assert.deepEqual(r.warnings, []);
});
// (2) The order of printable and the property escape on the annotation's file= (its swapped mutant, f2, survived): printable first makes a control
// character a visible code point, and only then are `%`, `:` and `,` escaped. A unit test of the CLI's own helper, so no such file is needed on disk.
test('annotationFile: printable runs before the property escape: a newline in a file name is shown as its code point, then : , % are escaped', async () => {
  const { annotationFile, annotationData } = await import(pathToFileURL(CLI).href);
  const NL = String.fromCharCode(10);
  assert.equal(annotationFile(`a${NL}::error::x,y%.md`), `a${BS}u{a}%3A%3Aerror%3A%3Ax%2Cy%25.md`);
  assert.equal(annotationData(`u${NL}##[error]v%`), `u${BS}u{a}#${BS}u{23}[error]v%25`, 'the data: printable first, then %, CR and LF');
});
// Under GitHub Actions the CLI prints its count as ONE notice of its own,
// `::notice title=front-door-links-count::N finding(s), M warning(s), K not checked`, before any warning, with ALL THREE numbers always (the summary line leaves a
// part out at zero). Notices have their own budget of ten per step (actions/runner ExecutionContext.cs), so the count survives ten warnings, and the weekly
// watcher reads it from the run's annotations, never from the log.
test('CLI under GitHub Actions: exactly one count notice, its three numbers always, printed before the first warning; outside Actions none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const NOTICE = /^::notice title=front-door-links-count::(\d+) finding\(s\), (\d+) warning\(s\), (\d+) not checked$/;
    const mixed = path.join(dir, 'README.md');
    fs.writeFileSync(mixed, `![b](${base}/always-503)\n[m](${base}/missing)\n[o](${base}/ok)\n`);
    const r = await run([mixed], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    const notes = lines.filter((l) => l.startsWith('::notice '));
    assert.equal(notes.length, 1, r.stdout);
    assert.deepEqual(notes[0].match(NOTICE)?.slice(1), ['1', '1', '0'], notes[0]);
    assert.ok(lines.indexOf(notes[0]) < lines.findIndex((l) => l.startsWith('::warning ')), 'the count comes before the warnings');
    // zero warnings: every number still printed; an unreadable file counts as a finding, as it does in the summary line
    const clean = path.join(dir, 'SECURITY.md');
    fs.writeFileSync(clean, `[o](${base}/ok)\n`);
    const z = await run([clean, path.join(dir, 'absent.md')], { GITHUB_ACTIONS: 'true' });
    assert.equal(z.status, 1, z.stdout + z.stderr);
    const zn = z.stdout.split(/\r?\n/).filter((l) => l.startsWith('::notice '));
    assert.deepEqual(zn.map((l) => l.match(NOTICE)?.slice(1)), [['1', '0', '0']], z.stdout);
    const plain = await run([mixed]);
    assert.ok(!plain.stdout.includes('::notice'), 'outside GitHub Actions no workflow command is printed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The entry-point guard never answers "not the entry" by failing. When the platform's realpath
// throws (a volume whose final path it cannot name), the check still runs and still fails loud; a run that read nothing and passed is the worst outcome
// this file has. And the realpath half is pinned: a CLI run through a folder link (a junction on Windows), without the preserve flags, still runs.
const runAt = (script, args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--max-old-space-size=512', script, ...args], { timeout: 60000, env: childEnv(env) });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});
test('CLI: when fs.realpathSync.native throws, the check still runs: it prints its summary line and exits by its findings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const preload = path.join(dir, 'realpath-throws.mjs');
    fs.writeFileSync(preload, "import fs from 'node:fs';" + String.fromCharCode(10) + "fs.realpathSync.native = () => { throw Object.assign(new Error('injected: no final path'), { code: 'EIO' }); };" + String.fromCharCode(10));
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const r = await run([doc], { NODE_OPTIONS: '--import ' + pathToFileURL(preload).href });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^1 finding\(s\); 1 link\(s\) in 1 of 1 file\(s\), 1 fetched$/m, r.stdout + r.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('CLI: run through a folder link (a junction on Windows, a directory symlink elsewhere) without the preserve flags, the check still runs and prints its summary -- pins the realpath half (finding 2, the auditor\'s g2)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  const link = path.join(dir, 'scripts-link');
  try {
    try { fs.symlinkSync(path.dirname(CLI), link, 'junction'); } catch (e) { t.skip('this volume or account cannot make a folder link: ' + e.code); return; }
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const r = await runAt(path.join(link, 'front-door-links.mjs'), [doc]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^1 finding\(s\); 1 link\(s\) in 1 of 1 file\(s\), 1 fetched$/m, r.stdout + r.stderr);
  } finally { unlinkFolderLink(link); fs.rmSync(dir, { recursive: true, force: true }); }
});
// The guard takes the shape six scripts here already carry
// (e0eba02, 2026-11-16): realpath on both sides; if that throws, file identity; last, the plain paths. An import never runs the check.
// LOW 3: a folder link is removed by itself before its sandbox, so no recursive remove is ever asked to walk through it.
function unlinkFolderLink(link) {
  try { fs.rmdirSync(link); } catch { try { fs.unlinkSync(link); } catch { /* not there: the test skipped before making it */ } }
  let still = false;
  try { fs.lstatSync(link); still = true; } catch { /* gone, or never made */ }
  if (still) throw new Error(`the folder link ${link} is still there: the recursive remove would walk through it`);
}
// An import of the CLI through `node -e`, as e0eba02's test imports the five scripts; awaited, since the server it might fetch from is this process's.
const importRun = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', 'await import(process.env.IMPORT_URL)', ...args], { timeout: 60000, cwd: os.tmpdir(), env: childEnv({ ...env, IMPORT_URL: pathToFileURL(CLI).href }) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (status) => resolve({ status, out }));
});
test('CLI imported with an argv path that names no file does not run, even when a later argument is a markdown file: the guard asks file identity before it answers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const one = await importRun(['nosuchfile']);
    assert.deepEqual([one.status, one.out], [0, ''], 'the import ran the check: ' + one.out.slice(0, 160));
    const two = await importRun(['nosuchfile', doc]);
    assert.deepEqual([two.status, two.out], [0, ''], 'the import checked the importer\'s own file: ' + two.out.slice(0, 160));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('CLI imported from node -e with no argument does not run (LOW 1: the argv[1] line pinned, the auditor\'s m3)', async () => {
  const r = await importRun([]);
  assert.deepEqual([r.status, r.out], [0, '']);
});
test('CLI run through a folder link WITH --preserve-symlinks-main still runs: both sides go through realpath (LOW 2, the auditor\'s m7)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  const link = path.join(dir, 'scripts-link');
  try {
    try { fs.symlinkSync(path.dirname(CLI), link, 'junction'); } catch (e) { t.skip('this volume or account cannot make a folder link: ' + e.code); return; }
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, ['--max-old-space-size=512', '--preserve-symlinks-main', path.join(link, 'front-door-links.mjs'), doc], { timeout: 60000, env: childEnv() });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^1 finding\(s\); 1 link\(s\) in 1 of 1 file\(s\), 1 fetched$/m, r.stdout + r.stderr);
  } finally { unlinkFolderLink(link); fs.rmSync(dir, { recursive: true, force: true }); }
});
// T-29sw-1 (CoalTipple's E1 at v1.8.16, a canon courier): apiRouteOf looked only at the hostname, so github.com:1/<owner>/<repo> got the same REST route as the
// default port, and the API's 200 cleared a link whose page can never be fetched (a fetch of that URL throws "bad port", so the page probe reads status 0). A link with an
// explicit non-default port has no REST twin: the page's own answer stands. WHATWG URL drops a default port (:443 on https), so port is empty for it.
test('apiRouteOf: a github.com URL with an explicit non-default port has no REST route; the default port, written out, still has one', async () => {
  const { apiRouteOf } = await import('./lib/front-door-links.mjs');
  for (const u of ['https://github.com:1/TheColliery/CoalMine', 'https://github.com:8080/TheColliery', 'https://github.com:1/a/b/blob/main/x.md', 'https://github.com:65535/TheColliery/CoalMine/',
    'http://github.com:8080/TheColliery/CoalMine', 'https://github.com:80/TheColliery/CoalMine']) { // an http link with a port, and :80 on an https link, are not the default port either
    assert.strictEqual(apiRouteOf(u), null, u);
  }
  assert.strictEqual(apiRouteOf('https://github.com:443/TheColliery/CoalMine'), '/repos/TheColliery/CoalMine', 'the default port, written out, is the same page');
  assert.strictEqual(apiRouteOf('https://github.com/TheColliery/CoalMine'), '/repos/TheColliery/CoalMine');
  assert.strictEqual(apiRouteOf('https://github.com:443/a/b/blob/main/x.md'), '/repos/a/b/contents/x.md?ref=main');
});

test('checkFiles: a github.com link on a non-default port that stays 5xx is never asked of the API, and stays a finding', async () => {
  const m = apiStub(() => 503, () => 200);
  const r = await checkFiles(oneLink('https://github.com:1/TheColliery/CoalMine'), { fetchFn: m.fetchFn, retryMs: 0, token: 'fake-token' });
  assert.equal(r.findings.length, 1, JSON.stringify(r.findings));
  assert.ok(!m.calls.some((c) => c.u.startsWith('https://api.github.com/')), 'no API call for a page that cannot be fetched');
  assert.ok(!m.calls.some((c) => c.auth), 'the token was not used');
});
// Four mutants of the copied fallback once survived all 40 tests: the guard's fallback is pinned in this file's own words.
// Realpath is made to throw by a preload; with `noFileId` the preload also makes every bigint stat answer dev 0, ino 0 (a volume that gives no file id). The four rows:
//   i7  file identity is asked before the plain paths: a CLI run through a folder link still runs under the realpath fault (the plain paths differ, the file is one);
//   i1  two DIFFERENT file ids are not one file: an import with an argv path that names another existing file runs nothing under the fault;
//   i2  a zero inode is no identity: the same import under the no-file-id fault runs nothing (two zero ids would otherwise make any two files one);
//   i3  the last resort answers by the plain paths and is not a bare false: a direct run of the plain path under the no-file-id fault still runs.
function faultEnv(dir, noFileId) {
  const nl = String.fromCharCode(10);
  const lines = ["import fs from 'node:fs';", "fs.realpathSync.native = () => { throw Object.assign(new Error('injected: no final path'), { code: 'EIO' }); };"];
  if (noFileId) lines.push("const real = fs.statSync; fs.statSync = (p, o) => (o && o.bigint ? { dev: 0n, ino: 0n } : real(p, o));");
  const file = path.join(dir, noFileId ? 'no-file-id.mjs' : 'realpath-throws.mjs');
  fs.writeFileSync(file, lines.join(nl) + nl);
  return { NODE_OPTIONS: '--import ' + pathToFileURL(file).href };
}
const SUMMARY = /^1 finding\(s\); 1 link\(s\) in 1 of 1 file\(s\), 1 fetched$/m;
test('CLI run through a folder link under a realpath fault still runs: file identity is asked before the plain paths (i7)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  const link = path.join(dir, 'scripts-link');
  try {
    try { fs.symlinkSync(path.dirname(CLI), link, 'junction'); } catch (e) { t.skip('this volume or account cannot make a folder link: ' + e.code); return; }
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const r = await runAt(path.join(link, 'front-door-links.mjs'), [doc], faultEnv(dir, false));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, SUMMARY, r.stdout + r.stderr);
  } finally { unlinkFolderLink(link); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('CLI imported under a realpath fault with an argv path that names another existing file runs nothing: two different file ids are not one file (i1)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const r = await importRun([doc], faultEnv(dir, false));
    assert.deepEqual([r.status, r.out], [0, ''], 'the import ran the check: ' + r.out.slice(0, 160));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('CLI under a realpath fault AND no file id: an import of another existing file runs nothing (a zero id is no identity, i2), and a direct run of the plain path still runs (the last resort, i3)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[m](${base}/missing)\n`);
    const imported = await importRun([doc], faultEnv(dir, true));
    assert.deepEqual([imported.status, imported.out], [0, ''], 'two zero ids made two files one: ' + imported.out.slice(0, 160));
    const direct = await runAt(CLI, [doc], faultEnv(dir, true));
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(direct.stdout, SUMMARY, direct.stdout + direct.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Nine findings on this file's engine and CLI, each read against the code with a witness before it was fixed; every test below fails on the engine that stood and passes on the engine that fixes it.
// A fractional or oversized timeout reached AbortSignal.timeout, which takes an unsigned 32-bit integer, and failed every probe as "no answer (ERR_OUT_OF_RANGE)"; and a value from 2147483648 up is accepted there but read by the timer as 1 ms (measured on Node 26.13.1: TimeoutOverflowWarning, every request timed out). The setting is read first now and a bad value is a usage error that names it.
test('CLI: FRONT_DOOR_LINKS_TIMEOUT_MS and FRONT_DOOR_LINKS_RETRY_MS must be whole milliseconds from 1 to 2147483647; anything else is a usage line naming the variable and exit 64, before any link is fetched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const doc = path.join(dir, 'README.md');
    fs.writeFileSync(doc, `[a](${base}/ok)\n`);
    for (const [name, value] of [['FRONT_DOOR_LINKS_TIMEOUT_MS', '1.5'], ['FRONT_DOOR_LINKS_TIMEOUT_MS', '2147483648'], ['FRONT_DOOR_LINKS_TIMEOUT_MS', '4294967295'], ['FRONT_DOOR_LINKS_TIMEOUT_MS', '4294967296'], ['FRONT_DOOR_LINKS_TIMEOUT_MS', '0'], ['FRONT_DOOR_LINKS_TIMEOUT_MS', 'soon'], ['FRONT_DOOR_LINKS_RETRY_MS', '-5'], ['FRONT_DOOR_LINKS_RETRY_MS', '2.5']]) {
      const r = await run([doc], { [name]: value });
      assert.equal(r.status, 64, `${name}=${value}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(name), `${name}=${value} is named in the usage line: ${r.stderr}`);
      assert.equal(r.stdout, '', `${name}=${value}: nothing was fetched or summarised`);
    }
    const largest = await run([doc], { FRONT_DOOR_LINKS_TIMEOUT_MS: '2147483647' });
    assert.equal(largest.status, 0, largest.stdout + largest.stderr);
    for (const name of ['FRONT_DOOR_LINKS_TIMEOUT_MS', 'FRONT_DOOR_LINKS_RETRY_MS']) { // set and empty is a value nobody can use, never the default
      const r = await run([doc], { [name]: '' });
      assert.equal(r.status, 64, r.stdout + r.stderr);
      assert.ok(r.stderr.includes(`${name} must be a whole number of milliseconds from 1 to 2147483647 (got "")`), r.stderr);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// A file saved as UTF-16 was read as UTF-8, held no link that way and passed. It is a finding now, named with its reason; a mark in front of UTF-8 text is not.
test('CLI: a file that is not UTF-8 text is a finding that names it and why, never a file with no links; the links of the others are still read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-'));
  try {
    const text = `[a](${base}/missing)\n`, good = path.join(dir, 'SECURITY.md'), doc = path.join(dir, 'README.md');
    fs.writeFileSync(good, text);
    for (const [bytes, why] of [[Buffer.from('\uFEFF' + text, 'utf16le'), 'utf-16'], [Buffer.from(text, 'utf16le'), 'utf-16'], [Buffer.from(text + '\0\0x', 'latin1'), 'nul-byte'], [Buffer.concat([Buffer.from(text), Buffer.from([0xff])]), 'not-utf-8']]) {
      fs.writeFileSync(doc, bytes);
      const r = await run([doc, good]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.ok(r.stdout.split(/\r?\n/).includes(`FAIL ${doc}: cannot be read (it is not UTF-8 text (${why}), so its links would not be seen: save it as UTF-8)`), r.stdout);
      assert.match(r.stdout, /^FAIL .*SECURITY\.md:1: .*HTTP 404$/m);
      assert.match(r.stdout, /^2 finding\(s\); 1 link\(s\) in 1 of 2 file\(s\)/m);
    }
    fs.writeFileSync(doc, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
    assert.match((await run([doc])).stdout, /^FAIL .*README\.md:1: .*HTTP 404$/m, 'a UTF-8 mark is read past');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
// A fence is closed by a fence of the opener's own character, at least as long, with nothing after it, and an opener or a closer sits at most three spaces in (CommonMark); a four-space line is an indented code block, not a fence.
test('extractLinks: a fence closes only on its own character, at least its length, nothing after it, at most three spaces in; a four-space line is no fence', () => {
  const link = '[a](https://ex.test/a)';
  assert.deepEqual(extractLinks('````\n```\n' + link + '\n````\n'), [], 'a three-backtick line inside a four-backtick fence does not close it');
  assert.deepEqual(extractLinks('~~~~\n~~~\n' + link + '\n~~~~\n'), [], 'the same for tildes');
  assert.deepEqual(extractLinks('```\n~~~\n' + link + '\n```\n'), [], 'a tilde line does not close a backtick fence');
  assert.deepEqual(extractLinks('```\n``` x\n' + link + '\n```\n'), [], 'a closer carries nothing after it: this line stays inside');
  assert.deepEqual(extractLinks('   ```\n' + link + '\n   ```\n'), [], 'three spaces in still opens and closes');
  assert.deepEqual(extractLinks('    ```\n' + link + '\n').map((l) => l.url), ['https://ex.test/a'], 'a four-space line is an indented code block: the next line is prose');
  assert.deepEqual(extractLinks('```\n' + link + '\n```\n' + link + '\n').map((l) => l.line), [4], 'a plain fence still closes, and the line after it is read');
  assert.deepEqual(extractLinks('```a`b\n' + link + '\n').map((l) => l.url), ['https://ex.test/a'], 'a backtick fence whose info string holds a backtick is inline code, not a fence');
});
// An inline code span is a run of backticks closed by the next run of the SAME length; the single-backtick pairing read a double-backtick span's inside as prose.
test('extractLinks: an inline code span is closed by a backtick run of its own length', () => {
  assert.deepEqual(extractLinks('`` [x](https://ex.test/inside) ``'), [], 'a link inside a double-backtick span is code');
  assert.deepEqual(extractLinks('`` a ` b [x](https://ex.test/inside) ``'), [], 'a single backtick inside a double span does not end it');
  assert.deepEqual(extractLinks('``a`[x](https://ex.test/a)``'), [], 'a backtick before the link, inside the span, stays hidden');
  assert.deepEqual(extractLinks('`a` [x](https://ex.test/a)').map((l) => l.url), ['https://ex.test/a'], 'a span that closed leaves the rest as prose');
  assert.deepEqual(extractLinks('a `` b [x](https://ex.test/u)').map((l) => l.url), ['https://ex.test/u'], 'a run with no closer is literal text');
  assert.deepEqual(extractLinks('x ``` [x](https://ex.test/a) `` still code ``` [y](https://ex.test/b)').map((l) => l.url), ['https://ex.test/b'], 'a run of three is closed by three, never by two');
});
// A destination may hold balanced parentheses (CommonMark), and the first closing one used to cut it.
test('extractLinks: a destination with balanced parentheses is read whole, a titled link and a plain one are not changed', () => {
  assert.deepEqual(extractLinks('[s](https://ex.test/api/item(v2))').map((l) => l.url), ['https://ex.test/api/item(v2)']);
  assert.deepEqual(extractLinks('[s](https://ex.test/a(b)c)').map((l) => l.url), ['https://ex.test/a(b)c']);
  assert.deepEqual(extractLinks('(see [s](https://ex.test/a))').map((l) => l.url), ['https://ex.test/a'], 'the closing parenthesis of the prose is not the URL\'s');
  assert.deepEqual(extractLinks('[s](https://ex.test/a "a title") and [t](https://ex.test/b)').map((l) => l.url), ['https://ex.test/a', 'https://ex.test/b']);
  assert.deepEqual(extractLinks('[s](https://ex.test/a)').map((l) => l.url), ['https://ex.test/a']);
});
// A redirect to an address that is not a web page was followed and its answer judged: a server that sends a gone page to data: passed. The gate lies in that direction, so probe refuses the hop and judge refuses a final address that is not http(s).
test('probe and judge: a redirect to a scheme other than http or https is a finding, never a pass', async () => {
  const fake = async (u) => (String(u).startsWith('https://ex.test/') ? new Response(null, { status: 302, headers: { location: 'data:text/plain,hi' } }) : new Response('x', { status: 200 }));
  const r = await probe(fake, 'https://ex.test/page', LONG);
  assert.match(r.error ?? '', /not a web address \(data:\)/, JSON.stringify(r));
  assert.match(judge({ url: 'https://ex.test/page', line: 1, lineText: '' }, r) ?? '', /data:/, 'the finding is raised');
  assert.match(judge({ url: 'https://ex.test/page', line: 1, lineText: '' }, { status: 200, finalUrl: 'data:text/plain,hi', hops: 1 }) ?? '', /not a web address/, 'judge itself refuses a final address that is not http(s)');
  const ok = await probe(async (u) => (String(u).endsWith('/a') ? new Response(null, { status: 302, headers: { location: 'http://ex.test/b' } }) : new Response('x', { status: 200 })), 'https://ex.test/a', LONG);
  assert.deepEqual(ok, { status: 200, finalUrl: 'http://ex.test/b', hops: 1 }, 'an http hop from an https page is still followed');
});
// A query that merely contains the asked URL (a site search page) is not a sign-in wall; only a recognised return parameter whose parsed value is the asked page is.
test('judge: a sign-in wall is a recognised return parameter naming the asked page; a query that only echoes the URL is a dropped page', () => {
  const link = (url) => ({ url, line: 1, lineText: '' });
  const asked = 'https://docs.ex.test/docs/install';
  assert.match(judge(link(asked), { status: 200, finalUrl: `https://docs.ex.test/search?q=${asked}`, hops: 1 }) ?? '', /dropped "install"/, 'a search page that echoes the URL is no wall');
  assert.match(judge(link(asked), { status: 200, finalUrl: `https://docs.ex.test/login?title=${encodeURIComponent(asked)}`, hops: 1 }) ?? '', /dropped "install"/, 'an unrecognised parameter is no wall');
  for (const param of ['return_to', 'next', 'redirect', 'returnTo']) {
    assert.equal(judge(link(asked), { status: 200, finalUrl: `https://docs.ex.test/login?${param}=${encodeURIComponent(asked)}`, hops: 1 }), null, `${param} naming the asked page is a wall`);
  }
  assert.match(judge(link(asked), { status: 200, finalUrl: `https://docs.ex.test/login?return_to=${encodeURIComponent('https://docs.ex.test/docs/other')}`, hops: 1 }) ?? '', /dropped "install"/, 'a return parameter naming another page is no wall for this one');
  assert.match(judge(link(asked), { status: 200, finalUrl: `https://docs.ex.test/login?return_to=${encodeURIComponent(asked + '/more')}`, hops: 1 }) ?? '', /dropped "install"/, 'a longer URL that merely starts with the asked page is no wall');
});
// The ref is a query value: a plus sign in a branch name is read as a space by a form decoder, so it is sent percent-encoded (a percent-encoded plus is a plus under every decoder); a ref written with an encoded slash is one segment and stays one.
test('apiRouteOf: the blob ref is sent percent-encoded after one decode, and a link whose ref cannot be read has no route', () => {
  assert.strictEqual(apiRouteOf('https://github.com/a/b/blob/v1+beta/x.md'), '/repos/a/b/contents/x.md?ref=v1%2Bbeta');
  assert.strictEqual(apiRouteOf('https://github.com/a/b/blob/release%2Fv1/x.md'), '/repos/a/b/contents/x.md?ref=release%2Fv1');
  assert.strictEqual(apiRouteOf('https://github.com/a/b/blob/caf%C3%A9/x.md'), '/repos/a/b/contents/x.md?ref=caf%C3%A9');
  assert.strictEqual(apiRouteOf('https://github.com/a/b/blob/main/docs/My%20File.md'), '/repos/a/b/contents/docs/My%20File.md?ref=main');
  assert.strictEqual(apiRouteOf('https://github.com/a/b/blob/%E0%A4%A/x.md'), null, 'a ref that is not valid percent-encoding has no route');
});
// The skip list names hosts this check must never ask; a github.com link is a question to api.github.com, so a skipped api.github.com is never asked.
test('checkFiles: with api.github.com on the skip list a github.com link counts as skipped and nothing is asked', async () => {
  const m = apiAnswer(200); const r = await ghCheck(m, REPO, { skipHosts: ['api.github.com'] });
  assert.deepEqual([m.calls, r.findings, r.skipped, r.fetched], [[], [], [REPO], 0]);
  assert.equal((await ghCheck(apiAnswer(200), REPO, { skipHosts: ['example.org'] })).fetched, 1);
});

// A fence inside a list item (the fence rule above would have read it as prose, a false red): CommonMark reads a fence relative to the item it sits in, so a fenced sample under
// "1. Install" is code at four spaces in, and a line less indented than the item's content column ends the item and with it an unclosed fence.
test('extractLinks: a fenced block inside a list item is code, read relative to the item; the numbered and the nested case', () => {
  const link = '[x](https://ex.test/in-code)';
  assert.deepEqual(extractLinks(`1. Install:\n\n    \`\`\`sh\n    see ${link}\n    \`\`\`\n\n2. Read [x](https://ex.test/prose)\n`).map((l) => l.url), ['https://ex.test/prose'], 'a numbered item: the sample is hidden, the next item is read');
  assert.deepEqual(extractLinks(`- a\n  - b\n\n      \`\`\`\n      ${link}\n      \`\`\`\n\n- c [x](https://ex.test/prose)\n`).map((l) => l.url), ['https://ex.test/prose'], 'a nested bullet six spaces in');
  assert.deepEqual(extractLinks(`- \`\`\`sh\n  ${link}\n  \`\`\`\n- d [x](https://ex.test/prose)\n`).map((l) => l.url), ['https://ex.test/prose'], 'a fence that opens on the marker line');
  assert.deepEqual(extractLinks(`1. Install:\n\n   \`\`\`sh\n   ${link}\n   \`\`\`\n`).map((l) => l.url), [], 'three spaces in, the item\'s own column');
  assert.deepEqual(extractLinks(`- item\n\n  \`\`\`\n  ${link}\nprose [x](https://ex.test/after)\n`).map((l) => l.url), ['https://ex.test/after'], 'a line less indented than the item ends it, and its unclosed fence with it');
  assert.deepEqual(extractLinks(`1. Install:\n\n        \`\`\`sh\n    [x](https://ex.test/indented-code)\n`).map((l) => l.url), ['https://ex.test/indented-code'], 'five spaces past the item column is an indented code block, not a fence: the next line is prose');
  assert.deepEqual(extractLinks(`    \`\`\`\n${link}\n`).map((l) => l.url), ['https://ex.test/in-code'], 'at the top level four spaces is still no fence');
});
// Three branches of the list reader the test above leaves to luck (each was put back by hand as a mutant and seen to survive): an item ends at a line less indented than its column,
// a tab is four columns wide, and a marker followed by five spaces or more starts an indented code block one space in, so the item's column stays small. Each case is read against the one answer that kills its mutant.
test('extractLinks: a list item ends at a less indented line, a tab counts four columns, and a marker with five spaces after it keeps the item\'s column at two', () => {
  const link = '[x](https://ex.test/in-code)';
  assert.deepEqual(extractLinks(`1. item\n\nprose\n    \`\`\`\n    [x](https://ex.test/after)\n`).map((l) => l.url), ['https://ex.test/after'], 'a paragraph at column 0 ends the item: a fence four spaces in after it is no fence (a reader whose item never ends hides the next line)');
  assert.deepEqual(extractLinks(`1. a\n\tcontinued\n    \`\`\`\n    ${link}\n    \`\`\`\n`).map((l) => l.url), [], 'a tab-indented line is four columns in, so it stays inside the item and the fence after it is read against the item\'s column (a reader that counts a tab as one column ends the item)');
  assert.deepEqual(extractLinks(`-     code\n\n    \`\`\`\n    ${link}\n    \`\`\`\n`).map((l) => l.url), [], 'five spaces after a marker: the item starts one space after it (column two), so a fence four spaces in is a fence (a reader that takes all five spaces as the item\'s indent ends it)');
});
// Two mutants of the engine's own rules that the tests above did not kill: a longer backtick run closes a code span, and a closing fence is accepted at any indent.
test('extractLinks: a run of three never closes a span of two, and a four-space line inside a fence is not its closer', () => {
  assert.deepEqual(extractLinks('`` [x](https://ex.test/a) ``` more').map((l) => l.url), ['https://ex.test/a'], 'no closer of the same length: the opener is literal text and the link is read');
  assert.deepEqual(extractLinks('````\n[a](https://ex.test/a)\n    ````\n[b](https://ex.test/b)\n````\n'), [], 'a closer four spaces in is fence content, so the block runs to its real closer');
  assert.deepEqual(extractLinks('```\n[a](https://ex.test/a)\n   ```\n[b](https://ex.test/b)\n').map((l) => l.url), ['https://ex.test/b'], 'three spaces in still closes');
});

test('a line behind a blank one under a list mark with any number is read as text, whatever stands above the mark', () => {
  for (const before of ['words', 'Title\n===', 'Title\n---', 'Title\n--', '| a |\n| - |\n| b |', '<!-- x -->']) assert.deepEqual(extractLinks(`${before}\n2. two\n\n    [t](https://a.io/x)`).map((l) => l.url), ['https://a.io/x'], before);
  assert.deepEqual(extractLinks('===\n    [t](https://a.io/x)').map((l) => l.url), ['https://a.io/x'], 'with no blank line before it the line is text');
});

test('a branch with a slash: an answer behind the first that is no 404 is what is told, never a page that is gone', async () => {
  const ask = (then) => { let n = 0; return viaApi(async () => (++n === 1 ? new Response('', { status: 404 }) : then()), 'https://github.com/o/r/blob/feature/x/a.md', ''); };
  assert.equal((await ask(() => new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }))).status, 429);
  assert.equal((await ask(() => new Response('', { status: 502 }))).status, 502);
  assert.equal((await ask(() => { throw new Error('x'); })).status, 0);
  assert.equal((await ask(() => new Response('', { status: 200 }))).status, 200);
});

test('an indented link with no blank line before it, or behind a list item that may hold it, is never taken for code', () => {
  const at = (t) => extractLinks(t.replace('@', '[t](https://a.io/x)')).length;
  for (const t of ['> quote\nwords\n--\n    @', '| c | w |\n--\n--\n    @', '<b>x</b> y\n--\n--\n    @', '| h |\n2. two\n\n     words\n   --\n        @', '- | h |\n| c |\n\n  more\n  --\n    @', '- | h |\nwords\n\n    more\n\n    @', '> quote\n2. two\n\n    @', '- - a\n  --\nTitle\n\n     @', '- 1. a\n  ==\nwords\n  ==\n     @', '- - a\n\n      @', 'words\n    # no heading\n    @', 'words\n    ---\n    @', '| h |\n2. two\n    ---\n=\n==\n     @', '<b>x</b> y\n10) ten\n-\n  a\n    ==\n      @', 'words\n- \n    code\n   ==\n      @', '- - a\n    ---\n      b\n  --\nw\n  --\n      @', 'Title\n--\n    @', '- Title\n  --\n      @', 'words\nmore\n===\n    @', '| h |\n2. two\n\nTitle\n--\n    @', 'words\n   # heading\n    @', 'words\n\n---\n    @', '| h |\n-\n      @']) assert.equal(at(t), 1, t);
});
