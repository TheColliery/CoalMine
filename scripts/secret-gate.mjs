#!/usr/bin/env node
// secret-gate — the secret scan a repository runs before a commit and before a push.
//
// WHY: GitHub scans a public repository for PROVIDER tokens. This gate is the repository's own check: it runs the
// portable scanner (scripts/lib/secret-scan.mjs, kept byte-identical in every repository that carries it) before a
// commit and before a push. The scanner catches a provider-shaped token anywhere on a line (a URL or an HTTP header included), a
// private-key header and a high-entropy value assigned to a name like secret, token, password or key. It does NOT catch a credential
// inside a URL or connection string (scheme://user:pass@host) unless the credential is provider-shaped, an HTTP authentication header
// whose value is a scheme and a token (Authorization: Bearer <key>, X-Api-Token: Bearer <key>) unless that token is provider-shaped,
// or a key split across lines.
//
// TWO SCANS. (1) The STAGED tree, always: every blob in the index except a binary one (a blob whose every staged path has a binary-looking name AND whose bytes are binary is skipped, below, unless the scanner's wide-text rule reads it as UTF-16 or UTF-32: then it is decoded and scanned; or unless the scanner's search for a provider key, as plain ASCII or in a wide spelling, finds one: then it is read again and searched whole), which is what a commit records and what a CI checkout
// holds (a staged edit is scanned even when the working file was changed back; an unstaged edit cannot be committed or
// pushed and is not reported). A commit made with "git commit -a" or a partial commit reads the index that commit uses
// (GIT_INDEX_FILE), one of the two GIT_* variables the gate keeps. With --commit, the last act of a commit hook, the files are those of the tree git would
// commit now, and the run is refused when the staged files are not that tree any more at its end. (2) With --pre-push (the hook passes it,
// with git's ref lines on stdin): the ADDED lines of every commit being pushed, so a key added and then deleted inside the
// range is still found, plus every pushed commit message and annotated-tag message. --remote=<name> narrows a new branch
// to the commits that remote does not already have, and --url=<address> (git's own address for this push, the hook's second word) says whether
// that remote's refs speak for the place the push goes to. They speak only for the address they were fetched from: the gate keeps a digest of that address with the
// remote (remote.<name>.secretgateaddress in this clone's own config, which git removes with the remote and carries along in a rename), written by the first run that sees
// the remote with tracking refs, at a commit or a push. Once the address changes, that remote measures nothing until it is removed and added again, or its refs are gone.
// NOT seen: a change made before the first run that saw the remote's tracking refs, refs filled by a fetch from an address given for that one fetch, and two remotes whose own fetch lines were written by hand into one folder of refs. The cure for the first two: remove the remote, add it, fetch.
// LIMIT, kept on purpose: a remote made again under its name while a run of the gate is at work can be left with the digest of the address before. That remote then measures
// nothing, every push to it is read whole, and one that finds an old key is refused, until the remote is removed and added again and fetched. The gate cannot tell that
// moment from a true change of address, so it takes no digest back by itself: read whole is the safe side.
// Read whole more often than needed, never less: a remote whose address is an absolute path in the POSIX spelling (/c/...), under Git for Windows, whose shell hands this script another spelling of it.
//
// A SCAN THAT CANNOT RUN FAILS: a scanner that will not load, a tracked file that cannot be read, stdin that is a
// terminal, a range git cannot list, a staged blob git cannot read. Never a pass, never a note (a git pre-* hook must be
// able to abort the operation).
//
// ACKNOWLEDGMENT, the one escape hatch: a known NON-secret match is silenced by its 16-hex fingerprint on its own line in
// secret-scan.acks, read from a COMMITTED tree only (HEAD's for the tree scan, the pushed ref's tip for a pushed hit), so an
// ack only works if it travels in the push, where a reviewer sees it. A hit never prints its value.
//
// Usage:   node scripts/secret-gate.mjs [--commit | --pre-push [--remote=<name>] [--url=<address>]]
//          node scripts/secret-gate.mjs --rename-odd=<path as hex>:<blob> --to=<new name>   (the rename a refusal prints)
// Example: node scripts/secret-gate.mjs
// Exit:    0 clean · 1 a hit, or a scan that could not run · 64 usage error
// Report a problem: TheColliery/.github issues. Zero dependencies: node builtins only.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const USAGE = 'usage: ' + SELF + ' [--commit | --pre-push [--remote=<name>] [--url=<address>]] | --rename-odd=<hex>:<blob> --to=<new name> | --drop-twin=<drop hex>:<keep hex>:<blob> | -h\n'
  + '  scans the staged files (the index); with --pre-push also every commit being pushed (git\'s ref lines on stdin)\n'
  + '  --commit, for a commit hook: scans the tree git would commit now, and fails when the staged files change meanwhile\n'
  + '  --rename-odd renames, in the index only, the one staged path that is not valid UTF-8 named by its bytes as hex and its blob (a refusal prints it)\n'
  + '  a rename stopped after its add (a kill prints nothing) leaves both names staged on one blob: run it again, and its refusal prints\n'
  + '  the --drop-twin=<drop hex>:<keep hex>:<blob> commands that finish it or undo it (each names the entry it removes and the one that must remain)\n'
  + '  example: ' + SELF + '\n'
  + '  exit 0 clean · 1 a hit or a scan that could not run · 64 usage error';
const ACKS = 'secret-scan.acks';
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|7z|woff2?|ttf|otf|eot|mp[34]|mov|xlsx?|docx?|pptx?|gguf|safetensors|bin)$/i;
const BACKSLASH = String.fromCharCode(92);

const args = process.argv.slice(2);
const known = (a) => a === '--commit' || a === '--pre-push' || a.startsWith('--remote=') || a.startsWith('--url=') || a.startsWith('--rename-odd=') || a.startsWith('--to=') || a.startsWith('--drop-twin=');

