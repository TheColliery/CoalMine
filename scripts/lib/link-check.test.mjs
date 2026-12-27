import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { anchors, links } from './link-check.mjs';

const CLI = path.join(import.meta.dirname, 'link-check.mjs');
const MADE = [];
after(() => { for (const d of MADE) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); });
const child = (box, cmd, args, cwd, more = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000,
  env: { ...more, PATH: more.PATH ?? process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: box, HOME: box, USERPROFILE: box, TEMP: box, TMP: box, TMPDIR: box } });
// a repository that tracks `files`, with `loose` beside them on the disk
function repo(files, loose = {}, { git = true } = {}) {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'link-check-'));
  MADE.push(made);
  const box = fs.realpathSync.native(made);
  const root = path.join(box, 'r');
  const put = (set) => { for (const [f, text] of Object.entries(set)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); } };
  put(files);
  if (git) for (const a of [['init', '-q', '--template=', '.'], ['add', '-A']]) assert.equal(child(box, 'git', a, root).status, 0);
  put(loose);
  return { box, root, run: (args = [], cwd = root, env = {}) => { const r = child(box, process.execPath, ['--max-old-space-size=256', CLI, ...args], cwd, env); return { code: r.status, out: r.stdout.replaceAll('\\', '/'), err: r.stderr }; } };
}
const to = (text) => links(text).map((l) => l.to);

test('a sample in a list item makes no anchor, so a link to one is still a finding', () => {
  for (const t of ['- a\n\n      <a id="x">', '- a\n  - b\n\n        <a name="x">', '- a\n\n      x\n---', '-     <a id="x">']) assert.equal(anchors(t).has('x'), false, t);
  for (const t of ['- a\n\n  <a id="x">', '- a\n\n    <a id="x">']) assert.equal(anchors(t).has('x'), true, t);
});

test('a destination is read as CommonMark reads it, in each shape a link has', () => {
  for (const [text, want] of [
    ['[a](x.md) ![b](y.png "t") [c]( z.md \'t\' )', ['x.md', 'y.png', 'z.md']],
    ['[a](<a b.md>) [b](<c(1.md> "t") [c](<d\\>e.md>)', ['a b.md', 'c(1.md', 'd>e.md']],
    ['[a](x(1).md) [b](x\\).md) [c](a\\_b.md)', ['x(1).md', 'x).md', 'a_b.md']],
    ['[![b](in.png)](out.md)', ['in.png', 'out.md']],
    ['[a](x.md?a=1&amp;b=2) [t](x.md (title))', ['x.md?a=1&b=2', 'x.md']],
    ['[a](x&constructor;.md) [b](x&AMP;y.md)', ['x&constructor;.md', 'x&y.md']],
    ['[r]: x.md "t"\n> [q]: <a b.md>\n[^1]: a note', ['x.md', 'a b.md']],
    ['<a href="x.md">x</a> <img alt="" src=\'y.png\'> <i data-src="no">', ['x.md', 'y.png']],
    ['[a](x.md\n"title on the next line")', ['x.md']],
    ['array[0](see below) \\[a](no.md) a](no.md)', []],
    ['`[a](no.md)` ``[b](`no.md)``\n```\n[c](no.md)\n```\n- 1\n\n  ~~~\n  [d](no.md)\n  ~~~', []],
    ['[a]()', ['']],
    ['[a](x.md "[b](no.md)") [c](y.md (z) ) [d](z.md "t" no)', ['x.md', 'y.md']],
    ['<a title="a href=no.md" href=x.md>x</a>', ['x.md']],
    ['<a title="x > y" href=x.md> <a title="href=\'no.md\'"> <a title=\'src="no.md"\' href="y.md">', ['x.md', 'y.md']],
    ['<a\n  href="x.md" title="t">x</a> don\'t <img alt=\'\' src=y.png>', ['y.png', 'x.md']],
    ['<a\n  title="href=\'no.md\'"\n  data-to=\'src="no.md"\' href="x.md"\n  alt="href=\'no.md\'>\n', ['x.md']],
    ['<a\n  title="t" href = "x.md" id="y" src=\'y.md\'>', ['x.md', 'y.md']],
    ['[a](x.md \'<img src="no.png">\') <img src="y.png"> [b](z.md)', ['x.md', 'z.md', 'y.png']],
    ['[a](x.md "unfinished) [b](y.md)', ['x.md', 'y.md']],
    ['[r]: x.md "[b](no.md) <img src=\'no.png\'>"\n[q]: y.md [b](z.md)', ['x.md', 'y.md', 'z.md']],
    ['[a](w.md "t")\n[r]: x.md "[b](no.md)"\n[q]: y.md "t" [c](z.md)', ['w.md', 'x.md', 'y.md', 'z.md']],
    ['<a class="href=no.md" href=x.md id=y>x</a> <img src = y.png> src=no.png', ['x.md', 'y.png']],
    ['    [a](no.md)\n\n\t[b](no.md)\n    [c](no.md)\n\ntext\n    [d](x.md)\n\n- item\n\n    [e](y.md)\n\n      [f](z.md)', ['x.md', 'y.md', 'z.md']],
    [`[a](${'('.repeat(32)}${')'.repeat(32)}) [b](${'('.repeat(33)}${')'.repeat(33)})`, ['('.repeat(32) + ')'.repeat(32)]],
  ]) assert.deepEqual(to(text), want, text);
  assert.deepEqual(links('one\n\n[a](x)'), [{ to: 'x', line: 3 }]);
  assert.deepEqual(to('[a](x\u{a0}"t")'), ['x\u{a0}"t"'], 'a no-break space ends no destination');
  // a link's text may begin on a line above, in one paragraph only
  assert.deepEqual(links('see [the\nlong\nname](x) y](z)'), [{ to: 'x', line: 3 }]);
  // a link holds no other link: the outer brackets are text, on one line or on three; a picture in a link stays, and so does a link in a picture's text
  for (const nl of ['', '\n']) {
    assert.deepEqual(to(`[a${nl}[b](x)${nl}](y)`), ['x']);
    assert.deepEqual(to(`[a${nl}![b](x)${nl}](y)`), ['x', 'y']);
    assert.deepEqual(to(`![a${nl}[b](x)${nl}](y)`), ['x', 'y']);
    assert.deepEqual(to(`[a${nl}\\\\![b](x)${nl}](y) [a${nl}\\![b](x)${nl}](y)`), ['x', 'y', 'x']);
    assert.deepEqual(to(`[a${nl}[b [c](x) d](y) [e](z)${nl}](w) [f](v)`), ['x', 'z', 'v']);
  }
  for (const inner of ['', 'z', 'z(z)', 'z (t)']) assert.deepEqual(to(`[a [b](${inner}\nc](x)`), [inner.split(' ')[0], 'x']); // the inner one is no link, so the outer one is
  // a closed code span ends no paragraph, before the link or in its text; and a < inside an address ends the address
  assert.deepEqual(to('Run `c` and see [the\nguide](x) [a ``d ` e``\nb](y) <https:[c](z)<b>'), ['x', 'y', 'z']);
  // a tag or an address binds before a bracket: a bracket in one opens and closes nothing, and a link in an attribute is none
  assert.deepEqual(to('[a <span title="]">b</span>](x) [<https://e.example/]>](y) <i title="[c](z)">'), ['x', 'y']);
  assert.deepEqual(to('[a <img src="p.png" alt="]">](x) a < b [c](y) > d'), ['x', 'y', 'p.png']);
  assert.deepEqual(to('[a\n[b]: x "t"\nc](y)'), ['x', 'y']); // a definition's shape does not end a paragraph
  for (const t of ['[a\n\nb](x)', '[a\n# b](x)', '[a\n- b](x)', '[a\n1. b](x)', '[a\n***\nb](x)', '[a\n---\nb](x)', '[a\n===\nb](x)', '# [a\nb](x)', '[a\n> b](x)', '`[a\nb](x)`', '[a\n```\n```\nb](x)']) assert.deepEqual(links(t), [], t);
});