// JSON.stringify neutralises CR, LF, controls, quotes and backslashes; every other character that can forge a line or hide
// text in a terminal is escaped BY CATEGORY (Cc, Cf, Zl, Zp), never by a list (CWE-117, log injection).
const unit4 = (c) => `${BACKSLASH}u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
const esc = (s) => JSON.stringify(String(s)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => c.split('').map(unit4).join(''));
// A path whose bytes are not UTF-8, printed: every printed form of it is built BYTE BY BYTE by one helper whose output is printable ASCII only, so no byte
// of the path, nor any character it decodes to (a C1 control such as U+009B, a line separator, a bidi override), ever reaches the terminal raw (the CWE-117 rule above,
// which an earlier wildcard broke by keeping valid UTF-8 characters as they were).
const asciiOf = (b, keep, other) => [...b].map((x) => (keep(x) ? String.fromCharCode(x) : other(x))).join('');
const PRINTABLE = (x) => x >= 0x20 && x <= 0x7e;
// shown: printable ASCII as it is, every other byte, a backslash and a quote as \xNN
const showBytes = (b) => asciiOf(b, (x) => PRINTABLE(x) && x !== 0x5c && x !== 0x22, (x) => `${BACKSLASH}x${x.toString(16).padStart(2, '0')}`);
// as hex: the rename a refusal prints names the path by its exact bytes, ASCII only, so it pastes in any shell; a wildcard also matched a valid name
// A hook runs with GIT_DIR, GIT_WORK_TREE, GIT_PREFIX and others that aim git at the repository the hook was started for.
// Every git call here drops them (the gate runs from the repository root and finds its repository from there), except
// GIT_INDEX_FILE, which names the index a commit is made from and is the thing commit mode must read, and GIT_CEILING_DIRECTORIES, which only NARROWS where git
// searches for the repository (a folder under a ceiling is not part of a repository above it; the worst a wrong value does is make the gate fail closed).
const KEPT = new Set(['GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES']);
// A home that depends on the folder this runs in is not handed to git; any other one is, as it is. A home drive and a home path count only together, as one folder that is there, and with
// no HOME, which goes before them: that folder is not looked for then. Node on
// Windows fills USERPROFILE, HOMEDRIVE and HOMEPATH in again when they are missing, so these three are handed on empty; the others are left out. With no home left there, git gets a file as its
// home (this node), which holds no settings.
const isFolder = (p) => { try { return path.isAbsolute(p) && fs.statSync(p).isDirectory(); } catch { return false; } };
function settleHome(env) {
  const keysOf = (...names) => Object.keys(env).filter((k) => names.includes(k.toUpperCase()));
  for (const key of keysOf('HOME', 'XDG_CONFIG_HOME', 'APPDATA')) if (!path.isAbsolute(env[key])) delete env[key];
  for (const key of keysOf('USERPROFILE')) if (!path.isAbsolute(env[key])) env[key] = '';
  const pair = ['HOMEDRIVE', 'HOMEPATH'].map((name) => env[keysOf(name)[0]]);
  if (keysOf('HOME').length || !pair[0] || !pair[1] || !isFolder(pair.join(''))) for (const key of keysOf('HOMEDRIVE', 'HOMEPATH')) env[key] = '';
  if (process.platform === 'win32' && !keysOf('HOME', 'USERPROFILE', 'HOMEPATH').some((key) => env[key])) env.HOME = process.execPath;
  return env;
}
const gitEnv = () => settleHome({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) || KEPT.has(k.toUpperCase()))), LC_ALL: 'C', LANGUAGE: 'C' });
// Windows looks for a program in the CURRENT folder before PATH, and the current folder is the checkout being scanned, so a git.exe planted in
// it ran in git's place with the committer's rights (measured 2026-11-03; CWE-426). Windows' own switch turns that lookup off, and Node reads it
// from THIS process's environment, never from a child's env option (measured), so the gate sets it for itself before its first spawn. Elsewhere
// the current folder is searched only when PATH names it, the user's own setting.
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';
// git honours a replace ref when it reads an object, so a local `git replace` could show the scan other bytes than the commit records and the push
// sends. Every git call here reads objects as they are stored.
const NO_REPLACE = '--no-replace-objects';
// The scanner asks for one answer as bytes ({ buffer: true }: a commit's patch, to decode wide text in it); every other answer is a string.
const gitIn = (a, o) => execFileSync('git', [NO_REPLACE, ...a], { encoding: o && o.buffer ? 'buffer' : 'utf8', maxBuffer: 256 << 20, timeout: 60000, stdio: [o && o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], input: o && o.input, env: gitEnv() }); // input: bytes for git's stdin
// Reads blobs in one STREAMED process: "<sha> <type> <size>\n<bytes>\n" per object, "<sha> missing\n" for one git does not have. Each distinct id
// is asked for once, however many paths stage it. An id in `probe` (every path that stages it has a binary-looking name) is judged on its first
// bytes as they arrive and, when they are binary, dropped as it streams past, never held: a binary blob of any size costs no memory. Every other
// id is held whole, because it is scanned. Resolves a Map from id to its bytes, BINARY_BLOB for a dropped one, or null for a missing object.
const BINARY_BLOB = Symbol('binary');
// What the stream may hold at once: every blob that is scanned is held whole, so a very large staged text file (a dump, a data export) would fill the process's memory, and the
// concat of its pieces would throw outside any try. The count includes a blob still being probed and is released when a probed blob is dropped as binary. Past the ceiling the gate stops with a
// FAIL line that names the file, and the tree is NOT scanned (fail closed). The ceiling equals gitIn's own maxBuffer; SECRET_GATE_MAX_HELD_BYTES can only LOWER it (a test hook: a value that
// is not a positive integer, or that is higher, is ignored), so no environment can weaken the gate.
const HELD_CEILING = 256 << 20;
const heldCeiling = () => { const n = Number(process.env.SECRET_GATE_MAX_HELD_BYTES); return Number.isSafeInteger(n) && n > 0 && n < HELD_CEILING ? n : HELD_CEILING; };
const PROBE_BYTES = 8000; // the scanner's looksBinary reads this many first bytes
// A probed blob dropped as binary by its first bytes is not final. The prefix cannot see wide text that starts later, and no single piece of the
// stream can be trusted alone either: the scanner's wide-text rule is a threshold on TOTALS (NULs by byte position mod 4: at least WIDE_MIN_NULS, and at least WIDE_SKEW times the others), so evidence split
// across pieces, each under the threshold, reads wide only in sum. So every probed blob keeps four counters, NULs by ABSOLUTE offset mod 4, over every byte it streams (constant memory, whatever the chunk
// sizes), and the rule is applied once to the totals when the blob ends: a dropped blob whose totals read wide is answered { rereadBytes: size } instead of BINARY_BLOB, and the caller reads that one blob again,
// held, and judges it on its whole bytes. The verdict equals judging the whole file; nothing is held for a blob that never reads wide. The rule restated here is wideKinds' count test in secret-scan.mjs
// (the scanner's source repository, its own constants); a test compares this verdict with the scanner's on the whole buffer.
const WIDE_MIN_NULS = 12;
const WIDE_SKEW = 4;
// A blob the totals do not read as wide text can still hold a key, as plain ASCII between its binary bytes or in a wide spelling (text of both byte orders,
// balancing each other). The scanner's own search for those spellings (spelledProbe, passed in by the caller, never restated here) is fed every byte of the stream at its blob
// offset beside the totals; a blob is read again only when it found a provider key, so an honest binary is never read twice or scanned as text.
const newCounts = (newProbe) => ({ z: [0, 0, 0, 0], spelled: newProbe ? newProbe() : null });
// A probe that throws has not said the blob holds no key: the blob is read again, where the whole search answers, or names it when it throws too
const spelledKey = (c) => { if (!c.spelled) return false; try { c.spelled.end(); return c.spelled.found(); } catch { return true; } };
const wideByCounts = ({ z }) => {
  const even = z[0] + z[2];
  const odd = z[1] + z[3];
  if (Math.max(even, odd) >= WIDE_MIN_NULS && Math.max(even, odd) >= WIDE_SKEW * Math.min(even, odd)) return true;
  for (let k = 0; k < 4; k++) {
    const high = Math.min(z[(k + 1) & 3], z[(k + 2) & 3], z[(k + 3) & 3]);
    if (high >= WIDE_MIN_NULS && high >= WIDE_SKEW * z[k]) return true;
  }
  return false;
};
const countNuls = (c, piece, offset) => {
  for (let i = 0; i < piece.length; i++) {
    const nul = piece[i] === 0;
    if (nul) c.z[(offset + i) & 3]++;
  }
  if (c.spelled) { try { c.spelled.feed(piece, offset); } catch { c.spelled = { feed() {}, end() {}, found: () => true }; } }
};
function readBlobs(shas, probe, looksBinary, nameOf = new Map(), newProbe = null) {
  const ids = [...new Set(shas)];
  const ceiling = heldCeiling();
  let held = 0;
  return new Promise((resolve, reject) => {
    const out = new Map();
    let next = 0;
    let head = Buffer.alloc(0); // a header line not yet ended
    let cur = null; // { id, left, keep: true | false | null (not yet probed), parts, have }
    let bad = null;
    const child = spawn('git', [NO_REPLACE, 'cat-file', '--batch'], { timeout: 120000, stdio: ['pipe', 'pipe', 'pipe'], env: gitEnv() });
    const stop = (msg, code = 'ECATFILE') => { if (!bad) bad = Object.assign(new Error(msg), { code }); child.kill(); };
    const tooBig = (id, what) => stop(`${esc(nameOf.get(id) || id)} ${what}: more than ${ceiling} bytes of staged text would be held in memory at once`, 'EHELD');
    child.stdout.on('data', (chunk) => {
      if (bad) return;
      let data = head.length ? Buffer.concat([head, chunk]) : chunk;
      head = Buffer.alloc(0);
      let pos = 0;
      while (pos < data.length) {
        if (cur && cur.left > 0) {
          let take = Math.min(cur.left, data.length - pos);
          // a blob still being probed takes no more than the prefix the probe reads, so its verdict never depends on how large a piece arrived:
          // the rest of the piece is read on the next turn of this loop, under the verdict
          if (cur.keep === null) take = Math.min(take, PROBE_BYTES - cur.have);
          const piece = data.subarray(pos, pos + take);
          pos += take;
          cur.left -= take;
          if (cur.z) countNuls(cur.z, piece, cur.size - cur.left - take); // the piece's first byte sits at blob offset size - (left + take)
          if (cur.keep === false) continue;
          // A held blob is written into ONE buffer of its size, counted whole when it is made, so it is never joined from pieces (which held it twice)
          if (cur.buf) { piece.copy(cur.buf, cur.have); cur.have += take; continue; }
          cur.parts.push(piece);
          cur.have += take;
          held += take;
          if (held > ceiling) return tooBig(cur.id, 'is too large to hold');
          if (cur.keep === null && (cur.have >= PROBE_BYTES || cur.left === 0)) {
            const prefix = Buffer.concat(cur.parts); // at most PROBE_BYTES
            cur.keep = !looksBinary(prefix, cur.size);
            if (!cur.keep) { held -= cur.have; cur.parts = []; } else {
              cur.z = null; // a blob kept as text needs no counters
              held += cur.size - cur.have;
              if (held > ceiling) return tooBig(cur.id, 'is too large to hold');
              try { cur.buf = Buffer.allocUnsafe(cur.size); } catch { return tooBig(cur.id, 'could not be allocated'); }
              prefix.copy(cur.buf, 0);
              cur.parts = [];
            }
          }
        } else if (cur) {
          if (data[pos] !== 10) return stop('cat-file output was malformed');
          pos++;
          let whole = cur.z && cur.keep === false && (wideByCounts(cur.z) || spelledKey(cur.z)) ? { rereadBytes: cur.size } : BINARY_BLOB;
          if (cur.keep !== false) { try { whole = cur.buf ?? Buffer.concat(cur.parts); } catch { return tooBig(cur.id, 'could not be joined'); } } // pieces only for a blob that ended before its probe read anything
          out.set(cur.id, whole);
          cur = null;
        } else {
          const nl = data.indexOf(10, pos);
          if (nl < 0) { head = Buffer.from(data.subarray(pos)); return; }
          const parts = data.toString('latin1', pos, nl).split(' ');
          pos = nl + 1;
          if (next >= ids.length) return stop('cat-file answered more objects than it was asked for');
          const id = ids[next++];
          if (parts[1] === 'missing') { out.set(id, null); continue; }
          const size = Number(parts[2]);
          if (!Number.isSafeInteger(size) || size < 0) return stop('cat-file output was malformed');
          if (!probe.has(id) && held + size > ceiling) return tooBig(id, 'is too large to hold'); // a header already says it: refused before one byte is held
          cur = { id, left: size, size, keep: probe.has(id) ? null : true, parts: [], have: 0, z: probe.has(id) ? newCounts(newProbe) : null, buf: null };
          if (cur.keep) { held += size; try { cur.buf = Buffer.allocUnsafe(size); } catch { return tooBig(id, 'could not be allocated'); } }
        }
      }
    });
    child.stderr.resume();
    child.stdin.on('error', () => {}); // a git that exits early closes the pipe; 'close' below reports why
    child.on('error', (e) => { if (!bad) bad = e; reject(bad); });
    child.on('close', (code, signal) => {
      if (bad) return reject(bad);
      if (code !== 0 || signal) return reject(Object.assign(new Error('cat-file failed'), { code: signal || `exit ${code}` }));
      if (cur || head.length || next < ids.length) return reject(Object.assign(new Error('cat-file output ended early'), { code: 'ECATFILE' }));
      resolve(out);
    });
    child.stdin.end(ids.join('\n') + '\n');
  });
}

// The local shas of the pushed refs that were read whole, one entry a ref: a new ref, or one whose remote sha this clone does not hold, with no tracking ref to
// measure it against. The scanner decides each ref's range (rangeArgs); this asks git only whether the refs that range leaves out exist.
function wholeHistoryRefs(scan, stdin, remote, bareUrl) {
  if (typeof scan.rangeArgs !== 'function' || typeof scan.parsePushRefs !== 'function' || typeof scan.holdsCommit !== 'function') return []; // an older scanner copy
  const has = scan.holdsCommit(gitIn);
  const unmeasured = [];
  const whole = [];
  for (const ref of scan.parsePushRefs(stdin)) {
    const range = scan.rangeArgs(ref, has, remote, bareUrl);
    if (!range) continue;
    if (range.length === 1 && range[0] === ref.localSha) whole.push(ref.localSha);
    else if (range[1] === '--not') unmeasured.push(ref.localSha);
  }
  if (unmeasured.length && !gitIn(['for-each-ref', '--count=1', '--format=%(refname)', remote ? `refs/remotes/${remote}/` : 'refs/remotes/']).trim()) whole.push(...unmeasured);
  return whole;
}

// True when this push goes to the address the remote fetches from. Its tracking refs say what the fetched repository holds, so with another push address they say
// nothing sure of where the push goes. Only the same text counts: whether two spellings (https and ssh, a relative and an absolute path) name one repository is
// the server's to say, and a wrong guess here would leave commits unread, where a difference only reads more.
// `url` is the address git gave the hook for this one push, an address given on the command line included; git calls the hook once for each address. With none (an older hook,
// a run by hand) the remote's configured push addresses are compared, every one of them.
const pushesWhereItFetches = ({ from, to }, url) => (url ? [url] : to).every((u) => u === from);
// Every remote of this clone with its addresses, as git uses them (`insteadOf` applied): the hook is handed that text, never the raw value. One call for all of them.
// A remote with no address lists none; git takes its name for one. null: a row of another shape (an address may hold a line break), so nothing is known of any.
function remoteAddresses() {
  const all = new Map();
  for (const line of gitIn(['remote', '-v']).split(/\r?\n/).filter(Boolean)) {
    const row = /^([^\t]+)\t(?:(.*) \((fetch|(push))\).*)?$/.exec(line);
    if (!row) return null;
    const [, name, address, , push] = row;
    if (!all.has(name)) all.set(name, { from: name, to: [] });
    if (push) all.get(name).to.push(address); else if (address) all.get(name).from = address;
  }
  return all;
}

// The remotes whose tracking refs were fetched from another address than the one they have now (the header, "They speak only for"). A digest, never the address: it can hold a password.
// A changed address is kept as MOVED, not as the new one: its refs are a mixture from then on, going back to the first address included. With no refs left there is nothing to mistrust.
const MOVED = 'moved';
function movedRemotes(remotes) {
  const moved = [];
  if (!remotes.size) return moved;
  const refs = gitIn(['for-each-ref', '--format=%(refname)', 'refs/remotes/']);
  let kept = '';
  try { kept = gitIn(['config', '--local', '-z', '--get-regexp', '^remote\\..*\\.secretgateaddress$']); } catch (e) { if (e.status !== 1) throw e; } // 1: no such key
  const keptOf = new Map(kept.split('\0').map((kv) => kv.split('\n')));
  for (const [name, { from }] of remotes) {
    const key = `remote.${name}.secretgateaddress`;
    const was = keptOf.get(key) ?? '';
    const now = createHash('sha256').update(from).digest('hex');
    const fetched = `\n${refs}`.includes(`\nrefs/remotes/${name}/`);
    const keep = fetched && was && was !== now ? MOVED : now;
    if (keep === MOVED) moved.push(name);
    if (keep !== was && (fetched || was)) gitIn(['config', '--local', key, keep]);
  }
  return moved;
}

const LIST_INDEX = ['ls-files', '-s', '-z', '--full-name', '--', ':/']; // the whole index with its names from the top: started in a subfolder, git lists that folder alone without ":/"
async function main() {
  const prePush = args.includes('--pre-push');
  const valueOf = (flag) => (args.find((a) => a.startsWith(flag)) || '').slice(flag.length);
  const remoteArg = valueOf('--remote='), pushUrl = valueOf('--url=');
  const fails = [];
  let tracked, tree = '';
  // The listing is split as BYTES, and a path that does not survive a round trip through UTF-8 is set aside and named, never
  // decoded to U+FFFD: two such paths would become one name, and their hits one fingerprint that one acknowledgment clears for both
  const oddPaths = [];
  try {
    if (args.includes('--commit')) tree = gitIn(['write-tree']).trim();
    const listing = gitIn(tree ? ['ls-tree', '-r', '-z', '--full-tree', tree] : LIST_INDEX, { buffer: true });
    tracked = [];
    for (let s = 0; s < listing.length;) {
      let e = listing.indexOf(0, s);
      if (e < 0) e = listing.length;
      const entry = listing.subarray(s, e);
      s = e + 1;
      if (!entry.length) continue;
      const text = entry.toString('utf8');
      const m = /^(\d+) (?:(?:blob|commit) )?([0-9a-f]{40,64})(?: \d)?\t([\s\S]*)$/.exec(text); // an index entry ends in a stage, a tree entry names its kind
      if (!m) throw new Error('unreadable index entry');
      if (!Buffer.from(text, 'utf8').equals(entry)) { const raw = entry.subarray(entry.indexOf(9) + 1); oddPaths.push({ shown: showBytes(raw), hex: raw.toString('hex'), mode: m[1], sha: m[2] }); continue; }
      tracked.push({ mode: m[1], sha: m[2], name: m[3] });
    }
    // an empty list is an answer only before the first commit (HEAD names nothing: status 1); a git that fails here falls to the catch below
    if (!listing.length) {
      let head = '';
      try { head = gitIn(['rev-parse', '--verify', '--quiet', 'HEAD']); } catch (e) { if (!e || e.status !== 1) throw e; }
      if (head) {
        console.log('FAIL SECRETS: the index is empty (git lists no tracked file), and this repository has a commit; the scan did NOT run. If something emptied the index, "git reset" fills it again from the last commit and leaves your files as they are: run it, stage your change again, then run this again');
        process.exitCode = 1;
        return;
      }
    }
    // a person in a folder that holds nothing tracked would read a pass as this folder's, and the list above is all of the repository around it; a hook starts at the top
    const here = tree || prePush ? '' : gitIn(['rev-parse', '--show-prefix']).replace(/\n$/, '');
    if (here && !gitIn(['ls-files', '-z']).length) {
      console.log(`FAIL SECRETS: git tracks no file in this folder (${esc(here)}), so nothing in it was read; the scan did NOT run. For the repository around it, start the gate at its top. For this folder, stage its files first, or give it a repository of its own if it is a project of its own`);
      process.exitCode = 1;
      return;
    }
  } catch (e) {
    const err = String((e && e.stderr) || '');
    // git words "no repository above here" two ways, each with a parenthetical (the upward walk reached the root, or stopped
    // at a mount boundary); "not a git repository: '<path>'" with none is a BROKEN repository, not an absent one: older git
    // prints it for a .git link to a missing directory (the ubuntu runner, 2026-10-23), and the bare phrase misread it
    const noRepo = /not a git repository \(or any (?:of the parent directories\)|parent up to mount point )/.test(err);
    // a git that ran and refused (a broken .git link, a dubious-ownership refusal) names its own cause; PATH is only the guess
    // when git printed nothing at all
    const first = (err.split('\n').find((l) => l.trim()) || '').trim();
    console.log(`FAIL SECRETS: ${noRepo ? 'this directory is not inside a git repository' : `git could not list the tracked files (${first ? esc(first) : 'is git on PATH?'})`}; the scan did NOT run`);
    process.exitCode = 1;
    return;
  }
  let scan;
  try {
    scan = await import(new URL('lib/secret-scan.mjs', import.meta.url).href);
  } catch (e) {
    console.log(`FAIL SECRETS: scripts/lib/secret-scan.mjs could not load (${e && e.code ? e.code : 'error'}); the scan did NOT run, so the push is not cleared`);
    process.exitCode = 1;
    return;
  }
  const ackCache = new Map();
  const badAck = [];
  const acksAt = (rev) => {
    if (ackCache.has(rev)) return ackCache.get(rev);
    const set = new Set();
    let text = '';
    try { text = gitIn(['show', `${rev}:${ACKS}`]); } catch { text = ''; }
    text.split(/\r?\n/).forEach((l, i) => {
      const t = l.replace(/#.*$/, '').trim();
      if (!t) return;
      if (/^[0-9a-f]{16}$/.test(t)) set.add(t); else badAck.push(`${rev.slice(0, 12)}:${i + 1}`);
    });
    ackCache.set(rev, set);
    return set;
  };
  const hits = new Set();
  let acked = 0;
  const tooLargeHits = new Set(); // classified by the hit's own pattern where it is kept: the line's text carries a file name, which a stranger chooses
  // a run cut at the spelled scan's re-read cap was not read past its stop: no acknowledgement clears it (the scanner's SPELL_INCOMPLETE)
  const cutRuns = new Set();
  const keep = (h, where, acks) => {
    if (scan.SPELL_INCOMPLETE && h.pattern === scan.SPELL_INCOMPLETE) cutRuns.add(`${where} (read stopped at byte ${h.stop}${h.scope === 'run' ? ' of that run of added lines' : ''})`);
    else if (acks.has(h.fp)) { acked++; return false; }
    else (h.pattern === scan.WIDE_TOO_LARGE ? tooLargeHits : hits).add(`${where} ${h.pattern} (fp ${h.fp})`);
    return true; // it refuses
  };
  const headAcks = acksAt('HEAD');

  let scanned = 0;
  // A binary-named binary file is searched for provider keys in their plain spelling too: a key pasted into a PDF or an archive is ordinary ASCII there.
  const PLAIN = { plain: true };
  const spelledOf = (b, name) => (typeof scan.spelledHits === 'function' ? scan.spelledHits(b, name, PLAIN) : []); // a scanner copy from before the spelling search has none
  const newProbe = typeof scan.spelledProbe === 'function' ? () => scan.spelledProbe(PLAIN) : null;
  const containersOf = (b, name) => (typeof scan.keyContainerHits === 'function' ? scan.keyContainerHits(b, name) : []); // nor one from before the key-container rule
  // a search can throw (a plain key-shaped run of some 7 MiB overflows the pattern's own stack): refused by name, never passed
  const notSearched = (name, e) => `${esc(name)} could not be searched for keys (${e && e.name ? e.name : 'error'}), so it was NOT scanned; keep the file out of the repository`;
  const unreadable = [];
  const wanted = tracked.filter((e) => e.mode !== '160000'); // a gitlink is a submodule commit, not a file
  let blobs = null;
  if (wanted.length) {
    const allBinaryNamed = new Map(); // id -> true when every path that stages it has a binary-looking name
    for (const e of wanted) allBinaryNamed.set(e.sha, allBinaryNamed.get(e.sha) !== false && BINARY.test(e.name));
    const probe = new Set([...allBinaryNamed].filter(([, b]) => b).map(([id]) => id));
    const nameOf = new Map(wanted.map((e) => [e.sha, e.name]));
    // a key container's first bytes keep the blob for a whole read, where the scanner judges it (a scanner copy from before the container rule has no keyContainerAt)
    const prefixBinary = (b, size) => scan.looksBinary(b) && !scan.wideKinds(b).length && !(typeof scan.keyContainerAt === 'function' && scan.keyContainerAt(b, size)); // size: git's own, so a file that only opens like a container and cannot be one is not held
    try {
      const first = await readBlobs(wanted.map((e) => e.sha), probe, prefixBinary, nameOf, newProbe);
      // A blob whose NUL totals read as wide text is read again, one at a time, and judged on its whole bytes. It is text by the gate's own rule, so the held-bytes
      // ceiling binds it as it binds text: the first read's buffers and every earlier re-read's count against the same ceiling, and one that cannot be held is a
      // FAIL line that names it, never a skip as binary (a wide file past the ceiling passed unscanned). A re-read that fails, or a search of it that throws, is
      // a FAIL line that names that file too, and every other file is still read: one unread file must not hide what the others hold.
      const staged = new Map(first);
      let heldNow = 0;
      for (const v of first.values()) if (Buffer.isBuffer(v)) heldNow += v.length;
      for (const [id, v] of first) {
        if (!v || v === BINARY_BLOB || v.rereadBytes === undefined) continue;
        if (heldNow + v.rereadBytes > heldCeiling()) {
          fails.push(`${esc(nameOf.get(id) || id)} reads as UTF-16 or UTF-32 text by its NUL counts, but holding its ${v.rereadBytes} bytes would put more than ${heldCeiling()} bytes of staged text in memory at once, so it was NOT scanned; keep the file out of the repository, or track it with Git LFS`);
          staged.set(id, BINARY_BLOB); // already failed by name above; the scan loop passes over it
          continue;
        }
        let again;
        try { again = (await readBlobs([id], new Set(), prefixBinary, nameOf)).get(id); } catch (e) {
          fails.push(`git could not re-read ${esc(nameOf.get(id) || id)} (${e && e.code ? e.code : 'cat-file error'}), so it was NOT scanned`);
          staged.set(id, BINARY_BLOB); // failed by name, as above
          continue;
        }
        let kept;
        try { kept = again && !scan.wideKinds(again).length && !spelledOf(again, nameOf.get(id) || '').length ? BINARY_BLOB : again; } catch (e) {
          fails.push(notSearched(nameOf.get(id) || id, e));
          staged.set(id, BINARY_BLOB);
          continue;
        }
        staged.set(id, kept);
        if (Buffer.isBuffer(kept)) heldNow += kept.length;
      }
      blobs = staged;
    } catch (e) {
      fails.push(e && e.code === 'EHELD' ? `${e.message}; the tree was NOT scanned. Keep the file out of the repository, or track it with Git LFS` : `git could not read the staged files (${e && e.code ? e.code : 'cat-file error'}); the tree was NOT scanned`);
    }
  }
  // A binary-looking NAME only marks a blob for the content probe: it is skipped when its bytes are binary too (a NUL in its first bytes,
  // git's rule, the scanner's looksBinary), so a text file named .png is scanned like any other. The scanner reads each blob from its bytes (scanBytes):
  // wide text (UTF-16 or UTF-32, by the scanner's wideKinds rule) is decoded and scanned, and every blob is read as UTF-8 too.
  if (blobs) wanted.forEach((e) => {
    const bytes = blobs.get(e.sha);
    if (bytes === null) { unreadable.push(esc(e.name)); return; }
    if (bytes === BINARY_BLOB) return; // binary-named at every path and binary by its first bytes, dropped while it streamed
    // only a Buffer is bytes: anything else (a marker that leaked, an undefined) fails by name and is never counted as scanned or read as text
    if (!Buffer.isBuffer(bytes)) { fails.push(`${esc(e.name)} reached the scan as something other than its bytes (an internal error); it was NOT scanned`); return; }
    // a binary-looking name with NUL-bearing bytes is still text when the scanner's wide-text rule reads its first bytes as UTF-16 or UTF-32 (the bytes the stream probe judged)
    // Such a blob reached here only because it holds a provider key (plain or wide-spelled) or opens like a key container; only those two searches run on it, never the text rules, so its noise draws no hit
    if (BINARY.test(e.name) && scan.looksBinary(bytes) && !scan.wideKinds(bytes).length) {
      let found;
      try { found = [...containersOf(bytes, e.name), ...spelledOf(bytes, e.name)]; } catch (err) { fails.push(notSearched(e.name, err)); return; }
      for (const h of found) keep(h, `tree ${esc(e.name)}:${h.line}`, headAcks);
      return;
    }
    let read;
    try { read = scan.scanBytes(bytes, e.name); } catch (err) { fails.push(notSearched(e.name, err)); return; }
    scanned++;
    for (const h of read) keep(h, `tree ${esc(e.name)}:${h.line}`, headAcks);
  });
  if (unreadable.length) fails.push(`${unreadable.length} tracked file(s) could not be read, so were NOT scanned: ${unreadable.slice(0, 3).join('; ')}`);
  // The refusal stands, and it says it is about the path, not a key, and how to rename such a path in the index. git mv cannot name it (its
  // quoted form is not unquoted, and a Windows command line cannot carry the byte), so the commands use the blob id and a wildcard, each checked on a real repository.
  // No wildcard. A wildcard of such a path also matched a valid name of the same byte shape, and the earlier forced removal dropped that
  // name's staged change; the gate's own --rename-odd (renameOdd, below) removes exactly the entry it named, by its bytes and its blob, in one index update.
  if (oddPaths.length) fails.push(`${oddPaths.length} staged path(s) are not valid UTF-8, so the gate cannot give their hits a fingerprint of their own and did NOT scan them. This refusal is about the path, not about a key in it. Rename each in the index with the command printed for it (git mv cannot name such a path, and a wildcard can also match a valid name): it removes exactly that entry, found by its bytes and its blob, and stages the same blob under the new name; the working tree is not touched: ${oddPaths.slice(0, 3).map((o) => `${o.shown}: ${SELF} --rename-odd=${o.hex}:${o.sha} --to="<new name>"`).join(' | ')}${oddPaths.length > 3 ? ' ...' : ''}`);

  let remotes = new Map(), moved = [], unlisted = false;
  try {
    const listed = remoteAddresses();
    if (listed) moved = movedRemotes(remotes = listed); else unlisted = true;
  } catch (e) { fails.push(`the address of a remote could not be read, or its digest could not be kept in this clone's config (${e && e.code ? e.code : 'git error'}), so what a push has to read cannot be told; if .git/config.lock is there and no git is running, remove it; else make .git/config writable; then run it again`); }

  let rangeNote = tree ? 'the tree to be committed' : 'no pushed range (tree mode)';
  let wholeNote = '';
  if (prePush) {
    try {
      // The hook passes --remote=<git's first hook argument>: the remote NAME, or the URL when the push target has no name. Only a configured remote name narrows the range (see rangeArgs); any other
      // value is a bare URL, which has no tracking refs of its own, so a new branch or an unheld remote sha is read whole (the scanner's bareUrl option). So is a push to a
      // remote whose tracking refs were fetched from another address than this push goes to. An empty value is no value.
      let remote = null;
      let bareUrl = false;
      let apart = ''; // why the named remote's tracking refs do not speak for the place this push goes to; never the address itself: it can hold a password
      if (unlisted) { bareUrl = true; apart = 'the list of remotes cannot be read (an address with a line break in it)'; }
      else if (remoteArg) {
        const known = remotes.has(remoteArg);
        if (known && !pushesWhereItFetches(remotes.get(remoteArg), pushUrl)) apart = pushUrl ? `this push goes to another address than ${esc(remoteArg)} fetches from` : `${esc(remoteArg)} pushes to another address than it fetches from`;
        else if (known && [...remotes.keys()].some((n) => n.startsWith(`${remoteArg}/`))) apart = `another remote's tracking refs lie among those of ${esc(remoteArg)}`; // git refuses such a name now, a config can still hold it
        else if (known && moved.includes(remoteArg)) apart = `the address of ${esc(remoteArg)} was changed after its tracking refs were fetched`;
        if (known && !apart) remote = remoteArg;
        else bareUrl = true;
      } else if (pushUrl) bareUrl = true; // a place no name was given for
      else if (moved.length) { bareUrl = true; apart = `the address of ${esc(moved[0])} was changed after its tracking refs were fetched`; } // by hand every remote counts, so each must speak for its place
      if (process.stdin.isTTY) throw new Error('stdin is a terminal');
      // read as a stream: to look at process.stdin makes the pipe non-blocking, and a read of descriptor 0 then fails on a list longer than the pipe holds at once
      let stdin = '';
      for await (const part of process.stdin.setEncoding('utf8')) stdin += part;
      const r = scan.scanPushed(stdin, gitIn, { remote, bareUrl });
      const whole = wholeHistoryRefs(scan, stdin, remote, bareUrl);
      let refusedWhole = false; // a hit under a ref read whole refuses the push
      const place = { diff: (h) => `${esc(h.file)}:${h.line}`, message: (h) => `(commit message):${h.line}`, tag: (h) => `(tag message):${h.line}` };
      for (const h of r.hits) if (keep(h, `pushed ${h.commit.slice(0, 12)} ${place[h.kind](h)}`, acksAt(h.refSha)) && whole.includes(h.refSha)) refusedWhole = true;
      // Said only when a hit under a ref read whole is one that refuses: beside a hit from a ref read narrowly it would send the reader to the wrong commits.
      // The refusal is told why old commits are in it, and how to have only the new ones read. It never offers a way past the gate.
      if (refusedWhole) {
        const commits = gitIn([...(scan.NO_REPLACE ?? []), 'rev-list', '--count', ...whole]).trim(); // those refs' own, not every ref's
        const why = apart ? `${apart}, so its tracking refs do not say what the repository there holds`
          : bareUrl ? 'the push names a URL, not a configured remote' : `this clone holds no tracking refs of ${remote ? esc(remote) : 'any remote'}`;
        // a name is printed in a command only when no shell reads any of it as its own
        const how = apart ? 'give the address you push to a remote of its own (git remote add <name> <that address>), run git fetch <name>, then run the same push to <name>'
          : remote ? `run git fetch ${/^\w[\w./-]*$/.test(remote) ? remote : 'on that remote'}, then the same push again (if that remote is empty the fetch brings no refs, and everything is read again: every commit is new there)`
          : bareUrl ? 'give that URL a remote if it has none (git remote add <name> <the URL>), run git fetch <name>, then run the same push with <name> in place of the URL'
          : 'fetch the remote you push to and pass its name (--remote=<name>)';
        wholeNote = `the WHOLE history of ${whole.length} pushed ref(s) was read, ${commits} commit(s), because ${why}: a "pushed" match named here can sit in a commit that is already public. To have only the new commits read, ${how}`;
      }
      const against = remote ? `new commits measured against ${esc(remote)}'s tracking refs${pushUrl ? '' : ' (by its configured addresses: the hook handed over no address for this push)'}`
        : apart ? `new commits measured against no remote's tracking refs (${apart}: a new branch or an unheld remote sha is read whole)`
        : bareUrl ? 'new commits measured against no remote\'s tracking refs (a push to a bare URL names no remote: a new branch or an unheld remote sha is read whole)'
        : 'new commits measured against every remote\'s tracking refs';
      const unmeasured = whole.length && !bareUrl ? ` (${whole.length} ref(s) had none to be measured against and were read whole)` : '';
      rangeNote = r.refs
        ? `pushed range: ${r.refs} ref(s), ${r.commits} commit(s) with their messages, ${r.tags} annotated tag message(s), ${against}${unmeasured}`
        : 'pushed range: no refs on stdin, nothing to scan';
    } catch (e) {
      if (e && e.code === 'EPATHBYTES') {
        fails.push(`a pushed file's path is not valid UTF-8 (${showBytes(e.path)}), so its hits cannot get a fingerprint of their own; the added lines of this push were NOT scanned. This refusal is about the path, not about a key in it. Rename the file in the unpushed commit that adds it: run the gate without --pre-push while the path is in the index, follow the rename it prints, then git commit --amend (or rebase, for an older commit)`);
      } else if (e && e.code === 'ENONCOMMIT') {
        for (const r of e.refs) fails.push(`${esc(r.ref)} pushes a non-commit object (${/^[a-z]+$/.test(r.type) ? r.type : esc(r.type)}), which the range scan cannot read`);
      } else {
        fails.push(`the pushed range could not be read (${e && e.code ? e.code : 'git or stdin error'}); the added lines of this push were NOT scanned`);
      }
    }
  }
  if (badAck.length) fails.push(`${ACKS} line(s) ${badAck.join(', ')} (revision:line) are not a 16-hex fingerprint; refusing to guess what they acknowledge`);
  // a file too large to decode holds no match and no value: its own line says what an acknowledgement of it does
  const tooLarge = [...tooLargeHits];
  const matches = [...hits]; // every one is named: a hit left out of the line is a hit the pusher never sees (a sixth was, before)
  if (tooLarge.length) fails.push(`${tooLarge.length} file(s) the scanner reads as UTF-16 or UTF-32 text are larger than ${scan.WIDE_DECODE_MAX_BYTES >> 20} MiB, so their wide text was NOT decoded or scanned. Check each for keys first: acknowledging its fingerprint in ${ACKS} lets those exact bytes pass without the wide-text scan: ${tooLarge.join('; ')}`);
  if (cutRuns.size) fails.push(`${cutRuns.size} spelled run(s) go on past the scanner's re-read cap (${(scan.SPELL_REREAD_MAX || 0) >> 20} MiB), so the bytes past each stop were NOT read; an acknowledgement does not clear this. Remove the file or split the run: ${[...cutRuns].join('; ')}`);
  if (matches.length) fails.push(`${matches.length} secret-shaped match(es), values never printed. Remove each and rotate it if it was real, or acknowledge a known public value by fingerprint in ${ACKS}, committed where the gate reads it: for a "tree" hit in HEAD (the commit checked out), for a "pushed" hit in the tip of the ref you push: ${matches.join('; ')}`);
  if (wholeNote) fails.push(wholeNote);
  if (tree) { // the last question of all; without an answer the commit is refused as well, and what was found above is still named
    try { if (gitIn(['write-tree']).trim() !== tree) fails.push('the staged files changed while they were scanned, so what was scanned is not what would be committed; commit again'); }
    catch (e) { fails.push(`git could not say whether the staged files are still those that were scanned (${e && e.code ? e.code : 'git error'}); another git may hold the index (.git/index.lock), so let it end, then commit again`); }
  }
  if (fails.length) {
    for (const f of fails) console.log(`FAIL SECRETS: ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log(`PASS SECRETS: tree scan of ${scanned} tracked text file(s) clean; ${rangeNote}${acked ? `, ${acked} acknowledged hit(s) via ${ACKS}` : ''}`);
}

// --rename-odd=<hex>:<blob> --to=<new name>: the one staged entry whose path bytes are <hex>, which is not valid UTF-8, and whose blob is
// <blob> is renamed in the index; the working tree is not touched. An earlier version let a name git refused drop the entry with exit 0, and a file or
// folder clash remove another entry; now GIT judges the new state before anything is removed. (1) The new entry is ADDED first, with the same mode and blob, by git
// update-index --add --cacheinfo, never --replace, so git refuses an invalid path (.., .git, an absolute or drive path, a backslash on Windows, a trailing slash) and
// a file/folder clash, and its own reason is printed. (2) The whole index is read back: exactly that one entry must be new and nothing else changed. (3) Only then
// is the old entry removed, by its exact bytes (mode 0 in --index-info), and the index read back again; the success line follows. A name already staged, or one that
// differs from a staged name or folder only by letter case (one file on Windows and macOS), is refused before git is asked. Every refusal before (3) changes nothing.
function readIndexEntries() {
  const listing = gitIn(LIST_INDEX, { buffer: true });
  const out = [];
  for (let s = 0; s < listing.length;) {
    let e = listing.indexOf(0, s);
    if (e < 0) e = listing.length;
    const entry = listing.subarray(s, e);
    s = e + 1;
    const tab = entry.indexOf(9);
    if (tab < 0) continue;
    const [mode, sha, stage] = entry.subarray(0, tab).toString('latin1').split(' ');
    out.push({ mode, sha, stage, name: entry.subarray(tab + 1), row: entry.toString('hex') });
  }
  return out;
}
// The command that removes one staged entry, named by its exact bytes as hex and its blob, so it pastes in any shell.
const dropTwinCmd = (drop, keep, sha) => `${SELF} --drop-twin=${drop.toString('hex')}:${keep.toString('hex')}:${sha}`; // names both entries
// What a rename stopped after its add leaves: both names staged on one blob, nothing lost, and the two commands that settle it.
const bothStaged = (raw, toBytes, sha) => [
  `the index now holds ${esc(toBytes.toString('utf8'))} staged beside ${showBytes(raw)}, both on blob ${sha.slice(0, 12)}, so nothing is lost. Run one of these:`,
  `  Finish the rename (remove the old entry): ${dropTwinCmd(raw, toBytes, sha)}`,
  `  Undo it (remove the new entry): ${dropTwinCmd(toBytes, raw, sha)}`,
].join('\n');
// A name any of the three platforms a carrier builds on refuses is refused on EVERY platform, as the letter-case twin is, because a
// carrier's CI runs Windows, macOS and Linux (C:/abs.txt is a legal path to git on Linux). The rules are Windows' own (node/runtime.md section 4, Microsoft Learn,
// Naming Files, Paths, and Namespaces) applied to each segment: no reserved character (< > : " \ | ? * or codes 0-31), no reserved device name before the first period
// in any case (CON PRN AUX NUL, COM1-COM9, LPT1-LPT9 and their superscript forms), and no segment ending in a space or a period. null when the name passes.
const RESERVED_CHAR = /[<>:"\\|?*\u0000-\u001f]/;
const DEVICE = /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
function windowsRefuses(name) {
  for (const seg of name.split('/')) {
    if (RESERVED_CHAR.test(seg)) return `${esc(seg)} holds a character Windows reserves (< > : " \\ | ? * or a control character)`;
    if (DEVICE.test(seg.split('.')[0])) return `${esc(seg)} is a device name Windows reserves (CON, PRN, AUX, NUL, COM1-COM9, LPT1-LPT9)`;
    if (/[ .]$/.test(seg)) return `${esc(seg)} ends in a space or a period, which Windows drops`;
  }
  return null;
}
function renameOdd(spec, to) {
  const m = /^((?:[0-9a-f]{2})+):([0-9a-f]{40,64})$/.exec(spec);
  if (!m) { console.error(`secret-gate: --rename-odd takes <path as hex>:<blob>, as the refusal prints it, not ${esc(spec)}`); process.exitCode = 64; return; }
  if (typeof to !== 'string' || !to || /[\0\r\n]/.test(to)) { console.error('secret-gate: --rename-odd needs --to=<new name>, one line, not empty'); process.exitCode = 64; return; }
  const raw = Buffer.from(m[1], 'hex');
  const fail = (why, changed = 'nothing was changed') => { console.log(`FAIL RENAME: ${why}; ${changed}`); process.exitCode = 1; };
  if (Buffer.from(raw.toString('utf8'), 'utf8').equals(raw)) return fail(`${esc(raw.toString('utf8'))} is valid UTF-8: rename it with git mv`);
  const before = readIndexEntries();
  const target = before.find((e) => e.name.equals(raw));
  if (!target) return fail(`no staged path ${showBytes(raw)}`);
  if (target.stage !== '0') return fail(`${showBytes(raw)} is unmerged (stage ${target.stage}): finish or abort the merge first, then run the gate again`);
  if (target.sha !== m[2]) return fail(`${showBytes(raw)} is staged with blob ${target.sha.slice(0, 12)}, not ${m[2].slice(0, 12)}: run the gate again and use the command it prints now`);
  const portable = windowsRefuses(to);
  if (portable) return fail(`${portable}: a carrier's CI builds on Windows, macOS and Linux, so the name must be legal on all three; choose another name`);
  const toBytes = Buffer.from(to, 'utf8');
  const fold = to.toLowerCase();
  for (const e of before) {
    if (e.name.equals(toBytes)) {
      // The new name already staged with this blob and mode beside the old entry is what a rename stopped after its add leaves behind
      if (e.sha === m[2] && e.mode === target.mode && e.stage === '0') return fail(`${esc(to)} is already staged with this blob, beside ${showBytes(raw)}: a half-finished earlier run (stopped or failed after its add)`, bothStaged(raw, toBytes, m[2]));
      return fail(`${esc(to)} is already in the index: choose another name`);
    }
    const n = e.name.toString('utf8');
    if (!Buffer.from(n, 'utf8').equals(e.name)) continue;
    const ln = n.toLowerCase();
    if (ln === fold) return fail(`${esc(to)} differs from the staged ${esc(n)} only by letter case, one file on Windows and macOS: choose another name`);
    // a folder or file clash by letter case only; an exact clash is git's to refuse in (1)
    if ((ln.startsWith(fold + '/') && !n.startsWith(to + '/')) || (fold.startsWith(ln + '/') && !to.startsWith(n + '/'))) return fail(`${esc(to)} clashes with the staged ${esc(n)} by letter case only, one folder on Windows and macOS: choose another name`);
  }
  // (1) add first: git judges the name
  try { gitIn(['update-index', '--add', '--cacheinfo', `${target.mode},${m[2]},${to}`]); } catch (e) {
    const reason = String((e && e.stderr) || (e && e.message) || 'git error').split(/\r?\n/).filter(Boolean).slice(0, 2).join(' / ');
    return fail(`git refused the new name: ${esc(reason)}`);
  }
  // From here the new entry is staged: no message may say nothing was changed. A failure says what the index holds and how to settle it.
  const halfDone = (why) => fail(why, bothStaged(raw, toBytes, m[2]));
  try {
    // (2) read back: exactly the one new entry, nothing else changed
    const want = Buffer.concat([Buffer.from(`${target.mode} ${m[2]} 0\t`), toBytes]).toString('hex');
    const was = new Set(before.map((e) => e.row));
    const now = readIndexEntries();
    const kept = new Set(now.map((e) => e.row));
    const extra = now.filter((e) => !was.has(e.row) && e.row !== want);
    const gone = before.filter((e) => !kept.has(e.row));
    if (extra.length || gone.length || !now.some((e) => e.row === want)) {
      const named = [...extra.map((e) => `new ${showBytesOrName(e.name)}`), ...gone.map((e) => `gone ${showBytesOrName(e.name)}`)].join(', ');
      return halfDone(`the index after adding ${esc(to)} is not the one expected (${named || 'the new entry is missing'}): another run may have touched the index, so the old entry was NOT removed`);
    }
    // (3) only now remove the old entry, by its exact bytes, and read back again
    gitIn(['update-index', '-z', '--index-info'], { input: Buffer.concat([Buffer.from(`0 ${m[2]}\t`), raw, Buffer.from([0])]) });
    if (readIndexEntries().some((e) => e.name.equals(raw))) return halfDone(`${showBytes(raw)} is still staged after its removal`);
  } catch (e) {
    return halfDone(`the rename stopped after its add (${e && e.code ? e.code : 'git error'})`);
  }
  console.log(`secret-gate: renamed ${showBytes(raw)} to ${esc(to)} in the index (blob ${m[2].slice(0, 12)}); the working tree is not touched`);
}
// A name for a message: valid UTF-8 as a quoted string, anything else byte by byte.
const showBytesOrName = (b) => (Buffer.from(b.toString('utf8'), 'utf8').equals(b) ? esc(b.toString('utf8')) : showBytes(b));
// --drop-twin=<drop hex>:<keep hex>:<blob>: remove the stage-0 entry whose path bytes are <drop hex>, only while the stage-0 entry
// whose path bytes are <keep hex> is staged with the same <blob>, so the blob stays staged under that named entry and nothing is lost. The two must be different entries
// and the rename's own pair: exactly one of them a path that is not valid UTF-8. Another file that happens to hold the same blob (every empty file shares one) is never
// taken in place of the named entry (with any same-blob entry as the twin, the Finish and the Undo both ran and the rescued file was
// left under neither name). It finishes or undoes a rename stopped after its add: the Finish names (old, keep new), the Undo (new, keep old), so after either one the
// other is refused, the entry it must keep being gone.
function dropTwin(spec) {
  const m = /^((?:[0-9a-f]{2})+):((?:[0-9a-f]{2})+):([0-9a-f]{40,64})$/.exec(spec);
  if (!m) { console.error(`secret-gate: --drop-twin takes <drop hex>:<keep hex>:<blob>, as the gate prints it, not ${esc(spec)}`); process.exitCode = 64; return; }
  const drop = Buffer.from(m[1], 'hex');
  const keep = Buffer.from(m[2], 'hex');
  const sha = m[3];
  const fail = (why) => { console.log(`FAIL DROP: ${why}; nothing was changed`); process.exitCode = 1; };
  if (drop.equals(keep)) return fail(`the entry to drop and the entry to keep are the same entry, ${showBytesOrName(drop)}`);
  const odd = (b) => !Buffer.from(b.toString('utf8'), 'utf8').equals(b);
  if (odd(drop) === odd(keep)) return fail(`exactly one of the two is a path that is not valid UTF-8 in the pair a rename leaves; ${showBytesOrName(drop)} and ${showBytesOrName(keep)} are not that pair`);
  const before = readIndexEntries();
  const target = before.find((e) => e.name.equals(drop) && e.stage === '0');
  if (!target) return fail(`no staged path ${showBytesOrName(drop)}`);
  if (target.sha !== sha) return fail(`${showBytesOrName(drop)} is staged with blob ${target.sha.slice(0, 12)}, not ${sha.slice(0, 12)}`);
  const kept = before.find((e) => e.name.equals(keep) && e.stage === '0');
  if (!kept) return fail(`the entry to keep, ${showBytesOrName(keep)}, is not staged, so removing ${showBytesOrName(drop)} could leave the file under neither name`);
  if (kept.sha !== sha) return fail(`${showBytesOrName(keep)} is staged with blob ${kept.sha.slice(0, 12)}, not ${sha.slice(0, 12)}, so it does not keep the bytes of ${showBytesOrName(drop)}`);
  gitIn(['update-index', '-z', '--index-info'], { input: Buffer.concat([Buffer.from(`0 ${sha}\t`), drop, Buffer.from([0])]) });
  const after = readIndexEntries();
  if (after.some((e) => e.name.equals(drop))) { console.log(`FAIL DROP: ${showBytesOrName(drop)} is still staged after its removal`); process.exitCode = 1; return; }
  console.log(`secret-gate: removed ${showBytesOrName(drop)} from the index; ${showBytesOrName(keep)} still stages blob ${sha.slice(0, 12)}`);
}
const renameArg = args.find((a) => a.startsWith('--rename-odd='));
const dropArg = args.find((a) => a.startsWith('--drop-twin='));
const unknown = args.filter((a) => !known(a));
if (args.includes('-h') || args.includes('--help')) console.log(USAGE);
else if (args.includes('--commit') && args.length > 1) { console.error(`secret-gate: --commit goes alone
${USAGE}`); process.exitCode = 64; }
else if (unknown.length) { console.error(`secret-gate: unknown argument ${JSON.stringify(unknown[0])}
${USAGE}`); process.exitCode = 64; }
else if (dropArg) { try { dropTwin(dropArg.slice('--drop-twin='.length)); } catch (e) { console.error(`secret-gate: the removal could not run (${e && e.code ? e.code : 'git error'}); the index is as git left it, check git ls-files -s`); process.exitCode = 1; } }
else if (renameArg) { try { renameOdd(renameArg.slice('--rename-odd='.length), (args.find((a) => a.startsWith('--to=')) ?? '').slice('--to='.length) || undefined); } catch (e) { console.error(`secret-gate: the rename could not run (${e && e.code ? e.code : 'git error'}); nothing was changed`); process.exitCode = 1; } }
else main().catch((e) => { console.error(`secret-gate: ${e && e.message ? e.message : e}`); process.exitCode = 1; });