test('an anchor is made as GitHub makes it', () => {
  for (const [text, want] of [
    ['# Hello, World!\n## Hello, World!\n### Hello World 1', ['hello-world', 'hello-world-1', 'hello-world-1-1']],
    ['# A — B & C\n# \u{1F50C} Plug', ['a--b--c', '-plug']],
    ['# `rot-canary` pilot ##\n# a_b_c and _d_ and **e** and \\_f\\_', ['rot-canary-pilot', 'a_b_c-and-d-and-e-and-_f_']],
    ['# [text](x.md) and ![alt](y.png) and [r][s] and <b>bold</b> &amp; <https://e.example>', ['text-and--and-r-and-bold--httpseexample']],
    ['# การใช้งาน เบื้องต้น\n# \u{3a3}\u{3a3}', ['การใช้งาน-เบื้องต้น', '\u{3c3}\u{3c3}']],
    ['Under\n===\n\nAlso *under*\n---\n\ntwo\nlines\n---', ['under', 'also-under']],
    ['> ## Quoted\n   # three spaces\n#not a heading\n####### seven', ['quoted', 'three-spaces']],
    ['```\n# code\n```\n<a id="Mine"></a> <a name=\'old\'></a>', ['Mine', 'old']],
    ['# [API](docs/a(b).md "t") and [![alt](y.png)](z.md)', ['api-and-']],
    ['<a id="p&#97;rt"></a> <a name=bare></a>\n\n    <a id="no"></a>', ['part', 'bare']],
    ['#', ['']],
    // read at GitHub's own renderer (POST /markdown, 2026-12-27): letters of any script stay, and one spelling in two forms makes two anchors
    ['# Caf\u{e9} Menu\n# Cafe\u{301} Menu', ['caf\u{e9}-menu', 'cafe\u{301}-menu']],
    ['# \u{130}stanbul \u{ff10}\u{ff21} \u{2163} x\u{b2}\n# 日本語・カタカナー\n# हिन्दी शीर्षक', ['i\u{307}stanbul-\u{ff10}\u{ff41}-\u{2173}-x', '日本語カタカナー', 'हिन्दी-शीर्षक']],
    ['# x <!-- c --> y\n# dir/\\<Tool\\>/ here\n# run (<main / lens models>)\n# a <br/> b <img alt="x>y" src=z>', ['x--y', 'dirtool-here', 'run-main--lens-models', 'a--b-']],
    ['# [`A1`](https://e.example/a.md#A1) and `a_b` _`c`_ `<b>` \\`', ['a1-and-a_b-c-b-']],
    ['# <i title="`">x</i> `y`\n# `<b>` <b title=\'`\'>`c`</b> \\`d', ['x-y', 'b-c-d']],
    ['# [x]\\<(y)\n# a\\<b> \\<c', ['xy', 'ab-c']],
    ['# ``d_e`_o_`.B c', ['d_e_o_b-c']],
    ['# [x](a\\<b) [y](a\\_b)\n# \\\\[n](x.md) \\\\![p](x.md) q', ['x-y', 'n--q']],
    ['# [API]<b></b>(draft) <i>_c_</i>\n# Use `` `a` `` now\n# `  ` z', ['apidraft-c', 'use-a-now', '---z']],
    ['# ![logo](l.png) Name\n# [![i](l.png) a](b.md) \\![c](d.md)', ['-name', '-a-c']],
    ['# \\[a](b) [c\\]d](e.md)\n# e\u{301}_f_ _g_', ['ab-cd', 'e\u{301}_f_-g']],
    ['# Title\r\n\r\nUnder\r\n---\r\n', ['title', 'under']],
  ]) assert.deepEqual([...anchors(text)], want, text);
});

test('a link that leads somewhere is quiet: file, folder, anchor, picture with a query, from the top, by its encoded name', () => {
  const { run, box, root } = repo({
    'README.md': '# Top\n[a](docs/a.md) [b](docs/a.md#part-two) [c](docs) [d](docs/) [e](/docs/a.md) [f](#top) [g](#) [h](p.png?raw=true) [i](a%20B.md) [j](<a B.md>) [k](ไทย.md#%E0%B8%AB%E0%B8%B1%E0%B8%A7) [l](https://x.example/no) [m](mailto:a@b.example) [n](//x.example) [o](code.js#L10) [p](docs#x)\n',
    'docs/a.md': '# Part one\n## Part two\n[up](#top) [own](#part-one)\n', 'p.png': '', 'a B.md': '', 'ไทย.md': '# หัว\n', 'code.js': '', 'docs/UPPER.MD': '[x](a.md)\n', 'mark.md': '\u{feff}# หัว ข้อ\r\n\r\n[a](#หัว-ข้อ) [b](#%e0%b8%ab%e0%b8%b1%e0%b8%a7-%E0%B8%82%E0%B9%89%E0%B8%AD)\r\n',
  });
  const r = run();
  assert.deepEqual([r.code, r.out, r.err], [0, '0 finding(s); 18 link(s) in 6 of 6 file(s)\n', '']);
  assert.match(run([], path.join(root, 'docs')).out, /18 link\(s\) in 6 of 6/, 'from a folder below the top, the same files');
  assert.equal(run(['docs/a.md'], root, { GIT_DIR: path.join(box, 'elsewhere') }).code, 0, 'a git variable of the caller does not move it to another repository');
});

test('a heading too long to read gives no anchor, and a finding on an anchor of its file names it', () => {
  const at = 'x'.repeat(1000), over = 'y'.repeat(1001);
  const { run } = repo({ 'a.md': `# ${at}\n# ${over}\n[a](#${at})\n`, 'b.md': `# T\n# ${over}\n[b](#${over.slice(1)})\n`, 'c.md': `${over}\n---\n[c](#gone)\n` });
  assert.deepEqual([run(['a.md']).code, run(['a.md']).out], [0, '0 finding(s); 1 link(s) in 1 of 1 file(s)\n']);
  const r = run(['b.md', 'c.md']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^FAIL b\.md:3: [^\n]* \(its heading on line 2 is longer than 1000 characters and was not read\)\nFAIL c\.md:3: [^\n]* \(its heading on line 1 is longer than 1000 characters and was not read\)\n2 finding/);
});

test('a link that leads nowhere is a finding with its file, line and reason', () => {
  const { run } = repo({
    'README.md': '# Top\n[a](gone.md)\n[b](docs/a.md#gone)\n[c](#Top-2)\n[d](loose.md)\n[e](../out.md)\n[f](DOCS/a.md)\n[r]: gone.png\n<img src="gone.svg">\n[g](bad.md#x)\n',
    'docs/a.md': '# A\n', 'bad.md': Buffer.from([0xff, 0xfe, 0x41, 0]), '.gitignore': 'loose.md\n',
  }, { 'loose.md': '' });
  const r = run();
  assert.equal(r.code, 1);
  const lines = r.out.trim().split('\n');
  for (const want of [/^FAIL README\.md:2: gone\.md: there is no gone\.md$/, /^FAIL README\.md:3: docs\/a\.md#gone: no heading of docs\/a\.md has the anchor #gone$/, /^FAIL README\.md:4: #Top-2: no heading of README\.md has/,
    /^FAIL README\.md:5: loose\.md: loose\.md is here, but git does not track it/, /^FAIL README\.md:6: \.\.\/out\.md: leads outside the repository$/, /^FAIL README\.md:7: DOCS\/a\.md: /,
    /^FAIL README\.md:8: gone\.png: there is no/, /^FAIL README\.md:9: gone\.svg: there is no/, /^FAIL README\.md:10: bad\.md#x: bad\.md cannot be read \(utf-16\)$/, /^FAIL bad\.md: cannot be read \(utf-16\), so its links are not checked$/]) {
    assert.equal(lines.filter((l) => want.test(l)).length, 1, `${want}\n${r.out}`);
  }
  assert.equal(lines.at(-1), '10 finding(s); 9 link(s) in 2 of 3 file(s)');
});

test('a tracked symlink is judged by the place it leads to', (t) => {
  const { box, root, run } = repo({ 'README.md': '[a](in.txt) [b](out.txt) [c](loose.txt) [d](loop.txt)\n', 'real.txt': '', '.gitignore': 'hidden.txt\n' }, { 'hidden.txt': '', '../beside.txt': '' });
  try { for (const [name, target] of [['in.txt', 'real.txt'], ['out.txt', '../beside.txt'], ['loose.txt', 'hidden.txt'], ['loop.txt', 'loop.txt']]) fs.symlinkSync(target, path.join(root, name)); } catch (e) { t.skip(`no file symlink here (${e.code})`); return; }
  assert.equal(child(box, 'git', ['add', '-A'], root).status, 0);
  assert.equal(run().out, 'FAIL README.md:1: out.txt: out.txt is a symlink that leads outside the repository\nFAIL README.md:1: loose.txt: loose.txt is a symlink to hidden.txt, which git does not track, so a clone does not have it\nFAIL README.md:1: loop.txt: loop.txt cannot be followed (ELOOP)\n3 finding(s); 4 link(s) in 1 of 1 file(s)\n');
});

test('a symlink to its own name in another case is judged by that other file', (t) => {
  const { box, root, run } = repo({ 'README.md': '[a](A.txt)\n', '.gitignore': '/a.txt\n' }, { 'a.txt': '' });
  try { fs.symlinkSync('a.txt', path.join(root, 'A.txt')); } catch (e) { t.skip(`no such pair of names here (${e.code})`); return; }
  assert.equal(child(box, 'git', ['add', '-A'], root).status, 0);
  assert.equal(run().out, 'FAIL README.md:1: A.txt: A.txt is a symlink to a.txt, which git does not track, so a clone does not have it\n1 finding(s); 1 link(s) in 1 of 1 file(s)\n');
});

test('a named file that cannot be read ends 1; a skipped folder is counted; nothing to read is no pass', () => {
  const { run } = repo({ 'a.md': '[x](a.md)\n', 'plugin/b.md': '[x](gone.md)\n', 'plugins.md': '' });
  assert.deepEqual([run(['gone.md']).code, run(['.']).code, run(['a.md']).code], [1, 1, 0]);
  assert.match(run(['gone.md', 'a.md']).out, /^FAIL gone\.md: cannot be read \(ENOENT\)[^]*1 finding\(s\); 1 link\(s\) in 1 of 2 file\(s\)/);
  assert.equal(run().code, 1);
  for (const s of ['plugin', './plugin/']) assert.deepEqual([run([`--skip=${s}`]).code, run([`--skip=${s}`]).out], [0, '0 finding(s); 1 link(s) in 2 of 2 file(s), 1 more under a skipped folder\n']);
  const linked = repo({ 'a.md': '' });
  const blob = child(linked.box, 'git', ['hash-object', '-w', 'a.md'], linked.root).stdout.trim();
  assert.equal(child(linked.box, 'git', ['update-index', '--add', '--cacheinfo', `120000,${blob},other.md`], linked.root).status, 0);
  assert.deepEqual([linked.run().code, linked.run().out], [0, '0 finding(s); 0 link(s) in 1 of 1 file(s)\n'], 'a tracked link is no page of its own');
  const none = repo({ 'x.txt': '' }).run();
  assert.deepEqual([none.code, none.err], [1, 'link-check: no markdown file to read (0 under a skipped folder)\n']);
  for (const a of [['--nope'], ['--skip='], ['--skip=plugin', 'a.md']]) assert.equal(run(a).code, 64, a.join(' '));
  assert.deepEqual([run(['-h']).code, run(['-h']).out.startsWith('usage: ')], [0, true]);
});

test('with no repository only the disk is asked, and it says so; a git that fails is no pass', () => {
  const { run, root } = repo({ 'a.md': '[x](b.txt) [y](gone.txt)\n', 'b.txt': '' }, {}, { git: false });
  const r = run(['a.md']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^link-check: this folder is not in a git repository, so a target is asked for on the disk only\nFAIL a\.md:1: gone\.txt: [^\n]*\n1 finding/);
  assert.deepEqual([run().code, run().err], [1, 'link-check: with no git to list them, name the files to read\n']);
  assert.match(run(['a.md'], root, { PATH: root }).out, /^link-check: git is not here/);
  fs.writeFileSync(path.join(root, '.git'), 'gitdir: nowhere\n');
  const broken = run(['a.md']);
  assert.equal(broken.code, 1);
  assert.match(broken.err, /^link-check: git rev-parse failed: /);
});

test('a program beside the files is not taken for git', (t) => {
  const { run, root } = repo({ 'a.md': '[x](a.md)\n' });
  try { fs.copyFileSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), path.join(root, 'git.exe')); } catch (e) { t.skip(`no whoami.exe here to stand in for git (${e.code}); Windows alone looks beside the files first`); return; }
  assert.deepEqual([run().code, run().out], [0, '0 finding(s); 1 link(s) in 1 of 1 file(s)\n']);
});

test('a forged line cannot be printed from a link', () => {
  const { run } = repo({ 'a.md': '[x](gone&#10;PASS)\n' });
  assert.equal(run().out.split('\n').filter((l) => l.startsWith('PASS')).length, 0);
});

test('a link whose text goes on over the end of a line is read on from a line of mixed marks, and not on from an empty quoted one', () => {
  for (const mark of ['*-*', '*_*', '_*_']) assert.deepEqual(to(`[a\n${mark}\nb](x.md)`), ['x.md'], mark);
  for (const mark of ['***', '- - -', '_ _ _', '---']) assert.deepEqual(to(`[a\n${mark}\nb](x.md)`), [], mark);
  assert.deepEqual(to('> [a\n>\n> b](x.md)'), []);
  assert.deepEqual(to('> [a\n> b](x.md)'), ['x.md']);
  assert.deepEqual([to('[a `b\nc](x.md)'), to('[a `b` \\`\nc](x.md)')], [[], ['x.md']]); // a run that nothing closes, and a closed one beside an escaped backtick
});

test('a private character in a heading is no part of its anchor, beside a code span too', () => {
  assert.deepEqual([...anchors('# <\u{f0000}b>Title')], ['btitle'], 'and it still parts the marks on its two sides');
  for (const c of ['\u{f0000}', '\u{f0400}', '\u{f0401}', '\u{f0404}']) assert.deepEqual([...anchors(`# ${c} Set\\_up \`x_y\``)], ['-set_up-x_y'], c.codePointAt(0).toString(16));
});

test('a line of code runs that nothing closes costs what its length costs', () => {
  // the limit is a guard against a hang and no measure: a reader that looks for each run's end again takes minutes here, and node:vm ends it so that this test fails by its name
  const s = Array.from({ length: 5000 }, (_, i) => '`'.repeat(i + 1)).join(' ');
  assert.equal(vm.runInNewContext('go()', { go: () => links(s).length }, { timeout: 60000 }), 0);
});

// A pattern that can match one run of characters in many ways does not end on some of these lines in any time worth waiting for; the runner's own clock on this file is the guard
test('the reader comes to an end on lines made to hold it up', () => {
  const n = 20000;
  assert.deepEqual(links(`${'[]('.repeat(100000)} x y`), []);
  // each with the number of links and of headings the reader gives today
  for (const [s, ...given] of [['> '.repeat(n), 0, 0], ['['.repeat(n), 0, 0], ['[]('.repeat(n), 1, 0], ['[](<'.repeat(n), 0, 0], [`[${'a'.repeat(n)}`, 0, 0], ['href="'.repeat(n), n / 2, 0], [`# a${' '.repeat(n)}b`, 0, 0], [`# ${'<a'.repeat(n)}`, 0, 0], [`# ${'`'.repeat(n)}`, 0, 0], ['# a\n'.repeat(n), 0, n],
    // the longest heading that is read, in the shapes that cost its patterns most
    ...['<a', '<a b', '<a b= ', '<!--', '`', '[]x', '_a '].map((x) => [`# ${x.repeat(1000 / x.length)}`, 0, 1]), [`# <a${' '.repeat(996)}b`, 0, 1], [`# <a b${' '.repeat(994)}=`, 0, 1]]) {
    assert.deepEqual([links(s).length, anchors(s).size], given, s.slice(0, 9));
  }
});
