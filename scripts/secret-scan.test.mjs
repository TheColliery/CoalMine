#!/usr/bin/env node
// Unit tests for scripts/lib/secret-scan.mjs. PORTABLE like the module: node builtins only, no
// repository path or name, so a sibling repo copies this file beside the module unchanged.
//
// ⚠️ NO SECRET-SHAPED LITERAL APPEARS IN THIS FILE. Every sample is assembled at runtime from
// fragments, so a scan of this file finds nothing, and no copy of it carries a usable key shape.
import { test as register, after } from 'node:test';
// 3 FILES RUN THIS ONE, and all of them belong in a runner's list: this file and secret-scan-2.test.mjs, secret-scan-3.test.mjs. Each test takes its turn, so every file runs one in 3 and
// the runner can run them side by side. With --test-name-pattern this file alone looks at every test, and the others at none.
const PARTS = 3;
const PART = Number(new URL(import.meta.url).searchParams.get('part') ?? 1);
const ONE_BY_NAME = process.execArgv.some((a) => a.startsWith('--test-name-pattern'));
if (ONE_BY_NAME && PART > 1) console.error(`no test was looked for here: ask secret-scan.test.mjs, the first file, for a test by name (this is part ${PART} of it)`);
let nth = 0;
const test = (...args) => { if (ONE_BY_NAME ? PART === 1 : nth++ % PARTS === PART - 1) register(...args); };
if (PART === 1) register('every other part of this file is beside it', () => {
  for (let i = 2; i <= PARTS; i++) assert.match(fs.readFileSync(new URL(`./secret-scan-${i}.test.mjs`, import.meta.url), 'utf8'), new RegExp(`^await import\\('\\./secret-scan\\.test\\.mjs\\?part=${i}'\\);$`, 'm'));
});
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { PATTERNS, scanLine, scanText, scanPatch, scanPushed, parsePushRefs, rangeArgs, fingerprint, shannon, ENTROPY_THRESHOLD, ENTROPY_MIN_LENGTH, _workCountForTests, _resetWorkCountForTests } from './lib/secret-scan.mjs';
import * as scanLib from './lib/secret-scan.mjs';

const cc = (...c) => String.fromCharCode(...c);
// a word this file may not hold whole is joined here, once: joined inside a longer text it reads to CodeQL as a missing space (js/missing-space-in-concatenation)
const NETRC_KEY = 'pass' + 'word';
const AUTH_KEY = 'au' + 'th';
const CF_USER = 'cf' + 'ut_';
const SAMPLES = {
  'aws-access-key-id': cc(65, 75, 73, 65) + 'TESTFAKEKEY00000',
  'github-token': 'gh' + 'p_' + 'A1b2'.repeat(9),
  'github-fine-grained-pat': 'github' + '_pat_' + 'A1_b'.repeat(15),
  'gitlab-pat': 'gl' + 'pat-' + 'A1b2C3d4E5f6G7h8I9j0',
  'sendgrid-api-key': 'S' + 'G.' + 'A'.repeat(22) + '.' + 'B'.repeat(43),
  'square-access-token': 'sq0' + 'atp-' + 'A1b2'.repeat(6),
  'square-oauth-secret': 'sq0' + 'csp-' + 'A1b2'.repeat(11),
  'anthropic-api-key': 'sk' + '-ant-' + 'api03-' + 'A1b2'.repeat(10),
  'cloudflare-api-token': 'cf' + 'ut_' + 'A1b2'.repeat(10) + 'x',
  'openai-style-api-key': 'sk' + '-proj-' + 'A1b2C3'.repeat(7),
  'slack-token': 'xo' + 'xb-' + '1234567890-abcdef',
  'stripe-live-key': 'sk' + '_live_' + 'A1b2'.repeat(7),
  'google-api-key': 'AI' + 'za' + 'A1b2C3d4E5'.repeat(3) + 'F6g7H',
  'private-key-pem': '-'.repeat(5) + 'BEGIN RSA PRIVATE KEY' + '-'.repeat(5),
  // the private-key containers that open with no PEM header (THE CLASS, at the end of this file)
  'putty-private-key': 'PuTTY' + '-User-Key-File-3: ssh-ed25519',
  'ssh2-private-key': '-'.repeat(4) + ' BEGIN SSH2 ' + 'ENCRYPTED PRIVATE KEY ' + '-'.repeat(4),
  'age-secret-key': 'AGE-SECRET-' + 'KEY' + '-1' + 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L'.repeat(2).slice(0, 58),
  'jwk-private-key': '"d": "' + 'A1b2_-'.repeat(8) + '"',
  // a signify secret key line: the base64 of `EdBK` and 100 made-up bytes
  'signify-secret-key': Buffer.concat([Buffer.from('Ed' + 'BK', 'latin1'), Buffer.alloc(100, 0x5a)]).toString('base64'),
  'bip32-private-key': 'x' + 'prv' + 'A1b2C3d4E5'.repeat(11).slice(0, 107),
  'nostr-secret-key': 'nsec' + '1' + 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(2).slice(0, 58),
  'wireguard-private-key': 'Private' + 'Key = ' + 'MADEUP'.repeat(7) + 'E=',
  'gnupg-private-key': '(protected' + '-private-key (rsa (n #00#)',
  'private-key-pem-base64': Buffer.from('-'.repeat(5) + 'BEGIN RSA PRIVATE KEY' + '-'.repeat(5) + '\nMIIEmadeup').toString('base64'),
  // a PKCS#12 store's own first bytes in base64: SEQUENCE, INTEGER 3, SEQUENCE, the PKCS #7 data type
  'pkcs12-key-store-base64': Buffer.from([0x30, 0x82, 9, 0xfc, 2, 1, 3, 0x30, 0x82, 9, 0xc2, 6, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 7, 1, 0xa0, 0x5a]).toString('base64'),
};

test('every named pattern fires on its own runtime-assembled sample, and names only itself', () => {
  assert.deepStrictEqual(Object.keys(SAMPLES).sort(), PATTERNS.map((p) => p.name).sort(), 'one sample per pattern, no pattern untested');
  for (const [name, sample] of Object.entries(SAMPLES)) {
    assert.deepStrictEqual(scanLine(`value: ${sample} end`), [name], `${name} must fire on its sample and nothing else must`);
  }
});

// An open run with a floor keeps an entry a character on the engine's stack, full between 5 and 6 million of them, so one long run stopped the whole scan with a RangeError
// and no finding to name.
const RUN_6M = 'aB1'.repeat(2 << 20);
const longRuns = () => {
  const ghs = 'gh' + 's_', pem = '-'.repeat(5) + 'BEGIN ' + 'PRIVATE KEY' + '-'.repeat(5);
  return [
    ['a.txt', 'github-token', ghs], ['a.txt', 'gitlab-pat', 'gl' + 'pat-'], ['a.txt', 'square-access-token', 'sq0' + 'atp-'], ['a.txt', 'square-oauth-secret', 'sq0' + 'csp-'],
    ['a.txt', 'anthropic-api-key', 'sk' + '-ant-'], ['a.txt', 'cloudflare-api-token', 'cf' + 'k_'], ['a.txt', 'openai-style-api-key', 'sk' + '-proj-'], ['a.txt', 'slack-token', 'xo' + 'xb-'],
    ['a.txt', 'stripe-live-key', 'sk' + '_live_'], ['a.txt', 'age-secret-key', 'AGE-SECRET-' + 'KEY' + '-1', 'QPZ'.repeat(2 << 20)], ['a.txt', 'bip32-private-key', 'x' + 'prv'],
    ['a.txt', 'nostr-secret-key', 'nsec' + '1', 'qpz'.repeat(2 << 20)],
    ['a.json', 'jwk-private-key', '{"kty":"EC","' + 'd":"', RUN_6M, '"}'], ['a.json', 'jwk-private-key', '{"kty":"oct","' + 'k":"', RUN_6M, '"}'],
    ['a.json', 'jwk-private-key', '{"kty":"oct","note":"', 'a b '.repeat(3 << 20), '","' + 'k":"' + 'A1b2_-'.repeat(8) + '"}'], // a long string beside the key
    ['a.js', 'jwk-private-key', '{kty: "oct", x: ', RUN_6M, ', "' + 'k": "' + 'A1b2_-'.repeat(8) + '"}'], // a long bare word beside it
    ['a.txt', 'private-key-pem', pem + '\n'], ['a.txt', 'private-key-pem', pem + '\n', '//' + RUN_6M],
    ['.netrc', 'netrc-password', 'machine h login u password ', RUN_6M + RUN_6M], ['.netrc', 'netrc-password', 'machine h login u password "', 'a b '.repeat(3 << 20), '"'],
    ['.netrc', 'netrc-password', 'machine h login u password "a"'], ['.netrc', 'netrc-password', 'machine h login u password <a>'],
  ].map(([file, pattern, head, run = RUN_6M, tail = '']) => ({ file, pattern, line: head + run + tail }));
};
test('a run of six million characters does not stop the scan: each key is found in a text, and in what a push adds', () => {
  for (const { file, pattern, line } of longRuns()) {
    const hits = scanText(line, file);
    assert.deepStrictEqual(hits.map((h) => h.pattern), [pattern], `${file}: ${line.slice(0, 40)}`);
    const n = line.split('\n').length;
    const pushed = scanPatch(`diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${n} @@\n+${line.split('\n').join('\n+')}\n`);
    assert.deepStrictEqual(pushed.map((h) => [h.pattern, h.fp]), hits.map((h) => [h.pattern, h.fp]), `pushed: ${line.slice(0, 40)}`);
  }
});
test('the floor of each open run holds in the text reading: one character fewer is not a key', () => {
  const rows = [['github-token', 'gh' + 's_', 100, 'aB.'], ['gitlab-pat', 'gl' + 'pat-', 20], ['square-access-token', 'sq0' + 'atp-', 22], ['square-oauth-secret', 'sq0' + 'csp-', 43], ['anthropic-api-key', 'sk' + '-ant-', 32],
    ['cloudflare-api-token', 'cf' + 'k_', 41], ['openai-style-api-key', 'sk' + '-', 32], ['slack-token', 'xo' + 'xb-', 10], ['stripe-live-key', 'sk' + '_live_', 24]];
  for (const [name, head, floor, run = 'aB1'] of rows) {
    const of = (n) => scanText(head + run.repeat(40).slice(0, n), 'a.txt').map((h) => h.pattern);
    assert.deepStrictEqual([of(floor), of(floor - 1)], [[name], []], name);
  }
});
test('a run of six million characters in a file named as a binary is found whole, and one past the most a search reads is the incomplete outcome', () => {
  const token = 'gh' + 's_' + RUN_6M;
  const of = (key) => scanLib.spelledHits(Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(key), Buffer.from([0, 1, 2])]), 'a.bin', { plain: true }).map((h) => [h.pattern, h.fp]);
  assert.deepStrictEqual(of(token), [['github-token', fingerprint('a.bin', 'github-token', token)]]);
  assert.deepStrictEqual(of(token + RUN_6M).map(([pattern]) => pattern), [scanLib.SPELL_INCOMPLETE]);
});

test('prose that names a prefix is not a hit', () => {
  for (const line of [
    'AWS keys start with the access-key prefix; GitHub tokens start with gh and an underscore',
    'the sk' + '-learn-compatible-models-and-more-of-them list has no key in it',
    'a PEM header looks like BEGIN ... PRIVATE KEY without the dashes',
  ]) assert.deepStrictEqual(scanLine(line), [], line);
});

test('the generic rule: a high-entropy value assigned to a key-like name fires', () => {
  const name = 'client' + '_secret';
  assert.deepStrictEqual(scanLine(`${name} = "q7Rt2Lk9` + 'Xw4Zp1Mn8Vb3Yc6"'), ['generic-high-entropy-assignment']);
});

test('the generic rule cannot fire on hashes, SHAs, UUIDs, references or low-entropy values', () => {
  const hex64 = 'a1b2c3d4e5f60718'.repeat(4);
  // the hex alphabet caps entropy at log2(16) = 4.0 bits/char, below nothing and excluded anyway
  assert.ok(shannon(hex64) <= 4, 'hex entropy is bounded by 4.0');
  assert.ok(ENTROPY_THRESHOLD < 4, 'so the hex exclusion, not the threshold, is what removes hashes');
  for (const line of [
    `api_token_sha256 = ${hex64}`,
    `secret_commit: ${hex64.slice(0, 40)}`,
    `access_key_id = ${hex64.slice(0, 8)}-${hex64.slice(8, 12)}-${hex64.slice(12, 16)}-${hex64.slice(16, 20)}-${hex64.slice(20, 32)}`,
    'password: $' + '{{ secrets.DEPLOY_PASSWORD_2026 }}',
    'token = process.env.GITHUB_TOKEN_FOR_THIS_REPOSITORY',
    'secret_name = zzzzzzzzzzzzzzzzzzzzzzz1', // not hex, so only the ENTROPY gate can stop it
    'cache_key = short1',
  ]) assert.deepStrictEqual(scanLine(line), [], line);
});

// Two shapes false-alarmed the generic rule on real repositories, both found by their MASKED shape (no value was ever
// printed). Every fixture below is synthetic: a made-up identifier or token, never a value from any real file. Each new
// shape is paired with a REAL-secret-shaped fixture on the same left side that must STILL fire, because the repair may
// never be a wider hole: the answer is a better boundary, not an exclusion, an acknowledgement or a higher floor.
const G264 = ['generic-high-entropy-assignment'];
const RAND264 = 'q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6Dd5Ff0Gg'; // a 30-character random base62 literal

test('a .NET ResX file reference: the closing </value> tag is not part of the public key token before it', () => {
  // The token name is built from pieces so this file holds no `...Token=` assignment for the repository's own scan to read (the file scans itself).
  // The pieces are joined, not added with `+`: CodeQL's js/missing-space-in-concatenation (a carrier's code-scanning alert on this line) reads two adjacent string
  // literals joined by `+` as a sentence missing a space, and this one is deliberate. What is built is unchanged, character for character.
  const head = ['<value>..', '\\Resources\\icon.png;System.Drawing.Bitmap, System.Drawing, Version=4.0.0.0, Culture=neutral, Public', 'KeyToken='].join('');
  assert.deepStrictEqual(scanLine(head + 'a1b2c3d4e5f60718' + '</value>'), [], 'the framework token is a 16-character hex name, and the tag is markup');
  // controls on the same left side: a real high-entropy literal is still a hit, with or without the tag after it
  assert.deepStrictEqual(scanLine(head + RAND264 + '</value>'), G264, 'a real value followed by the closing tag');
  assert.deepStrictEqual(scanLine(head + RAND264), G264, 'a real value with nothing after it');
});

test('a value that a closing tag ends is measured with the tags behind it as well as alone', () => {
  const mixed = 'aB3dE5gH7jK9mN2pQ4r'; // 19 made-up characters, one under the floor
  const at = (name, value, tail) => scanText(['<value>Server=h;User=u;', name, 'word=', value, tail].join(''), 'x.config').map((h) => [h.pattern, h.fp]);
  const found = (v) => [[...G264, fingerprint('x.config', G264[0], v)]];
  // the last row: four tags are read, and all fifty would water the entropy down
  for (const [length, tail] of [[12, '</value>'], [19, '</value>'], [14, '</add>'], [16, '</b> '], [8, '</connectionString>'], [10, '</b></add><c>'], [8, '</b></i></td>'], [12, '</b>'.repeat(50)]]) {
    const v = mixed.slice(0, length);
    assert.deepStrictEqual(at('Pass', v, tail), found(v), length + ' characters before ' + tail);
  }
  // too short even with its tags, and the same values with no closing tag behind them: quiet, as before
  for (const [v, tail] of [[mixed.slice(0, 11), '</value>'], [mixed, ''], [mixed, ' </value>'], [mixed, '"</value>'], [mixed.slice(0, 5), '</b>'.repeat(3)]]) assert.deepStrictEqual(at('Pass', v, tail), [], v.length + ' ' + tail);
  // a word or a version in a table cell, however many tags close behind it, and a plain value whose tags lend it length and no entropy
  for (const [v, tail] of [['v1', '</b></td></tr></table>'], ['oauth2', '</code></li></ul></div>'], [mixed.slice(0, 7), '</connectionString>'], ['x7k2m9qa', `</${'a'.repeat(40)}>`]]) assert.deepStrictEqual(at('Pass', v, tail), [], v + ' ' + tail);
  // what the content gates keep quiet stays quiet: the tag's letters never make a value look mixed
  for (const v of ['314159265358979323846264', '4f1c9ae27b3d5086', 'correcthorsebattery', '$aB3dE5gH7jK9mN', '{aB3dE5gH7jK9mN', 'aaaaaaaaaaa1']) assert.deepStrictEqual(at('Pass', v, '</value>'), [], v);
  // a value of full length whose own entropy is low is read with its tag, as a short one is
  assert.deepStrictEqual(at('Pass', 'aabbccdd11aabbccdd11x', '</connectionString>').length, 1);
  // a short value that is no hit is still walked inside, and one that is a hit is reported once
  assert.deepStrictEqual(at('Pass', 'x;Token=' + mixed, '</value>'), found(mixed));
  assert.deepStrictEqual(at('Pass', 'k:token=' + mixed.slice(0, 11), '</value>').length, 1);
});

test('a long identifier on the right of a secret-named left side is code, not a literal', () => {
  const id = 'resolveLocalStateFileForBrowserProfileV2'; // 40 characters, a digit, letters of both cases: past every content gate
  for (const [label, line] of [
    ['a call wrapped in a call', 'path' + `_key = str(${id}("Local State"))`],
    ['a bare call', 'encrypted' + `_key = ${id}(blob)`],
    ['a call with a numeric argument', 'let pad' + `_token_id = ${id}(0);`],
    ['an index expression', 'token' + `_ids: ${id}[1..]`],
    ['a path of identifiers', 'self.session' + `_token = ${'self.' + id}(0)`],
  ]) assert.deepStrictEqual(scanLine(line), [], label);
  // controls: the same four left sides with a REAL high-entropy literal on the right still fire, quoted or bare
  assert.deepStrictEqual(scanLine('path' + `_key = "${RAND264}"`), G264, 'quoted literal');
  assert.deepStrictEqual(scanLine('encrypted' + `_key = ${RAND264}`), G264, 'bare literal');
  assert.deepStrictEqual(scanLine('let pad' + `_token_id = ${RAND264};`), G264, 'bare literal before a semicolon');
  assert.deepStrictEqual(scanLine('token' + `_ids: ${RAND264}`), G264, 'bare literal after a colon');
  // a quoted value is a literal even when it looks like a call: the quote is the writer saying so
  assert.deepStrictEqual(scanLine('path' + `_key = "${id}(blob"`), G264, 'a quoted call-shaped value is still judged as a literal');
  // a real key written behind a skipped call is still found: the walk goes on inside what it skips
  assert.deepStrictEqual(scanLine('path' + `_key = ${id}(x) api` + `_key=${RAND264}`), G264, 'a real key behind a call');
});

// The repair may widen nothing: a real, machine-generated secret that the rule caught before must still be
// caught. Some generators draw from an alphabet that holds `(` or `[` (a default web-framework secret key; a password manager
// with symbols), so a bare real secret CAN start with an identifier-looking run followed by `(`. Each fixture below is a
// synthetic key of that kind, placed ON one edge of the guard that reads a bare value as code: where the code charset ends,
// what may open the identifier, what counts as a quote, what ends a value. Every one must fire.
test('a real machine-generated secret on an edge of the code-value guard still fires', () => {
  // every character class of a default framework key: the key's first non-identifier character is `(`
  const django = 'k7m2q9x4' + '(' + 'v8b3n6' + '*' + 'p1r5t0w' + '#' + 'z2c4' + '!' + 'y6u8i9o3' + '^' + 'a5s7d1f' + '%' + 'g3h5j';
  const bracket = 'Qw3rT9y' + '[' + 'Zp2Lm8' + '!' + 'Vb4nC6' + '#' + 'Hj1'; // a symbol password whose first symbol is `[`
  const dashLed = 'k7m2' + '-' + 'q9x4' + '(' + 'v8b3n6*p1r5t0w#z2c4y6u8i9o3'; // `-` inside the first run
  const digitLed = '7km2q9x4' + '(' + 'v8b3n6*p1r5t0w#z2c4y6u8i9o3'; // a digit opens the run
  const angled = 'k7m2q9x4' + '<' + 'v8b3n6p1r5t0wz2c4y6u8i9o3'; // `<` that is not the start of a closing tag
  const notATag = 'k7m2q9x4v8b3n6' + '</9' + 'p1r5t0wz2c4y6u8i9o3'; // `</` that is not a closing tag
  const tagMid = 'k7m2q9x4v8b3n6' + '</a>' + 'p1r5t0wz2c4y6u8i9o3'; // a tag-shaped piece with more key after it
  // Each next value passes the code-value guard's earlier conditions and fails exactly ONE, so dropping that one condition
  // (or loosening it a notch) turns a real secret quiet and one of these goes red.
  const hyphened = 'generousBanana-operationMedia-alligators' + '(' + '1xq'; // condition 1: `-` ends the identifier run
  const wordsNoBracket = 'correctlyHorse' + 'batterystaples' + '2026'; // condition 1: no `(` or `[` at all, words with a hump
  const wordsDigitLed = '7correctHorseBatteryStaple' + '(' + '1x'; // condition 1: a digit may not open the run
  const symbolTail = 'resolveLocalStateFileForBrowserProfile' + '(' + 'a*b#c1'; // condition 2: the WHOLE value is code characters
  const noVowels = 'qwrtypklsjhg_fdszxcvbnm' + '(' + '1x'; // condition 3: vowels are scarce in a random run
  const digitsBetween = 'a1b2c3d4e5f6_g7h8i9j0k1l2' + '(' + 'm3n4'; // condition 3: no run of six word characters
  const loudCase = 'aQeWiRoTuYaSeDiFoGuHaJeKiLoZuXaCeVi' + '(' + '1x'; // condition 4: half the letters are upper case
  // condition 5: code has `_`, `.` or a camelCase hump; a passphrase of plain words joined by a bracket has none
  const passParen = 'pastel(gerbil7(unbutton(corridor';
  const passSquare = 'pastel[gerbil7[unbutton[corridor';
  // condition 5, the other side: capitals with NO hump (`[a-z][A-Z]`) are a Capitalised passphrase, not code. Loosening the
  // hump test to "any capital letter" reads this as code, so this fixture is what holds the hump test at `[a-z][A-Z]`.
  const passCaps = 'Pastel(Gerbil7(Unbutton(Corridor';
  const id = 'resolveLocalStateFileForBrowserProfileV2';
  for (const [label, line] of [
    ['a framework key, .env bare', 'SECRET' + `_KEY=${django}`],
    ['a tag-shaped piece with more key after it', 'SECRET' + `_KEY=${tagMid}`],
    ['words joined by hyphens before a bracket', 'DB' + `_PASSWORD=${hyphened}`],
    ['plain words with no bracket at all', 'DB' + `_PASSWORD=${wordsNoBracket}`],
    ['a digit opening a word-like run', 'DB' + `_PASSWORD=${wordsDigitLed}`],
    ['a word-like prefix with a symbol tail', 'DB' + `_PASSWORD=${symbolTail}`],
    ['a long run of consonants, no vowels', 'DB' + `_PASSWORD=${noVowels}`],
    ['letters and digits alternating', 'DB' + `_PASSWORD=${digitsBetween}`],
    ['a vowel-rich run of random case', 'DB' + `_PASSWORD=${loudCase}`],
    ['a passphrase of words joined by (', 'SECRET' + `_KEY=${passParen}`],
    ['a passphrase of words joined by [', 'SECRET' + `_KEY=${passSquare}`],
    ['a Capitalised passphrase of words joined by (, capitals but no camelCase hump', 'SECRET' + `_KEY=${passCaps}`],
    ['the same passphrase joined by hyphens (control)', 'SECRET' + `_KEY=${passParen.replace(/\(/g, '-')}`],
    ['the same passphrase, quoted (control)', 'SECRET' + `_KEY="${passParen}"`],
    ['a framework key, YAML bare', 'secret' + `_key: ${django}`],
    ['a framework key, quoted', 'SECRET' + `_KEY="${django}"`],
    ['a symbol password opening with a bracket, bare', 'DB' + `_PASSWORD=${bracket}`],
    ['a dash inside the first run', 'SECRET' + `_KEY=${dashLed}`],
    ['a digit opening the first run', 'SECRET' + `_KEY=${digitLed}`],
    ['a `<` that does not open a closing tag', 'SECRET' + `_KEY=${angled}`],
    ['a `</` that is not a closing tag', 'SECRET' + `_KEY=${notATag}`],
    ['a real key followed on the line by a call', 'api' + `_key=${RAND264}; init(cfg)`],
    ['a single-quoted call-shaped value', 'path' + `_key = '${id}(blob'`],
    ['a backtick-quoted call-shaped value', 'path' + `_key = \`${id}(blob\``],
  ]) assert.deepStrictEqual(scanLine(line), G264, label);
});

// A constant that NAMES an environment variable (`SECRET_ENV = 'CLOUDFLARE_…_TENANT'`) is not a secret: the value is an
// all-caps snake_case NAME, and the left side says so (`…_ENV`, `…_VAR`, `…_NAME`, `envVar`). Three conditions, all required, so the
// quiet case stays far from any real secret: a pointer-style left name, a value of word-like all-caps segments joined by `_`, AND a
// value that itself holds a secret word (a passphrase with a short token but no secret word must fire). Each
// quiet fixture below fires on the unpatched lib; each control sits ONE step outside the case and must still fire.
const ENV277 = ['CLOUDFLARE', 'R2', 'SECRET', 'ACCESS', 'KEY', 'TENANT'].join('_');
const PASSPHRASE277_R2 = ['CORRECT', 'HORSE', 'R2', 'BATTERY', 'STAPLE'].join('_'); // the same, with a short letter+digit token inside
const PASSPHRASE277 =['CORRECT', 'HORSE', 'BATTERY', 'STAPLE', '2026'].join('_'); // assembled, so the gate's own scan sees no secret-shaped literal
test('an environment-variable NAME held by a constant named for it is not a secret', () => {
  for (const [label, line] of [
    ['a quoted constant', 'SECRET' + `_ENV = '${ENV277}'`],
    ['export const, with the semicolon', 'export const SECRET' + `_ENV = '${ENV277}';`],
    ['.env, bare', 'SECRET' + `_ENV=${ENV277}`],
    ['YAML', 'secret' + `_env: ${ENV277}`],
    ['a camelCase left name', 'secret' + `EnvVar = '${ENV277}'`],
    ['a ..._Name left name', 'apiKey' + `Name = 'STRIPE_LIVE_SECRET_KEY_V2_BACKUP'`],
    ['a ..._env_name left name, a digit in a short segment', 'token' + `_env_name: 'GITHUB_APP_INSTALLATION_TOKEN_V2'`],
  ]) assert.deepStrictEqual(scanLine(line), [], label);
});

test('the pointer-name quiet case is narrow: a plain secret name, or a real secret on a pointer name, still fires', () => {
  const pointer = 'SECRET' + '_ENV';
  for (const [label, line] of [
    ['the same value on a plain secret name', 'SECRET' + `_KEY = '${ENV277}'`],
    ['a random base62 value on a pointer name', `${pointer} = '${RAND264}'`],
    ['a random base62 value on a pointer name, bare', `${pointer}=${RAND264}`],
    ['random capitals and digits with underscores, not word-like segments', `${pointer} = 'X7Q_2L9K4W_4ZP1M8V3B3Y6D5F0G_1H'`],
    ['random capitals and digits, no underscore', `${pointer} = 'Q7R2L9X4W4Z1P1M8V3B3Y6D5F0G1H2'`],
    ['a mixed-case value that only looks like a name', `${pointer} = 'Cloudflare_R2_secret_access_key_tenant'`],
    ['a name-shaped value on a password name', 'DB' + `_PASSWORD = '${PASSPHRASE277}'`],
    ['a word-like name with a lowercase tail', `${pointer} = '${ENV277}_xq7'`],
    ['a name-shaped value over the 100-character limit', `${pointer} = '${ENV277}_${ENV277}_${ENV277}'`],
    ['a five-character segment that is not a word (letters and digits)', `${pointer} = 'X7Q_L9K4W_ZP1M8V3B3Y6D5F0G_H1'`],
    ['words with no vowel', `${pointer} = 'QXZTBRNK_PLMSWRTY_HGFDSKJL_R2_KEY'`],
    ['an empty segment (a doubled underscore)', `${pointer} = 'CLOUDFLARE__R2_SECRET_ACCESS_KEY_TENANT'`],
    ['a leading underscore', `${pointer} = '_CLOUDFLARE_R2_SECRET_ACCESS_KEY_TENANT'`],
    ['a trailing underscore', `${pointer} = 'CLOUDFLARE_R2_SECRET_ACCESS_KEY_TENANT_'`],
    ['a segment that opens with a digit', `${pointer} = 'CLOUDFLARE_2R_SECRET_ACCESS_KEY_TENANT'`],
    ['a capitals passphrase with a digits-only segment', `${pointer} = '${PASSPHRASE277}'`],
    ['a capitals passphrase holding a short letter-and-digit token: its value names no secret word', `${pointer} = '${PASSPHRASE277_R2}'`],
    ['a run of short tokens, no word in it', `${pointer} = 'AB1_CD2_EF3_KEY_IJ5_KL6_MN7_OP8'`],
    ['one word among short tokens, under three quarters in words', `${pointer} = 'AB1_CD2_EF3_TOKEN_IJ5_KL6'`],
    ['words and one five-character junk token (a short token is three at most)', `${pointer} = 'CLOUDFLARE_SECRET_ACCESS_L9K4W'`],
    ['the pointer word in the middle of the left name', 'SECRET' + `_ENV_KEY = '${ENV277}'`],
    ['the pointer word at the start of the left name', 'ENV' + `_SECRET = '${ENV277}'`],
    ['words that do not pronounce: vowels under a quarter, no long consonant run',`${pointer} = 'SPQOPGJIJBD_PMGIVPJAMRW_GSWUSRLEVMJ_R2_KEY'`],
    ['words that do not pronounce: plenty of vowels, but a run of four consonants', `${pointer} = 'XFZLOUOOLB_PZTTEOIOVH_GMSHIIEART_R2_KEY'`],
  ]) assert.deepStrictEqual(scanLine(line), G264, label);
});

// GitHub's stateless App installation tokens are `ghs_APPID_JWT`, about 520 characters (the vendor's changelogs of
// 2026-10-02 and 2026-05-15, its 2026-04-24 notice and its installation-token docs, read 2026-10-04). The `_` after the app id and
// the dots of the JWT fall outside the 36-255 character class, so no provider rule matched. Every fixture is synthetic: a made-up
// app id and a generated body in the JWT's alphabet, never an issued token.
const b64url = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const draw = (n, seed) => { // a deterministic pseudo-random body in the base64url alphabet
  let s = seed >>> 0; let out = '';
  for (let i = 0; i < n; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; out += b64url[(s >>> 16) % 64]; }
  return out;
};
const jwtShape = (parts) => parts.join('.'); // header.payload.signature
const stateless = (body) => 'gh' + 's_' + '3141592' + '_' + body;
const STATELESS_RANDOM = stateless(jwtShape(['eyJ' + draw(33, 269), draw(300, 270), draw(167, 271)])); // 4 + 7 + 1 + 505 = 517
const STATELESS_FLAT = stateless(jwtShape(['eyJ' + 'A1b2'.repeat(8), 'A1b2'.repeat(75), 'A1b2'.repeat(41)])); // low entropy: the generic rule cannot save it

test('a stateless installation token is a github-token wherever it sits, and the legacy 40-character form still is', () => {
  assert.strictEqual(STATELESS_RANDOM.length, 517, 'the fixture is 517 characters long, the size of a stateless installation token');
  const legacy = 'gh' + 's_' + 'A1b2'.repeat(9);
  assert.deepStrictEqual(scanLine(`token = ${legacy}`), ['github-token'], 'legacy form, on a token line');
  for (const [label, token] of [['random body', STATELESS_RANDOM], ['low-entropy body', STATELESS_FLAT]]) {
    assert.deepStrictEqual(scanLine(`token = ${token}`), ['github-token'], `${label}, on a token line: one hit, named for the provider, not the generic rule`);
    assert.deepStrictEqual(scanLine(`x ${token} y`), ['github-token'], `${label}, bare in prose`);
    assert.deepStrictEqual(scanLine(`token = "${token}"`), ['github-token'], `${label}, quoted`);
    assert.deepStrictEqual(scanLine(`Authorization: Bearer ${token}`), ['github-token'], `${label}, in a header`);
  }
  const hits = scanText(`clean\nt = ${STATELESS_RANDOM}\n`, 'a/b.txt');
  assert.deepStrictEqual(hits.map((h) => `${h.line}:${h.pattern}`), ['2:github-token'], 'one hit, with its line');
  assert.ok(!JSON.stringify(hits).includes(STATELESS_RANDOM.slice(20, 60)), 'a hit never carries the value');
});

test('a ghs_ mention that is not a stateless token is not a hit', () => {
  for (const line of [
    'the installation token starts with ghs and an underscore, then the app id',
    'x ' + 'gh' + 's_' + '3141592' + '_ and nothing after it',
    'x ' + 'gh' + 's_' + '3141592' + '_' + 'short.body', // too short to be issued
    'x ' + 'gh' + 's_' + 'resolve_installation_token_for_the_current_application_run', // an identifier of about 60: past the legacy size, under the 100 floor
    'prefix_' + 'gh' + 's_' + '3141592' + '_' + draw(200, 273), // glued to a word character: not a key
  ]) assert.deepStrictEqual(scanLine(line).filter((n) => n === 'github-token'), [], line);
});

// The vendor's pages never say what the segment after `ghs_` is: the shape is `ghs_APPID_JWT` and its own recommended pattern
// constrains no alphabet there. So the rule asks only for `ghs_`, a run of the JWT's alphabet and a floor well above the 40-character
// legacy form, never for digits. Each of these must fire wherever it sits: a bare line and a header line are where no generic rule applies.
test('a stateless installation token fires whatever its first segment is, digits or not, even absent', () => {
  const jwtBody = jwtShape(['eyJhbGciOiJFUzI1NiJ9', draw(300, 275), draw(167, 276)]); // a short header, so the legacy 36-255 class cannot catch it by luck
  const first = [
    ['a letters-and-digits segment', 'notanumber_'],
    ['a client-id-shaped segment', 'Iv23li' + draw(14, 277).replace(/[-_]/g, 'q') + '_'],
    ['a legacy client id with a dot', 'Iv1.' + '0123456789abcdef' + '_'],
    ['no segment at all (two underscores in a row)', '_'],
    ['no segment, the JWT straight after the prefix', ''],
  ];
  for (const [label, seg] of first) {
    const token = 'gh' + 's_' + seg + jwtBody;
    assert.deepStrictEqual(scanLine(`x ${token} y`), ['github-token'], `${label}, bare in prose`);
    assert.deepStrictEqual(scanLine(`Authorization: Bearer ${token}`), ['github-token'], `${label}, in a header`);
    assert.deepStrictEqual(scanLine(`token = "${token}"`), ['github-token'], `${label}, quoted`);
    assert.deepStrictEqual(scanLine(`token = ${token}`), ['github-token'], `${label}, on a token line`);
  }
});

// The floor of the stateless alternative is held from below by the 58-character quiet fixture; this holds it from above. The
// vendor says only that a token is "about 520 characters" and varies with its data, and a JWT signed with ES256 and a small payload
// is about 120 characters after the prefix (its signature alone is 86). So a stateless token of that size must still fire: a later
// "tightening" of the floor to 200 or more would let it through on every bare and header line, with the suite otherwise green.
test('a short stateless installation token, about 120 characters after the prefix, still fires', () => {
  const body = jwtShape(['eyJhbGciOiJFUzI1NiJ9', draw(13, 278), draw(86, 279)]); // a short header, a tiny payload, an ES256-sized signature
  assert.strictEqual(body.length, 121, 'the fixture is just above the 100 floor');
  const token = 'gh' + 's_' + body;
  assert.deepStrictEqual(scanLine(`x ${token} y`), ['github-token'], 'bare in prose');
  assert.deepStrictEqual(scanLine(`Authorization: Bearer ${token}`), ['github-token'], 'in a header');
});

// The rows above hold the floor from above (a token of 121 fires) and, loosely, from below (a 58-character identifier is quiet,
// which only rules out a floor of 58 or less). These two pin the floor to the design value of 100 in both directions: a body one
// character under it is NOT a token, and one of exactly 100 is. A floor of 59 to 99 now turns the first red, 101 to 121 the second.
// The bodies are dotted, so the 36-255 base62 alternative cannot catch them by luck.
test('a ghs_ body of 99 characters is not a hit, and one of exactly 100 is: the floor is pinned from both sides', () => {
  const header = 'eyJhbGciOiJFUzI1NiJ9';
  const under = jwtShape([header, draw(13, 280), draw(64, 281)]);
  const exact = jwtShape([header, draw(13, 282), draw(65, 283)]);
  assert.strictEqual(under.length, 99, 'one under the floor');
  assert.strictEqual(exact.length, 100, 'exactly the floor');
  for (const [label, line] of [['bare in prose', (t) => `x ${t} y`], ['in a header', (t) => `Authorization: Bearer ${t}`]]) {
    assert.deepStrictEqual(scanLine(line('gh' + 's_' + under)), [], `99 characters, ${label}`);
    assert.deepStrictEqual(scanLine(line('gh' + 's_' + exact)), ['github-token'], `100 characters, ${label}`);
  }
});

// ONE MATCH MAY NEVER HIDE ANOTHER ON THE SAME LINE. Every value on a line is a
// hit of its own with its own fingerprint, so neither a failed check nor an acknowledgment of one
// value can silence a different value beside it.
test('a decoy that fails a pattern check cannot hide a real value later on the same line', () => {
  const decoy = 'sk' + '-learn-compatible-models-and-more-of-them';
  assert.deepStrictEqual(scanLine(`${decoy} ${SAMPLES['openai-style-api-key']}`), ['openai-style-api-key']);
});

test('two values of one pattern on one line are two hits with two fingerprints', () => {
  const second = 'gh' + 'p_' + 'Z9y8'.repeat(9);
  const hits = scanText(`a ${SAMPLES['github-token']} b ${second}`, 'f.txt');
  assert.strictEqual(hits.length, 2, 'acking the first value must not silence the second');
  assert.notStrictEqual(hits[0].fp, hits[1].fp);
});

test('a pattern hit does not suppress a generic hit on the same line, and two generic values are two hits', () => {
  const name = 'client' + '_secret';
  const gen = `${name} = "q7Rt2Lk9` + 'Xw4Zp1Mn8Vb3Yc6"';
  assert.deepStrictEqual(scanLine(`${SAMPLES['google-api-key']} ${gen}`).sort(), ['generic-high-entropy-assignment', 'google-api-key']);
  const gen2 = 'api' + `_token: "Hj5Kd8Pq2Ws7Vx4` + 'Nb1Mz6Rt"';
  assert.deepStrictEqual(scanLine(`${gen}; ${gen2}`), ['generic-high-entropy-assignment', 'generic-high-entropy-assignment']);
});

test('a skipped reference cannot swallow a real value joined to it by "&" (a query string)', () => {
  const real = 'api' + '_key=q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6';
  assert.deepStrictEqual(scanLine('https://x.test/p?token=$' + '{VAR}&' + real), ['generic-high-entropy-assignment']);
});

test('a value a pattern already matched is not reported a second time by the generic rule', () => {
  // the assigned value IS the pattern's match: one hit, so an ack of it covers the whole line
  assert.deepStrictEqual(scanLine('api' + `_key = "${SAMPLES['stripe-live-key']}"`), ['stripe-live-key']);
});

test('a hit carries line, pattern and fingerprint — never the value', () => {
  const hits = scanText(`clean\nx = ${SAMPLES['github-token']}\n`, 'a/b.txt');
  assert.strictEqual(hits.length, 1);
  assert.deepStrictEqual(Object.keys(hits[0]).sort(), ['fp', 'line', 'pattern']);
  assert.strictEqual(hits[0].line, 2);
  assert.match(hits[0].fp, /^[0-9a-f]{16}$/);
  assert.strictEqual(JSON.stringify(hits).includes('A1b2'), false, 'no fragment of the value may appear in a hit');
});

test('a fingerprint is stable per file, pattern and value, and differs across files', () => {
  assert.strictEqual(fingerprint('f', 'p', 'v'), fingerprint('f', 'p', 'v'));
  assert.notStrictEqual(fingerprint('f', 'p', 'v'), fingerprint('g', 'p', 'v'));
  assert.notStrictEqual(fingerprint('f', 'p', 'v'), fingerprint('f', 'p', 'w'));
});

test('scanPatch scans ADDED lines only, with new-file line numbers, including a "++" content line', () => {
  const key = SAMPLES['stripe-live-key'];
  const patch = [
    cc(0) + 'COMMIT ' + 'c'.repeat(40),
    'diff --git a/x.txt b/x.txt',
    '--- a/x.txt',
    '+++ b/x.txt',
    '@@ -3,0 +4,2 @@ context',
    '+clean',
    `+++ ${key}`, // an ADDED line whose content is "++ <key>": it reads exactly like a file header
    '@@ -9 +10,0 @@',
    `-${SAMPLES['aws-access-key-id']}`,
    'diff --git a/gone.txt b/gone.txt',
    '--- a/gone.txt',
    '+++ /dev/null',
    '',
  ].join('\n');
  const hits = scanPatch(patch);
  assert.strictEqual(hits.length, 1, 'the removed line must not count; the "++" line must');
  assert.deepStrictEqual({ file: hits[0].file, line: hits[0].line, pattern: hits[0].pattern }, { file: 'x.txt', line: 5, pattern: 'stripe-live-key' });
  assert.strictEqual(hits[0].commit, 'c'.repeat(40));
});

test('parsePushRefs reads git lines and REFUSES a malformed one', () => {
  const a = 'a'.repeat(40), z = '0'.repeat(40);
  assert.deepStrictEqual(parsePushRefs(`refs/heads/main ${a} refs/heads/main ${z}\n\n`),
    [{ localRef: 'refs/heads/main', localSha: a, remoteRef: 'refs/heads/main', remoteSha: z }]);
  assert.deepStrictEqual(parsePushRefs(''), []);
  assert.throws(() => parsePushRefs('refs/heads/main not-a-sha refs/heads/main x\n'));
  assert.throws(() => parsePushRefs('three fields only\n'));
});

test('rangeArgs: deletion skips, new branch and unknown remote scan against all remotes, else remote..local', () => {
  const a = 'a'.repeat(40), b2 = 'b'.repeat(40), z = '0'.repeat(40);
  const ref = (l, r) => ({ localRef: 'x', localSha: l, remoteRef: 'x', remoteSha: r });
  assert.strictEqual(rangeArgs(ref(z, b2), () => true), null);
  assert.deepStrictEqual(rangeArgs(ref(a, z), () => true), [a, '--not', '--remotes']);
  assert.deepStrictEqual(rangeArgs(ref(a, b2), () => false), [a, '--not', '--remotes']);
  assert.deepStrictEqual(rangeArgs(ref(a, b2), () => true), [`${b2}..${a}`]);
  // the push remote named: only its own tracking refs count as already pushed
  assert.deepStrictEqual(rangeArgs(ref(a, z), () => true, 'origin'), [a, '--not', '--remotes=origin']);
  assert.deepStrictEqual(rangeArgs(ref(a, b2), () => true, 'origin'), [`${b2}..${a}`]);
});
test('rangeArgs with bareUrl: a new branch or an unknown remote sha scans the whole range, a known one stays remote..local', () => {
  const a = 'a'.repeat(40), b2 = 'b'.repeat(40), z = '0'.repeat(40);
  const ref = (l, r) => ({ localRef: 'x', localSha: l, remoteRef: 'x', remoteSha: r });
  assert.deepStrictEqual(rangeArgs(ref(a, z), () => true, null, true), [a]);
  assert.deepStrictEqual(rangeArgs(ref(a, b2), () => false, null, true), [a]);
  assert.deepStrictEqual(rangeArgs(ref(a, b2), () => true, null, true), [`${b2}..${a}`]);
  assert.strictEqual(rangeArgs(ref(z, b2), () => true, null, true), null);
});

// ------------------------------------------------------------ SCAN COST AND ESCAPED INPUT
const BS = cc(92);

// A regex runs synchronously, so an in-process test timeout cannot interrupt a hung scan. The
// scans run in a child with a hard kill. NO WALL-CLOCK ASSERTION (a slow or loaded runner would turn it red with no code change):
// two guards that do not depend on the host's speed replace it, and the time each run took is printed as a diagnostic.
// THE DECLARED TRADE. This test used to assert a ceiling in milliseconds per shape. That
// assert is gone on purpose, and a reader of this file should see what replaced it as follows. MEASURED: the characters each regex
// call reads, as a growth ratio between N/2 and N, per shape (the work guard), and whether the scan finishes inside the child's kill
// timeout at all (the hang guard). NOT MEASURED: elapsed time of any one shape, so a slow-but-linear regression (a constant factor,
// even ten times) passes unless it nears the kill timeout; backtracking steps inside a single regex call, which the meter charges as one span,
// from the call's start to the end of its match (to the end of the line when it finds none); and any work that is not a regex call. Those last two reach only the hang guard.
//  - The hang guard: a scan of 200k characters that backtracks without bound never ends, so the child's kill timeout ends it and
//    `status === 0` fails. The timeout is LINEAR_HANG_MS, sized to end a hang and nothing else: the whole child ran in 1.1 s on the canon's
//    own windows-latest Node 22 leg (run of 677d0ac, 2026-12-20), and a loaded runner has run it past 15 s with no change of its own
//    (CoalBoard main at c513910, 2026-12-21, a red that the old 15 s clock caused). A quadratic scan of 200k characters is minutes, far past it.
//  - The work guard: every RegExp.exec call is metered by the characters it had to read (a patched RegExp.prototype.exec sees test,
//    matchAll, replace and split too), and each shape is scanned at N/2 and at N characters; linear work at most about doubles. A scan
//    loop that restarts, or re-reads the rest of the line per match, grows about 4x and is caught here, without a clock. The meter
//    sees what each exec call reads, not backtracking inside one call; that is the hang guard's job. A control proves the meter itself
//    can see a re-read: a deliberate one, which must read about 4x, so a later "tidy" of the meter's miss charge cannot go unnoticed.
//  - What stays for the hang guard ALONE: a sticky attempt's own read (a failing sticky call is charged +1, whatever it read before
//    failing, because it cannot read past its own pattern's reach), and every piece of work that is not a regex call (string loops,
//    `indexOf`, slices). A native quadratic loop of that kind is invisible to the meter and is caught only by the kill timeout.
//    Do not "fix" a shape that reads quadratic without first asking whether the meter or the lib is wrong.
// The child's clock is a hang guard, never the linearity proof (the counted ratio is that): 90 s is about 80 times the 1.1 s measured above and
// stays under the article runner's 120 s test clock, so only a hang reaches it. A time ratio stood here once, for the string loops the meter cannot
// see; a loaded runner spoils a ratio of times as it spoils a total, so it is gone. The lib's own string loops are counted by its test hooks
// (_workCountForTests: the regex-literal read and the containment search), each with a test of its own below.
const LINEAR_HANG_MS = 90000;
test('a 200k-character line dense with key-like names scans in linear work (no catastrophic backtracking)', (t) => {
  const LIB_URL = new URL('./lib/secret-scan.mjs', import.meta.url).href;
  const script = [
    `const m = await import(${JSON.stringify(LIB_URL)});`,
    'const exec = RegExp.prototype.exec;',
    'let work = 0;',
    // characters read by one call: from where it starts (lastIndex for a global or sticky regex, else 0) to the end of its match, or to
    // the end of the line when it finds none; +1 so that a call is never free. A STICKY call that fails is charged only the +1: it
    // reads from lastIndex until its pattern stops matching, not to the end of the line, so charging it the line would count a linear
    // scan as quadratic (the lib's code-value test runs once per judged value)
    'RegExp.prototype.exec = function (s) {',
    '  const str = String(s);',
    '  const from = this.global || this.sticky ? this.lastIndex : 0;',
    '  const r = exec.call(this, str);',
    '  work += Math.max(0, (r ? r.index + r[0].length : this.sticky ? from : str.length) - from) + 1;',
    '  return r;',
    '};',
    'const N = 200000;',
    'const shapes = {',
    "  slug: 'word-'.repeat(7) + 'key-',",
    "  dotted: 'seg.'.repeat(6) + 'token.',",
    "  plainDotted: 'ab.',",
    "  spacedName: 'key' + ' '.repeat(50) + ':',",
    "  minified: 'a_key=v1,',",
    "  pemWords: '-----BEGIN ' + 'AB '.repeat(20),",
    "  gitlabRun: 'gl' + 'pat-',",
    "  underscoreKeys: '_key',",
    "  dottedKeys: 'a.key',",
    "  longSnakeNoOperator: 'A_'.repeat(40) + 'SECRET_' + 'B_'.repeat(40) + ' ',",
    // the code-value guard: bare values that open like a call, one long run of identifier characters, many starts
    "  codeValueRuns: 'token=resolveStateFileForProfile(',",
    "  codeValueDots: 'token=self.state.profile.file.',",
    "  codeValueNested: 'token:token:token:token:',",
    "  codeValueOneRun: 'secret=' + 'resolveState'.repeat(20000) + '(',",
    // the most ordinary assignment line, repeated: many judged values, so the sticky code-value test runs once per value
    // (written in two pieces, so that this file holds no secret-shaped assignment for the repository's own scan to read)
    "  repeatedAssignment: 'tok' + 'en=abcdefghijklmnopqrstuvwx1 ',",
    // a reference opens each value (`$`), so each is skipped cheaply and the walk goes on inside it: many starts, one value run with no end
    "  referenceRuns: 'token=$',",
    // the stateless installation token: many starts of its prefix, and one run that never ends
    "  statelessStarts: 'gh' + 's_1_' + 'a.',",
    "  statelessOneRun: 'gh' + 's_1_' + 'a'.repeat(200000),",
    // a .netrc file, read through scanText (the .netrc rule is not on scanLine's path): each bracket opens a capture that is never closed, and a
    // keyword inside a bracket ends it, and so does the 200-character bound; a capture that read on past both to the line's end would be a quadratic inside one regex call
    "  netrcSquare: 'pass' + 'word [',",
    "  netrcAngle: 'pass' + 'word <x ',",
    "  netrcBraces: 'pass' + 'word {{ machine ',",
    "  netrcQuotes: 'login \"u pass' + 'word \"x ',",
    "  netrcBackslashes: 'pass' + 'word a' + String.fromCharCode(92) + ' ',",
    // a command that sets a variable: many starts, options that never reach a name, one name with no end
    "  commandStarts: 'setx ',",
    "  commandOptions: 'setx /m a /m ',",
    "  commandSecrets: 'ENV API_' + 'KEY ',",
    "  commandOneName: 'setenv ' + 'A_'.repeat(100000),",
    // whole texts of many lines, read together: a marker over a body that never ends, markers alone, JWK members in objects that nest and never close
    "  textMarkerBody: '-----BEGIN ' + 'PRIVATE KEY-----' + String.fromCharCode(10) + ('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo' + String.fromCharCode(10)).repeat(6000),",
    "  textMarkers: '-----BEGIN ' + 'PRIVATE KEY-----' + String.fromCharCode(10),",
    "  textMarkersOneLine: '-----BEGIN ' + 'PRIVATE KEY-----',",
    "  textObjects: '{\"d\": \"' + 'a1B2'.repeat(10) + '\",' + String.fromCharCode(10),",
    "  textMembers: '\"k\": \"' + 'a1B2'.repeat(10) + '\", \"kty\": \"oct\"' + String.fromCharCode(10),",
    "  textOpenQuotes: '\"d\"  ' + String.fromCharCode(92) + '\"',",
    '};',
    "const scan = (k, s) => (k.startsWith('netrc') ? m.scanText(s, '.netrc') : k.startsWith('text') ? m.scanText(s, 'a.txt') : m.scanLine(s));",
    'const out = {};',
    'for (const [k, unit] of Object.entries(shapes)) {',
    '  const at = (n) => { const s = unit.repeat(Math.ceil(n / unit.length)).slice(0, n); work = 0; const t0 = performance.now(); scan(k, s); return [work, performance.now() - t0]; };',
    '  const [[w1], [w2, ms]] = [at(N / 2), at(N)];',
    '  out[k] = [w1, w2, ms];',
    '}',
    // the meter's own control: a deliberate re-read of the rest of the line by a global regex that never matches, which is
    // quadratic by construction; the meter must read it as about 4x (a meter that lets a global miss through cheaply reads 2x)
    'const reread = (n) => { const s = "a".repeat(n); const re = /b/g; work = 0; for (let i = 0; i < n; i += 50) { re.lastIndex = i; re.exec(s); } return work; };',
    'out.__reread = [reread(N / 2), reread(N)];',
    'console.log(JSON.stringify(out));',
  ].join('\n');
  // Capped at 512 MiB through NODE_OPTIONS: this child builds 200,000-character lines for every shape, and the cap ends it if a shape makes it grow; the timeout bounds its time.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: LINEAR_HANG_MS, env: childEnv({ NODE_OPTIONS: '--max-old-space-size=512' }),
  });
  assert.strictEqual(r.status, 0, `every scan must finish before the hang guard (${LINEAR_HANG_MS} ms); status ${r.status}, signal ${r.signal}\n${r.stderr}`);
  const { __reread: reread, ...counts } = JSON.parse(r.stdout);
  assert.ok(reread[1] > 3 * reread[0], `the meter's own control: a deliberate re-read read ${reread[0]} characters at 100k and ${reread[1]} at 200k, which is not the ~4x growth of a quadratic read, so the meter cannot be trusted to see one`);
  t.diagnostic('ms at 200k characters, never a pass or a fail: ' + Object.entries(counts).map(([k, [, , ms]]) => `${k} ${Math.round(ms)}`).join(', '));
  for (const [shape, [half, full]] of Object.entries(counts)) {
    assert.ok(half > 0, `${shape}: the meter saw no regex call at 100k characters, so it measures nothing`);
    assert.ok(full <= 2.2 * half + 1000, `${shape}: ${half} characters read at 100k, but ${full} at 200k, more than linear growth`);
    // The meter counts how far each regex call reaches, so it sees the walk over a line, not a capture backtracking inside one call: the two
    // things that keep a .netrc capture linear, the keyword guard and the 200-character bound, are pinned by what they decide (the .netrc tests below)
  }
});

// git C-quotes a name holding special bytes. The unquoted name must fingerprint exactly like
// the same name in a tree scan, or an acknowledgment could never match it.
test('scanPatch unquotes every C escape git uses in a name, so a quoted name fingerprints like the tree', () => {
  const key = SAMPLES['stripe-live-key'];
  const cases = [
    [`"b/bel${BS}a.txt"`, `bel${cc(7)}.txt`],
    [`"b/v${BS}v${BS}b${BS}f.txt"`, `v${cc(11)}${cc(8)}${cc(12)}.txt`],
    [`"b/t${BS}t${BS}n${BS}r.txt"`, `t${cc(9)}${cc(10)}${cc(13)}.txt`],
    [`"b/q${BS}"${BS}${BS}.txt"`, `q"${BS}.txt`],
    [`"b/${BS}344${BS}275${BS}240.txt"`, `${cc(0x4f60)}.txt`], // one CJK character as three octal UTF-8 bytes
  ];
  for (const [quoted, name] of cases) {
    const patch = [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git "a/x" "b/x"', '--- /dev/null', `+++ ${quoted}`,
      '@@ -0,0 +1 @@', `+x = ${key}`, ''].join('\n');
    const hits = scanPatch(patch);
    assert.strictEqual(hits.length, 1, quoted);
    assert.strictEqual(hits[0].file, name, quoted);
    assert.strictEqual(hits[0].fp, scanText(`x = ${key}`, name)[0].fp, `${quoted}: the range fingerprint must equal the tree fingerprint`);
  }
});

// Cheap false-negative shapes.
// git writes a TAB after a `+++` path when the name holds a space, quoted or not. The headers below are REAL `git show` output,
// git 2.56.0, read on a throwaway repo this run made (`+++ b/my file.txt` then a TAB; `+++ "b/a b\"c.txt"` then a TAB; `+++ "b/a b\t"`
// then a TAB; a quoted name with no space has no TAB: `+++ "b/x\ty.txt"`). The TAB is git's separator, never part of the name.
const TAB27 = String.fromCharCode(9);
const QUOTE27 = String.fromCharCode(34);
const patchWithHeader = (diffLine, headerLine) => [
  '\0COMMIT ' + 'a'.repeat(40),
  diffLine,
  headerLine,
  '@@ -0,0 +1 @@',
  '+token ' + SAMPLES['aws-access-key-id'],
  '',
].join('\n');
test('a spaced name with git\'s trailing TAB: the hit names the real file, and its fingerprint is the ack for that name', () => {
  const hits = scanPatch(patchWithHeader('diff --git a/my file.txt b/my file.txt', '+++ b/my file.txt' + TAB27), {});
  assert.strictEqual(hits.length, 1, 'one key, one hit');
  assert.strictEqual(hits[0].file, 'my file.txt', 'the separator TAB is not part of the name');
  assert.strictEqual(hits[0].fp, fingerprint('my file.txt', 'aws-access-key-id', SAMPLES['aws-access-key-id']),
    'the fingerprint matches an acknowledgement written for the real name');
});
test('a QUOTED spaced name with the separator TAB after the closing quote comes out unquoted, not raw', () => {
  const name = 'a b' + QUOTE27 + 'c.txt';
  const hits = scanPatch(patchWithHeader('diff --git "a/a b\\"c.txt" "b/a b\\"c.txt"', '+++ "b/a b\\"c.txt"' + TAB27), {});
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].file, name, 'the quotes are git\'s C-style quoting and come off; the TAB is git\'s separator');
});
test('a name that ends in a TAB, quoted by git as \\t with the separator TAB after the quote, comes out with its TAB', () => {
  const hits = scanPatch(patchWithHeader('diff --git "a/a b\\t" "b/a b\\t"', '+++ "b/a b\\t"' + TAB27), {});
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].file, 'a b' + TAB27, 'the name\'s own TAB is kept, as git encodes it inside the quotes');
});
test('control: a quoted name with a TAB inside and no space has no separator TAB, and already comes out right', () => {
  const hits = scanPatch(patchWithHeader('diff --git "a/x\\ty.txt" "b/x\\ty.txt"', '+++ "b/x\\ty.txt"'), {});
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].file, 'x' + TAB27 + 'y.txt');
});

test('an assignment written "=>" (PHP) or ":=" (Go) is read as an assignment', () => {
  const v = 'q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6';
  assert.deepStrictEqual(scanLine(`'api` + `_key' => '${v}',`), ['generic-high-entropy-assignment']);
  assert.deepStrictEqual(scanLine(`apiKey := "${v}"`), ['generic-high-entropy-assignment']);
});

test('a provider key right after a literal backslash-n/r/t or a %XX escape is still a key', () => {
  const aws = SAMPLES['aws-access-key-id'];
  for (const pre of [`"env":"FOO=1${BS}n`, `a${BS}r`, `b${BS}t`, 'https://x.test/cb?q=token%3D', 'path%2F']) {
    assert.deepStrictEqual(scanLine(pre + aws), ['aws-access-key-id'], pre);
  }
  assert.deepStrictEqual(scanLine('xyz' + aws), [], 'a key glued to an ordinary word character is still not a key');
});

// Two valid keys written with no separator, or joined by `_` or `-`, each lose the other's boundary guard. Each key is
// assembled at run time, and the second key differs from the first, so the two hits can be told apart. One test per
// shape, so one shape's failure cannot hide the state of the others.
const GLUE_AWS_A = SAMPLES['aws-access-key-id'];
const GLUE_AWS_B = cc(65, 75, 73, 65) + 'TESTFAKEKEY00001';
const GLUE_GH_A = SAMPLES['github-token'];
const GLUE_GH_B = 'gh' + 'p_' + 'B2c3'.repeat(9);
const GLUE_G_A = SAMPLES['google-api-key'];
const GLUE_G_B = 'AI' + 'za' + 'B2c3D4e5F6'.repeat(3) + 'G7h8J';
const GLUE_SG_A = SAMPLES['sendgrid-api-key'];
const GLUE_SG_B = 'S' + 'G.' + 'Cd3'.repeat(7) + 'E' + '.' + 'Fg5h'.repeat(10) + 'KqM';
const GLUE_STRIPE_A = SAMPLES['stripe-live-key'];
const GLUE_STRIPE_B = 'sk' + '_live_' + 'B2c3'.repeat(7);
const GLUE_SHAPES = [
  ['aws back to back', GLUE_AWS_A + GLUE_AWS_B, 'aws-access-key-id'],
  ['aws joined by -', GLUE_AWS_A + '-' + GLUE_AWS_B, 'aws-access-key-id'],
  ['aws joined by _', GLUE_AWS_A + '_' + GLUE_AWS_B, 'aws-access-key-id'],
  ['github back to back', GLUE_GH_A + GLUE_GH_B, 'github-token'],
  ['github joined by -', GLUE_GH_A + '-' + GLUE_GH_B, 'github-token'],
  ['github joined by _', GLUE_GH_A + '_' + GLUE_GH_B, 'github-token'],
  ['google back to back', GLUE_G_A + GLUE_G_B, 'google-api-key'],
  ['google joined by -', GLUE_G_A + '-' + GLUE_G_B, 'google-api-key'],
  ['google joined by _', GLUE_G_A + '_' + GLUE_G_B, 'google-api-key'],
  // sendgrid and stripe-live end in `\b` and start with `L`-guarded prefixes, so a glued pair gave 0 hits before the
  // wiring: each shape below is red on the lib as it stood.
  ['sendgrid back to back', GLUE_SG_A + GLUE_SG_B, 'sendgrid-api-key'],
  ['sendgrid joined by _', GLUE_SG_A + '_' + GLUE_SG_B, 'sendgrid-api-key'],
  ['sendgrid joined by -', GLUE_SG_A + '-' + GLUE_SG_B, 'sendgrid-api-key'],
  ['stripe back to back', GLUE_STRIPE_A + GLUE_STRIPE_B, 'stripe-live-key'],
  ['stripe joined by _', GLUE_STRIPE_A + '_' + GLUE_STRIPE_B, 'stripe-live-key'],
  ['stripe joined by -', GLUE_STRIPE_A + '-' + GLUE_STRIPE_B, 'stripe-live-key'],
];
for (const [label, line, name] of GLUE_SHAPES) {
  test(`two provider keys, ${label}: both are found`, () => {
    assert.deepStrictEqual(scanLine(`v ${line} e`), [name, name]);
  });
}

// A glued RUN of three keys of one provider, back to back or joined by `_` or `-`: each key's end guard must accept the
// next key whole, even when that next key is itself followed by a third. The end guard asked the next key for a word boundary, and
// the middle key of a run is followed by a word character, so the first key was lost. Each run is red on the lib as it stood for
// sendgrid and stripe-live; aws, github classic and google found all three before.
const GLUE_AWS_C = cc(65, 75, 73, 65) + 'TESTFAKEKEY00002';
const GLUE_GH_C = 'gh' + 'p_' + 'C3d4'.repeat(9);
const GLUE_G_C = 'AI' + 'za' + 'C3d4E5f6G7'.repeat(3) + 'H8i9K';
const GLUE_SG_C = 'S' + 'G.' + 'Hi7'.repeat(7) + 'J' + '.' + 'Kl9m'.repeat(10) + 'NoP';
const GLUE_STRIPE_C = 'sk' + '_live_' + 'C3d4'.repeat(7);
const GLUE_RUNS = [
  ['aws-access-key-id', [GLUE_AWS_A, GLUE_AWS_B, GLUE_AWS_C]],
  ['github-token', [GLUE_GH_A, GLUE_GH_B, GLUE_GH_C]],
  ['google-api-key', [GLUE_G_A, GLUE_G_B, GLUE_G_C]],
  ['sendgrid-api-key', [GLUE_SG_A, GLUE_SG_B, GLUE_SG_C]],
  ['stripe-live-key', [GLUE_STRIPE_A, GLUE_STRIPE_B, GLUE_STRIPE_C]],
];
for (const [name, keys] of GLUE_RUNS) {
  for (const [label, join] of [['back to back', ''], ['joined by _', '_'], ['joined by -', '-']]) {
    test(`a glued run of three, ${name}, ${label}: three hits`, () => {
      assert.deepStrictEqual(scanLine(`v ${keys.join(join)} e`), [name, name, name]);
    });
  }
}

// A STATED LIMIT, pinned so the lib's comment and its code cannot drift apart. A github fine-grained token is `github_pat_` and
// a body of 50 to 255 word characters ending on a word boundary. A run of three tokens, back to back or joined by `_`, is longer than
// the cap, and no word boundary falls inside it, so the run reads ZERO hits. A pair fits under the cap and reads one. The `-` join is
// not pinned here: it ends the body, so a run reads one hit per key.
const GH_FINE = 'github' + '_pat_' + 'A1_b'.repeat(21); // 95 characters: 11 of prefix and an 84-character body
test('a glued RUN of three github fine-grained tokens, back to back or joined by _, reads zero hits: a stated limit', () => {
  assert.deepStrictEqual(scanLine(`v ${GH_FINE}${GH_FINE} e`), ['github-fine-grained-pat'], 'the control: a glued pair reads one hit');
  assert.deepStrictEqual(scanLine(`v ${GH_FINE}${GH_FINE}${GH_FINE} e`), [], 'a run of three, back to back: zero hits');
  assert.deepStrictEqual(scanLine(`v ${GH_FINE}_${GH_FINE}_${GH_FINE} e`), [], 'a run of three, joined by _: zero hits');
});

// A key-shaped run followed by a PREFIX of the next key, and not the whole key, is not a second key: the end guard
// accepts a next key only when it is complete. Each probe is pinned at zero hits.
const GLUE_PREFIX_PROBES = [
  ['aws run then ASIA', GLUE_AWS_A + 'ASIAN'],
  ['aws run then AKIA and a fragment', GLUE_AWS_A + 'AKIAxyz'],
  ['github run then ghp_ and a fragment', GLUE_GH_A + 'ghp_xyz'],
  ['google run then -AIza and a fragment', GLUE_G_A + '-AIzaQ1w'],
  ['sendgrid run then SG. and a fragment', GLUE_SG_A + 'SG.Q1w'],
  ['stripe run then sk_live_ and a fragment', GLUE_STRIPE_A + 'sk_live_Q1w'],
];
for (const [label, line] of GLUE_PREFIX_PROBES) {
  test(`a prefix of the next key, not the key, is not a hit: ${label}`, () => {
    assert.deepStrictEqual(scanLine(`v ${line} e`), [], label);
  });
}

test('two provider keys separated by a space stay two hits (the control)', () => {
  assert.deepStrictEqual(scanLine(`v ${GLUE_AWS_A} ${GLUE_AWS_B} e`), ['aws-access-key-id', 'aws-access-key-id']);
});

// A regex literal is not a secret: a backup script's shape, a constant on a secret name whose value is a regex.
// Built here from fragments; the literal below is this test's own, not a copy of any file.
const REGEX_LITERAL = 'const SECRET_RE = /^[A-Za-z0-9+' + cc(92) + '/]{40}=?$/i;';
test('a regex literal assigned to a secret name is not a secret, and a quoted high-entropy value beside it still hits', () => {
  const quoted = 'q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6';
  assert.deepStrictEqual(scanLine(REGEX_LITERAL), [], 'a bare regex literal on a secret name is not judged');
  assert.deepStrictEqual(scanLine(`${REGEX_LITERAL} const API_SECRET = "${quoted}";`), ['generic-high-entropy-assignment'],
    'the quoted value beside the regex still hits: a quoted value is always judged');
});

// A backup script's lines 49 and 50, byte for byte. String.raw keeps every
// backslash the file holds. Each line is a regex literal on a secret name, and the test asserts it is not a secret.
const HOUSE_BACKUP_LINE_49 = String.raw`const SECRET_RE = /^(\.credentials\.json|\.env.*|\.dev\.vars.*|\.npmrc|.*\.(pem|key|pfx|p12)|id_(rsa|ed25519|ecdsa).*)$/i;`;
const HOUSE_BACKUP_LINE_50 = String.raw`const TOKEN_RE = /gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-ant-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|pdl_(live|sdbx)_[A-Za-z0-9_]{20,}|gb_api_[A-Za-z0-9_-]{20,}|sb_(secret|publishable)_[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;`;
test('backup-script line 49, a regex literal with a group and a dot-star, is not a secret', () => {
  assert.deepStrictEqual(scanLine(HOUSE_BACKUP_LINE_49), []);
});
test('backup-script line 50, a regex literal with a class holding a space and a quantifier comma, is not a secret', () => {
  assert.deepStrictEqual(scanLine(HOUSE_BACKUP_LINE_50), []);
});
test('the two backup-script lines and a quoted high-entropy value on a secret name: exactly one hit, on line 3', () => {
  const text = [HOUSE_BACKUP_LINE_49, HOUSE_BACKUP_LINE_50, 'const CLIENT_SECRET = "' + 'q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6' + '";'].join('\n');
  assert.deepStrictEqual(scanText(text, 'house-backup.mjs').map((h) => [h.line, h.pattern]), [[3, 'generic-high-entropy-assignment']],
    'a quoted value is always judged: the widened literal rule lets no quoted string slip');
});
test('a bare value that opens with a slash but never closes as a regex literal is still judged', () => {
  assert.deepStrictEqual(scanLine('api_secret = /' + 'Q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6'), ['generic-high-entropy-assignment']);
});

// The containment rule. A generic value is dropped only when ONE provider match covers the whole value (the same text
// reported once). A provider key INSIDE a larger secret does not hide the secret: the secret reports with its own fingerprint.
test('a provider key inside a larger secret-named value gives TWO hits, the secret with a fingerprint of its own', () => {
  const key = SAMPLES['aws-access-key-id'];
  // Assembled from fragments: the literal `q7Rt2Lk9-…` on a secret name would be a secret-shaped line in this file.
  const hits = scanText('api_secret = "' + 'q7Rt2Lk9-' + key + '-Xw4Zp1Mn8Vb3"', 'f.env');
  assert.deepStrictEqual(hits.map((h) => h.pattern).sort(), ['aws-access-key-id', 'generic-high-entropy-assignment'],
    'the key is a hit, and so is the larger value it sits inside');
  assert.strictEqual(new Set(hits.map((h) => h.fp)).size, 2, 'the two hits carry two fingerprints');
});
test('a value that IS exactly a provider key gives ONE hit (the control)', () => {
  assert.deepStrictEqual(scanLine(`api_secret = "${SAMPLES['aws-access-key-id']}"`), ['aws-access-key-id']);
});

// The bound, as a COUNT. The overlap search was QUADRATIC: every generic value was compared with every provider match on its line.
// The lib counts its own units of work for the tests (see the work hook near LITERAL_SCAN_MAX): one per probe of the containment search
// (`cover`), one per character step of a regex-literal read (`literal`). A count is deterministic: no clock is read, so a shared runner
// cannot move it. A binary search makes about log2 N probes per generic value, so N values over N matches count about N log N, and a 4x step
// in N grows the count about 4.7x. A compare against every span counts N per value, so the count grows about sixteen times. The ceiling is 6: above
// the linear-log step, below the quadratic one. Each test also asserts the count is at least the number of values, so a lib that bypasses the
// counted loop cannot pass with a count of zero. The generator is seeded: no Math.random.
const COUNT_CEILING = 6;
const seededRandom = (seed) => {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
};
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const pickB62 = (rnd, n) => Array.from({ length: n }, () => B62[Math.floor(rnd() * B62.length)]).join('');
// A generated secret always holds a digit and a letter, so the generic rule can judge it (a hex-only or letter-only value is not a
// candidate, and the counts below must not depend on that).
const generatedSecret = (rnd, n) => '7q' + pickB62(rnd, n - 2);
const denseLine = (N) => {
  const rnd = seededRandom(20261027);
  const parts = [];
  for (let i = 0; i < N; i++) {
    parts.push(`token_${i} = "${generatedSecret(rnd, 24)}"`);
    parts.push(cc(65, 75, 73, 65) + pickB62(rnd, 16).replace(/[a-z]/g, (c) => c.toUpperCase()));
  }
  return parts.join(' ');
};
const countCover = (line) => { _resetWorkCountForTests(); scanLine(line); return _workCountForTests('cover'); };
test('one line with 6,000 provider keys and 6,000 secret assignments: every hit is found (c)', () => {
  const N = 6000;
  const names = scanLine(denseLine(N));
  assert.strictEqual(names.filter((n) => n === 'aws-access-key-id').length, N, 'every provider key is a hit');
  assert.strictEqual(names.filter((n) => n === 'generic-high-entropy-assignment').length, N, 'every secret assignment is a hit');
});
test('(c) the containment search does log-linear work: 6,000 values count under 6x the work of 1,500 (counted probes, no clock)', () => {
  const small = countCover(denseLine(1500));
  const big = countCover(denseLine(6000));
  assert.ok(small >= 1500, `counted probes ${small} for 1,500 values: the counter must see every value, or the work is not counted`);
  assert.ok(big >= 6000, `counted probes ${big} for 6,000 values: the counter must see every value, or the work is not counted`);
  const ratio = big / small;
  assert.ok(ratio < COUNT_CEILING, `count ratio ${ratio.toFixed(2)} (6,000: ${big}, 1,500: ${small}); the ceiling is ${COUNT_CEILING}`);
});

// A regex literal that never closes was scanned to the end of its line, and every such candidate on one line
// scanned the rest of it again: M candidates on one line cost M x N. The bound (LITERAL_SCAN_MAX) makes each read a constant. Each
// candidate opens a class `/[` and holds no `]` anywhere, so the class never closes. Generated by the seeded generator; no `]` appears
// in the source.
const neverClosingLine = (M) => {
  const rnd = seededRandom(20261028);
  const parts = [];
  for (let i = 0; i < M; i++) parts.push(`k${i}_` + 'secret = /[' + pickB62(rnd, 30));
  return parts.join(' ');
};
test('4,000 never-closing regex candidates read under 6x the literal work of 1,000 (counted steps, no clock)', () => {
  const countLiteral = (line) => { _resetWorkCountForTests(); scanLine(line); return _workCountForTests('literal'); };
  const small = countLiteral(neverClosingLine(1000));
  const big = countLiteral(neverClosingLine(4000));
  assert.ok(small >= 1000, `counted literal steps ${small} for 1,000 candidates: the counter must see every candidate`);
  assert.ok(big >= 4000, `counted literal steps ${big} for 4,000 candidates: the counter must see every candidate`);
  const ratio = big / small;
  assert.ok(ratio < COUNT_CEILING, `count ratio ${ratio.toFixed(2)} (4,000: ${big}, 1,000: ${small}); the ceiling is ${COUNT_CEILING}`);
});

// The flag run after a literal's closing slash was read with no bound, and each candidate that shares that closing slash read the
// whole run again: the work was candidates x flag-run length. A literal has at most eight distinct flags, which bounds the run. The M
// assignments below each open a class `/[`, and every one of them closes at the one `]/` followed by F flag letters. Counted steps only.
const sharedCloseLine = (M, F) => {
  const rnd = seededRandom(20261103);
  const parts = [];
  for (let i = 0; i < M; i++) parts.push(`k${i}_secret = /[` + pickB62(rnd, 30));
  return parts.join(' ') + ' ]/' + 'g'.repeat(F);
};
test('a flag run of 4,000 letters after one shared closing slash costs no more counted work than a run of 8 (counted steps, no clock)', () => {
  const countLiteral = (line) => { _resetWorkCountForTests(); scanLine(line); return _workCountForTests('literal'); };
  const short = countLiteral(sharedCloseLine(200, 8));
  const long = countLiteral(sharedCloseLine(200, 4000));
  const ratio = long / short;
  assert.ok(ratio < 1.1, `counted literal steps ${long} with a 4,000-letter flag run and ${short} with 8 (ratio ${ratio.toFixed(2)}): the flag run is read in full per candidate, with no bound`);
});
test('a literal carrying the eight distinct flags is still read whole and is not judged as a value', () => {
  assert.deepStrictEqual(scanLine('const SECRET_RE = /^[A-Za-z0-9]{40}=?$/dgimsuyv;'), []);
});

// The differential. Seeded random lines are scanned by the lib and by a brute-force reference that states the containment
// rule in its own words: a generic candidate is dropped only when one provider match covers it whole. The candidate decision is
// restated from the lib's own exported gates (below), NOT read from scanLine: scanLine applies the containment rule itself, so a
// reference built on it would agree with the old overlap rule and could never catch it.
// The reference models the rule, not the samples: a hex-only value is a candidate by the HEX KEYS rule (no dash, 32 or more characters, a name
// that says nothing of a hash, entropy of 3 or more); every left name in these lines is `api_secret`, so the name condition always holds here.
const isCandidate = (v) => v.length >= ENTROPY_MIN_LENGTH && /[0-9]/.test(v) && /[A-Za-z]/.test(v)
  && (/^[0-9a-f-]+$/i.test(v) ? !v.includes('-') && v.length >= 32 && shannon(v) >= 3 : shannon(v) >= ENTROPY_THRESHOLD);
// The provider keys only: a private-key container is a marker of a file's kind, with spaces, quotes or brackets around it, and has its own table (THE CLASS, below).
const CONTAINER_SAMPLES = new Set(['putty-private-key', 'ssh2-private-key', 'age-secret-key', 'jwk-private-key', 'signify-secret-key', 'bip32-private-key', 'nostr-secret-key', 'wireguard-private-key', 'gnupg-private-key', 'private-key-pem-base64', 'pkcs12-key-store-base64']);
const KEYS = [...Object.entries(SAMPLES).filter(([n, k]) => !k.includes('BEGIN') && !CONTAINER_SAMPLES.has(n)).map(([, k]) => k), GLUE_AWS_B, GLUE_GH_B, GLUE_G_B, GLUE_SG_B, GLUE_STRIPE_B];
function randomLine(rnd) {
  const pieces = [];
  let contains = 0;
  for (let p = 0, count = 1 + Math.floor(rnd() * 5); p < count; p++) {
    const key = KEYS[Math.floor(rnd() * KEYS.length)];
    const kind = Math.floor(rnd() * 4);
    if (kind === 0) pieces.push({ text: key });
    else if (kind === 1) { const v = generatedSecret(rnd, 24); pieces.push({ text: `db_secret = "${v}"`, value: v }); }
    else if (kind === 2) {
      const v = generatedSecret(rnd, 8) + '-' + key + '-' + generatedSecret(rnd, 8);
      contains++;
      pieces.push({ text: `api_secret = "${v}"`, value: v });
    } else pieces.push({ text: `api_secret = "${key}"`, value: key });
  }
  return { line: pieces.map((pc) => pc.text).join(' ; '), pieces, contains };
}
function referenceHits(line, pieces, file) {
  const spans = [];
  const hits = [];
  for (const p of PATTERNS) {
    for (const m of line.matchAll(new RegExp(p.re.source, `${p.re.flags}g`))) {
      if (p.check && !p.check(m[0])) continue;
      hits.push([p.name, m[0]]);
      spans.push([m.index, m.index + m[0].length]);
    }
  }
  let offset = 0;
  for (const pc of pieces) {
    if (pc.value !== undefined && isCandidate(pc.value)) {
      const start = offset + pc.text.indexOf(pc.value);
      const end = start + pc.value.length;
      if (!spans.some(([s, e]) => s <= start && end <= e)) hits.push(['generic-high-entropy-assignment', pc.value]);
    }
    offset += pc.text.length + ' ; '.length;
  }
  return hits.map(([name, value]) => `${name} ${fingerprint(file, name, value)}`).sort();
}
test('the scanner agrees with a brute-force reference of the containment rule on 400 seeded random lines (c)', () => {
  const rnd = seededRandom(20261027);
  let containCases = 0;
  for (let i = 0; i < 400; i++) {
    const { line, pieces, contains } = randomLine(rnd);
    containCases += contains;
    const got = scanText(line, 'diff.env').map((h) => `${h.pattern} ${h.fp}`).sort();
    assert.deepStrictEqual(got, referenceHits(line, pieces, 'diff.env'), `line ${i}: ${line}`);
  }
  assert.ok(containCases > 50, `non-vacuity: the seeded lines hold containment cases (got ${containCases})`);
});

// Real git from here on: throwaway repos under the OS temp dir, every delete path-asserted.
const GITCFG = ['-c', 'user.name=scan-test', '-c', 'user.email=scan-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false',
  '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false'];
const ZERO40 = '0'.repeat(40);
// THE SANDBOX. The fixtures must not depend on the developer's own machine: every fixture repository lives in ONE sandbox of
// this test's own, and the developer's global git configuration (a hooks path, a signing rule, a template directory) never applies to
// a fixture call. The named-keys environment below closes the inherited-environment half; the sandbox closes the configuration half.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-sandbox-'));
const MADE = [SANDBOX]; // every folder this file makes under the temp folder, removed by the one hook below even where a failed assertion skipped a test's own removal
// Teardown of a tree git children just used: on Windows a git.exe that outlives its launcher by a few seconds still holds the tree, and one plain rmSync
// answers EBUSY, EPERM or ENOTEMPTY, failing the test for a reason that is not the test's (measured on Windows: a loop of fresh calls clears it, the
// retry options of a single call do not). A tree still held past the budget throws: a real leak stays loud.
function removeTree(dir, budgetMs = 30000) {
  const until = Date.now() + budgetMs;
  for (;;) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (e) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e && e.code) || Date.now() >= until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
// Every removal is attempted and a failed one (or a folder outside the temp folder, which is never removed) is thrown at the end, so one folder that cannot be removed does not leave the others behind.
after(() => {
  const errors = [];
  for (const dir of MADE) {
    try {
      if (!path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('refusing to delete outside the temp dir: ' + dir);
      removeTree(dir);
    } catch (e) { errors.push(e); }
  }
  if (errors.length) throw new AggregateError(errors, `could not remove ${errors.length} scratch folder(s)`);
});
// A git hook runs with GIT_DIR, GIT_INDEX_FILE and friends set; a fixture that inherited them would act on the repository the
// hook runs for. So a fixture git call is handed an environment BUILT FROM NAMES, never a copy of the process's own: nothing the process
// inherited (a GIT_ name, a token, a proxy setting) can reach it, because only the keys written out below exist in it. They are the sandbox
// in place of the box (TEMP, TMP, TMPDIR, HOME, USERPROFILE and XDG_CONFIG_HOME point at it, so the global git config is the sandbox's own
// and holds none), the names git and node need to start (PATH everywhere; SystemRoot, windir, ComSpec and PATHEXT on Windows, where they
// are read by name and are undefined, so left out of the child's environment, elsewhere), and the one GIT_ name set, GIT_CONFIG_NOSYSTEM,
// which turns the system config off. The flock allows that name, GIT_TERMINAL_PROMPT and GIT_CEILING_DIRECTORIES in a child git
// environment and refuses every other (assertGitEnv).
const gitEnv = () => ({
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
  TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX, HOME: SANDBOX, USERPROFILE: SANDBOX, XDG_CONFIG_HOME: SANDBOX,
  GIT_CONFIG_NOSYSTEM: '1',
});
// The environment of a child this file starts beside git: the names it needs to start, and HOME, USERPROFILE and XDG_CONFIG_HOME pointed at
// the sandbox. Without the three home keys a child's os.homedir() falls back to the OS profile path, outside the sandbox (the witness below).
// TEMP, TMP and TMPDIR point at the sandbox too, so a child's temporary files stay in it, never loose in the box's temp folder.
// Extra keys are named by the caller.
const childEnv = (extra = {}) => ({
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir,
  HOME: SANDBOX, USERPROFILE: SANDBOX, XDG_CONFIG_HOME: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX,
  ...extra,
});
// The same sandbox environment for a call whose exit status is the answer (execFileSync throws on a non-zero exit, so gitAt cannot give it).
const gitStatus = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, env: gitEnv() });
// A spawn that never ran answers status null, and null is not 0, so "non-zero" proved nothing: an assertion on status alone passes when the call never ran. The decoy checks below
// require the exact answer of `git rev-parse --verify -q HEAD` in an empty repository, exit 1 (measured on Windows and POSIX), from a call that completed.
const assertEmptyHead = (r, why) => {
  assert.strictEqual(r.error, undefined, `${why}: the git call did not run (${r.error && r.error.code})`);
  assert.strictEqual(r.signal, null, `${why}: the git call was killed (${r.signal})`);
  assert.strictEqual(r.status, 1, `${why}: rev-parse answered ${r.status}, not the 1 of an empty repository`);
};
const gitAt = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() });
// Two spellings of one directory are one directory: macOS answers /private/var/... for a temp root spelled /var/..., and the Windows runner's
// temp root is an 8.3 short name (RUNNER~1) that git answers in its long form. So a path git printed is compared with a path this test built
// by real path, the native form (fs.realpathSync does not expand an 8.3 name), both sides. An unresolvable path throws: it fails closed.
const sameDir = (a, b) => fs.realpathSync.native(a) === fs.realpathSync.native(b);
// The 8.3 short form of an existing path, or null where there is none to find: another OS, or a volume that makes no short names. cmd.exe
// is asked through a script FILE of the sandbox, never an inline command line, whose quoting would change the path.
let shortSeq = 0;
// The absolute path of cmd.exe where the system folder is known: a bare name resolves from the working folder first, so a planted file there would run instead.
const CMD = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'cmd.exe') : 'cmd.exe';
// null means ONLY "this volume makes no short name for p"; a cmd call that fails (cannot start, times out, exits non-zero, prints nothing)
// THROWS, so a broken helper errors the test instead of reading as the visible skip. `cmd` is a seam for the test of exactly that.
function shortForm(p, cmd = CMD) {
  if (process.platform !== 'win32') return null;
  const script = path.join(SANDBOX, `short-name-${++shortSeq}.cmd`);
  fs.writeFileSync(script, ['@echo off', `for %%I in ("${p}") do @echo %%~sI`, ''].join(cc(13, 10)));
  try {
    // NODE_OPTIONS is for the seam: the test of a failed call hands in process.execPath, a node child this fixed argv cannot cap.
    const r = spawnSync(cmd, ['/d', '/c', script], {
      encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: childEnv({ ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT, TEMP: SANDBOX, TMP: SANDBOX, NODE_OPTIONS: '--max-old-space-size=64' }),
    });
    if (r.error) throw new Error(`shortForm: the cmd call did not run (${r.error.code || r.error.message})`, { cause: r.error });
    if (r.status !== 0) throw new Error(`shortForm: the cmd call exited ${r.status}`);
    const short = r.stdout.trim();
    if (short === '') throw new Error('shortForm: the cmd call printed nothing, so there is no answer to read');
    return short.includes('~') && short.toLowerCase() !== p.toLowerCase() ? short : null;
  } finally { fs.rmSync(script, { force: true }); }
}
// The flock's reading of a child git environment: exactly these three GIT_ names may appear in it, and every other GIT_ name is refused
// (each of the three only narrows git; none can aim it at another repository or another configuration).
const GIT_NAMES_ALLOWED = ['GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'GIT_CEILING_DIRECTORIES'];
function assertGitEnv(env, what) {
  assert.strictEqual(env.GIT_CONFIG_NOSYSTEM, '1', `${what}: the system configuration is off`);
  const extra = Object.keys(env).filter((k) => /^GIT_/i.test(k) && !GIT_NAMES_ALLOWED.includes(k.toUpperCase()));
  assert.deepStrictEqual(extra, [], `${what}: no GIT_ name beyond ${GIT_NAMES_ALLOWED.join(', ')}`);
}
function inTemp(fn) {
  const root = fs.mkdtempSync(path.join(SANDBOX, 'secret-scan-test-'));
  try { return fn(root); } finally {
    assert.ok(path.resolve(root).startsWith(path.resolve(SANDBOX) + path.sep) && path.basename(root).startsWith('secret-scan-test-'),
      'refusing to delete outside the sandbox');
    removeTree(root);
  }
}
function repoIn(root, name, { bare = false } = {}) {
  const d = path.join(root, name);
  fs.mkdirSync(d);
  gitAt(d)(['init', '-q', ...(bare ? ['--bare'] : ['-b', 'main'])]);
  return d;
}
const run = (d, args) => gitAt(d)([...GITCFG, ...args]);
function commitIn(d, files, msg = 'c') {
  for (const [f, c] of Object.entries(files)) {
    const p = path.join(d, f);
    if (c === null) fs.rmSync(p);
    else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }
  }
  run(d, ['add', '-A']);
  run(d, ['commit', '-q', '--allow-empty', '-m', msg]);
  return run(d, ['rev-parse', 'HEAD']).trim();
}
const refLine = (local, remote, ref = 'refs/heads/main') => `${ref} ${local} ${ref} ${remote}\n`;
const where = (hits) => hits.map((h) => `${h.kind}:${h.file}:${h.pattern}`).sort();

// The break sites a room filed against the canon (SS45 to SS81): at each one the scanner catches the input, and a test here fails when that catch is
// removed (a mutant scanner broken at the site passed the whole file before these). Every value is made up and joined at run time from parts.
const BRK_J = (...p) => p.join('');
const BRK_AWS = BRK_J('AK', 'IA') + BRK_J('Q7XZ', '3M9R', 'TB2H', '5KLP');
const BRK_GENERIC = 'api_' + 'secret = ' + BRK_J('Zq7Kx', '3Mr9T', 'bV2hW', '5nLpY', '8cFdG', '4sJe6') + '\n';
const BRK_GITLAB = BRK_J('gl', 'pat-') + BRK_J('abcdEFGH', 'ijklMNOP', 'qrstUV12', '34567890');
const BRK_OPENAI = BRK_J('s', 'k-') + BRK_J('A1b2C3d4E5', 'f6G7h8I9j0', 'K1l2M3n4O5', 'p6Q7r8S9t0');
const brkLe16 = (t) => Buffer.from(t, 'utf16le');
const brkBe16 = (t) => Buffer.from(t, 'utf16le').swap16();
const brkU32 = (t, le) => { const c = Array.from(t).map((x) => x.codePointAt(0)); const o = Buffer.alloc(c.length * 4); c.forEach((cp, i) => (le ? o.writeUInt32LE(cp, i * 4) : o.writeUInt32BE(cp, i * 4))); return o; };
const BRK_M16LE = Buffer.from([0xff, 0xfe]);
const BRK_CYRILLIC = '\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f';
const brkAt = (hits) => hits.map((h) => h.pattern + '@' + h.line);
const brkWide = (bytes) => ({ kinds: scanLib.wideKinds(bytes), hits: brkAt(scanLib.scanBytes(bytes, 'f.txt')) });

test('the break sites in byte reading: each input below is caught, and caught as the kind of text it is', () => {
  const GEN = 'generic-high-entropy-assignment@1';
  // SS45: the NUL-removed second reading of a UTF-8 line inside marked UTF-16 bytes
  assert.deepStrictEqual(brkWide(Buffer.concat([BRK_M16LE, Buffer.from('aws = ' + BRK_AWS.split('').join('\0') + '\n', 'utf8')])), { kinds: ['utf16'], hits: ['aws-access-key-id@1'] }, 'SS45');
  // SS46: the UTF-32BE mark decides, though the NULs balance
  assert.deepStrictEqual(brkWide(Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), brkU32(BRK_GENERIC, false), brkU32('x'.repeat(BRK_GENERIC.length - 1) + '\n', true)])), { kinds: ['utf32'], hits: [GEN] }, 'SS46');
  // SS47: the UTF-16BE mark decides, though the NULs balance
  const ss47 = brkWide(Buffer.concat([Buffer.from([0xfe, 0xff]), brkBe16(BRK_GENERIC), brkLe16(BRK_GENERIC)]));
  assert.deepStrictEqual(ss47.kinds, ['utf16'], 'SS47');
  assert.ok(ss47.hits.includes(GEN), 'SS47: ' + ss47.hits);
  // SS48: no mark, NULs on the high bytes six times as often as on the low ones: the skew floor is 4
  assert.deepStrictEqual(brkWide(brkLe16('\u0100'.repeat(40) + BRK_GENERIC + 'k'.repeat(240 - BRK_GENERIC.length))), { kinds: ['utf16'], hits: [GEN] }, 'SS48');
  // SS49: no mark, 14 NULs (an ASCII run and ten Cyrillic letters): the NUL floor is 12
  const ss49 = brkWide(brkLe16('pwd=a1B2c3D4e5' + BRK_CYRILLIC + '\n'));
  assert.deepStrictEqual(ss49.kinds, ['utf16'], 'SS49');
  assert.ok(ss49.hits.length > 0 && ss49.hits.every((h) => h === GEN), 'SS49: ' + ss49.hits);
  // SS50: UTF-32 one stray byte off its alignment
  assert.deepStrictEqual(brkWide(Buffer.concat([Buffer.from([0x41]), brkU32(BRK_GENERIC, true)])), { kinds: ['utf32'], hits: [GEN] }, 'SS50');
  // SS55: a character whose low byte is 0x0A is not a line end: the key is on line 2
  assert.deepStrictEqual(brkWide(Buffer.concat([BRK_M16LE, brkLe16('\u010a\naws = ' + BRK_AWS + '\n')])), { kinds: ['utf16'], hits: ['aws-access-key-id@2'] }, 'SS55');
  // SS56: binary bytes, then a plain sk- key spelled in UTF-16LE (not only the sk-proj- form)
  const noise56 = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i % 7 === 0 ? 0 : ((i * 37 + 11) % 255) + 1)));
  assert.deepStrictEqual(brkWide(Buffer.concat([noise56, brkLe16(' ' + BRK_OPENAI + '\n')])), { kinds: [], hits: ['openai-style-api-key@15'] }, 'SS56');
  // SS59, the safe direction: a spelled key glued to a letter before it is refused, as anywhere
  const noise59 = Buffer.from(Array.from({ length: 4000 }, (_, i) => ((i * 37 + 11) % 251 === 0 ? 0 : (i * 37 + 11) % 256)));
  assert.deepStrictEqual(brkWide(Buffer.concat([noise59, Buffer.from([1]), brkLe16('x' + BRK_AWS + '\n')])), { kinds: [], hits: [] }, 'SS59');
});

test('the break site at the spelled window end (SS58): a spelled key cut by the first window keeps the fingerprint it has alone', () => {
  const key = BRK_GITLAB + 'a'.repeat(9000);
  const small = scanLib.spelledHits(brkLe16(' ' + key + '\n'), 'f.txt');
  const big = scanLib.spelledHits(Buffer.concat([brkLe16('f'.repeat(523500)), brkLe16(' ' + key + '\n')]), 'f.txt');
  assert.deepStrictEqual([brkAt(small), brkAt(big)], [['gitlab-pat@1'], ['gitlab-pat@1']]);
  assert.strictEqual(big[0].fp, small[0].fp, 'the key across the window end is read whole');
});

test('the break sites in the push scan (SS60, SS65, SS73, SS81): each catch holds', () => {
  inTemp((root) => {
    // SS60: a hunk appended to a marked UTF-16LE file is read through the committed mark
    const a = repoIn(root, 'marked');
    const a1 = commitIn(a, { 'w.txt': Buffer.concat([BRK_M16LE, brkLe16('first line\n')]) });
    fs.appendFileSync(path.join(a, 'w.txt'), brkLe16('key=a1B2c3' + BRK_CYRILLIC + '\u0420\u0421\u0422\u0423\n'));
    const a2 = commitIn(a, {});
    const ss60 = scanPushed(refLine(a2, a1), gitBytesAt(a), { remote: null }).hits;
    assert.ok(ss60.some((h) => h.kind === 'diff' && h.file === 'w.txt' && h.line === 2 && h.pattern === 'generic-high-entropy-assignment'), 'SS60: ' + JSON.stringify(ss60.map((h) => h.pattern + '@' + h.line)));
    // SS65: a remote sha that is not a sha is refused, never read as a new branch
    const b = repoIn(root, 'refs');
    const b1 = commitIn(b, { 'leak.txt': 'aws = ' + BRK_AWS + '\n' });
    assert.throws(() => scanPushed('refs/heads/x ' + b1 + ' refs/heads/x not-a-sha\n', gitBytesAt(b), { remote: null }), /malformed pre-push ref line/, 'SS65');
    // SS73: a merge whose key commit sits only under a stale remote-tracking ref is read by its first-parent diff
    const c = repoIn(root, 'merge');
    commitIn(c, { 'a.txt': 'base\n' });
    run(c, ['checkout', '-q', '-b', 'feature']);
    const k = commitIn(c, { 'leak.txt': 'aws = ' + BRK_AWS + '\n' }, 'key');
    run(c, ['update-ref', 'refs/remotes/origin/feature', k]);
    run(c, ['checkout', '-q', 'main']);
    commitIn(c, { 'b.txt': 'other\n' }, 'other');
    run(c, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature']);
    const m = run(c, ['rev-parse', 'HEAD']).trim();
    assert.deepStrictEqual(where(scanPushed('refs/heads/y ' + m + ' refs/heads/y ' + ZERO40 + '\n', gitBytesAt(c), { remote: null }).hits), ['diff:leak.txt:aws-access-key-id'], 'SS73');
    // SS81: the same key in a commit message and in a file named commit-message has two fingerprints
    const d = repoIn(root, 'message');
    fs.writeFileSync(path.join(d, 'commit-message'), 'aws = ' + BRK_AWS + '\n');
    run(d, ['add', '-A']);
    run(d, ['commit', '-q', '-m', 'note ' + BRK_AWS]);
    const hits = scanPushed(refLine(run(d, ['rev-parse', 'HEAD']).trim(), ZERO40), gitBytesAt(d), { remote: null }).hits;
    const file = hits.find((h) => h.kind === 'diff'), msg = hits.find((h) => h.kind === 'message');
    assert.ok(file && msg, 'SS81: both hits');
    assert.notStrictEqual(file.fp, msg.fp, 'SS81: a message is never named as a file of that name');
  });
});

test('the break sites past the wide-text bound (SS61, SS80): a marked file too large to decode is reported in the push, with the tree scan\'s fingerprint', () => {
  inTemp((root) => {
    const lines = (n) => brkLe16('a'.repeat(17) + '\n').toString('latin1').repeat(n);
    // SS61: no final newline; the push names the file with the fingerprint the tree scan gives it
    const a = repoIn(root, 'nonl');
    const big = Buffer.concat([BRK_M16LE, Buffer.from(lines(260000), 'latin1'), brkLe16('abc')]);
    const a1 = commitIn(a, { 'big.txt': big });
    const push = scanPushed(refLine(a1, ZERO40), gitBytesAt(a), { remote: null }).hits.filter((h) => h.pattern === scanLib.WIDE_TOO_LARGE);
    const tree = scanLib.scanBytes(big, 'big.txt').filter((h) => h.pattern === scanLib.WIDE_TOO_LARGE);
    assert.strictEqual(push.length, 1, 'SS61: one push hit');
    assert.strictEqual(push[0].fp, tree[0].fp, 'SS61: the push and the tree name the file alike');
    // SS80: a clean line appended to a marked file past the bound is not decoded: it is reported as too large, never read as clean
    const b = repoIn(root, 'append');
    const b1 = commitIn(b, { 'big.txt': Buffer.concat([BRK_M16LE, Buffer.from(lines(260000), 'latin1')]) });
    fs.appendFileSync(path.join(b, 'big.txt'), brkLe16('b'.repeat(17) + '\n'));
    const b2 = commitIn(b, {});
    assert.deepStrictEqual(scanPushed(refLine(b2, b1), gitBytesAt(b), { remote: null }).hits.map((h) => h.pattern + '@' + h.file + ':' + h.line), [scanLib.WIDE_TOO_LARGE + '@big.txt:260001'], 'SS80');
  });
});

// A git hook runs with GIT_DIR, GIT_INDEX_FILE and friends set, and node inherits them. A fixture git call that
// inherited them would act on the repository the hook runs for, not on the throwaway one: this suite would read (and, for
// init/add/commit, WRITE) the wrong repository. The plant below is process-wide for the length of this one synchronous test.
test('a GIT_DIR and GIT_INDEX_FILE a hook inherited are dropped: every fixture git call acts on its own repository', () => {
  inTemp((root) => {
    const decoy = repoIn(root, 'decoy');
    const planted = { GIT_DIR: path.join(decoy, '.git'), GIT_INDEX_FILE: path.join(decoy, '.git', 'index') };
    const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
    Object.assign(process.env, planted);
    let own;
    try {
      const d = repoIn(root, 'own');
      own = commitIn(d, { 'a.txt': 'hello\n' }, 'in the fixture');
      const view = shortForm(d) ?? d; // the fixture as the Windows runner spells it (a short name); git answers in the long form
      assert.ok(sameDir(gitAt(view)(['rev-parse', '--show-toplevel']).trim(), view), 'the fixture call must resolve the fixture repository');
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    assert.match(own, /^[0-9a-f]{40}$/, 'the commit must land in the fixture repository');
    assertEmptyHead(gitStatus(decoy, ['rev-parse', '--verify', '-q', 'HEAD']), 'the decoy repository must stay empty: a commit in it means a fixture call followed GIT_DIR');
    // The witness that no GIT_DIR from the process environment reaches a status call: ask the decoy for its HEAD while a GIT_DIR naming the
    // fixture, which has a commit, is planted. A call that inherited the process's environment would read the fixture's HEAD (exit 0); one built
    // from named keys has no GIT_DIR, reads the decoy, which is empty, and fails. The positive control comes first, through the CLI flag so the
    // environment stays clean: the path being planted really names a repository with a commit, or the witness below proves nothing.
    const aimed = { GIT_DIR: path.join(root, 'own', '.git') };
    assert.strictEqual(gitStatus(decoy, ['--git-dir', aimed.GIT_DIR, 'rev-parse', '--verify', '-q', 'HEAD']).status, 0, 'the planted GIT_DIR names a repository with a commit');
    const aimedSaved = Object.fromEntries(Object.keys(aimed).map((k) => [k, process.env[k]]));
    Object.assign(process.env, aimed);
    let decoyHead;
    try {
      decoyHead = gitStatus(decoy, ['rev-parse', '--verify', '-q', 'HEAD']);
    } finally {
      for (const [k, v] of Object.entries(aimedSaved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    assertEmptyHead(decoyHead, 'the decoy call reads the decoy, not the repository a planted GIT_DIR names: no GIT_DIR from the process environment reached it');
    assertGitEnv(gitEnv(), 'a fixture call');
  });
});

test('sameDir: a directory is itself however it is spelled, two directories are never one, and a path that does not resolve fails closed', () => {
  inTemp((root) => {
    const d = repoIn(root, 'own');
    const other = repoIn(root, 'other');
    assert.ok(sameDir(d, d));
    assert.ok(sameDir(d, path.join(d, '..', 'own')), 'a detour through its parent is the same directory');
    assert.ok(!sameDir(d, other));
    fs.mkdirSync(path.join(root, 'elsewhere', 'own'), { recursive: true });
    assert.ok(!sameDir(d, path.join(root, 'elsewhere', 'own')), 'the same base name under another parent is another directory');
    assert.throws(() => sameDir(d, path.join(d, 'not-there')), (e) => e.code === 'ENOENT');
    assert.throws(() => sameDir(path.join(d, 'not-there'), d), (e) => e.code === 'ENOENT');
  });
});

// The macOS leg in miniature (a temp root spelled through a link, /var for /private/var), run wherever a link can be made. Skipped
// visibly where it cannot; the whole test is the gated leg, and the unconditional legs are the test above.
test('sameDir: a link and its target are one directory, though their paths differ, and git\'s answer from inside the link is that directory (the macOS leg)', (t) => {
  inTemp((root) => {
    const d = repoIn(root, 'own');
    const link = path.join(root, 'link-to-own');
    try { fs.symlinkSync(d, link, 'junction'); } catch (err) { t.skip(`cannot make a link here (${err.code})`); return; }
    try {
      assert.notStrictEqual(path.resolve(link), path.resolve(d), 'control: as paths the two spellings differ');
      assert.ok(sameDir(link, d));
      assert.ok(sameDir(d, link), 'in either order');
      const top = gitAt(link)(['rev-parse', '--show-toplevel']).trim();
      assert.ok(sameDir(top, link) && sameDir(link, top) && sameDir(top, d), 'git answered the directory the link points to');
    } finally { fs.rmSync(link, { force: true }); }
  });
});

// The Windows leg itself: the runner's temp root is an 8.3 short name and git answers in the long form. A volume that makes short
// names (this box's does, probed) reproduces it; elsewhere the test is skipped visibly and a carrier's Windows CI is the proof.
test('a repository reached by its 8.3 short name is the directory git reports: real paths are compared, not spellings (the Windows runner)', (t) => {
  inTemp((root) => {
    const d = repoIn(root, 'a-repository-folder-with-a-long-name');
    const short = shortForm(d);
    if (short === null) { t.skip('this platform or volume makes no 8.3 short names; a carrier\'s Windows CI is the proof there'); return; }
    assert.notStrictEqual(path.resolve(short), path.resolve(d), 'control: as paths the short and the long spelling differ');
    const top = gitAt(short)(['rev-parse', '--show-toplevel']).trim();
    assert.ok(sameDir(top, short), 'git\'s answer and the short spelling are one directory');
    assert.ok(sameDir(short, top), 'in either order');
    assert.ok(sameDir(short, d));
  });
});

// shortForm's two outcomes stay apart: null = this volume makes no short name (a visible, named skip in the caller), a throw = the cmd call
// itself failed (the test errors, so a broken helper is never read as a skip). The second argument is the cmd program, a seam for this test.
test('shortForm: a failed cmd call throws, and is not the null that means "no 8.3 names on this volume" (the Windows runner)', (t) => {
  if (process.platform !== 'win32') { t.skip('shortForm only asks cmd.exe on Windows; elsewhere it answers null by design'); return; }
  assert.throws(() => shortForm(SANDBOX, path.join(SANDBOX, 'no-such-cmd.exe')), /shortForm/, 'a cmd program that cannot start is a spawn error');
  assert.throws(() => shortForm(SANDBOX, process.execPath), /shortForm/, 'a cmd program that exits non-zero is a failed call (node refuses the cmd flags with a non-zero status)');
  // a wildcard that matches no file makes the real cmd loop run zero times: it exits 0 and prints nothing, the empty answer that must throw, not read as "no short name"
  assert.throws(() => shortForm(path.join(SANDBOX, 'no-such-file-*')), /shortForm: the cmd call printed nothing/, 'a cmd call that exits 0 and prints nothing is a failed call');
  const live = shortForm(SANDBOX);
  assert.ok(live === null || (typeof live === 'string' && live.includes('~')), 'control: the real cmd call answers a short name or null, and does not throw');
});

test('a fixture call is handed GIT_CONFIG_NOSYSTEM and no other GIT_ name beyond the three the flock allows, whatever the process inherited', () => {
  const planted = {
    GIT_SSH_COMMAND: 'planted', GIT_ALTERNATE_OBJECT_DIRECTORIES: 'planted', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: 'planted', GIT_CONFIG_GLOBAL: 'planted', git_template_dir: 'planted', GIT_CONFIG_NOSYSTEM: '0',
    SCAN_TEST_PLANTED_MARKER: 'planted', // not a GIT_ name: a copy of the process's own environment, filtered or not, would carry it
  };
  const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
  Object.assign(process.env, planted);
  try {
    const env = gitEnv();
    assertGitEnv(env, 'a fixture call');
    assert.ok(!Object.values(env).includes('planted'), 'no planted value reaches the call');
    assert.ok(!('SCAN_TEST_PLANTED_MARKER' in env), 'the environment is built from named keys: a name the process merely inherited is not in it');
    assert.ok(!Object.values(env).includes('undefined'), 'a name that is unset here is left out, never the string "undefined"');
    assert.strictEqual(env.PATH, process.env.PATH, 'PATH, which git and node need to start, is carried by name');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// The named-keys environment reads a name that this OS may not have (SystemRoot on Linux). The claim in gitEnv's comment is that such a key is
// left out of the child's environment and never becomes the string "undefined"; this proves it of the node running the suite, through a real child.
// This child and the next are capped at 64 MiB in argv: each prints one value and allocates nothing of its own, and the cap ends one that grows.
// Their 15 s clock is a hang guard, never the proof: each child is one `node -p` start, measured at 109 to 160 ms (median 135 ms, n = 7, this
// Windows box, 2026-12-21), so the clock sits about 100 times above it and only a child that never ends reaches it.
test('a named environment key whose value is undefined is left out of a child\'s environment, never passed as the string "undefined"', () => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=64', '-p', "'SCAN_TEST_UNSET' in process.env"], {
    encoding: 'utf8', timeout: 15000, env: childEnv({ SCAN_TEST_UNSET: undefined }),
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'false');
});

// The witness for the child environment. A child started with the environment the call sites build must resolve its home inside the
// sandbox. Without HOME, USERPROFILE and XDG_CONFIG_HOME a child's os.homedir() falls back to the OS profile path, outside the sandbox.
test('a child started with the call sites\' environment resolves its home inside the sandbox, never the OS profile', () => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=64', '-p', "require('os').homedir()"], { encoding: 'utf8', timeout: 15000, env: childEnv() });
  assert.strictEqual(r.status, 0, r.stderr);
  const home = r.stdout.trim();
  assert.ok(path.resolve(home) === path.resolve(SANDBOX) || path.resolve(home).startsWith(path.resolve(SANDBOX) + path.sep), `the child's home is ${home}, outside the sandbox ${SANDBOX}`);
});

// The witness for the sandbox: it plants a hostile global git configuration (an executable hooks path whose pre-commit hook
// exits 1) and a hostile HOME in the test process itself, then builds a fixture. Without the sandbox the fixture commit fails with the
// hostile hook's exit 1, the fixture folder is outside the sandbox, and the child environment holds the box's own HOME. The system
// configuration cannot be planted from a test, so GIT_CONFIG_NOSYSTEM is asserted on the environment the fixture calls receive.
// The plant is process-wide for the length of this one synchronous test and restored in a `finally`.
test('the fixtures run in the test\'s own sandbox: a hostile global git config and HOME never reach them, and the fixture folders live inside it', () => {
  const hostile = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-hostile-'));
  MADE.push(hostile);
  try {
    const hooks = path.join(hostile, 'hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho hostile global hook >&2\nexit 1\n', { mode: 0o755 });
    const hostileConfig = '[core]\n\thooksPath = ' + hooks.replace(/\\/g, '/') + '\n';
    fs.writeFileSync(path.join(hostile, '.gitconfig'), hostileConfig); // the per-user file (HOME)
    fs.mkdirSync(path.join(hostile, 'git'));
    fs.writeFileSync(path.join(hostile, 'git', 'config'), hostileConfig); // the XDG file, which HOME alone does not cover
    const planted = { HOME: hostile, USERPROFILE: hostile, XDG_CONFIG_HOME: hostile, GIT_CONFIG_GLOBAL: path.join(hostile, '.gitconfig') };
    const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
    Object.assign(process.env, planted);
    try {
      inTemp((root) => {
        assert.ok(path.resolve(root).startsWith(path.resolve(SANDBOX) + path.sep), `the fixture folder is inside the sandbox: ${root}`);
        const d = repoIn(root, 'own');
        const sha = commitIn(d, { 'a.txt': 'hello\n' }, 'under a hostile global config'); // a commit under the hostile global hook would fail with exit 1
        assert.match(sha, /^[0-9a-f]{40}$/);
        const seen = spawnSync('git', ['-C', d, 'config', '--get', 'core.hooksPath'], { encoding: 'utf8', timeout: 30000, env: gitEnv() });
        assert.strictEqual(seen.status, 1, `git finds no hooks path (exit 1): ${seen.stdout}`);
        const env = gitEnv();
        assert.deepStrictEqual([env.TEMP, env.TMP, env.TMPDIR, env.HOME, env.USERPROFILE, env.XDG_CONFIG_HOME], Array(6).fill(SANDBOX), 'the fixture calls see the sandbox, not the box');
        assertGitEnv(env, 'a fixture call'); // NOSYSTEM, and the GIT_CONFIG_GLOBAL planted above is dropped like every other GIT_ name
        assert.ok(!fs.existsSync(path.join(SANDBOX, '.gitconfig')) && !fs.existsSync(path.join(SANDBOX, 'git', 'config')), 'the sandbox holds no global configuration: HOME and XDG_CONFIG_HOME point at it');
      });
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  } finally {
    assert.ok(path.resolve(hostile).startsWith(path.resolve(os.tmpdir())) && path.basename(hostile).startsWith('secret-scan-hostile-'), 'refusing to delete outside the temp dir');
    removeTree(hostile);
  }
});

test('the pushed range scans a file git calls binary (a NUL byte, a -diff attribute), unless the caller skips its path', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const aws = SAMPLES['aws-access-key-id'];
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    commitIn(d, { 'data.txt': `x${cc(0)}y\naws = ${aws}\n` }, 'nul');
    const n2 = commitIn(d, { 'data.txt': null }, 'rm');
    assert.deepStrictEqual(where(scanPushed(refLine(n2, base), gitAt(d)).hits), ['diff:data.txt:aws-access-key-id']);
    commitIn(d, { '.gitattributes': '*.cfg -diff\n' }, 'attr');
    commitIn(d, { 'x.cfg': `aws = ${aws}\n` }, 'cfg');
    const n3 = commitIn(d, { 'x.cfg': null }, 'rm');
    assert.deepStrictEqual(where(scanPushed(refLine(n3, n2), gitAt(d)).hits), ['diff:x.cfg:aws-access-key-id']);
    // the ONLY way a path escapes the range scan: an explicit predicate from the caller
    assert.deepStrictEqual(scanPushed(refLine(n3, n2), gitAt(d), { skipFile: (f) => f === 'x.cfg' }).hits, []);
  });
});

// A global git setting planted for ONE test: written to the sandbox's own HOME file (the only global file a fixture call reads here, since
// XDG_CONFIG_HOME holds none), then removed by its recorded path, so the sandbox is empty again when the next test runs.
function withGlobalConfig(text, fn) {
  const file = path.join(SANDBOX, '.gitconfig');
  fs.writeFileSync(file, text);
  try { return fn(); } finally { fs.rmSync(file, { force: true }); }
}
// Four global settings that would hide a key from a bare `git show`. Each test plants ONE and asserts the scan still finds the key, because
// scanPushed pins the options that beat the pusher's configuration (--root, --src-prefix, --dst-prefix, diff.relative=false, --encoding).
test('a root commit\'s added lines are scanned whatever log.showRoot says (the pinned --root)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'root');
    const top = commitIn(d, { 'a.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'root');
    withGlobalConfig('[log]\n\tshowRoot = false\n', () => {
      assert.deepStrictEqual(where(scanPushed(refLine(top, ZERO40), gitAt(d)).hits), ['diff:a.txt:aws-access-key-id']);
    });
  });
});
test('a changed path keeps its a/ and b/ prefixes whatever diff.dstPrefix says (the pinned --dst-prefix)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'dst');
    const base = commitIn(d, { 'seed.txt': 'x\n' }, 'base');
    const top = commitIn(d, { 'a.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'add');
    withGlobalConfig('[diff]\n\tdstPrefix = /dev/\n', () => {
      assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitAt(d)).hits), ['diff:a.txt:aws-access-key-id']);
    });
  });
});
test('a push scanned from a subfolder reads every changed path whatever diff.relative says (the pinned relative=false)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'rel');
    const base = commitIn(d, { 'sub/keep.txt': 'x\n' }, 'base');
    const top = commitIn(d, { 'top.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'top');
    withGlobalConfig('[diff]\n\trelative = true\n', () => {
      assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitAt(path.join(d, 'sub'))).hits), ['diff:top.txt:aws-access-key-id']);
    });
  });
});
test('a commit message is read as UTF-8 whatever i18n.logOutputEncoding says (the pinned --encoding)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'enc');
    const base = commitIn(d, { 'a.txt': 'x\n' }, 'base');
    const m = commitIn(d, { 'b.txt': 'y\n' }, `deploy with ${SAMPLES['aws-access-key-id']}`);
    withGlobalConfig('[i18n]\n\tlogOutputEncoding = IBM037\n', () => {
      assert.deepStrictEqual(where(scanPushed(refLine(m, base), gitAt(d)).hits), ['message:null:aws-access-key-id']);
    });
  });
});

// A repository's own replace ref, or a configured context width, must not reshape the patch or the message the two git show calls return.
test('a replace ref in the repository cannot hide a pushed commit\'s added lines (the pinned core.useReplaceRefs=false)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'rep');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    const key = commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'key');
    run(d, ['checkout', '-q', '-b', 'alt', base]);
    const clean = commitIn(d, { 'k.txt': 'clean\n' }, 'clean');
    run(d, ['checkout', '-q', 'main']);
    run(d, ['replace', key, clean]);
    assert.deepStrictEqual(where(scanPushed(refLine(key, base), gitAt(d)).hits), ['diff:k.txt:aws-access-key-id']);
  });
});
test('a replace ref that changes a commit\'s parent cannot hide it from rev-list (the pinned core.useReplaceRefs=false)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'par');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'key');
    const top = commitIn(d, { 'other.txt': 'y\n' }, 'clean on top');
    const topTree = run(d, ['rev-parse', `${top}^{tree}`]).trim();
    const skip = run(d, ['commit-tree', topTree, '-p', base, '-m', 'clean on top']).trim();
    run(d, ['replace', top, skip]);
    assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitAt(d)).hits), ['diff:k.txt:aws-access-key-id']);
  });
});
// A remote sha this clone does not hold starts a range of its own. A replace ref under that sha must not shrink the range of a push.
// The pin in holdsCommit is observable for a sha the clone DOES hold: the next row replaces such a sha with a blob.
test('a replace ref under a remote sha this clone does not hold cannot shrink the range of a push', () => {
  inTemp((root) => {
    const d = repoIn(root, 'held');
    commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'key');
    const top = commitIn(d, { 'other.txt': 'y\n' }, 'clean on top');
    const unheld = '1'.repeat(40);
    run(d, ['update-ref', `refs/replace/${unheld}`, top]);
    assert.deepStrictEqual(where(scanPushed(refLine(top, unheld), gitAt(d)).hits), ['diff:k.txt:aws-access-key-id']);
  });
});
// A key added and deleted on another pushed branch, then merged: only the range from the remote's own commit reads it. A git that was killed or ran out of time has not said that the
// commit is absent, so the scan ends with that error instead of reading the shorter range.
test('a git that fails on the question whether a remote commit is here ends the scan; only its own no is a no', () => {
  inTemp((root) => {
    const d = repoIn(root, 'asked');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    const top = commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'key');
    const git = gitAt(d);
    const failing = (how) => (args, ...o) => { if (args.some((a) => a === `${base}^{commit}`)) throw Object.assign(new Error('git did not answer'), how); return git(args, ...o); };
    for (const how of [{ status: null, signal: 'SIGTERM' }, { status: null, code: 'ETIMEDOUT' }, { status: 128 }]) {
      assert.throws(() => scanPushed(refLine(top, base), failing(how)), /git did not answer/, JSON.stringify(how));
    }
    assert.deepStrictEqual(where(scanPushed(refLine(top, base), failing({ status: 1 })).hits), ['diff:k.txt:aws-access-key-id'], 'absent: every commit no tracking ref holds is read');
    assert.deepStrictEqual(where(scanPushed(refLine(top, '1'.repeat(40)), git).hits), ['diff:k.txt:aws-access-key-id'], 'the real git, asked for a commit it does not have');
  });
});
// holdsCommit's pin, for a held remote commit that a replace ref turns into a blob. Pinned, git finds the commit, so the push range is
// remote..local and the old key on the remote's own history is not reported. Unpinned, the sha reads as unheld, the range runs back to every
// remote-tracking ref (none in this clone), and the key is reported.
test('a replace ref that turns a held remote commit into a blob keeps the push range to its own commits, the pinned question', () => {
  inTemp((root) => {
    const d = repoIn(root, 'heldblob');
    commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'an old key, already on the remote');
    const remote = commitIn(d, { 'a.txt': 'clean\n' }, 'the remote tip, held');
    const top = commitIn(d, { 'b.txt': 'clean too\n' }, 'the pushed commit');
    fs.writeFileSync(path.join(d, 'plain.txt'), 'a blob\n');
    const blob = run(d, ['hash-object', '-w', 'plain.txt']).trim();
    run(d, ['update-ref', `refs/replace/${remote}`, blob]);
    assert.deepStrictEqual(where(scanPushed(refLine(top, remote), gitAt(d)).hits), []);
  });
});
// The same as gitAt, but a call that asks for bytes ({ buffer: true }, as bomOf does) gets them. gitAt answers text only, and with text the scanner
// takes its UTF-8 reading and never reaches bomOf, so a row about bomOf through gitAt would pass for a reason that is not its own.
const gitBytesAt = (cwd) => (args, o = {}) => execFileSync('git', args, { cwd, encoding: o.buffer ? undefined : 'utf8', maxBuffer: 64 << 20, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() });
// bomOf's pin, for a marked file past WIDE_DECODE_MAX_BYTES, edited past line 1, whose blob a replace ref replaces with a plain one. Pinned,
// cat-file blob reads the committed bytes: the file is past the bound, so it gets the too-large hit. Unpinned, the plain replacement is read and
// the file reads as clean.
test('a replace ref on a big marked file blob cannot hide its too-large hit, the pinned cat-file blob', () => {
  inTemp((root) => {
    const d = repoIn(root, 'bigbom');
    const bom = Buffer.from([0xff, 0xfe]);
    const wide = (s) => Buffer.concat([bom, Buffer.from(s, 'utf16le')]);
    const line = 'x'.repeat(70) + '\r\n';
    const body = line.repeat(Math.ceil((scanLib.WIDE_DECODE_MAX_BYTES / 2) / line.length) + 10);
    const base = commitIn(d, { 'w.txt': wide('first\r\n' + body) }, 'wide big base');
    const top = commitIn(d, { 'w.txt': wide('first\r\nhello world, a plain line\r\n' + body) }, 'wide big edit');
    fs.writeFileSync(path.join(d, 'plain.txt'), 'plain\n');
    const plain = run(d, ['hash-object', '-w', 'plain.txt']).trim();
    const blob = run(d, ['rev-parse', `${top}:w.txt`]).trim();
    run(d, ['replace', blob, plain]);
    assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitBytesAt(d)).hits), [`diff:w.txt:${scanLib.WIDE_TOO_LARGE}`]);
  });
});
test('a replace ref that changes only a pushed commit\'s message cannot hide a key in it (the pinned message call)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'msg');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    const key = commitIn(d, { 'a.txt': 'hello again\n' }, `deploy with ${SAMPLES['aws-access-key-id']}`);
    const tree = run(d, ['rev-parse', `${key}^{tree}`]).trim();
    const clean = run(d, ['commit-tree', tree, '-p', base, '-m', 'deploy']).trim();
    run(d, ['replace', key, clean]);
    assert.deepStrictEqual(where(scanPushed(refLine(key, base), gitAt(d)).hits), ['message:null:aws-access-key-id']);
  });
});
test('the reported line is the file\'s own line whatever diff.interHunkContext says (the pinned --inter-hunk-context=0)', () => {
  inTemp((root) => {
    const d = repoIn(root, 'ihc');
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    const base = commitIn(d, { 'b.txt': `${lines.join('\n')}\n` }, 'base');
    const edited = lines.slice();
    edited[1] = 'changed 2';
    edited[8] = `aws = ${SAMPLES['aws-access-key-id']}`;
    const top = commitIn(d, { 'b.txt': `${edited.join('\n')}\n` }, 'edit');
    withGlobalConfig('[diff]\n\tinterHunkContext = 50\n', () => {
      assert.deepStrictEqual(scanPushed(refLine(top, base), gitAt(d)).hits.map((h) => [h.file, h.line, h.pattern]), [['b.txt', 9, 'aws-access-key-id']]);
    });
  });
});

test('a key in a pushed commit message or annotated-tag message is a hit, never the value', () => {
  inTemp((root) => {
    const bare = repoIn(root, 'origin.git', { bare: true });
    const d = repoIn(root, 'w');
    run(d, ['remote', 'add', 'origin', bare]);
    const gh = SAMPLES['github-token'];
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['push', '-q', 'origin', 'main']);
    const m = commitIn(d, { 'c.txt': 'clean\n' }, `deploy with ${gh}`);
    const r1 = scanPushed(refLine(m, base), gitAt(d));
    assert.deepStrictEqual(where(r1.hits), ['message:null:github-token']);
    assert.strictEqual(r1.hits[0].line, 1);
    assert.strictEqual(JSON.stringify(r1.hits).includes('A1b2'), false, 'no fragment of the value may appear in a hit');
    // an annotated tag on a commit the remote already holds: no commit is new, the tag message is
    run(d, ['tag', '-a', 'at', base, '-m', `release note ${gh}`]);
    const tag = run(d, ['rev-parse', 'at']).trim();
    const r2 = scanPushed(refLine(tag, ZERO40, 'refs/tags/at'), gitAt(d));
    assert.strictEqual(r2.commits, 0);
    assert.deepStrictEqual(where(r2.hits), ['tag:null:github-token']);
    assert.notStrictEqual(r2.hits[0].fp, r1.hits[0].fp, 'a commit-message hit and a tag-message hit are different acknowledgments');
  });
});

test('with the push remote named, only THAT remote\'s tracking refs count as already pushed', () => {
  inTemp((root) => {
    const origin = repoIn(root, 'origin.git', { bare: true });
    const mirror = repoIn(root, 'mirror.git', { bare: true });
    const d = repoIn(root, 'w');
    run(d, ['remote', 'add', 'origin', origin]);
    run(d, ['remote', 'add', 'mirror', mirror]);
    commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['checkout', '-q', '-b', 'mir']);
    const mk = commitIn(d, { 'm.txt': `m = ${SAMPLES['github-token']}\n` }, 'mir');
    run(d, ['push', '-q', 'mirror', 'mir']);
    const stdin = refLine(mk, ZERO40, 'refs/heads/mir');
    assert.deepStrictEqual(where(scanPushed(stdin, gitAt(d), { remote: 'origin' }).hits), ['diff:m.txt:github-token']);
    // no remote name and no bareUrl (a run by hand): every remote's tracking refs, as before. A bare URL is its own case, below.
    assert.deepStrictEqual(scanPushed(stdin, gitAt(d)).hits, []);
    for (const bad of ['-x', 'a*', 'a b', 'a[1]']) assert.throws(() => scanPushed(stdin, gitAt(d), { remote: bad }), TypeError, bad);
  });
});
test('a push to a bare URL scans a commit only another remote holds, which the hand-run rule skips', () => {
  inTemp((root) => {
    const origin = repoIn(root, 'origin.git', { bare: true });
    const mirror = repoIn(root, 'mirror.git', { bare: true });
    const d = repoIn(root, 'w');
    run(d, ['remote', 'add', 'origin', origin]);
    run(d, ['remote', 'add', 'mirror', mirror]);
    commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['checkout', '-q', '-b', 'mir']);
    const mk = commitIn(d, { 'm.txt': `m = ${SAMPLES['github-token']}\n` }, 'mir');
    run(d, ['push', '-q', 'mirror', 'mir']);
    const stdin = refLine(mk, ZERO40, 'refs/heads/mir');
    assert.deepStrictEqual(scanPushed(stdin, gitAt(d)).hits, [], 'the hand-run rule: the mirror tracking ref excludes the commit');
    assert.deepStrictEqual(where(scanPushed(stdin, gitAt(d), { bareUrl: true }).hits), ['diff:m.txt:github-token'], 'a bare URL: the whole range is scanned');
  });
});

test('every pushed hit names the ref it was found under, once per ref, so acknowledgments can be read per ref', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    const leak = commitIn(d, { 'k.txt': `aws = ${SAMPLES['aws-access-key-id']}\n` }, 'leak');
    const top = commitIn(d, { 'b.txt': 'more\n' }, 'top');
    const r = scanPushed(refLine(leak, base, 'refs/heads/one') + refLine(top, base, 'refs/heads/two'), gitAt(d));
    assert.strictEqual(r.commits, 2, 'a commit reached by two refs is scanned once');
    assert.deepStrictEqual(r.hits.map((h) => h.refSha).sort(), [leak, top].sort());
    assert.strictEqual(new Set(r.hits.map((h) => h.fp)).size, 1, 'the same value, the same fingerprint');
  });
});

// ----------------------------------- FOLLOW-UP: long snake_case names · non-commit pushes
test('a key-like token deep inside a long snake_case name is found, before or after it', () => {
  const v = 'q7Rt2Lk9' + 'Xw4Zp1Mn8Vb3Yc6';
  const G = ['generic-high-entropy-assignment'];
  assert.deepStrictEqual(scanLine('A_'.repeat(35) + 'API' + '_KEY=' + v), G, '70 name characters before the token');
  assert.deepStrictEqual(scanLine('API' + '_KEY' + '_X'.repeat(35) + '=' + v), G, '70 name characters after the token');
  const env = 'SERVICE_PRODUCTION_EUROPE_WEST_PRIMARY_DATABASE_REPLICA_CONNECTION_' + 'SEC' + 'RET';
  assert.deepStrictEqual(scanLine(`${env}=${v}`), G, `a realistic ${env.length}-character env name`);
  // controls: a bare "key" is a name only at the start of a line, as before
  assert.deepStrictEqual(scanLine('items.map(key => valueFromTheMapWithLongName2)'), [], 'an arrow function is not an assignment');
  assert.deepStrictEqual(scanLine('monkey_business = ' + v), [], '"key" inside a word is not the key token');
});

test('a pushed ref whose object is not a commit (a tag of a blob or a tree) is refused, never passed', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: d, input: `aws = ${SAMPLES['aws-access-key-id']}\n`, encoding: 'utf8', timeout: 30000, env: gitEnv(),
    }).trim();
    run(d, ['tag', '-a', 'blobtag', blob, '-m', 'plain note']);
    const annotated = run(d, ['rev-parse', 'blobtag']).trim();
    const tree = execFileSync('git', ['mktree'], {
      cwd: d, input: `100644 blob ${blob}\tsecret.env\n`, encoding: 'utf8', timeout: 30000, env: gitEnv(),
    }).trim();
    for (const [label, sha, ref, type] of [
      ['G4a annotated tag of a blob', annotated, 'refs/tags/blobtag', 'blob'],
      ['G4b lightweight tag of a blob', blob, 'refs/tags/lwblob', 'blob'],
      ['G4c lightweight tag of a tree', tree, 'refs/tags/treetag', 'tree'],
    ]) {
      assert.throws(() => scanPushed(refLine(sha, ZERO40, ref), gitAt(d)),
        (e) => e.code === 'ENONCOMMIT' && e.refs.length === 1 && e.refs[0].ref === ref && e.refs[0].type === type, label);
    }
    // every non-commit ref is named at once, alongside a clean branch
    assert.throws(() => scanPushed(refLine(base, ZERO40) + refLine(blob, ZERO40, 'refs/tags/lwblob') + refLine(tree, ZERO40, 'refs/tags/treetag'), gitAt(d)),
      (e) => e.code === 'ENONCOMMIT' && e.refs.map((x) => x.ref).join(',') === 'refs/tags/lwblob,refs/tags/treetag');
    // controls, behaving as before: a branch, a tag of a commit, and a deletion
    run(d, ['tag', '-a', 'rel', base, '-m', 'release']);
    const rel = run(d, ['rev-parse', 'rel']).trim();
    assert.doesNotThrow(() => scanPushed(refLine(base, ZERO40) + refLine(rel, ZERO40, 'refs/tags/rel') + refLine(ZERO40, base, 'refs/heads/gone'), gitAt(d)));
  });
});

test('a non-secret assignment cannot swallow the secret assignment in its own value', () => {
  const v = ['Qz7', 'xV2', 'mK9', 'pL4', 'wR8', 'tY3', 'nB6', 'jH1'].join('');
  const q = cc(34);
  const G = ['generic-high-entropy-assignment'];
  assert.deepStrictEqual(scanLine(`$env:API` + `_KEY = ${q}${v}${q}`), G, 'PowerShell $env: assignment');
  assert.deepStrictEqual(scanLine(`url: https://example.invalid/p?api` + `_key=${v}`), G, 'a URL query behind a non-secret name');
  assert.deepStrictEqual(scanLine(`  opts: to` + `ken=${v}`), G, 'an inline YAML value holding an assignment');
  assert.deepStrictEqual(scanLine(`API` + `_KEY=${v}`), G, 'control: the plain assignment');
  // a secret-named value skipped as a reference or as too short is read again, so it hides nothing
  assert.deepStrictEqual(scanLine('to' + 'ken=$' + `{X}:api` + `_key=${v}`), G, 'behind a skipped reference');
  assert.deepStrictEqual(scanLine('pwd=ab:api' + `_key=${v}`), G, 'behind a skipped short value');
});

// A tag may point at ANOTHER tag; the chain still peels to a commit, so the non-commit guard lets it
// through. Every tag message on the chain is scanned, and each hit names the tag object it sits in.
test('a key in an INNER annotated tag of a tag chain is a hit naming that tag object, never the value', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const gh = SAMPLES['github-token'];
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['tag', '-a', 'inner', base, '-m', `release note ${gh}`]);
    run(d, ['tag', '-a', 'outer', 'inner', '-m', 'clean outer message']);
    const inner = run(d, ['rev-parse', 'inner']).trim();
    const outer = run(d, ['rev-parse', 'outer']).trim();
    assert.strictEqual(run(d, ['cat-file', '-t', outer]).trim(), 'tag');
    assert.match(run(d, ['cat-file', 'tag', outer]), /^type tag$/m, 'fixture: the outer tag points at a tag object');
    assert.strictEqual(run(d, ['cat-file', '-t', `${outer}^{}`]).trim(), 'commit', 'fixture: the chain still peels to a commit');
    const r = scanPushed(refLine(outer, ZERO40, 'refs/tags/outer'), gitAt(d));
    assert.deepStrictEqual(where(r.hits), ['tag:null:github-token']);
    assert.strictEqual(r.hits[0].commit, inner, 'the hit names the inner tag object, not the outer');
    assert.strictEqual(r.hits[0].refSha, outer, 'the hit still belongs to the pushed ref');
    assert.strictEqual(r.tags, 2, 'both tag objects were read');
    assert.strictEqual(JSON.stringify(r.hits).includes('A1b2'), false, 'no fragment of the value may appear in a hit');
  });
});

test('a three-deep tag chain is walked to the bottom, and a key in the OUTER message is still a hit', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const gh = SAMPLES['github-token'];
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['tag', '-a', 't1', base, '-m', `bottom ${gh}`]);
    run(d, ['tag', '-a', 't2', 't1', '-m', 'middle, clean']);
    run(d, ['tag', '-a', 't3', 't2', '-m', 'top, clean']);
    const [t1, t3] = ['t1', 't3'].map((n) => run(d, ['rev-parse', n]).trim());
    const deep = scanPushed(refLine(t3, ZERO40, 'refs/tags/t3'), gitAt(d));
    assert.deepStrictEqual(where(deep.hits), ['tag:null:github-token']);
    assert.strictEqual(deep.hits[0].commit, t1);
    assert.strictEqual(deep.tags, 3);
    // the current behaviour, kept: the key sits in the OUTER message and is found there, once
    run(d, ['tag', '-a', 'top', 't2', '-m', `outer ${gh}`]);
    const top = run(d, ['rev-parse', 'top']).trim();
    const outerHit = scanPushed(refLine(top, ZERO40, 'refs/tags/top'), gitAt(d));
    assert.strictEqual(outerHit.hits.filter((h) => h.commit === top).length, 1);
    // an outer hit keeps the fingerprint a single, unchained tag gives for the same value
    run(d, ['tag', '-a', 'solo', base, '-m', `outer ${gh}`]);
    const solo = scanPushed(refLine(run(d, ['rev-parse', 'solo']).trim(), ZERO40, 'refs/tags/solo'), gitAt(d));
    assert.strictEqual(solo.hits.length, 1);
    assert.strictEqual(solo.hits[0].fp, outerHit.hits.find((h) => h.commit === top).fp, 'the outer-tag fingerprint does not move');
    // one label for every tag message: an INNER hit has the fingerprint an unchained tag gives for the same value
    assert.strictEqual(deep.hits[0].fp, solo.hits[0].fp, 'an inner-tag hit and an unchained-tag hit share one fingerprint');
  });
});

test('a tag chain longer than the bound FAILS CLOSED instead of passing partly read', () => {
  // Docs that state this bound say "a tag chain longer than 16 tag objects"; the number is pinned
  // here so a change to the constant cannot leave that sentence false without a red test.
  assert.strictEqual(scanLib.MAX_TAG_DEPTH, 16, 'docs that state this bound change with it');
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const base = commitIn(d, { 'a.txt': 'hello\n' }, 'base');
    run(d, ['tag', '-a', 'c0', base, '-m', 'level 0']);
    for (let i = 1; i <= scanLib.MAX_TAG_DEPTH; i++) run(d, ['tag', '-a', `c${i}`, `c${i - 1}`, '-m', `level ${i}`]);
    const atBound = run(d, ['rev-parse', `c${scanLib.MAX_TAG_DEPTH - 1}`]).trim();
    assert.doesNotThrow(() => scanPushed(refLine(atBound, ZERO40, 'refs/tags/atbound'), gitAt(d)), 'a chain exactly at the bound is read in full');
    const past = run(d, ['rev-parse', `c${scanLib.MAX_TAG_DEPTH}`]).trim();
    assert.throws(() => scanPushed(refLine(past, ZERO40, 'refs/tags/past'), gitAt(d)), (e) => e.code === 'ETAGCHAIN');
  });
});

// A stub git whose every tag object has the text `tagText`. `reads` counts the tag objects it was asked for.
function tagStub(tagText) {
  const stub = (given) => {
    // every call must carry the replace-ref pin (NO_REPLACE) first; a call without it fails here, so a dropped pin is a red row
    if (given[0] !== '-c' || given[1] !== 'core.useReplaceRefs=false') throw new Error(`unpinned git call: ${given.join(' ')}`);
    const args = given.slice(2);
    if (args[0] === 'cat-file' && args[1] === '-t' && args[2].endsWith('^{}')) return 'commit\n';
    if (args[0] === 'cat-file' && args[1] === '-t') return 'tag\n';
    if (args[0] === 'rev-parse') throw Object.assign(new Error('absent'), { status: 1 });
    if (args[0] === 'rev-list') return '';
    if (args[0] === 'cat-file' && args[1] === 'tag') { stub.reads++; return tagText; }
    throw new Error(`unexpected git call: ${args.join(' ')}`);
  };
  stub.reads = 0;
  return stub;
}
const stubA = 'a'.repeat(40);

test('a tag object that points back at one already read FAILS CLOSED on the repeat itself, not on the depth bound', () => {
  // git cannot make a cycle, so a stub does. Without the repeat guard the depth bound would still
  // stop it, after MAX_TAG_DEPTH reads: counting the reads is what tells the two apart.
  const loop = tagStub(`object ${stubA}\ntype tag\ntag loop\n\nclean\n`);
  assert.throws(() => scanPushed(refLine(stubA, ZERO40, 'refs/tags/loop'), loop), (e) => e.code === 'ETAGCHAIN');
  assert.strictEqual(loop.reads, 1, 'the repeat is caught on the second sight of the object, after one read');
});

test('a tag object missing the object header, the type header, or both FAILS CLOSED with ETAGCHAIN', () => {
  const cases = [
    ['no headers at all', 'garbage with no headers\n'],
    ['object line, no type line', `object ${stubA}\ntag half\n\nclean\n`],
    ['type line, no object line', 'type commit\ntag half\n\nclean\n'],
  ];
  for (const [label, text] of cases) {
    assert.throws(() => scanPushed(refLine(stubA, ZERO40, 'refs/tags/half'), tagStub(text)), (e) => e.code === 'ETAGCHAIN', label);
  }
});

// A skip decided by a file NAME alone is a hole: a text file named like a binary carries its secrets past the scan. looksBinary
// decides from the bytes, by git's own text-or-binary rule (a NUL byte among the first 8,000 bytes).
test('looksBinary reads the content: a token in text is text, a NUL in the first 8,000 bytes is binary, a NUL after them is not', () => {
  const text = Buffer.from(`aws = ${SAMPLES['aws-access-key-id']}\n`);
  assert.strictEqual(scanLib.looksBinary(text), false, 'a provider-shaped token in text is not binary');
  const early = Buffer.alloc(9000, 0x61);
  early[7999] = 0;
  assert.strictEqual(scanLib.looksBinary(early), true, 'a NUL at byte 8,000 (index 7,999) is inside the probe');
  assert.strictEqual(scanLib.looksBinary(new Uint8Array(early)), true, 'a Uint8Array is accepted as well as a Buffer');
  const late = Buffer.alloc(9000, 0x61);
  late[8000] = 0;
  assert.strictEqual(scanLib.looksBinary(late), false, 'a NUL after the first 8,000 bytes is outside the probe');
});

// The scanner drops the trailing TAB of a +++ path without a regular-expression replace, and drops exactly one. The two sites were a regular-expression
// replace of a trailing TAB, which static analysis reports as incomplete sanitisation. The behaviour is unchanged: git writes one TAB after a name
// with a space, and a name that ends in a real TAB is written with a backslash-t. The positive control shows the check reads the shape it forbids.
test('the scanner drops the trailing TAB of a +++ path without a regular-expression replace, and drops exactly one', () => {
  const text = fs.readFileSync(new URL('./lib/secret-scan.mjs', import.meta.url), 'utf8');
  const SHAPE = /\.replace\(\/\\t\$\/,/;
  assert.ok(SHAPE.test("l.slice(4).replace(/\\t$/, '')"), 'positive control');
  assert.ok(!SHAPE.test(text), 'a regular-expression replace of a trailing TAB is back in the scanner');
  const key = 'gh' + 'p_' + 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cD1fG3hJ5';
  const patch = ['diff --git a/my file.txt b/my file.txt', '--- a/my file.txt\t', '+++ b/my file.txt\t', '@@ -0,0 +1 @@', '+token ' + key, ''].join('\n');
  const hits = scanPatch(patch);
  assert.deepStrictEqual(hits.map((h) => h.file), ['my file.txt'], 'the one TAB git writes after a name with a space is not part of the name');
});

// Push path: a GUARD, green on the lib before this change too. The same witness as a pushed hunk: the added lines are the file's bytes cut at
// each 0x0A byte, as git cuts them. The push path's raw patch reading runs without NUL removal, so it never holds a wide key; the key is found only by
// the decoded run, which is on line 3. The guard keeps it that way if the raw reading ever gains a NUL drop.
test('push path guard: a pushed wide hunk reports the key on the decoded line (line 3)', () => {
  const KEY = ['gh', 'p_', 'A'.repeat(36)].join('');
  const file = Buffer.from('a\n' + String.fromCharCode(0x0e0a) + '\nid ' + KEY + '\n', 'utf16le');
  const pieces = [];
  let from = 0;
  for (let i = 0; i < file.length; i++) if (file[i] === 0x0a) { pieces.push(file.subarray(from, i)); from = i + 1; }
  const body = pieces.map((p) => '+' + p.toString('latin1') + '\n').join('');
  const patch = Buffer.from('\0COMMIT ' + '1'.repeat(40) + '\n' + 'diff --git a/w.txt b/w.txt\n--- /dev/null\n+++ b/w.txt\n@@ -0,0 +1,' + pieces.length + ' @@\n' + body, 'latin1');
  const hits = scanLib.scanPatch(patch).filter((h) => h.pattern === 'github-token');
  assert.deepStrictEqual(hits.map((h) => h.line), [3], 'the key was reported on the raw patch line');
  assert.strictEqual(hits[0].fp, scanLib.fingerprint('w.txt', 'github-token', KEY), 'the fingerprint changed');
});
// ---- The glued key patterns, and the bounds of the wide-text decode and the spelled search ----
{
  // A glued key pattern is one whose start guard ends with the previous key's lookbehind. The set is derived from PATTERNS, so a
  // new glued pattern is seen here whether or not it is listed below.
  const GLUE_JOIN = '))|(?<=';
  const glued = PATTERNS.filter((p) => p.re.source.includes(GLUE_JOIN));
  // The keys each glued pattern is checked with: one true positive per prefix its body can match.
  const LISTED = {
    'aws-access-key-id': ['AK' + 'IA' + 'ABCDEFGHIJKLMNOP', 'AS' + 'IA' + 'ABCDEFGHIJKLMNOP'],
    'github-token': ['gh' + 'p_' + 'a'.repeat(36), 'gh' + 'o_' + 'a'.repeat(36), 'gh' + 'u_' + 'a'.repeat(36), 'gh' + 's_' + 'a'.repeat(36), 'gh' + 'r_' + 'a'.repeat(36), 'gh' + 's_' + 'a_.'.repeat(34)],
    'sendgrid-api-key': ['S' + 'G.' + 'a'.repeat(22) + '.' + 'b'.repeat(43)],
    'stripe-live-key': ['sk' + '_live_' + 'a'.repeat(24), 'rk' + '_live_' + 'a'.repeat(24)],
    'google-api-key': ['AI' + 'za' + 'a'.repeat(35)],
  };
  // The places where a start guard stands: `<head>(?<=<guard><head>)`. A source that opens with a look-around has an empty head there.
  const guardSites = (source) => {
    const sites = [];
    for (let i = source.indexOf('(?<'), end = 0; i !== -1; i = source.indexOf('(?<', end)) {
      const before = source.slice(end, i);
      const head = end ? before.slice(before.indexOf('|') + 1) : before.slice(before.split('(').length > before.split(')').length ? '(?:'.length : 0);
      let depth = 1;
      for (end = i + 1; depth; end++) { const ch = source[end]; if (ch === '\\') end++; else if (ch === '(') depth++; else if (ch === ')') depth--; }
      sites.push({ head, body: source.slice(i + '(?<='.length, end - 1) });
    }
    return sites;
  };

  test('every pattern with a start guard reads its literal head first, and the guard behind that same head', () => {
    const guarded = PATTERNS.filter((p) => p.re.source.includes('(?<'));
    // By name, with the number of places: a pattern that lost its guard would otherwise leave this row unseen. NOT covered here: a guard that is kept but weakened.
    const WANT = { 'aws-access-key-id': 1, 'github-token': 1, 'github-fine-grained-pat': 1, 'gitlab-pat': 1, 'sendgrid-api-key': 1, 'square-access-token': 1, 'square-oauth-secret': 1, 'anthropic-api-key': 1, 'cloudflare-api-token': 1, 'openai-style-api-key': 1, 'slack-token': 1, 'stripe-live-key': 1, 'google-api-key': 1, 'putty-private-key': 1, 'age-secret-key': 2, 'signify-secret-key': 2, 'bip32-private-key': 1, 'nostr-secret-key': 1, 'wireguard-private-key': 1, 'pkcs12-key-store-base64': 1 };
    assert.deepStrictEqual(Object.fromEntries(guarded.map((p) => [p.name, guardSites(p.re.source).length])), WANT);
    for (const p of guarded) {
      assert.doesNotMatch(p.re.source, /^(?:\(\?:)*\(\?(?:=|!|<)/, `${p.name}: the source opens with a look-around, so every position is asked for it`);
      for (const { head, body } of guardSites(p.re.source)) {
        assert.ok(head !== '' && !new RegExp(`^(?:${head})`).test('x'.repeat(40)), `${p.name}: the guard is met before the head, so it is asked at every position`);
        assert.ok(body.endsWith(head) && body !== head, `${p.name}: no guard, or one that does not name the head it stands behind`);
      }
    }
    for (const p of glued) for (const key of LISTED[p.name] || []) assert.ok(p.re.test(key), `${p.name}: a listed key is not a true positive of its pattern`);
  });

  test('the listed keys cover exactly the glued patterns the scanner derives, so a glued pattern without a listed key cannot pass', () => {
    assert.deepStrictEqual(glued.map((p) => p.name).sort(), Object.keys(LISTED).sort());
  });

  // The bounds of the wide-text decode and of the spelled search. The fillers are spaces, so no test pays for a long run of letters.
  const BOUND_KEY = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
  const BOUND_AWS = 'aws-access-key-id';
  const SPELL_WINDOW = 1 << 20;
  const SPELL_EDGE = 8;
  const BOM_LE = Buffer.from([0xff, 0xfe]);
  const utf16le = (s) => Buffer.from(s, 'utf16le');

  test('a wide-text file of exactly the decode limit is decoded, and its key on line 2 is found', () => {
    const head = utf16le('a\n');
    const line = utf16le('token ' + BOUND_KEY + '\n');
    const fill = utf16le(' '.repeat((scanLib.WIDE_DECODE_MAX_BYTES - BOM_LE.length - head.length - line.length) / 2));
    const bytes = Buffer.concat([BOM_LE, head, line, fill]);
    assert.strictEqual(bytes.length, scanLib.WIDE_DECODE_MAX_BYTES, 'the fixture is not exactly the limit');
    const hits = scanLib.scanBytes(bytes, 'at-limit.txt');
    assert.ok(!hits.some((h) => h.pattern === scanLib.WIDE_TOO_LARGE), 'a file at the limit was refused as too large');
    assert.ok(hits.some((h) => h.pattern === BOUND_AWS && h.line === 2), 'the key on line 2 was not found in the decoded text');
  });

  test('a wide-text file past the decode limit keeps the plain reading: a plain key is found, with the too-large hit', () => {
    const plain = Buffer.from('token ' + BOUND_KEY + '\n', 'utf8');
    const fill = Buffer.alloc(scanLib.WIDE_DECODE_MAX_BYTES + 1 - BOM_LE.length - plain.length, 0x20);
    const hits = scanLib.scanBytes(Buffer.concat([BOM_LE, plain, fill]), 'past-limit.txt');
    assert.ok(hits.some((h) => h.pattern === scanLib.WIDE_TOO_LARGE), 'no too-large hit past the limit');
    assert.ok(hits.some((h) => h.pattern === BOUND_AWS && h.line === 1), 'the plain reading was dropped past the limit');
  });

  // The spelled window is 1 MiB. Its size bounds work, not results: the same hits come out with a 64 KiB window on twelve placements
  // of keys across 64 KiB and 1 MiB edges (checked on a throwaway copy), so no test here pins the window size.
  test('two spelled keys glued across a search window\'s first owned byte are both found', () => {
    const at = SPELL_WINDOW + SPELL_EDGE;
    // Filler past the keys: the first window is not the last one, so the window edge is real.
    const bytes = Buffer.alloc(at + 40 + 32768, 0x20);
    utf16le(BOUND_KEY).copy(bytes, at - 40);
    utf16le(BOUND_KEY).copy(bytes, at);
    const hits = scanLib.spelledHits(bytes, 'glued.bin').filter((h) => h.pattern === BOUND_AWS);
    assert.strictEqual(hits.length, 2, `expected two keys, found ${hits.length}`);
    assert.ok(hits.every((h) => h.line === 1), 'both keys sit on line 1');
  });

  // A run that crosses the first window's end is cut there, and the cut is read again: the hit must be the whole key, not the bytes before the edge.
  // The fingerprint is of the whole key, so a cut value reads as a different hit. The key starts inside the first window's own range (owned by it alone).
  const utf32le = (s) => {
    const b = Buffer.alloc(4 * s.length);
    for (let i = 0; i < s.length; i++) b.writeUInt32LE(s.charCodeAt(i), 4 * i);
    return b;
  };
  const GITLAB = 'gitlab-pat';
  test('a wide key whose run crosses the first window\'s end, two-byte units, is reported whole and not cut', () => {
    const key = 'gl' + 'pat-' + 'A'.repeat(8300);
    const start = SPELL_WINDOW + SPELL_EDGE - 1; // odd: the last whole unit ends one byte short of the window end
    const bytes = Buffer.alloc(start + utf16le(key).length + 64, 0x01);
    utf16le(key).copy(bytes, start);
    const hits = scanLib.spelledHits(bytes, 'cut.bin').filter((h) => h.pattern === GITLAB);
    assert.strictEqual(hits.length, 1, `expected one key, found ${hits.length}`);
    assert.strictEqual(hits[0].fp, scanLib.fingerprint('cut.bin', GITLAB, key), 'the hit is a cut value, not the whole key');
  });
  test('a wide key whose run crosses the first window\'s end, four-byte units, is reported whole and not cut', () => {
    const key = 'gl' + 'pat-' + 'A'.repeat(4300);
    const start = SPELL_WINDOW + 1; // 1 mod 4: the last whole unit ends three bytes short of the window end
    const bytes = Buffer.alloc(start + utf32le(key).length + 64, 0x01);
    utf32le(key).copy(bytes, start);
    const hits = scanLib.spelledHits(bytes, 'cut.bin').filter((h) => h.pattern === GITLAB);
    assert.strictEqual(hits.length, 1, `expected one key, found ${hits.length}`);
    assert.strictEqual(hits[0].fp, scanLib.fingerprint('cut.bin', GITLAB, key), 'the hit is a cut value, not the whole key');
  });

  // The cut is flagged on the raw run, before a pattern's check: a run whose cut form fails the check (letters only) still reads again.
  // Its whole form passes (it holds digits), so only the re-read finds it.
  const OPENAI = 'openai-style-api-key';
  test('a key whose cut form fails its check, starting in the first window\'s range, is found whole', () => {
    const key = 'sk' + '-' + 'a'.repeat(9000) + 'B1';
    const start = SPELL_WINDOW + SPELL_EDGE - 1; // owned by the first window; the run crosses the window end
    const bytes = Buffer.alloc(start + utf16le(key).length + 64, 0x01);
    utf16le(key).copy(bytes, start);
    const hits = scanLib.spelledHits(bytes, 'cut.bin').filter((h) => h.pattern === OPENAI);
    assert.strictEqual(hits.length, 1, `expected one key, found ${hits.length}`);
    assert.strictEqual(hits[0].fp, scanLib.fingerprint('cut.bin', OPENAI, key), 'the hit is the key less its cut form, not the whole key');
  });

  // Two readings of a big-endian key at one offset: the little-endian reading (one byte on) holds the key less its last character.
  // The longer value is the key, and must be the one kept at that offset.
  const bigEndian = (s, w) => Buffer.concat([...s].map((c) => { const b = Buffer.alloc(w); b[w - 1] = c.charCodeAt(0); return b; }));
  for (const w of [2, 4]) for (const tail of ['fill', 'eof']) {
    test(`a big-endian key of ${w}-byte units, followed by ${tail === 'fill' ? 'a non-NUL byte' : 'the end of the blob'}, keeps its whole value`, () => {
      const key = 'gl' + 'pat-' + 'aB1' + 'A'.repeat(30);
      const parts = [Buffer.alloc(64, 0x01), bigEndian(key, w)];
      if (tail === 'fill') parts.push(Buffer.alloc(64, 0x01));
      const hits = scanLib.spelledHits(Buffer.concat(parts), 'be.bin').filter((h) => h.pattern === GITLAB);
      assert.strictEqual(hits.length, 1, `expected one key, found ${hits.length}`);
      assert.strictEqual(hits[0].fp, scanLib.fingerprint('be.bin', GITLAB, key), 'the hit is the value less its last character, not the whole key');
    });
  }
  // A long spelled run: the window's re-read grew its text with the run, until the pattern's regular-expression scan overflowed the stack
  // (RangeError) at about twelve MiB. The probe runs in a child with a heap cap and a timeout, so a crash or a hang fails this row alone.
  // The text one search reads is capped (SPELL_REREAD_MAX), so the child returns; a run past the cap keeps its cut value, the stated limit.
  const LIB_URL = new URL('./lib/secret-scan.mjs', import.meta.url).href;
  const LONG_RUN_CHILD = 'const { spelledHits } = await import(process.argv[1]);' +
    'const kind = process.argv[2]; const WIN = 1 << 20;' +
    "const head = kind === 'gl' ? 'gl' + 'pat-' : 'sk' + '-';" +
    "const fill = kind === 'gl' ? 'A' : 'a';" +
    'const s = head + fill.repeat((12 * WIN) / 2 - head.length);' +
    'const b = Buffer.alloc(16 * WIN, 1);' +
    'for (let i = 0; i < s.length; i++) { b[WIN - 4000 + 2 * i] = s.charCodeAt(i); b[WIN - 4000 + 2 * i + 1] = 0; }' +
    'console.log(JSON.stringify(spelledHits(b, "long.bin").map((h) => h.pattern)));';
  for (const kind of ['gl', 'sk']) {
    test('a long spelled run of the ' + kind + ' shape, twelve MiB, returns (no throw) with the hit its shape allows', () => {
      // the child's environment is written out here, not childEnv(): the census reads a childEnv call as unread, and the canon pins that count
      const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', LONG_RUN_CHILD, LIB_URL, kind], { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 20, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX } });
      assert.strictEqual(r.error, undefined, 'the child did not finish: ' + (r.error && r.error.message));
      assert.strictEqual(r.status, 0, 'the child exited ' + r.status + ': ' + String(r.stderr).slice(0, 400));
      const want = ['spelled-run-past-reread-cap']; // a run still cut at the re-read cap is the incomplete outcome, never a value
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), want, 'the hits of the ' + kind + ' shape');
    });
  }
  // a run still cut at the re-read cap (SPELL_REREAD_MAX, 8 MiB of text) is the incomplete outcome, never a value; its stop is the cap.
  // Every probe runs in a child with a heap cap and a timeout, and prints its hits as JSON.
  const CAP_CHILD = 'const { spelledHits } = await import(process.argv[1]);' +
    'const kind = process.argv[2]; const MIB = 1048576;' +
    "const spec = { 'sk-cap': ['sk-', 'a', 4194304, 'B1'], 'gl-widen': ['glpat-', 'A', 4194330, ''], 'gl-below': ['glpat-', 'A', 4194266, ''] }[kind];" +
    'const key = spec[0] + spec[1].repeat(spec[2]) + spec[3];' +
    'const b = Buffer.alloc(8 * MIB + 4096, 1);' +
    "Buffer.from(key, 'utf16le').copy(b, 0);" +
    'const t0 = Date.now(); let out;' +
    'try { out = { threw: false, hits: spelledHits(b, \'cap.bin\').map((h) => ({ pattern: h.pattern, stop: h.stop === undefined ? null : h.stop })) }; }' +
    'catch (e) { out = { threw: String(e.name), hits: [] }; }' +
    'out.ms = Date.now() - t0; out.size = b.length; out.node = process.version;' +
    'console.log(JSON.stringify(out));';
  const runCap = (kind) => {
    // the child's environment is written out here, not childEnv(): the census reads a childEnv call as unread, and the canon pins that count
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', CAP_CHILD, LIB_URL, kind], { encoding: 'utf8', timeout: 180000, maxBuffer: 1 << 20, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX } });
    assert.strictEqual(r.error, undefined, 'the child did not finish: ' + (r.error && r.error.message));
    assert.strictEqual(r.status, 0, 'the child exited ' + r.status + ': ' + String(r.stderr).slice(0, 400));
    return JSON.parse(r.stdout.trim());
  };
  const CUT_AT_CAP = 'spelled-run-past-reread-cap';
  test('a run still cut at the re-read cap is the incomplete outcome: an openai-style run closing past 8 MiB gives one hit, stopped at the cap, and no value', () => {
    const r = runCap('sk-cap');
    assert.strictEqual(r.threw, false, 'the scan threw: ' + r.threw);
    assert.deepStrictEqual(r.hits, [{ pattern: CUT_AT_CAP, stop: 8 * 1048576 }], 'the hits of an openai-style run past the cap');
  });
  test('a gitlab run closing past the cap but inside the widened read is the incomplete outcome, not its whole key (kills the widen mutant)', () => {
    const r = runCap('gl-widen');
    assert.strictEqual(r.threw, false, 'the scan threw: ' + r.threw);
    assert.deepStrictEqual(r.hits, [{ pattern: CUT_AT_CAP, stop: 8 * 1048576 }], 'the hits of a gitlab run closing 64 bytes past the cap');
  });
  test('near-cap diagnostic: a gitlab run closing 64 bytes below the cap is whole, and the Node version, input size, time and throw are reported', (t) => {
    const r = runCap('gl-below');
    t.diagnostic('node ' + r.node + ' | input ' + r.size + ' bytes | ' + r.ms + ' ms | threw ' + r.threw + ' | hits ' + JSON.stringify(r.hits));
    assert.strictEqual(r.threw, false, 'the scan threw: ' + r.threw);
    assert.deepStrictEqual(r.hits, [{ pattern: GITLAB, stop: null }], 'the whole gitlab key below the cap');
  });
  // The boundary itself, in every wide spelling: a run that ends one unit under the cap is a key; one that ends at the cap cannot be told from a cut
  // one. The first is read twice, with a byte that is not zero after the run and with zeros after it: zeros let a reading shifted by part of a unit run
  // on to the text's end, which must not read as a cut. One child and one test for each spelling, three searches of 8 MiB, so none nears a test clock.
  const EDGE_FN = async () => {
    const { spelledHits, SPELL_REREAD_MAX: CAP } = await import(process.argv[1]);
    const w = Number(process.argv[2]), be = process.argv[3] === 'BE';
    const out = [[1, 1], [1, 0], [0, 1]].map(([under, after]) => {
      const units = CAP / w - under;
      const key = 'gl' + 'pat-' + 'aB3x'.repeat(Math.ceil(units / 4)).slice(0, units - 6);
      const bytes = Buffer.alloc(CAP + (3 << 20), 1);
      bytes.fill(0, 0, units * w + (after ? 0 : 64));
      for (let i = 0; i < units; i++) bytes[i * w + (be ? w - 1 : 0)] = key.charCodeAt(i);
      return spelledHits(bytes, 'edge.bin').map((h) => h.pattern + (h.stop === undefined ? '' : '@' + h.stop)).join();
    });
    console.log(JSON.stringify(out));
  };
  for (const w of [2, 4]) for (const order of ['LE', 'BE']) test(`a UTF-${8 * w}${order} run that ends one unit under the re-read cap is whole, whatever follows it, and one that reaches the cap is refused`, () => {
    // the child's environment is written out here, not childEnv(): the census reads a childEnv call as unread, and the canon pins that count
    const r = spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', '(' + EDGE_FN.toString() + ')();', LIB_URL, String(w), order], { encoding: 'utf8', timeout: 90000, maxBuffer: 1 << 20, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX } });
    assert.strictEqual(r.status, 0, 'the child exited ' + r.status + ': ' + String(r.stderr).slice(0, 400));
    assert.deepStrictEqual(JSON.parse(r.stdout.trim()), [GITLAB, GITLAB, CUT_AT_CAP + '@' + 8 * 1048576]);
  });
  // One cut run is one incomplete hit: the big-endian readings of a run past the re-read cap (SPELL_REREAD_MAX) name one line and one stop.
  // The probe runs in a child with a heap cap and a timeout; a non-wide blob of 14 MiB, the run from its first byte.
  const CAP_BE_FN = async () => {
    const { spelledHits, SPELL_INCOMPLETE } = await import(process.argv[1]);
    const MIB = 1048576;
    const width = process.argv[2] === 'be4' ? 4 : 2;
    const units = Math.ceil((8 * MIB + 4096) / width);
    const chars = 'sk-' + 'a'.repeat(units - 5) + 'B1';
    const run = Buffer.alloc(chars.length * width);
    for (let i = 0; i < chars.length; i++) run[i * width + width - 1] = chars.charCodeAt(i);
    const b = Buffer.alloc(14 * MIB + 524288, 0x20);
    run.copy(b, 0);
    for (let i = run.length; i + 1 < b.length; i += 2) { b[i] = 0x20; b[i + 1] = 0; }
    const hits = spelledHits(b, 'be.bin').filter((h) => h.pattern === SPELL_INCOMPLETE).map((h) => ({ pattern: h.pattern, line: h.line, stop: h.stop }));
    console.log(JSON.stringify(hits));
  };
  const CAP_BE_SRC = '(' + CAP_BE_FN.toString() + ')();';
  for (const width of ['be2', 'be4']) {
    test('a big-endian run past the re-read cap, ' + width + ': one run is one incomplete hit, not one per reading', () => {
      // the child's environment is written out here, not childEnv(): the census reads a childEnv call as unread, and the canon pins that count
      const r = spawnSync(process.execPath, ['--max-old-space-size=1536', '--input-type=module', '-e', CAP_BE_SRC, LIB_URL, width], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 20, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, HOME: SANDBOX, USERPROFILE: SANDBOX, TEMP: SANDBOX, TMP: SANDBOX, TMPDIR: SANDBOX } });
      assert.strictEqual(r.error, undefined, 'the child did not finish: ' + (r.error && r.error.message));
      assert.strictEqual(r.status, 0, 'the child exited ' + r.status + ': ' + String(r.stderr).slice(0, 400));
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), [{ pattern: 'spelled-run-past-reread-cap', line: 1, stop: 8 * 1048576 }], 'the incomplete hits of one run');
    });
  }
}

// ---------------------------------------------------------------- plain-spelling rows: a plain key in a file named as a binary
// The plain spelling (one byte a character, no NUL between) is searched only when a caller passes { plain: true } to spelledHits or spelledProbe.
// The default callers never pass it, so their results do not change. The witness is a binary-named file (a .pdf) with a NUL and an ASCII key.
const PLAIN_KEY_SAMPLE = cc(65, 75, 73, 65) + 'TESTFAKEKEY00011'; // assembled, so this file holds no key-shaped literal
const MIB_UNIT = 1 << 20;
const plainFileSample = (key) => Buffer.concat([Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]), Buffer.from(`id ${key}\n`, 'latin1')]);
const probeSample = (bytes, opts) => { const p = scanLib.spelledProbe(opts); p.feed(bytes); p.end(); return p.found(); };
const awsOnlySample = (hits) => hits.filter((h) => h.pattern === 'aws-access-key-id');

test('(plain-a) a binary-named file with a plain key: spelledHits with plain finds the key once, on line 1, and the probe says found', () => {
  const bytes = plainFileSample(PLAIN_KEY_SAMPLE);
  const hits = scanLib.spelledHits(bytes, 'notes.pdf', { plain: true });
  assert.strictEqual(hits.length, 1, `expected one hit, found ${hits.length}`);
  assert.strictEqual(hits[0].pattern, 'aws-access-key-id', 'the pattern');
  assert.strictEqual(hits[0].line, 1, 'the line');
  assert.strictEqual(probeSample(bytes, { plain: true }), true, 'the probe must say found');
});

test('(plain-b) the same bytes with no flag: spelledHits finds nothing and the probe says not found (control)', () => {
  const bytes = plainFileSample(PLAIN_KEY_SAMPLE);
  assert.strictEqual(scanLib.spelledHits(bytes, 'notes.pdf').length, 0, 'the default spelling search must not read the plain spelling');
  assert.strictEqual(probeSample(bytes, undefined), false, 'the default probe must not read the plain spelling');
});

test('(plain-c) scanBytes on the same bytes gives the AWS key once, with the flag nowhere in its path (control)', () => {
  const bytes = plainFileSample(PLAIN_KEY_SAMPLE);
  assert.strictEqual(awsOnlySample(scanLib.scanBytes(bytes, 'notes.pdf')).length, 1, 'scanBytes must report the key once, not twice');
});

test('(plain-d) a plain key past the first 1 MiB window, in a window that holds no NUL byte, is found with the flag', () => {
  const bytes = Buffer.alloc(2 * MIB_UNIT + 4096, 0x01);
  bytes[0] = 0; // the only NUL is at the start, so the second window holds none
  Buffer.from(PLAIN_KEY_SAMPLE, 'latin1').copy(bytes, MIB_UNIT + 40000);
  const hits = awsOnlySample(scanLib.spelledHits(bytes, 'far.pdf', { plain: true }));
  assert.strictEqual(hits.length, 1, `expected one key past the window, found ${hits.length}`);
  assert.strictEqual(hits[0].line, 1, 'no newline in the file: line 1');
});

test('(plain-e) a plain key across the window edge is one hit with the fingerprint of the same key in a small file of the same name; a glued key is refused', () => {
  const key = Buffer.from(PLAIN_KEY_SAMPLE, 'latin1');
  const big = Buffer.alloc(MIB_UNIT + 4096, 0x01);
  big[0] = 0;
  key.copy(big, MIB_UNIT - 8); // eight bytes before the edge
  const edge = awsOnlySample(scanLib.spelledHits(big, 'edge.pdf', { plain: true }));
  assert.strictEqual(edge.length, 1, `expected one hit across the edge, found ${edge.length}`);
  const small = Buffer.concat([Buffer.from([0, 0x01]), key]);
  const alone = awsOnlySample(scanLib.spelledHits(small, 'edge.pdf', { plain: true }));
  assert.strictEqual(alone.length, 1, 'the small control must hit');
  assert.strictEqual(edge[0].fp, alone[0].fp, 'a key across the edge fingerprints like the same key in a small file of the same name');
  const glued = Buffer.concat([Buffer.from([0, 0x01, 0x51]), key]); // a word character (Q) glued to the key
  assert.strictEqual(awsOnlySample(scanLib.spelledHits(glued, 'glue.pdf', { plain: true })).length, 0, 'a key glued to a word character is refused, as in text');
});

test('(plain-f) PE-like and font-like bytes give no hit with the flag', () => {
  let s = 12345;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s & 0xff; };
  const random = Buffer.alloc(4096);
  for (let i = 0; i < random.length; i++) random[i] = rnd();
  const pe = Buffer.concat([Buffer.from('MZ', 'latin1'), Buffer.alloc(58), random, Buffer.from('LoadLibraryA GetProcAddress KERNEL32.dll', 'utf16le'), Buffer.from([0, 1, 0, 0, 0, 2, 0, 0])]);
  const font = Buffer.alloc(2048);
  for (let i = 0; i + 1 < font.length; i += 2) font.writeUInt16BE((i * 7) & 0xffff, i);
  Buffer.from('name', 'latin1').copy(font, 100);
  Buffer.from('cmap', 'latin1').copy(font, 300);
  Buffer.from('LE', 'utf16le').copy(font, 500);
  for (const [label, bytes, file] of [['PE-like', pe, 'x.exe'], ['font-like', font, 'x.ttf']]) {
    assert.strictEqual(scanLib.spelledHits(bytes, file, { plain: true }).length, 0, `${label}: the flag must not hit`);
    assert.strictEqual(probeSample(bytes, { plain: true }), false, `${label}: the probe must not hit`);
  }
});

test('(plain-g) the shortest key alone in its run, a 15-character Slack token between a NUL and a 0x01 byte, is found in the plain spelling with the flag', () => {
  const SHORTEST_SLACK = cc(120, 111, 120, 98, 45) + '0123456789'; // 'xoxb-' and ten characters, assembled so this file holds no key-shaped literal
  assert.strictEqual(SHORTEST_SLACK.length, 15, 'the fixture is the shortest accepted length');
  const bytes = Buffer.concat([Buffer.from([0x00]), Buffer.from(SHORTEST_SLACK, 'latin1'), Buffer.from([0x01])]);
  const hits = scanLib.spelledHits(bytes, 'short.pdf', { plain: true });
  assert.deepStrictEqual(hits.map((h) => h.pattern), ['slack-token'], 'one slack-token hit');
  assert.strictEqual(hits[0].line, 1, 'line 1');
});

// ------------------------------------------------------------ THE CLASS: does the scanner know every container and every floor?
// A scanner is judged by the containers it knows, not by one header, and a pattern's floor or alphabet is pinned only by a sample AT it.
// Every value below is made up at run time (seeded, so each run reads the same bytes); none is a real key, and no fixed key-shaped text is in this file.
const classRandom = seededRandom(20261221);
const pickFrom = (alpha, n) => Array.from({ length: n }, () => alpha[Math.floor(classRandom() * alpha.length)]).join('');
const HEX_ALPHA = '0123456789abcdef';
const B62_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const B58_ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B32_UPPER = '023456789ACDEFGHJKLMNPQRSTUVWXYZ';
const B64URL_ALPHA = B62_ALPHA + '-_';
// a made-up value with a digit and a letter at its head, so the generic rule always judges it (as generatedSecret above)
// drawn again where the entropy rule would not count it, so no test hangs on what an earlier one drew
const mixed = (n) => { for (;;) { const v = '7q' + pickFrom(B62_ALPHA, n - 2); if (n < ENTROPY_MIN_LENGTH || shannon(v) >= ENTROPY_THRESHOLD) return v; } };
const hexOf = (n) => '7a' + pickFrom(HEX_ALPHA, n - 2);

test('a hex-only key of 32 or more characters under a secret name is found; a hash, a UUID, a short or repeated hex value is not', () => {
  // a secret name that holds a hash word only inside a longer word (shared, shadow, shard) is still a secret name
  for (const line of [`R2_ACCESS_KEY_ID = ${hexOf(32)}`, `secret_access_key: "${hexOf(64)}"`, `export API_TOKEN=${hexOf(40).toUpperCase()}`,
    `shared_secret = ${hexOf(32)}`, `shadow_token = ${hexOf(40)}`, `shard_key = ${hexOf(64)}`, `sharedSecret: ${hexOf(32)}`]) {
    assert.deepStrictEqual(scanLine(line), ['generic-high-entropy-assignment'], line);
  }
  for (const line of [
    `api_token_sha256 = ${hexOf(64)}`, `apiTokenSha256 = ${hexOf(64)}`, `secret_commit: ${hexOf(40)}`, `cache_key = ${hexOf(64)}`, `token = ${hexOf(31)}`,
    `secret_sha1: ${hexOf(40)}`, `TOKEN_HASH = ${hexOf(64)}`, `key.fingerprint = ${hexOf(40)}`,
    `access_key_id = ${hexOf(8)}-${hexOf(4)}-${hexOf(4)}-${hexOf(4)}-${hexOf(12)}`, `secret = ${'deadbeef'.repeat(4)}12`,
  ]) assert.deepStrictEqual(scanLine(line), [], line);
});

// a key line: the base64 of a format's algorithm ids and n made-up bytes
const keyLine = (head, n) => Buffer.concat([Buffer.from(head, 'latin1'), Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff))]).toString('base64');
const PKCS7_OID = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07]; // 1.2.840.113549.1.7, without its last arc
const base64Of = (head) => Buffer.from([...head, ...Array.from({ length: 60 }, (_, i) => (i * 37 + 11) & 0xff)]).toString('base64');
// a DER or BER length: one byte, left open, then one to four bytes after the count
const DER_LENGTHS = [[0x1f], [0x7f], [0x80], [0x81, 0xdc], [0x82, 9, 0xfc], [0x83, 1, 0x11, 0x6b], [0x84, 0, 1, 0x11, 0x6b]];
test('every private-key container a developer can commit as text is found by its own marker, a made-up body included', () => {
  const DASH5 = '-'.repeat(5);
  const rows = [
    ['putty-private-key', 'PuTTY' + '-User-Key-File-2: ssh-rsa'],
    ['putty-private-key', 'PuTTY' + '-User-Key-File-3: ssh-ed25519'],
    ['ssh2-private-key', '-'.repeat(4) + ' BEGIN SSH2 ' + 'ENCRYPTED PRIVATE KEY ' + '-'.repeat(4)],
    ['age-secret-key', 'AGE-SECRET-' + 'KEY' + '-1' + pickFrom(B32_UPPER, 58)],
    // the post-quantum identity, and both identities in lower case (a Bech32 string is all upper or all lower case)
    ['age-secret-key', 'AGE-SECRET-' + 'KEY' + '-PQ' + '-1' + pickFrom(B32_UPPER, 58)],
    ['age-secret-key', ('AGE-SECRET-' + 'KEY' + '-1' + pickFrom(B32_UPPER, 58)).toLowerCase()],
    ['age-secret-key', ('AGE-SECRET-' + 'KEY' + '-PQ' + '-1' + pickFrom(B32_UPPER, 58)).toLowerCase()],
    ['jwk-private-key', '{"kty": "OKP", "crv": "Ed25519", "d": "' + pickFrom(B64URL_ALPHA, 43) + '"}'],
    // the key line of a signify secret key, and of a minisign one for each signature algorithm, at each format's exact length
    ['signify-secret-key', keyLine('Ed' + 'BK', 100)],
    ['signify-secret-key', keyLine('Ed' + 'Sc' + 'B2', 152)],
    ['signify-secret-key', keyLine('SL' + 'Sc' + 'B2', 152)],
    // a minisign key written without a password (`-W`): its kdf_algorithm is two zero bytes
    ['signify-secret-key', keyLine('Ed' + cc(0) + cc(0) + 'B2', 152)],
    ['signify-secret-key', keyLine('SL' + cc(0) + cc(0) + 'B2', 152)],
    ['bip32-private-key', 'x' + 'prv' + pickFrom(B58_ALPHA, 107)],
    ['bip32-private-key', 't' + 'prv' + pickFrom(B58_ALPHA, 107)],
    ['nostr-secret-key', 'nsec' + '1' + pickFrom(B32_UPPER, 58).toLowerCase()],
    // a low-entropy body, which the generic rule would not judge
    ['wireguard-private-key', 'Private' + 'Key = ' + 'MADEUP'.repeat(7) + 'E='],
    ['gnupg-private-key', '(protected' + '-private-key (rsa (n #00#)'],
    ['gnupg-private-key', 'Key: (private' + '-key (ecc (curve Ed25519)'],
    // the canonical form: every token led by its length
    ['gnupg-private-key', '(21:protected' + '-private-key(3:rsa(1:n257:'],
    ['gnupg-private-key', '(11:private' + '-key(3:ecc(5:curve7:Ed25519)'],
    // a PKCS#12 store in base64 with no armour: every form of each of its two lengths, id-data and id-signedData
    ...DER_LENGTHS.flatMap((outer) => DER_LENGTHS.flatMap((inner) => [1, 2].map((type) => ['pkcs12-key-store-base64', 'CERT_PFX=' + base64Of([0x30, ...outer, 2, 1, 3, 0x30, ...inner, ...PKCS7_OID, type, 0xa0, 0x5a])]))),
    // the PEM header's word list: a digit word, two words, and the BLOCK of OpenPGP armour
    ['private-key-pem', DASH5 + 'BEGIN TSS2 PRIVATE KEY' + DASH5],
    ['private-key-pem', DASH5 + 'BEGIN SSH2 ENCRYPTED PRIVATE KEY' + DASH5],
    ['private-key-pem', DASH5 + 'BEGIN PGP PRIVATE KEY BLOCK' + DASH5],
    // a whole PEM wrapped in base64 (a Kubernetes secret's data): each label length puts " PRIVATE KEY" in one of base64's three alignments
    ...['OPENSSH ', '', 'EC ', 'RSA ', 'ENCRYPTED '].map((label) => ['private-key-pem-base64', 'data: ' + Buffer.from(DASH5 + 'BEGIN ' + label + 'PRIVATE KEY' + DASH5 + '\nMIIEmadeup').toString('base64')]),
  ];
  for (const [name, line] of rows) assert.deepStrictEqual(scanLine(line), [name], line.slice(0, 40));
  for (const line of [
    'untrusted' + ' comment: minisign public key 0A1B2C3D', '-'.repeat(4) + ' BEGIN SSH2 PUBLIC KEY ' + '-'.repeat(4),
    // a comment line is free text: minisign's own signature file names the secret key in it, and the key line decides
    'untrusted' + ' comment: signature from minisign secret key', 'untrusted' + ' comment: signify secret key',
    // a signature (legacy `Ed` and prehashed `ED`) and a public key line, and a signify secret line of the wrong length
    keyLine('Ed', 72), keyLine('E' + 'D', 72), keyLine('Ed', 40), keyLine('Ed' + 'BK', 101), keyLine('Ed' + 'Sc' + 'B2', 153),
    // a line longer than the format's, which also ends in one `=`
    keyLine('Ed' + 'BK', 103), keyLine('Ed' + 'Sc' + 'B2', 155),
    // a line shorter than the format's, which also ends in one `=`
    keyLine('Ed' + 'BK', 97), keyLine('Ed' + 'Sc' + 'B2', 149),
    // a mixed-case age string is not Bech32; a recipient is public
    'AGE-SECRET-' + 'KEY' + '-1' + pickFrom(B32_UPPER, 58).toLowerCase(), 'age1' + pickFrom(B32_UPPER, 58).toLowerCase(),
    'age1pq1' + pickFrom(B32_UPPER, 58).toLowerCase(),
    // a certificate, a PKCS #7 bundle and a key-less SEQUENCE in base64 are not a PKCS#12 store; a length that is not the token's is not GnuPG's
    'data: ' + base64Of([0x30, 0x82, 3, 0x10, 0x30, 0x82, 2, 0x10, 0xa0, 3, 2, 1, 2]), 'data: ' + base64Of([0x30, 0x82, 3, 0x10, ...PKCS7_OID, 2, 0xa0, 0x82, 3, 1]),
    'data: ' + base64Of([0x30, 0x82, 9, 0xfc, 2, 1, 1, 0x30, 0x82, 9, 0xc2, ...PKCS7_OID, 1, 0xa0, 0x5a]), '(12:private' + '-key(3:rsa', '(10:public' + '-key(3:rsa',
    // the object id is there, but not where a store has it: another version, another tag, a byte too many before it, another content type
    ...DER_LENGTHS.flatMap((n) => [[0x30, ...n, 2, 1, 1, 0x30, ...n, ...PKCS7_OID, 1], [0x30, ...n, 2, 1, 3, 0x31, ...n, ...PKCS7_OID, 1], [0x30, ...n, 2, 1, 3, 0x30, ...n, 0, ...PKCS7_OID, 1], [0x30, ...n, 2, 1, 3, 0x30, ...n, ...PKCS7_OID, 5]])
      .map((head) => 'data: ' + base64Of([...head, 0xa0, 0x5a])),
    'a PuTTY key file opens with PuTTY-User-Key-File and a version', '"d": "short"', 'nsec1 is the prefix of a Nostr secret',
    // a certificate or a public key wrapped in base64 is public
    ...['CERTIFICATE', 'PUBLIC KEY'].map((label) => 'tls.crt: ' + Buffer.from(DASH5 + 'BEGIN ' + label + DASH5 + '\nMIIEmadeup').toString('base64')),
  ]) assert.deepStrictEqual(scanLine(line), [], line);
});

// The carrier names. Each value is assembled here, so no line of this file holds the shape it tests.
test('a value under a name with auth as a whole segment is judged, Docker\'s "auth" member included; author, oauth and authorization are other words', () => {
  const docker = Buffer.from('ci-user:' + mixed(24)).toString('base64');
  for (const line of ['    "au' + 'th": "' + docker + '",', 'BASIC_AU' + 'TH=' + mixed(30), 'proxyAu' + 'th: "' + mixed(30) + '"', 'au' + 'th = ' + mixed(30)]) {
    assert.deepStrictEqual(scanLine(line), ['generic-high-entropy-assignment'], line.slice(0, 24));
  }
  for (const line of [
    'author = ' + mixed(30), 'oauth_state=' + mixed(30), 'authorization: ' + mixed(30),
    // the canon's own carried shapes: a bare value with no digit, and a value that reads as code
    'calls.push({ u, ' + AUTH_KEY + ': init.headers.authorization });', 'const ' + AUTH_KEY + 'Mode = process.env.GITHUB_TOKEN ? 1 : 0;',
    'au' + 'th: resolveStateFor(profile)', '"au' + 'th": "short"',
  ]) assert.deepStrictEqual(scanLine(line), [], line.slice(0, 24));
});

test('a value under a name with auth as a segment, or an account id, is read as one value and for the names inside it too', () => {
  const key = mixed(24), url = 'https://a.example/login?', one = ['generic-high-entropy-assignment'], a = 'au' + 'th', print = fingerprint('a.py', one[0], key);
  for (const line of [
    a + ' = HTTPBasicAuth(pass' + `word="${key}")`, 'requests.get(url, ' + a + '=HTTPBearerAuth(tok' + `en="${key}"))`, a + ' = requests.auth.HTTPBasicAuth(pass' + `word="${key}")`,
    a + '_url=' + url + 'client_sec' + `ret="${key}"`, a + ': my-service.production.api_' + `key: ${key}`, a + ' = process.env.SERVICE_API_TOK' + `EN = "${key}"`, a + '=' + 'a'.repeat(60) + '/tok' + `en=${key}`,
    'account_id=' + hexOf(32) + '/api_tok' + `en="${key}"`,
  ]) assert.ok(scanText(line, 'a.py').some((h) => h.fp === print), line.replace(key, '...'));
  // the value as a whole is still judged, once for a run that names auth more than once
  assert.deepStrictEqual(scanLine(a + '=' + key), one);
  assert.deepStrictEqual(scanLine((a + '=').repeat(3) + key), one);
  assert.ok(scanText('account_id=' + hexOf(32) + '/' + a + '=' + key, 'a.py').some((h) => h.fp === print), 'an account id before it');
  assert.deepStrictEqual(scanLine(a + '="' + url + 'tok' + `en=${key}"`), [...one, ...one], 'the address and the value in it');
});

// The value behind an empty secret on the same line: the operator crosses the space, so the next name reads as the value of the one before it.
test('an empty secret does not hide the assignment behind it, whatever name leads the line; the name itself is no value', () => {
  const key = mixed(24), one = ['generic-high-entropy-assignment'], a = 'au' + 'th', tok = 'tok' + 'en', pw = 'production_database_pass' + 'word', sec = 'AZURE_STORAGE_CLIENT_SEC' + 'RET', print = fingerprint('a.py', one[0], key);
  for (const line of [
    `${a}=https://a.example/start?${tok}= ${pw}: ${key}`, `${a}: https://a.example/start?${tok}=  ${sec}="${key}"`, `account_id=${hexOf(32)}:${tok}= ${pw}: ${key}`,
    `${tok}= ${pw}: ${key}`, `url=https://a.example/start?${tok}= ${pw}: ${key}`, `${a}=(${tok}= ${pw}: ${key})`, `${tok}: "${pw}" : "${key}"`,
    `${tok}=https://a.example/start?${pw}= ${key}`, `${tok}=${mixed(30)}/${pw}=> ${key}`, `${tok}= spring.datasource-pass` + `word := ${key}`,
    `${tok}=${mixed(24)}?${pw}="${'a'.repeat(60)}#api_k` + `ey:${key}"`, // a value that is no hit under the name behind the first one is still walked inside
    `${tok}= ${pw}:service-account-private-k` + `ey:${sec}= ${key}`, `${tok}= aws_s3_b7_prod_x9_sec` + `ret_q4_k2: ${key}`,
  ]) assert.ok(scanText(line, 'a.py').some((h) => h.fp === print), line.replace(key, '...'));
  assert.deepStrictEqual(scanLine(`${tok}=${pw}:${key}`), one, 'one run that holds more than names is one value');
  for (const line of [`${tok}= production_database_username: ${key}`, `${tok}= ${pw}:`, `${tok}= ${pw}: changeme`, `${tok}=${'name-with-no-digit-in-it:'.repeat(6)}`]) assert.deepStrictEqual(scanLine(line), [], line.replace(key, '...'));
});

const added = (file, start, ...lines) => ['\0COMMIT ' + 'c'.repeat(40), `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -0,0 +${start},${lines.length} @@`, ...lines.map((l) => '+' + l), ''].join('\n');

test('a secret set by a command that takes a name and a value as two words is found, whatever its shell; another name, a reference or prose is not', () => {
  const NAME = 'R2_' + 'SECRET_ACCESS_KEY', hex = hexOf(64), key = mixed(40);
  const one = ['generic-high-entropy-assignment'];
  for (const value of [hex, key]) for (const line of [
    `setx ${NAME} ${value}`, `SETX.EXE ${NAME} "${value}" /M`, `setx /M "${NAME}" "${value}"`, `setx /s host /u me ${NAME} ${value}`, `cmd /c setx ${NAME} ${value}`,
    `setenv ${NAME} ${value}`, `set -gx ${NAME} ${value}`, `set -U -x ${NAME} '${value}'`, `ENV ${NAME} ${value}`,
    `[Environment]::SetEnvironmentVariable('${NAME}', '${value}', 'User')`, `Environment.SetEnvironmentVariable("${NAME}","${value}")`, `setx KEY ${value}`, `cmd /c setx KEY ${value}`,
  ]) assert.deepStrictEqual(scanLine(line), one, line.replace(value, '...'));
  for (const line of [
    `setx BUILD_ID ${hex}`, `setx ${NAME} %${NAME}%`, `set -gx ${NAME} $argv[1]`, `setx ${NAME}_SHA256 ${hex}`, `setx ${NAME} short`, `reset ${NAME} ${hex}`, `presetx ${NAME} ${hex}`, `MY_ENV ${NAME} ${hex}`, `my.setenv ${NAME} ${hex}`,
    'setx writes a token to the environment of every program started afterwards', `setenv ${NAME}`,
  ]) assert.deepStrictEqual(scanLine(line), [], line.replace(hex, '...'));
  // one value, one hit, where an operator stands too
  assert.deepStrictEqual(scanLine(`ENV ${NAME}=${key}`), one);
  assert.deepStrictEqual(scanLine(`setx OTHER x & setx ${NAME} ${key}`), one, 'the second command on a line');
  // only an option that takes an operand takes one, and an operator is never the value: another command after the pair changes nothing
  for (const options of ['', '/M ', '/m ', '/S host ', '/S host /U me /P word ', '/P ', '/U "a\\b c" ', "/U 'a b' ", '/M /S host ']) for (const tail of ['', ' & echo done', ' && echo done', ' | more', ' > log.txt', ' 2>&1', '; echo done', ' ; echo done', ' /M & echo done']) {
    assert.deepStrictEqual(scanLine(`setx ${options}${NAME} ${key}${tail}`), one, options + '|' + tail);
  }
  assert.deepStrictEqual(scanLine(`setx /M ${NAME} ${key} # every user`), one, '/M takes no operand, whatever stands after the pair');
  assert.deepStrictEqual(scanLine(`setx ${NAME} ">${key}"`), one, 'an operator inside quotes is part of the value');
});

test('an account id is judged only in its provider\'s shape, 32 hex characters, in every form that sets a name', () => {
  const id = hexOf(32);
  for (const line of [`R2_ACCOUNT_ID=${id}`, `export CF_ACCOUNT_ID="${id}"`, `$env:R2_ACCOUNT_ID = '${id}'`, `setx R2_ACCOUNT_ID ${id}`, `"account_id": "${id}",`, `accountId: ${id}`]) {
    assert.deepStrictEqual(scanLine(line), ['generic-high-entropy-assignment'], line.replace(id, '...'));
  }
  for (const line of [`R2_ACCOUNT_ID=${hexOf(31)}`, `R2_ACCOUNT_ID=${hexOf(33)}`, `account_id: "${mixed(32)}"`, 'account_id = 123456789012', `accounting_idea = ${id}`, `request_id = ${id}`]) assert.deepStrictEqual(scanLine(line), [], line.slice(0, 16));
});

test('a file pin (a file\'s name beside its git object id or SHA-256) is not a secret; the same value under a secret\'s own name is', () => {
  for (const n of [40, 64]) {
    const id = hexOf(n);
    for (const name of ['scripts/secret-gate.mjs', 'secret-scan.test.mjs', 'docs/token.md', 'config/api_key.json', 'src/password.py', 'my-token.js']) assert.deepStrictEqual(scanLine(`  '${name}': '${id}',`), [], name);
    for (const name of ['client_secret', 'secret-gate', 'config.secret', 'app.token', 'config.json.secret', 'mjs_token', 'server.key', 'my-token.json', 'client_secret.json', 'stripe_key.txt']) assert.deepStrictEqual(scanLine(`  '${name}': '${id}',`), ['generic-high-entropy-assignment'], name);
  }
  // a name that says nothing but a secret, with no folder before it, and a value glued to its operator, as a text search prints it, are no pin
  for (const name of ['secret.txt', 'token.json', 'api_key.json', 'private_key.toml', 'credentials.py', 'passwords.yml', 'key.html']) assert.strictEqual(scanLine(name + ': ' + hexOf(64)).length, 1, name);
  for (const name of ['secret-gate.mjs', 'docs/token.md', 'my-token.json']) for (const op of [':', '=']) assert.strictEqual(scanLine(name + op + hexOf(40)).length, 1, name + op);
  for (const line of ['secret-gate.mjs: ' + hexOf(64), 'secret-gate.mjs = ' + hexOf(64), 'src' + String.fromCharCode(92) + 'token.py: ' + hexOf(40)]) assert.deepStrictEqual(scanLine(line), [], line.slice(0, 22));
  // only a value of an id's exact length, and only hex: anything else under a file's name is judged as before
  for (const value of [hexOf(48), mixed(40)]) assert.deepStrictEqual(scanLine(`'secrets.json': '${value}'`), ['generic-high-entropy-assignment']);
});

test('a JWK member is judged by the object it sits in, in the tree and in a pushed hunk', () => {
  const d = '"d": "' + pickFrom(B64URL_ALPHA, 43) + '"', k = '"k": "' + pickFrom(B64URL_ALPHA, 43) + '"', oct = '"kty": "oct"';
  const lines = (text) => scanText(text, 'a.json').map((h) => `${h.line}:${h.pattern}`);
  const at = (n) => [n + ':jwk-private-key'];
  // "d" is an ordinary name in an object seen whole with no sign of a JWK in it or around it
  for (const text of [`{"id": 1, ${d}}`, `{\n  "a": "}",\n  ${d}\n}`, `{"id": 1, "in": {${d}}}`, `{"a": {${d}}, "b": {"kty": "EC"}}`]) assert.deepStrictEqual(lines(text), [], text.replace(d, 'd'));
  assert.deepStrictEqual(lines(`{"kty": "EC", ${d}}`), at(1));
  // the members any JWK may have are signs too, as names
  for (const m of ['"kid": "a"', '"alg": "ES256"', '"use": "sig"', '"key_ops": ["sign"]', '"x5c": []', '"x5t": "a"']) assert.deepStrictEqual(lines(`{${m}, ${d}}`), at(1), m);
  assert.deepStrictEqual(lines(`{"a": "kid alg use", ${d}}`), [], 'the words in a value');
  assert.deepStrictEqual(lines(`{\n  ${d},\n  "x": "{",\n  "kty": "OKP"\n}`), at(2), 'the "kty" after it, a brace in a string between');
  assert.deepStrictEqual(lines(`const jwk = { kty, crv, ${d} };`), at(1), 'a "kty" with no quotes');
  assert.deepStrictEqual(lines(`{"a": {${d}}, "keys": [{"kty": "EC", ${d}}]}`), at(1), 'one value in two objects of one line: the one in the JWK is reported');
  // an object that is not seen whole keeps its hit
  for (const text of [d, `{\n  ${d}\n`, `${d}\n}`]) assert.deepStrictEqual(lines(text).length, 1, 'an object cut open');
  // "k" is a key only beside "kty": "oct"
  assert.deepStrictEqual(lines(`{${oct}, ${k}}`), at(1));
  assert.deepStrictEqual(lines(`{\n  ${k},\n  "alg": "HS256",\n  ${oct}\n}`), at(2));
  assert.deepStrictEqual(lines(`{${oct}, "k": "${pickFrom(B64URL_ALPHA, 22)}"}`), at(1), 'a 128-bit key');
  for (const text of [`{${k}}`, `{"kty": "EC", ${k}}`, `{${oct}, "in": {${k}}}`, `{${oct}, "k": "${pickFrom(B64URL_ALPHA, 21)}"}`, `{${oct}, "k": "a value with spaces in it"}`]) assert.deepStrictEqual(lines(text), [], 'not a symmetric key');
  // a name's value may stand on a later line, whatever the line ends
  for (const nl of ['\n', '\r\n']) {
    assert.deepStrictEqual(lines(['{', '  "kty":', '    "oct",', '  ' + k, '}'].join(nl)), at(4), 'the "oct" under its name');
    assert.deepStrictEqual(lines(['{', '  "kty"', '    :', '', '    "oct",', '  ' + k, '}'].join(nl)), at(6), 'its colon too');
  }
  assert.deepStrictEqual(lines(`{${oct}, "k":\n  ${k.slice(5)}\n}`), at(2), 'a "k" under its name');
  assert.deepStrictEqual(lines(`{"kty": "EC", "d":\n  ${d.slice(5)}\n}`), at(2), 'a "d" under its name');
  for (const text of [`{"id": 1, "d":\n  ${d.slice(5)}\n}`, `{"kty": 5,\n  "oct": 1, ${k}}`, `{"kty": "EC" "oct", ${k}}`, `{"kty": ["oct"], ${k}}`, `{"kty":\n{"a": "oct"}, ${k}}`, `{"a": {"kty":}\n"oct", ${k}}`, `{"a": ["kty"], b: "oct", ${k}}`, `{"kty": "oct", ${k.slice(0, -1)}\n}`, `{"kty": "EC", "d":\n  ${d.slice(5, -1)}\n}`]) assert.deepStrictEqual(lines(text), [], 'not that name\'s value: ' + text.slice(0, 24));
  assert.deepStrictEqual(lines(`"jwk":\n  ${oct}\n  ${k}`), at(3), 'YAML with quoted keys: the string under a name is itself a name');
  // the push reads one hunk's added lines as one text, with the tree's line and fingerprint
  const body = ['{', '  ' + k + ',', '  ' + oct, '}'];
  const [hit] = scanPatch(added('a.json', 7, ...body));
  assert.deepStrictEqual([hit.line, hit.pattern, hit.fp], [8, 'jwk-private-key', scanText(body.join('\n'), 'a.json')[0].fp]);
  assert.deepStrictEqual(scanPatch(added('a.json', 2, '  ' + k + ',')), [], 'a "k" pushed without its "kty": the tree scan finds it');
  assert.strictEqual(scanPatch(added('a.json', 2, '  ' + d + ',')).length, 1, 'a "d" pushed alone is reported');
  assert.deepStrictEqual(scanPatch(added('a.json', 1, '{', '  ' + d, '}')), [], 'an object pushed whole with no "kty"');
  // a UTF-16 file is read the same way
  assert.strictEqual(scanLib.scanBytes(Buffer.from('\ufeff' + body.join('\r\n'), 'utf16le'), 'a.json').length, 1);
});

test('a JWK member name written with an escape is read as the name it is; an escape the reader does not decode leaves the object not seen whole', () => {
  const E = String.fromCharCode(92);
  const lines = (text) => scanLib.scanBytes(Buffer.from(text), 'a.json').map((h) => `${h.line}:${h.pattern}`);
  const hit = ['1:jwk-private-key'];
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', d = '"d": ' + v, k = '"k": ' + v;
  const every = (name) => [...name].map((c) => E + 'u00' + c.charCodeAt(0).toString(16)).join('');
  // JSON's own escape in either letter case, on one letter or on all, and the escapes of the languages JSON is pasted into
  for (const kty of [E + 'u006bty', E + 'u006Bty', 'k' + E + 'u0074y', every('kty'), E + 'x6bty', E + 'u{6b}ty', E + 'u{00006b}ty', E + 'kty', E + '153ty', E + 'U0000006bty', E + 'N{LATIN SMALL LETTER K}ty', E + 'u{110000}ty', E + 'u6b', 'k' + cc(0) + 'ty']) {
    assert.deepStrictEqual(lines(`{"${kty}": "EC", ${d}}`), hit, JSON.stringify(kty) + ' beside a "d"');
    assert.deepStrictEqual(lines(`{${k}, "${kty}": "oct"}`), hit, JSON.stringify(kty) + ' beside a "k"');
  }
  assert.deepStrictEqual(lines(`{"${every('kty')}": "EC", ${k}}`), [], 'a "kty" that is read and says another type');
  assert.deepStrictEqual(lines(`{"kty": "EC", "${every('d')}": ${v}}`), hit, 'an escaped "d"');
  for (const [c, hex] of [['d', '64'], ['k', '6b'], ['k', '6B']]) for (const name of [E + 'u00' + hex, E + 'u{' + hex + '}', E + 'u{0000' + hex + '}', E + 'x' + hex, E + c]) {
    assert.deepStrictEqual(lines(`{"kty": "oct", "${name}"\n: ${v}}`), ['2:jwk-private-key'], name);
  }
  assert.deepStrictEqual(lines(`{"kty": "oct", "${every('k')}": ${v}}`), hit, 'an escaped "k"');
  for (const oct of [every('oct'), E + '157ct']) assert.deepStrictEqual(lines(`{"kty": "${oct}", ${k}}`), hit, 'an escaped "oct"');
  assert.deepStrictEqual(lines(`{"kty": "EC", "d": "${E}u0041${v.slice(1)}}`), hit, 'an escape in the value');
  assert.deepStrictEqual(lines(`{${E}u006bty: 'EC', ${d}}`), hit, 'an escape in a bare name');
  assert.deepStrictEqual(lines(`{"a": 1, "${every('d')}": ${v}}`), [], 'an escaped "d" in an object with no "kty"');
  // an escaped name that is read and is another name settles nothing: the object is still seen whole
  for (const name of [`a${E}"b`, `a${E}${E}b`, `caf${E}u00e9`, `k${E}ty`, `a${E}/b`]) assert.deepStrictEqual(lines(`{"${name}": 1, ${d}}`), [], name);
  assert.deepStrictEqual(lines(`{"${E}153ty": "EC", "in": {${d}}}`), hit, 'the escape sits in the object around it, whose name it may be');
  assert.deepStrictEqual(lines(`{"re": "${E}153", ${d}}`), [], 'an undecoded escape in a value names nothing');
  // the push reads it as the tree does
  const text = `{"${E}u006bty": "EC", ${d}}`;
  assert.deepStrictEqual(scanPatch(added('a.json', 1, text)).map((h) => h.fp), scanText(text, 'a.json').map((h) => h.fp));
});

test('a "kty" that a brace in single quotes or in a comment moved into an object of its own still speaks for the members beside it', () => {
  const v = `"${pickFrom(B64URL_ALPHA, 43)}"`, of = (text) => scanText(text, 'a.js').map((h) => h.pattern), q = "'";
  for (const [type, name] of [['EC', 'd'], ['oct', 'k']]) {
    const member = `"${name}": ${v}`, kty = `"kty": "${type}"`;
    for (const text of [
      `{ ${q}x${q}: ${q}{${q}, ${kty} /* } */, ${member} }`, `{ ${member}, ${q}x${q}: ${q}{${q}, ${kty} /* } */ }`, `{ ${q}x${q}: ${q}{{${q}, ${kty} /* }} */, ${member} }`,
      `{\n  // {\n  ${kty}, // }\n  ${member}\n}`,
    ]) assert.deepStrictEqual(of(text), ['jwk-private-key'], text.replace(v, 'v'));
  }
  // the member next to it only: a value in another object of the file is none of its business, nor is an object around one with a public key
  assert.deepStrictEqual(of(`{"jwk": {"kty": "EC", "x": "a"}, "other": {"d": ${v}}}`), []);
  assert.deepStrictEqual(of(`{"jwk": {"kty": "EC", "x": "a"}}\n{"d": ${v}}`), []);
});

test('a sign of a JWK counts inside what this reader takes for one string, in the tree, in a hunk and in a whole push', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', q = "'", t = cc(96);
  // the pairs that hold one double quote each: a quoted string, a template string, a comment, a regular expression
  const pairs = [[`a: ${q}"${q}`, `b: ${q}"${q}`], [`a: ${t}"${t}`, `b: ${t}"${t}`], ['/* 5" */ a: 1', '/* 6" */ b: 2'], ['a: /"/', 'b: /"/'], ['a: 1 /* " */', '/* " */ b: 2'], [`a: /"${cc(92)}1/`, 'b: /"/']];
  inTemp((root) => {
    const d = repoIn(root, 'pairs'), found = ['jwk-private-key'], quiet = [];
    const files = {};
    const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
    pairs.forEach(([a, b], n) => {
      const of = (between, member = `"d": ${v}`) => `const o = { ${a}, ${between}, ${b}, ${member} };`;
      const forms = {
        'a kty': of('kty: "EC"'.replaceAll('"', q)), 'a quoted kty': of(`${q}kty${q}: ${q}EC${q}`), 'a kty and the member on the next line': of('kty: 1', `\n"d": ${v}`),
        'one lone quote, and the member on the next line': `const o = { ${a}, kty: ${q}EC${q},\n"d": ${v} };`,
        'a symmetric key': of(`kty: ${q}oct${q}`, `"k": ${v}`), 'a curve and no kty': of(`crv: ${q}Ed25519${q}`), 'a quoted curve': of(`${q}crv${q}: ${q}Ed25519${q}`), 'a curve right behind a comment': `const o = { /* " */ crv: ${q}Ed25519${q}, a: 1, /* " */ "d": ${v} };`, 'a short name and no kty': of(`${q}x${q}: ${q}a${q}`), 'a spread': of('...pub'), 'a curve right behind a brace': of(`in: {crv: ${q}Ed25519${q}}`),
        'an object around it': `const o = { ${a}, kty: ${q}EC${q}, ${b}, in: { "d": ${v} } };`,
      };
      for (const [what, text] of Object.entries(forms)) assert.deepStrictEqual(both(text), [found, found], `${what}: ${text.replace(v, 'v')}`);
      files[`key${n}.js`] = forms['a kty'] + '\n';
      files[`none${n}.js`] = of('id: 1') + '\n';
      // the same object with no sign of a JWK stays quiet
      for (const between of ['id: 1', `note: ${q}kitty${q}`, 'sekty: 1', 'dpi: 1', 'crvs: 1']) assert.deepStrictEqual(both(of(between)), [quiet, quiet], `${between}: ${a}`);
      for (const type of ['EC', 'octet']) assert.deepStrictEqual(both(of(`kty: ${q}${type}${q}`, `"k": ${v}`)), [quiet, quiet], `a "k" beside a type that is not "oct": ${type}: ${a}`);
    });
    const base = commitIn(d, { 'seed.txt': 'seed\n' }, 'seed'), top = commitIn(d, files, 'files');
    assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitBytesAt(d), { remote: null }).hits), pairs.map((p, n) => `diff:key${n}.js:jwk-private-key`), 'the whole push reports each of them and none of the others');
    // a word inside an ordinary string is not a name: only a "kty" is a sign wherever it stands
    for (const text of ['wait... done', 'a **bold** word', 'the x axis: y', '16dp and 8 dp']) assert.deepStrictEqual(both(`{"note": "${text}", "d": ${v}}`), [quiet, quiet], text);
    assert.deepStrictEqual(both(`{"note": "no kty here", "d": ${v}}`), [found, found]);
    assert.deepStrictEqual(both(`{"note": "a sekty word", "d": ${v}}`), [quiet, quiet]);
  });
});

test('a symmetric key beside a name this reader cannot read stays reported when the word "kty" stands beside it: only a "kty" read as a name says the type is known', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', E = cc(92), q = "'", found = ['jwk-private-key'], quiet = [];
  const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  const names = [`${E}u006bty: ${q}oct${q}`, `k${E}u0074y: ${q}oct${q}`, `"${E}N{X}ty": "oct"`];
  const words = ['note: "no kty here"', '"note": "no kty here"', '"note": "kty"', `note: "it's a kty"`, '/* no kty here */ a: 1', 'note: "an oct key, by its kty"'];
  inTemp((root) => {
    const files = {};
    names.forEach((name, n) => words.forEach((word, w) => {
      const text = `const key = { ${name}, ${word}, "k": ${v} };`;
      assert.deepStrictEqual(both(text), [found, found], text.replace(v, 'v'));
      files[`key${n}${w}.js`] = text + '\n';
    }));
    // the type is read, so the object is a key of that type and its "k" is not one
    for (const type of ['"kty": "EC"', `kty: ${q}EC${q}`, '"kty": "octet"']) assert.deepStrictEqual(both(`{ "${E}N{X}": 1, note: "no kty here", ${type}, "k": ${v} }`), [quiet, quiet], type);
    const d = repoIn(root, 'unread'), base = commitIn(d, { 'seed.txt': 'seed\n' }, 'seed'), top = commitIn(d, files, 'files');
    assert.deepStrictEqual(where(scanPushed(refLine(top, base), gitBytesAt(d), { remote: null }).hits), Object.keys(files).sort().map((name) => `diff:${name}:jwk-private-key`), 'the whole push reports each of them');
  });
});

test('a type read as a name and its value outweighs the words of a note in the same object: the note alone makes no member a symmetric key', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', q = "'", found = ['jwk-private-key'], quiet = [], k = `"k": ${v}`;
  const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  for (const note of ['"note": "kty oct"', '"note": "an oct key, by its kty"', `"x": "{ ${q}kty${q}: ${q}oct${q} }"`]) {
    for (const type of ['EC', 'OKP', 'RSA', 'AKP']) {
      const kty = `"kty": "${type}"`;
      for (const text of [`{${kty}, ${note}, ${k}}`, `{${k}, ${note}, ${kty}}`, `{${note},\n  ${k},\n  ${kty}}`, `{"in": {${kty}, ${note}}, ${k}}`, `{${k}, "in": {${note}, ${kty}}}`]) assert.deepStrictEqual(both(text), [quiet, quiet], text.replace(v, 'v'));
    }
    // so is a note in an object of its own, which has no type: it says nothing against the type that is read around it, and still speaks for the object further out
    assert.deepStrictEqual(both(`{"kty": "EC", ${k}, "in": {${note}}}`), [quiet, quiet]);
    assert.deepStrictEqual(both(`{"kty": T, ${k}, "in": {"kty": "EC", "a": {${note}}}}`), [found, found]);
    // the type is not read, is "oct", or stands in another object than the note: the words count as before
    for (const text of [`{${note}, ${k}}`, `{"kty": "oct", ${note}, ${k}}`, `{"kty": T.EC, ${note}, ${k}}`, `{"kty": kty, ${note}, ${k}}`, `{"kty": "", ${note}, ${k}}`, `{"kty": "OCT", ${note}, ${k}}`, `{"kty": "octet", ${note}, ${k}}`, `"kty": "EC"\n${note}\n${k}`, `{"other": {"kty": "EC"}, ${note}, ${k}}`, `{"in": {${note}}, ${k}}`]) assert.deepStrictEqual(both(text), [found, found], text.replace(v, 'v'));
  }
  // what is read as the type's value has to be the name of a type that is not symmetric: a longer string can hold the real one
  assert.deepStrictEqual(both(`{"kty": "EC or kty: ${q}oct${q}", ${k}}`), [found, found]);
  // the last type written is the one that counts: a second one, or what a spread can bring, takes the place of the first
  for (const more of ['"kty": T', '"kty": "oct"', '...opts', '**opts', '"a": 1, ...opts', '"a": 1, **opts']) assert.deepStrictEqual(both(`{"kty": "EC", ${more}, "note": "kty oct", ${k}}`), [found, found], more);
  for (const first of ['"kty": T', '"kty": "oct2"', '...opts', '**opts']) assert.deepStrictEqual(both(`{${first}, "kty": "EC", "note": "kty oct", ${k}}`), [quiet, quiet], first);
  // a value that is the word "kty" is no name, and a list, an object, a word or a last comma leaves the object read
  for (const more of ['"use": "kty"', '"key_ops": ["verify", "sign"]', '"a": [1, [b, "c"], {"d2": 1}]', '"in": {"a": 1}', '"a": ["b"], "c": ["d"]', '"a": true', '"a": null']) assert.deepStrictEqual(both(`{"kty": "EC", ${more}, "note": "kty oct", ${k}, }`), [quiet, quiet], more);
});

test('a type outweighs a note only where its object is read whole, member by member: anything else in it can change the type or hold one that is none', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', T = String.fromCharCode(96), found = ['jwk-private-key'], k = `"k": ${v}`, note = '"note": "kty oct"';
  const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  for (const more of [
    '["kt" + "y"]: "oct"', '[name]: "oct"', // a computed name can be the type's own
    `${T}kty${T}: 1`, "'kty': T", 'kty: T', 'name: "oct"', '"' + String.fromCharCode(92) + '1ty": 1', // and so can one that is not in double quotes
    '"a": 1 /* b */', '"a": b(1)', '"a": 1.5', '"a": [b(1)]', '"a": [typeof "b"]', '"a": [b[0]]', '"a": [[1] b]', '"a": {"b": c(1)}', '"a": [{"b": [c(1)]}]', '"a": "b\n', '"a": ...b', '"a" "b"', '"a", "b"', '...f(1)',
  ]) for (const text of [`{"kty": "EC", ${more}, ${note}, ${k}}`, `{${k}, ${more}, ${note}, "kty": "EC"}`]) assert.deepStrictEqual(both(text), [found, found], more);
  // the type's value is more than one string
  for (const value of ['"EC" && "oct"', '"EC" || "oct"', 'a ? "EC" : "oct"', '"EC".replace(a, "oct")', '"EC" + a', '("EC", "oct")', '["EC", "oct"][1]', '{"a": "EC"}.b', '"EC" "x"', 'f"EC"', '["EC"]', '{"a": "EC"}', 'EC', 'T, ..."EC"']) assert.deepStrictEqual(both(`{"kty": ${value}, ${note}, ${k}}`), [found, found], value);
  // what looks like a type is none: in a comment, in another kind of string, between a question mark and a colon
  for (const no of ['/* "kty": "EC" */ "a": 1', '// "kty": "EC",\n"a": 1', "'a': '\"kty\": \"EC\"'", `"a": ${T}"kty": "EC"${T}`, '"a": b ? "kty" : "EC"', '"a": /"kty": "EC"/']) assert.deepStrictEqual(both(`{${note}, ${no}, ${k}}`), [found, found], no);
  assert.deepStrictEqual(both(`{"kty": "EC", ${note}, ${k}`), [found, found], 'an object that is not seen to its end');
  // a brace in a comment closes an inner object early, and the member after it is read in the outer one
  assert.deepStrictEqual(both(`{"kty": "EC", "in": {'kty': "oct", "a": {/* } */ "b": 1}, ${note}, ${k}}}`), [found, found], 'a brace that is none, two objects down');
  // half an object in a line comment takes the members of the lines below
  for (const mark of ['//', '#', '<!--']) for (const text of [`{'kty': "oct", ${mark} {"kty": "EC",\n${note}, ${k}}`, `{'kty': "oct", ${mark} {"kty": "EC", "use": "kty",\n${note}, ${k}}`, `{'kty': "oct", ${mark} } {"in": {"kty": "EC",\n${k}, ${note}}`]) assert.deepStrictEqual(both(text), [found, found], text.replace(v, 'v'));
  assert.deepStrictEqual(both(`// a key\n{"kty": "EC", ${note}, ${k}}`), [[], []], 'a comment on another line');
  assert.deepStrictEqual(both(`{"kty": "EC", ${note}, ${k}, "a": [1}`), [found, found], 'a list that is not');
});

test('a "k" in an object that is not read whole is judged with the object around it too: a brace that is none can part it from its type', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', q = "'", found = ['jwk-private-key'], k = `"k": ${v}`, oct = '"kty": "oct"';
  const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  for (const text of [
    `{${oct}, // {\n${k}}`, `{${oct}, # {\n${k}}`, `{${oct}, /* { */ ${k}}`, `{${oct}, /*\n see {\n*/ ${k}}`, // in a comment
    `{${oct}, ${q}a${q}: ${q}{${q}, ${k}}`, `{${oct}, "a": /{/, ${k}}`, // in a string of another kind, in a regular expression
    `{${k}, // }\n${oct}}`, `{${oct}, // { {\n${k}}`, `{${oct}, // {\n${k}`, // one that closes, two, and an object that does not end
  ]) assert.deepStrictEqual(both(text), [found, found], text.replace(v, 'v'));
  for (const text of [`[{${oct}, "alg": "x"}, {"kty": "EC", ${k}}]`, `{"a": 1, ${k}}`, `{${oct}, "in": {"a": 1, ${k}}}`, `{"a": 1, // {\n${k}}`]) assert.deepStrictEqual(both(text), [[], []], text.replace(v, 'v'));
});

test('a long list of "k" in an object that is not read whole is read, and does not end the scan', () => {
  const k = `"k": "${pickFrom(B64URL_ALPHA, 43)}",`;
  assert.deepStrictEqual(scanText(`{x ${k.repeat(130000)} }`, 'k.js'), []);
});

test('the words of an inner object count for the object around it, unless that one is read whole and is public or has no type', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', q = "'", found = ['jwk-private-key'], k = `"k": ${v}`, note = '{"kty": "EC", "note": "kty oct"}';
  const both = (text) => [scanText(text, 'k.js'), scanPatch(added('k.js', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  for (const text of [
    `{"kty": T, ${k}, "in": ${note}}`, `{"in": ${note}, "kty": T, ${k}}`, `{"kty": "o" + "ct", ${k}, "in": ${note}}`, // a type that is a name, or an expression
    `{"kty": ${q}oct${q}, ${k}, "in": ${note}}`, `{"kty": // a\n"oct", ${k}, "in": ${note}}`, // in single quotes, behind a comment
    `{"kty": ${q}oct${q}, ${k}, "in": {"kty": "EC", "note": "kty oct", "use": "kty"}}`, `{"kty": T, ${k}, "in": {"a": 1, "b": ${note}}}`, // the type's word as a value too; two objects in
  ]) assert.deepStrictEqual(both(text), [found, found], text.replace(v, 'v'));
  for (const text of [`{"kty": "EC", ${k}, "in": ${note}}`, `{${k}, "in": ${note}}`, `{"kty": T, ${k}, "in": {"kty": "EC"}}`]) assert.deepStrictEqual(both(text), [[], []], text.replace(v, 'v'));
});

test('a "k" that is pushed without its type is read in its whole committed file, with the fingerprint of the tree scan', () => {
  const v = '"' + pickFrom(B64URL_ALPHA, 43) + '"', k = `  "k": ${v}`, old = '  "k": "changeme"', name = '  "k":\n    ';
  const cases = {
    above: ['{\n  "kty": "oct",\n' + old + ',\n  "alg": "HS256"\n}\n', '{\n  "kty": "oct",\n' + k + ',\n  "alg": "HS256"\n}\n', ['jwk-private-key 3']],
    below: ['{\n' + old + ',\n  "kty": "oct"\n}\n', '{\n' + k + ',\n  "kty": "oct"\n}\n', ['jwk-private-key 2']],
    next: ['{\n  "kty": "oct",\n' + old + '\n}\n', '{\n  "kty": "oct",\n' + name + v + '\n}\n', ['jwk-private-key 4']], // its value on the line after its name
    crlf: ['{\r\n  "kty": "oct",\r\n  "k": "changeme"\r\n}\r\n', '{\r\n  "kty": "oct",\r\n  "k"\r\n  : ' + v + '\r\n}\r\n', ['jwk-private-key 4']], // its name at the end of a line that ends in CR LF
    public: ['{\n  "kty": "EC",\n' + old + '\n}\n', '{\n  "kty": "EC",\n' + k + '\n}\n', []],
    whole: ['{\n  "a": 1\n}\n', '{\n  "kty": "oct",\n' + k + '\n}\n', ['jwk-private-key 3']], // the hunk holds the whole object, and the key is told once
    beside: ['{\n  "kty": "oct",\n' + k + '\n}\n{\n}\n', '{\n  "kty": "oct",\n' + k + '\n}\n{\n' + old + '\n}\n', []], // the key itself did not change
  };
  inTemp((root) => {
    const d = repoIn(root, 'alone'), files = (n) => Object.fromEntries(Object.entries(cases).map(([f, c]) => [f + '.json', c[n]]));
    const base = commitIn(d, files(0), 'before'), top = commitIn(d, files(1), 'after');
    const { hits } = scanPushed(refLine(top, base), gitBytesAt(d), { remote: null });
    for (const [f, [, text, want]] of Object.entries(cases)) {
      const mine = hits.filter((h) => h.file === f + '.json');
      assert.deepStrictEqual(mine.map((h) => `${h.pattern} ${h.line}`), want, f);
      assert.deepStrictEqual(mine.map((h) => h.fp), want.length ? scanText(text, f + '.json').map((h) => h.fp) : [], f + ': one acknowledgement clears both');
    }
    // only a key object's hits are taken from the file: a password under a keyword line that did not change stays with the tree scan, as the limits at the top say
    const word = 'machine h login u ' + NETRC_KEY + '\n', net = commitIn(d, { '.netrc': word + '  changeme\n' }, 'the word'), next = commitIn(d, { '.netrc': word + '  ' + pickFrom(B64URL_ALPHA, 24) + '\n# "k":\n' }, 'the value');
    assert.deepStrictEqual(scanPushed(refLine(next, net), gitBytesAt(d), { remote: null }).hits, []);
  });
});

test('a "d" in an object with no "kty" is a private key when another JWK member or a spread stands in that object, or a sign of a JWK around it', () => {
  const v = (n) => pickFrom(B64URL_ALPHA, n), d = '"d": "' + v(43) + '"', E = String.fromCharCode(92);
  const both = (text) => [scanText(text, 'a.json'), scanPatch(added('a.json', 1, ...text.split('\n')))].map((hits) => hits.map((h) => h.pattern));
  const found = [['jwk-private-key'], ['jwk-private-key']], quiet = [[], []];
  const sixth = v(171);
  for (const text of [
    `{"crv": "Ed25519", "x": "${v(43)}", "y": "${v(43)}", ${d}}`,
    `{"d": "${v(342)}", "p": "${sixth}", "q": "${sixth}", "dp": "${sixth}", "dq": "${sixth}", "qi": "${sixth}"}`,
    `const priv = { ...pub, ${d} };`, `priv = {${d}, **pub}`, `const priv = {crv, ${d}};`,
    `{"kty": "EC", "private": {${d}}}`, `{"private": {"a": {${d}}}, "kty": "EC"}`, `{"crv": "Ed25519", "private": {${d}}}`,
    ...['crv', 'x', 'y', 'n', 'e', 'p', 'q', 'dp', 'dq', 'qi'].flatMap((name) => [`{"${name}": "a", ${d}}`, `{${name}: "a", ${d}}`, `{${d},\n "${name}"\n: "a"}`]),
  ]) assert.deepStrictEqual(both(text), found, text.replace(/[\w-]{40,}/g, '...'));
  // a member's name inside a value, a spread inside a string, and what stands outside every brace are no sign
  for (const text of [`{"id": "x", "axis": "y", ${d}}`, `{"id": "...", "b": "**", ${d}}`, `**bold** text ... x: 1\n{"id": 1, ${d}}`]) assert.deepStrictEqual(both(text), quiet, text.replace(/[\w-]{40,}/g, '...'));
  // a backslash outside double quotes is a sign only where it can spell a name
  const k = '"k": "' + v(43) + '"';
  for (const text of [`const m = {${k}, re: /${E}d+/};`, `const m = {${d}, re: /${E}d+/};`, `path: C:${E}Users${E}me\n${k}`]) assert.deepStrictEqual(both(text), quiet, text.replace(/[\w-]{40,}/g, '...'));
  for (const name of [`k${E}u0074y`, `k${E}u{74}y`]) assert.deepStrictEqual(both(`{${name}: "oct", ${k}}`), found, name);
});

test('a marker\'s fingerprint covers a body in short lines, in lines that hold other text, and its last line', () => {
  const D = '-'.repeat(5), E = String.fromCharCode(92), head = D + 'BEGIN ' + 'PRIVATE KEY' + D, end = D + 'END ' + 'PRIVATE KEY' + D;
  const wrap = (n, count) => Array.from({ length: count }, () => pickFrom(B62_ALPHA, n));
  const shared = wrap(64, 2);
  const forms = {
    'a last line of two characters': () => [head, ...shared, pickFrom(B62_ALPHA, 2) + '==', end],
    'a last line of fifteen': () => [head, ...shared, pickFrom(B62_ALPHA, 15), end],
    'a mail quoted three deep': () => [head, ...wrap(64, 2), end].map((l) => '> > > ' + l),
    'an encrypted key in a quoted mail': () => [head, 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: DES-EDE3-CBC,00', '', ...wrap(64, 2), end].map((l) => '> ' + l),
    'a log line': () => [head, ...wrap(64, 2), end].map((l) => '2026-01-01 10:00:00 INFO app - ' + l),
    'a source line of five tokens': () => [head, ...wrap(64, 2), end].map((l) => `key = key + "${l}" ;`),
    'short lines in code': () => [head, ...wrap(12, 4), end].map((l) => `  '${l}${E}n' +`),
  };
  for (const n of [8, 12, 15]) {
    forms['lines of ' + n] = () => [head, ...wrap(n, 6), end];
    forms['lines of ' + n + ' in a JSON string'] = () => ['"key": "' + [head, ...wrap(n, 6), end].join(E + 'n') + '"'];
  }
  const one = (text) => { const hits = scanText(text, 'k').filter((h) => h.pattern === 'private-key-pem'); assert.strictEqual(hits.length, 1); return hits[0].fp; };
  for (const [what, make] of Object.entries(forms)) {
    const [a, b] = [make(), make()].map((l) => l.join('\n'));
    assert.notStrictEqual(one(a), one(b), what + ': two keys, two fingerprints');
    assert.strictEqual(one('note\n' + a + '\n\nmore text about it\n'), one(a), what + ': the text around the key does not move it');
  }
  // a line of very many runs is read, not thrown on
  one(head + '\n' + (pickFrom(B62_ALPHA, 16) + '.').repeat(200000));
  for (const text of ['\nExample', '\nCertificate is', '\n-------- Important --------', '\n...\n' + shared[0], ' + body +\nThe rest is prose.']) assert.strictEqual(one(head + text), one(head), 'no body: ' + JSON.stringify(text.slice(0, 12)));
});

test('a big-endian body that ends the bytes with no line end is fingerprinted to its last character', () => {
  const D = '-'.repeat(5), head = D + 'BEGIN ' + 'PRIVATE KEY' + D, b = pickFrom(B62_ALPHA, 63);
  const wide = Buffer.from('little '.repeat(40), 'utf16le');
  const front = Buffer.concat([wide, Buffer.from(wide).swap16(), Buffer.from('\n')]);
  const spelled = { utf16le: (s) => Buffer.from(s, 'utf16le'), utf16be: (s) => Buffer.from(s, 'utf16le').swap16(), utf32le: (s) => Buffer.from([...s].flatMap((c) => [c.charCodeAt(0), 0, 0, 0])), utf32be: (s) => Buffer.from([...s].flatMap((c) => [0, 0, 0, c.charCodeAt(0)])) };
  for (const [name, spell] of Object.entries(spelled)) for (const c of 'AB') {
    assert.deepStrictEqual(scanLib.spelledHits(Buffer.concat([front, spell(head + '\n' + b + c)]), 'k').map((h) => h.fp), [scanText(head + '\n' + b + c, 'k')[0].fp], name);
  }
});

test('the plain search of a binary finds a provider key with a stray NUL inside it, named as the text reading names it, at a window\'s edge too', () => {
  const N = cc(0), W = 1 << 20;
  let x = 5;
  const noise = (n) => Buffer.from(Array.from({ length: n }, () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) >> 12) & 0xff));
  const hits = (bytes) => scanLib.spelledHits(bytes, 'p.png', { plain: true }).map((h) => `${h.pattern} ${h.fp}`);
  const probe = (bytes) => { const p = scanLib.spelledProbe({ plain: true }); for (let i = 0; i < bytes.length; i += 65536) p.feed(bytes.subarray(i, i + 65536)); p.end(); return p.found(); };
  const id = (k, name) => [`${name} ${fingerprint('p.png', name, k)}`];
  const tail = noise(40000), long = noise(2 * W + 100);
  for (const name of ['aws-access-key-id', 'github-token', 'google-api-key']) {
    const key = SAMPLES[name];
    for (const at of [50, W - 9, W + 3, 2 * W - 2]) for (const cut of [1, key.length - 1]) {
      const bytes = Buffer.concat([long.subarray(0, at), Buffer.from(' ' + key.slice(0, cut) + N + N + key.slice(cut) + ' '), tail]);
      assert.deepStrictEqual([hits(bytes), probe(bytes)], [id(key, name), true], `${name} at ${at}, cut at ${cut}`);
    }
  }
  // the body under a marker that holds the NUL is part of its fingerprint
  const D = '-'.repeat(5), head = D + 'BEGIN ' + 'PRIVATE KEY' + D, cutHead = head.slice(0, 9) + N + head.slice(9), body = '\n' + pickFrom(B62_ALPHA, 64);
  for (const under of [body, body.slice(0, 20) + N + body.slice(20)]) assert.deepStrictEqual(hits(Buffer.concat([noise(20), Buffer.from('\n' + cutHead + under)])), [`private-key-pem ${scanText(head + body, 'p.png')[0].fp}`]);
  // a key longer than one window's overlap is read whole, and what the text reading names twice is named twice here
  const open = SAMPLES['gitlab-pat'], more = mixed(30000);
  for (const [at, bytes] of [[W - 500, open + more.slice(0, 9) + N + more.slice(9)], [70, open + N + more.slice(0, 9)]]) {
    const want = scanLib.scanBytes(Buffer.from(' ' + bytes + ' '), 'p.png').filter((h) => h.pattern === 'gitlab-pat').map((h) => `${h.pattern} ${h.fp}`);
    assert.deepStrictEqual(hits(Buffer.concat([long.subarray(0, at), Buffer.from(' ' + bytes + ' '), tail])).sort(), want.sort(), 'at ' + at);
  }
  // a whole key between NULs is one hit; a key in a wide spelling is still the one hit of that spelling; random bytes hold none
  const aws = SAMPLES['aws-access-key-id'];
  assert.deepStrictEqual(hits(Buffer.concat([noise(20), Buffer.from(N + aws + N), tail])), id(aws, 'aws-access-key-id'));
  assert.strictEqual(hits(Buffer.concat([noise(99), Buffer.from('\n '), Buffer.from(' ' + aws + ' ', 'utf16le'), noise(99)])).length, 1);
  assert.deepStrictEqual([hits(long), probe(long)], [[], false]);
});

test('a fingerprint follows a value\'s own bytes where they are not UTF-8, in the tree and in the push', () => {
  const file = (name, bytes) => Buffer.from(added(name, 1, ...bytes.toString('latin1').split('\n')), 'latin1');
  const canonical = (secret) => Buffer.concat([Buffer.from('(11:private' + '-key(3:ecc(1:d32:'), Buffer.from(secret, 'latin1'), Buffer.from(')))')]);
  const named = (tail) => Buffer.concat([Buffer.from('api_' + 'key = "' + mixed(24)), Buffer.from(tail, 'latin1'), Buffer.from('"')]);
  const filler = named('');
  const latin = (tail) => Buffer.concat([filler.subarray(0, -1), Buffer.from(tail, 'latin1'), Buffer.from('"')]);
  const pairs = {
    'two keys in high bytes': [canonical('\xf0'.repeat(32)), canonical('\xf1'.repeat(32))],
    'a cut character': [canonical('\xe0\xb8'), canonical('\xe0\xb9')],
    'an overlong form and a surrogate': [canonical('\xc0\x80'), canonical('\xed\xa0\x80')],
    'overlong forms of three bytes': [canonical('\xe0\x80\x80'), canonical('\xe0\x81\x80')],
    'overlong forms of four bytes': [canonical('\xf0\x80\x80\x80'), canonical('\xf0\x81\x80\x80')],
    'past the last code point': [canonical('\xf4\x90\x80\x80'), canonical('\xf4\x90\x80\x81')],
    'a real U+FFFD and a broken byte': [canonical('\xef\xbf\xbd'), canonical('\xff')],
    'one line end': [canonical('ab\r\ncd'), canonical('ab\ncd')],
    'two Latin-1 values': [latin('\xe4'), latin('\xf6')],
  };
  for (const [what, two] of Object.entries(pairs)) {
    const [a, b] = two.map((bytes) => scanLib.scanBytes(bytes, 'k').map((h) => h.fp));
    assert.deepStrictEqual([a.length, b.length], [1, 1], what);
    assert.notStrictEqual(a[0], b[0], what);
    two.forEach((bytes, i) => assert.deepStrictEqual(scanPatch(file('k', bytes)).map((h) => h.fp), [a, b][i], what + ': the push names it as the tree does'));
  }
  // text that is UTF-8 keeps the fingerprint of its characters, one that holds a real U+FFFD or a character outside the first plane too
  for (const tail of ['', '\ufffd', '\u{1f480}', '\u0e01']) {
    const value = filler.toString().slice('api_key = "'.length, -1) + tail;
    assert.strictEqual(scanLib.scanBytes(Buffer.from('api_' + 'key = "' + value + '"'), 'k')[0].fp, createHash('sha256').update('k\0generic-high-entropy-assignment\0' + value).digest('hex').slice(0, 16));
  }
  // every byte sequence reads back to itself, so no two of them can share one
  let x = 7;
  const noise = Buffer.from(Array.from({ length: 4096 }, () => (x = (x * 1103515245 + 12345) & 0x7fffffff) >> 16 & 0xff).filter((n) => n !== 10 && n !== 13 && n !== 0));
  const fp = createHash('sha256').update(Buffer.concat([Buffer.from('k\0gnupg-private-key\0(11:private' + '-key(\n'), noise, Buffer.from(')')])).digest('hex').slice(0, 16);
  assert.strictEqual(scanLib.scanBytes(Buffer.concat([Buffer.from('(11:private' + '-key('), noise, Buffer.from(')')]), 'k').find((h) => h.pattern === 'gnupg-private-key').fp, fp);
});

test('a GnuPG key printed over several lines is told, in a text, in wide text and at a push, and a sentence that ends on the name is not', () => {
  const n = (c) => c.repeat(64), key = (body, eol = '\n', name = '(private' + '-key') => [name + ' ', ' (rsa ', '  (n #' + body + '#)', '  (e #010001#)', '  )', ' )', ''].join(eol);
  const told = (text) => scanLib.scanBytes(Buffer.isBuffer(text) ? text : Buffer.from(text), 'k').filter((h) => h.pattern === 'gnupg-private-key');
  for (const [what, text] of [['as printed', key(n('AB'))], ['with a CRLF line end', key(n('AB'), '\r\n')], ['protected', key(n('AB'), '\n', '(protected' + '-private-key')], ['a blank line under the name', ((k) => k.slice(0, k.indexOf('\n')) + '\n' + k.slice(k.indexOf('\n')))(key(n('AB')))],
    ['in UTF-16 with a mark', Buffer.from('\ufeff' + key(n('AB')), 'utf16le')]]) assert.deepStrictEqual(told(text).map((h) => h.line), [1], what);
  for (const text of ['the store keeps its key (private' + '-key\nand its public part) in one file\n', key(n('AB'), '\n', '(public' + '-key'), key(n('AB'), '\n', '(shadowed' + '-private-key'), '(private' + '-key\n']) assert.deepStrictEqual(told(text), [], text.slice(0, 40));
  // the fingerprint is the key's: another body has another, and what follows the key has no part in it
  const fp = (text) => told(text)[0].fp;
  assert.notStrictEqual(fp(key(n('AB'))), fp(key(n('CD'))));
  assert.strictEqual(fp(key(n('AB'))), fp(key(n('AB')) + 'and some words after it\n'));
  for (const under of ['(another list)\n', '\n(another list)\n', 'metadata\n', n('EF') + '\n']) assert.strictEqual(fp(key(n('AB')) + under), fp(key(n('AB'))), 'the key ends where its parenthesis closes: ' + under.trim().slice(0, 14));
  // whatever stands on the lines above the secret part: a quoted name alone on its line, one that holds a parenthesis, a line of words, and the first list on the name's own line
  const list = (body, name, first = '\n (ecc') => '(private' + '-key' + first + '\n  (curve\n   ' + name + ')\n  (d #' + body + '#)))\n';
  for (const [name, first, moves] of [['"NIST curve"'], ['"a \\" ))) b"', undefined, true], ['plain words of text here'], ['"NIST curve"', ' (ecc']]) {
    assert.notStrictEqual(fp(list(n('AB'), name, first)), fp(list(n('CD'), name, first)), name + first);
    assert.strictEqual(fp(list(n('AB'), name, first)), fp(list(n('AB'), name, first).replaceAll('\n', '\r\n') + (moves ? '' : '(another list)\n')), name + first); // moves: one of the three readings of its quotes runs on, so the lines under such a key count too
  }
  // two keys are two names, whole or cut, however a quote is written and whatever its own line holds before it: a quoted name may close or open a parenthesis of its own
  for (const escape of [0, 1, 3]) for (const quoted of ['a )) b', 'a ))) b', 'a ( b', 'a (( b', 'plain']) for (const before of ['', '"', '"k": "', '"a" "']) for (const end of [')))', '']) {
    const [x, y] = ['AB', 'CD'].map((c) => before + list(n(c), BS.repeat(escape) + '"' + quoted + BS.repeat(escape) + '"').replace(')))\n', end)).map((t) => told(t).map((h) => h.fp));
    assert.strictEqual(x.length, 1);
    assert.notDeepStrictEqual(x, y, [escape, quoted, before, end].join(' | '));
  }
  // a key that never closes keeps all there is under it
  assert.notStrictEqual(fp(list(n('AB'), 'x').replaceAll(')', '')), fp(list(n('CD'), 'x').replaceAll(')', '')));
  // at a push: the whole key added, and its first line put above lines the commit left unchanged
  inTemp((root) => {
    const d = repoIn(root, 'w'), whole = key(n('AB')), rest = whole.slice(whole.indexOf('\n') + 1);
    const base = commitIn(d, { 'b.txt': rest }, 'base'), top = commitIn(d, { 'a.txt': whole, 'b.txt': whole }, 'keys');
    const hits = scanPushed(refLine(top, base), gitBytesAt(d)).hits.filter((h) => h.pattern === 'gnupg-private-key');
    assert.deepStrictEqual(hits.map((h) => [h.file, h.line, h.fp]).sort(), ['a.txt', 'b.txt'].map((f) => [f, 1, scanLib.scanBytes(Buffer.from(whole), f).find((h) => h.pattern === 'gnupg-private-key').fp]));
  });
});

test('a GnuPG key printed over several lines is told in code, in a JSON string, in a quoted message and under a comment line, and a list of names is not', () => {
  const name = '(private' + '-key', slash = String.fromCharCode(92), n = (c) => c.repeat(64);
  const lines = (body) => [name, ' (ecc', '  (curve "a ))) name")', '  (d #' + body + '#)))'], esc = (l) => l.replaceAll('"', slash + '"');
  const told = (text) => scanText(text, 'k').filter((h) => h.pattern === 'gnupg-private-key');
  for (const [what, write] of [
    ['a JSON string', (l) => '{"key": "' + l.map(esc).join(slash + 'n') + '", "next": "(a)"}'],
    ['behind other words of a JSON string', (l) => '{"key": "a note, ' + l.map(esc).join(slash + 'n') + '"}'],
    ['behind other words, on one line', (l) => '{"key": "a note, ' + l.map(esc).join('') + '"}'],
    ['behind an inch mark, in plain text', (l) => '5" ' + l.join('\n')],
    ['two in one JSON line', (l) => '["' + l.map(esc).join(slash + 'n') + '", "(public' + '-key"]'],
    ['strings joined in code', (l) => l.map((x) => '  "' + esc(x) + slash + 'n" +').join('\n')],
    ['a list of strings', (l) => l.map((x) => "  '" + x + "',").join('\n')],
    ['a quoted message', (l) => l.map((x) => '> ' + x).join('\n')],
    ['a comment line under the name', (l) => [l[0], '; made ( for a test', ...l.slice(1)].join('\n')],
    ['two other comment lines', (l) => [l[0], '# made ( for a test', '// and more', ...l.slice(1)].join('\n')],
  ]) {
    const [a, b] = [n('AB'), n('CD')].map((body) => told(write(lines(body)) + '\n'));
    assert.deepStrictEqual([a.map((h) => h.line), b.length], [[1], 1], what);
    assert.notStrictEqual(a[0].fp, b[0].fp, what + ': two keys, two fingerprints');
    assert.strictEqual(told(write(lines(n('AB'))) + '\n(another list)\n')[0].fp, a[0].fp, what + ': what follows the key has no part in it');
  }
  for (const text of ["['" + name + "',\n '(public" + "-key']\n", 'the store keeps "' + name + '" and\n(more words)\n', '"' + name + slash + 'nand words"\n(more)\n', name + '\n; a comment\nwords\n(more)\n']) assert.deepStrictEqual(told(text), [], text);
  // many names over one long gap, or none closed: read once, not once a name
  for (const text of [('; ' + name + '\n').repeat(60000), (name + '\n(\n').repeat(60000), (name + ' ').repeat(60000), '"' + name + slash + 'n' + slash.repeat(300000) + '"', name + '\n(' + slash.repeat(300000)]) { _resetWorkCountForTests(); told(text); assert.ok(_workCountForTests('under') <= 6 * text.length, 'what is read grows with the text'); }
});

test('a minisign or signify secret key is told where its key line is escaped, wrapped, joined in code or cut, and its comment line alone is not', () => {
  const slash = String.fromCharCode(92), note = (who) => 'untrusted' + ' comment: ' + who + ' secret key', wrap = (key, n) => key.match(new RegExp('.{1,' + n + '}', 'g'));
  const signify = (text, file = 'k') => scanText(text, file).filter((h) => h.pattern === 'signify-secret-key');
  const other = (key) => key.slice(0, 40) + (key[40] === 'A' ? 'B' : 'A') + key.slice(41);
  for (const key of [keyLine('Ed' + 'BK', 100), keyLine('Ed' + 'Sc' + 'B2', 152), keyLine('Ed\0\0' + 'B2', 152)]) {
    const last = key.slice(0, -1);
    assert.match(key, /[^=]=$/, 'the key ends in one sign, the one the rows below take off or write another way');
    for (const [what, write] of [
      ...['n', 'r' + slash + 'n', 't', 'u000a', 'x0a', '012', '12', 'v', 'f', 'U0000000a'].map((e) => ['behind an escape, ' + e, (k) => '{"a": "' + note('minisign') + slash + e + k + slash + 'n"}']),
      ['behind an escape, with no comment line', (k) => 'KEY="x' + slash + 'n' + k + '"'], ['behind a percent escape', (k) => 'a=' + note('signify') + '%0A' + k],
      ...['%250A', '=0A', '/', '+'].map((e) => ['behind its comment and ' + e, (k) => note('signify') + e + k]), ...['+', '++', '> +'].map((e) => ['in a patch, with a comment that names no key: ' + e, (k) => e + 'untrusted' + ' comment: laptop\n' + e + k]),
      ['its last sign left out', (k) => k.slice(0, -1)], ['its last sign in percents', (k) => k.slice(0, -1) + '%3D'], ['its last sign an escape', (k) => '"' + k.slice(0, -1) + slash + 'u003d"'],
      ['wrapped', (k) => note('minisign encrypted') + '\n' + wrap(k, 64).join('\n')], ['wrapped, CRLF, quoted', (k) => '> ' + note('signify') + '\r\n>\r\n' + wrap(k, 70).map((l) => '> ' + l).join('\r\n')],
      ['joined in code', (k) => '"' + note('a') + slash + 'n" +\n' + wrap(k, 50).map((l) => '  "' + l + '"').join(' +\n')], ['joined on one line', (k) => '"' + note('a') + slash + 'n" + "' + k.slice(0, 60) + '" + "' + k.slice(60) + '"'],
      ['cut', (k) => note('minisign') + '\n' + k.slice(0, 60)], ['two comments, the key behind the second', (k) => '"' + note('a') + '", "' + note('b') + slash + 'n' + k.slice(0, 80) + '"'],
    ]) {
      const [a, b] = [key, other(key)].map((k) => signify(write(k) + '\n'));
      assert.strictEqual(a.length, 1, what);
      assert.notStrictEqual(a[0].fp, b[0].fp, what + ': two keys, two fingerprints');
    }
    // the parts of one key give one fingerprint however they are split, and what stands under a whole one has no part in it
    const fps = [40, 64, 76].map((n) => signify(note('a') + '\n' + wrap(last, n).join('\n') + '\nABCDEFGH more words\n')[0].fp);
    fps.push(signify(note('a') + '\n' + wrap(last, 64).join('\n') + ' and words\n')[0].fp, signify('"' + note('a') + slash + 'n' + wrap(last, 64).join(slash + 'n') + '"')[0].fp);
    assert.strictEqual(new Set(fps).size, 1);
    // the first text under the comment decides, a few lines down at most
    for (const text of ['words\n' + wrap(key, 64).join('\n'), '\n'.repeat(8) + wrap(key, 64).join('\n'), key.slice(0, 39), '', 'words']) assert.deepStrictEqual(signify(note('a') + '\n' + text + '\n'), [], text.trim().slice(0, 12));
    assert.strictEqual(signify(note('a') + '\n' + '\n'.repeat(7) + wrap(key, 64).join('\n')).length, 1, 'seven blank lines between');
  }
  // a signature file names the secret key it was made with
  assert.deepStrictEqual(signify('untrusted' + ' comment: signature from minisign secret key\n' + keyLine('Ed' + 'BK', 70)), []);
  // a pushed comment line above a wrapped key that stood already is named as the tree names it
  const body = '\n' + wrap(keyLine('Ed' + 'BK', 100), 64).join('\n') + '\n', tree = signify(note('a') + body);
  for (const n of [1, 2]) { // the comment line alone, and with the first part of the key
    const added = (note('a') + body).split('\n').slice(0, n).map((l) => '+' + l);
    const hits = scanPatch(['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k b/k', '--- a/k', '+++ b/k', '@@ -0,0 +1,' + n + ' @@', ...added, ''].join('\n'), { treeHits: () => scanText(note('a') + body, 'k') });
    assert.deepStrictEqual(hits.map((h) => [h.line, h.fp]), tree.map((h) => [h.line, h.fp]));
  }
  // many comments over a long gap, on one line, or each with its whole key on one line: what is read grows with the text
  for (const text of [(note('a') + '\n').repeat(40000), (note('a') + ' ').repeat(40000), (note('a') + '\n\n\n').repeat(30000) + 'x', (note('a') + slash + 'n' + keyLine('Ed' + 'BK', 100) + ' ').repeat(60000)]) { _resetWorkCountForTests(); signify(text); assert.ok(_workCountForTests('under') <= text.length); }
});

test('a push that adds only a key\'s naming line, or a JWK\'s "k" alone, to wide text asks the committed file, and names the key as the tree does', () => {
  const body = ' (ecc\n  (curve Ed25519)\n  (d #' + 'AB'.repeat(32) + '#)))\n', name = '(private' + '-key\n', above = 'one Ċ\ntwo\n'; // Ċ is 0A 01: git cuts a line inside it
  const jwk = (k) => '{\n "note": "Ċ",\n "kty": "oct",\n "k": "' + k + '"\n}\n', k = pickFrom(B62_ALPHA, 43);
  const le = (t) => Buffer.from(t, 'utf16le'), be = (t) => le(t).swap16(), mark = '\ufeff';
  inTemp((root) => {
    const d = repoIn(root, 'w'), forms = { 'le-mark': (t) => le(mark + t), 'be-mark': (t) => be(mark + t), le, be, utf32: (t) => { const o = Buffer.alloc(t.length * 4); [...t].forEach((c, i) => o.writeUInt32LE(c.codePointAt(0), i * 4)); return o; } };
    forms.stray = (t) => Buffer.concat([Buffer.from('A'), forms.utf32(t.replaceAll('Ċ', 'x'))]); // text that begins one byte into the file
    const all = (text) => Object.fromEntries(Object.entries(forms).flatMap(([f, enc]) => Object.entries(text).map(([n, t]) => [n + '.' + f, enc(t)])));
    const base = commitIn(d, all({ mid: above + body, top: body, jwk: jwk('x') }), 'base'), full = all({ mid: above + name + body, top: name + body, jwk: jwk(k) });
    commitIn(d, full, 'keys');
    const last = commitIn(d, Object.fromEntries(Object.keys(full).map((f) => [f, 'gone\n'])), 'gone');
    const row = (h) => [h.file, h.line, h.pattern, h.fp].join();
    const tree = Object.entries(full).flatMap(([f, bytes]) => scanLib.scanBytes(bytes, f).map((h) => row({ ...h, file: f })));
    assert.strictEqual(tree.length, 18);
    assert.deepStrictEqual(scanPushed(refLine(last, base), gitBytesAt(d)).hits.map(row).sort(), tree.sort());
  });
});

test('a header pushed above a body the commit left unchanged is named as the tree names it', () => {
  const D = '-'.repeat(5), head = D + 'BEGIN ' + 'PRIVATE KEY' + D, end = D + 'END ' + 'PRIVATE KEY' + D;
  const [b1, b2] = [pickFrom(B62_ALPHA, 64), pickFrom(B62_ALPHA, 64)];
  const text = [head, b1, end, 'x ' + head + ' ' + b2.slice(0, 20) + ' ' + head, b2, end].join('\n');
  const tree = scanText(text, 'k');
  assert.deepStrictEqual(tree.map((h) => h.line), [1, 4, 4]);
  const patch = ['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k b/k', '--- a/k', '+++ b/k', '@@ -0,0 +1 @@', '+' + head, '@@ -2,0 +4 @@', '+' + text.split('\n')[3], ''].join('\n');
  const asked = [];
  const treeHits = (commit, file) => { asked.push(commit.slice(0, 3) + file); return tree; };
  for (const p of [patch, Buffer.from(patch)]) assert.deepStrictEqual(scanPatch(p, { treeHits }).map((h) => [h.line, h.fp]), tree.map((h) => [h.line, h.fp]));
  assert.deepStrictEqual([...new Set(asked)], ['ccck']);
  assert.notStrictEqual(scanPatch(patch)[0].fp, tree[0].fp, 'a caller that cannot read the committed file still gets the hit, under its own fingerprint');
  assert.deepStrictEqual(scanPatch(patch, { treeHits: () => [] }), scanPatch(patch), 'a file that shows no such hit there takes nothing away');
  const two = patch + patch.replaceAll('/k', '/k2');
  assert.deepStrictEqual(scanPatch(two, { treeHits: (commit, file) => tree.map((h) => ({ ...h, fp: file + h.line })) }).map((h) => h.fp), ['k1', 'k4', 'k4', 'k21', 'k24', 'k24'], 'each file by its own hits');
  // the committed file's hits are gone through once, not once a marker
  let reads = 0;
  const many = Array.from({ length: 2000 }, (_, i) => ({ get line() { reads++; return i + 1; }, pattern: 'private-key-pem', fp: 'f' + i }));
  const all = scanPatch(added('k', 1, ...many.map(() => head)), { treeHits: () => many });
  assert.deepStrictEqual([all.length, all[0].fp, all[1999].fp], [2000, 'f0', 'f1999']);
  assert.ok(reads <= 4 * many.length, `${reads} reads of ${many.length} hits`);
  // the push reads its bytes twice (as text, then in the wide spellings), and what one reading took is taken for the other: two markers on one line are both named, in whatever order they stand
  const even = Buffer.concat([Buffer.from('little '.repeat(40), 'utf16le'), Buffer.from('little '.repeat(40), 'utf16le').swap16()]), space = Buffer.from(' ');
  const plain = Buffer.from(head.replace('PRIVATE', 'RSA PRIVATE')), wide = Buffer.from(head, 'utf16le'), other = Buffer.from(head.replace('PRIVATE', 'EC PRIVATE'), 'utf16le').swap16();
  const pushOf = (n, line) => Buffer.concat([Buffer.from(added('k', n, '').slice(0, -1)), line, Buffer.from('\n')]);
  for (const marks of [[plain, wide], [wide, plain], [plain, wide, other], [plain, Buffer.concat([wide, Buffer.from(' ' + b1, 'utf16le')])]]) {
    const line = Buffer.concat([even, ...marks.flatMap((m) => [m, space])]), named = scanLib.scanBytes(line, 'k');
    assert.strictEqual(new Set(named.map((h) => h.fp)).size, marks.length);
    assert.deepStrictEqual(scanPatch(pushOf(1, line), { treeHits: () => named }).map((h) => h.fp).sort(), named.map((h) => h.fp).sort());
  }
  // what one marker has no other takes: not where the file's line numbers and the push's differ (a wide text), and not where two markers read alike in the hunk
  const [x, y] = scanPatch(added('k', 1, head, '', head.replace('PRIVATE', 'RSA PRIVATE'))).map((h) => h.fp), listed = (...fps) => () => fps.map((fp) => ({ line: 1, pattern: 'private-key-pem', fp }));
  assert.deepStrictEqual(scanPatch(added('k', 1, head, '', head.replace('PRIVATE', 'RSA PRIVATE')), { treeHits: listed(y) }).map((h) => h.fp), [x, y]);
  assert.deepStrictEqual(scanPatch(added('k', 1, head + ' ' + head), { treeHits: listed(x, 'B') }).map((h) => h.fp), [x, 'B']);
  // and one marker found twice has one name: a UTF-16 header put above an old UTF-16 body
  const old = Buffer.from('\ufeffx\n' + head + '\n' + b1 + '\n', 'utf16le'), second = Buffer.from(old.toString('latin1').split('\n')[1], 'latin1'), its = scanLib.scanBytes(old, 'k');
  assert.deepStrictEqual(scanPatch(pushOf(2, second), { treeHits: () => its, bomOf: () => ({ kinds: ['utf16'], containers: [] }) }).map((h) => h.fp), its.map((h) => h.fp));
  // a hit that is no marker asks for no file
  scanPatch(added('a.txt', 1, SAMPLES['aws-access-key-id']), { treeHits: () => assert.fail('no marker, no read') });
});

test('a private-key marker found by its spelling in a binary is fingerprinted with the body under it, as the text reading does', () => {
  const D = '-'.repeat(5), head = D + 'BEGIN ' + 'PRIVATE KEY' + D, N = cc(0);
  const [b1, b2, b3] = [1, 2, 3].map(() => pickFrom(B62_ALPHA, 64));
  const plain = (bytes) => scanLib.spelledHits(bytes, 'f.bin', { plain: true }).map((h) => `${h.line} ${h.pattern} ${h.fp}`);
  const whole = (bytes) => scanLib.scanBytes(bytes, 'f.bin').map((h) => `${h.line} ${h.pattern} ${h.fp}`);
  const front = Buffer.from(N.repeat(16) + '\n'), long = Array.from({ length: 3000 }, () => pickFrom(B62_ALPHA, 64)).join('\n');
  const gpg = '(11:private' + '-key';
  const shapes = {
    'one key': head + '\n' + b1 + '\n' + b2 + '\n',
    'the header alone': head + '\n',
    'the body on its own line': head + ' ' + b1,
    'CR and LF': head + '\r\n' + b1 + '\r\n' + b2,
    'a body that ends at a line of text': head + '\n' + b1 + '\nand so on, in many words\n' + b2,
    'a body longer than one read': head + '\n' + long + '\n' + D + 'END',
    'two keys': head + '\n' + b1 + '\n' + head + '\n' + b2 + '\n',
    'two on one line, and text before a third': head + ' ' + b1 + ' ' + head + '\n' + b2 + '\n' + b3 + ' ' + head + '\n' + b1,
    'bytes that are not UTF-8 under a canonical key': Buffer.concat([Buffer.from(gpg + '(3:rsa'), Buffer.from([0xff, 0x0d, 0x0a, 0xc3, 0x28, 0]), Buffer.from('\nmore words than three in it)')]),
  };
  for (const [name, body] of Object.entries(shapes)) {
    const bytes = Buffer.concat([front, Buffer.from(body)]);
    assert.deepStrictEqual(scanLib.wideKinds(bytes), [], name);
    assert.ok(plain(bytes).length, name);
    assert.deepStrictEqual(plain(bytes), whole(bytes), name);
  }
  // the wide spellings too: another body is another fingerprint, and the same body the same one
  const both = Buffer.concat([Buffer.from('little '.repeat(40), 'utf16le'), Buffer.from('little '.repeat(40), 'utf16le').swap16()]);
  const spelled = { utf16le: (s) => Buffer.from(s, 'utf16le'), utf16be: (s) => Buffer.from(s, 'utf16le').swap16(), utf32le: (s) => Buffer.from([...s].flatMap((c) => [c.charCodeAt(0), 0, 0, 0])), utf32be: (s) => Buffer.from([...s].flatMap((c) => [0, 0, 0, c.charCodeAt(0)])) };
  const text = scanText('\n' + head + '\n' + b1 + '\n', 'f.bin')[0].fp;
  for (const [name, spell] of Object.entries(spelled)) {
    const of = (body) => scanLib.spelledHits(Buffer.concat([both, Buffer.from('\n'), spell(head + '\n' + body + '\n')]), 'f.bin').map((h) => h.fp);
    assert.deepStrictEqual(of(b1), [text], name);
    assert.notDeepStrictEqual(of(b2), of(b1), name);
  }
});

test('a provider key with a stray NUL inside it is found in text the wide-text rule does not read; a secret-named value holds its NUL, and a wide spelling is still one hit', () => {
  const N = cc(0);
  const patchOf = (bytes) => Buffer.concat([Buffer.from(added('s.txt', 1, '').slice(0, -1)), bytes, Buffer.from('\n')]);
  const both = (bytes) => [scanLib.scanBytes(bytes, 's.txt'), scanPatch(patchOf(bytes))].map((hits) => hits.map((h) => h.pattern + ' ' + h.fp));
  const id = (k, name) => [name + ' ' + fingerprint('s.txt', name, k)];
  for (const name of ['aws-access-key-id', 'github-token', 'stripe-live-key', 'google-api-key', 'private-key-pem']) {
    const key = SAMPLES[name];
    for (const cut of [1, 5, key.length - 1]) for (const nuls of [N, N + N]) {
      const [tree, push] = both(Buffer.from('id ' + key.slice(0, cut) + nuls + key.slice(cut) + ' x'));
      for (const got of [tree, push]) assert.ok(got.includes(id(key, name)[0]), `${name} cut at ${cut}, named as the key without the NUL is`);
    }
  }
  const aws = SAMPLES['aws-access-key-id'];
  // every other character: still not a wide spelling, which has one beside each
  assert.deepStrictEqual(both(Buffer.from('id ' + aws.replace(/(..)(?=.)/g, '$1' + N))), [id(aws, 'aws-access-key-id'), id(aws, 'aws-access-key-id')]);
  // nor is a key that as many NULs as it has letters break in one place, in two, or unevenly: a wide spelling has one, or three, between every two letters
  for (const broken of [aws.slice(0, 4) + N.repeat(aws.length - 1) + aws.slice(4), aws.slice(0, 4) + N.repeat(200) + aws.slice(4), aws.slice(0, 5) + N.repeat(10) + aws.slice(5, 9) + N.repeat(10) + aws.slice(9), [...aws].join(N + N), aws.replace(/(.)(.)/g, '$1' + N + '$2' + N + N)]) {
    assert.deepStrictEqual(both(Buffer.from('id ' + broken + ' x, and enough plain words around it for a line of ordinary text')), [id(aws, 'aws-access-key-id'), id(aws, 'aws-access-key-id')]);
  }
  // a whole key beside a NUL is one hit, and a second key on the line keeps its own
  assert.deepStrictEqual(both(Buffer.from(N + aws + N + ' ' + N)), [id(aws, 'aws-access-key-id'), id(aws, 'aws-access-key-id')]);
  const other = aws.slice(0, -1) + 'Q';
  assert.strictEqual(both(Buffer.from(aws + ' ' + other.slice(0, 9) + N + other.slice(9)))[0].length, 2);
  // a key whose letters only meet when a NUL goes, glued to a word, is refused as it is anywhere
  assert.deepStrictEqual(both(Buffer.from('x' + N + 'y' + aws)), [[], []]);
  // the generic rule reads a NUL as a character of the value (as before), and never reads one away: a name cut by one stays another name
  const value = mixed(12) + N + mixed(12);
  assert.deepStrictEqual(both(Buffer.from('api_' + 'key = "' + value + '"')), [id(value, 'generic-high-entropy-assignment'), id(value, 'generic-high-entropy-assignment')]);
  assert.deepStrictEqual(both(Buffer.from('api_k' + N + 'ey = "' + mixed(24) + '"')), [[], []]);
  // a key in a wide spelling, in a file no rule reads as wide text, is the spelling search's one hit
  const spelt = Buffer.from('id ' + aws + ' x', 'utf16le');
  for (const wide of [spelt, Buffer.from(spelt).swap16()]) assert.strictEqual(both(Buffer.concat([Buffer.from(N + 'a' + N + 'bc' + N), wide, Buffer.from('\n' + ('q' + N + 'qq' + N).repeat(40))]))[0].length, 1);
  // a marker the plain reading found is not reported again under another body when a NUL stands before it, or in the body
  const D = '-'.repeat(5), pem = [D + 'BEGIN ' + 'PRIVATE KEY' + D, pickFrom(B62_ALPHA, 64), pickFrom(B62_ALPHA, 20) + N + pickFrom(B62_ALPHA, 20)].join('\n');
  for (const before of ['', N]) assert.strictEqual(both(Buffer.from(before + pem))[0].length, 1);
});

test('a private key found by its marker is fingerprinted with the body under it: an acknowledged example does not clear a key put in its place', () => {
  const DASHES = '-'.repeat(5);
  const pem = (body, label = 'RSA ') => [DASHES + 'BEGIN ' + label + 'PRIVATE KEY' + DASHES, ...body, DASHES + 'END ' + label + 'PRIVATE KEY' + DASHES];
  const b64 = () => pickFrom(B62_ALPHA, 64);
  const forms = {
    pem: () => pem([b64(), b64()]),
    'an encrypted PEM': () => pem(['Proc-Type: 4,ENCRYPTED', 'DEK-Info: DES-EDE3-CBC,00', '', b64()]),
    'a PEM in a quoted block': () => pem([b64(), b64()]).map((l) => '> ' + l),
    'a PEM in code': () => pem([b64()]).map((l) => `  '${l}\\n' +`),
    'a PEM on one line': () => ['"key": "' + pem([b64()]).join('\\n') + '"'],
    'a PEM in base64': () => ['tls.key: ' + Buffer.from(pem([b64()]).join('\n')).toString('base64')],
    PuTTY: () => ['PuTTY' + '-User-Key-File-3: ssh-ed25519', 'Encryption: none', 'Comment: me', 'Public-Lines: 1', b64(), 'Private-Lines: 1', b64()],
    'ssh.com': () => ['-'.repeat(4) + ' BEGIN SSH2 ' + 'ENCRYPTED PRIVATE KEY ' + '-'.repeat(4), 'Comment: "me"', b64()],
    GnuPG: () => ['Key: (private' + '-key (ecc (curve Ed25519)(flags eddsa)', '  (q #' + pickFrom(HEX_ALPHA, 40).toUpperCase(), '  ' + pickFrom(HEX_ALPHA, 40).toUpperCase() + '#)', '  (d #' + pickFrom(HEX_ALPHA, 64).toUpperCase() + '#)))'],
    'GnuPG, canonical': () => ['(11:private' + '-key(3:ecc(1:d9:' + cc(1, 200) + mixed(7) + ')))'],
    'a PKCS#12 store in base64': () => ['PFX=' + SAMPLES['pkcs12-key-store-base64'] + b64()],
  };
  const marker = (hits) => hits.filter((h) => h.pattern !== 'generic-high-entropy-assignment');
  for (const [what, make] of Object.entries(forms)) {
    const [a, b] = [make(), make()];
    const [x, y] = [a, b].map((lines) => marker(scanText(lines.join('\n') + '\n', 'k')));
    assert.deepStrictEqual([x.length, y.length], [1, 1], what);
    assert.notStrictEqual(x[0].fp, y[0].fp, what + ': two keys, two fingerprints');
    assert.strictEqual(marker(scanText('note\n' + a.join('\r\n') + '\r\n\r\nmore text about it\r\n', 'k'))[0].fp === x[0].fp, what !== 'GnuPG, canonical', what + ': the text around the key does not move it (a canonical GnuPG key is binary: all that follows is its body)');
    assert.strictEqual(marker(scanPatch(added('k', 1, ...a)))[0].fp, x[0].fp, what + ': the push names it as the tree does');
  }
  // a marker with no body under it keeps the fingerprint of the marker alone, whatever prose follows, and a key put under it moves it
  const [head] = pem([]);
  const alone = fingerprint('k', 'private-key-pem', head);
  for (const text of [head, 'A key opens with ' + head + ' and a body', head + '\nThe header above opens a key.\n' + b64(), head + '\n...\n' + b64()]) assert.strictEqual(scanText(text, 'k')[0].fp, alone, text.slice(-30));
  assert.notStrictEqual(scanText(head + '\n' + b64(), 'k')[0].fp, alone);
  // a sentence that holds a long run is prose, not a body
  assert.strictEqual(scanText(head + '\nthe id of the key that signed the first public release is ' + pickFrom(B62_ALPHA, 40), 'k')[0].fp, alone);
  // the body of one marker ends at the next, on the next line too when that line is itself base64
  const [p, q] = [forms['a PKCS#12 store in base64'](), forms['a PKCS#12 store in base64']()].map((l) => l[0].slice(4));
  assert.deepStrictEqual(scanText(p + '\n' + q, 'k').map((h) => h.fp), [p, q].map((l) => scanText(l, 'k')[0].fp));
  const [first, second] = [forms.pem(), forms.pem()];
  assert.deepStrictEqual(scanText([...first, ...second].join('\n'), 'k').map((h) => h.fp), [first, second].map((l) => scanText(l.join('\n'), 'k')[0].fp));
});

// In the .netrc tests below the keyword is NETRC_KEY or its value is written in two pieces, so no line of this file holds the keyword beside a
// value, the shape under test.
test('a password in a file named .netrc or _netrc is found, in any form of the file\'s name; the same words in any other file are not', () => {
  const pw = 'hunter' + '2Qx9';
  const text = 'machine example.com login ci password ' + pw + '\n' + 'default login anon\n  ' + NETRC_KEY + ' ' + pw + '-2\n';
  for (const name of ['.netrc', '_netrc', 'home/ci/.netrc', 'C:\\Users\\ci\\_netrc', '.NETRC']) {
    assert.deepStrictEqual(scanText(text, name).map((h) => `${h.line}:${h.pattern}`), ['1:netrc-password', '3:netrc-password'], name);
  }
  const [a, b] = scanText(text, '.netrc');
  assert.notStrictEqual(a.fp, b.fp, 'each value has its own fingerprint');
  for (const name of ['notes.md', 'netrc', 'my.netrc', '.netrc.example', 'docs/.netrc/readme']) assert.deepStrictEqual(scanText(text, name), [], name);
  assert.deepStrictEqual(scanText('machine h login u password $NETRC_PASS\npassword {{secret}}\n', '.netrc'), [], 'a reference names a secret');
  // a quoted value is read whole, escapes included: two that differ only after a space have two fingerprints, and a quoted reference is a reference
  const quoted = (v) => scanText('machine h login u ' + NETRC_KEY + ' "shared ' + v + '"\n', '.netrc');
  assert.strictEqual(quoted('example').length, 1);
  assert.notStrictEqual(quoted('example')[0].fp, quoted(pw)[0].fp, 'the whole quoted value is fingerprinted, not its first word');
  assert.notStrictEqual(quoted('a\\" b')[0].fp, quoted('a\\" c')[0].fp, 'an escaped quote does not end the value');
  assert.deepStrictEqual(scanText('password "$NETRC_PASS"\n', '.netrc'), [], 'a quoted reference names a secret');
  // a .netrc file has no expansion: a value that only OPENS like a reference is a real password; the token is read in any case (curl compares it so)
  const v = 'Qv7' + 'mR2x' + 'Lp9Tw';
  for (const value of ['$' + v, '[' + v, '%' + v, '{' + v, '<' + v, '"$' + v + ' x"']) {
    assert.strictEqual(scanText('machine h login u ' + NETRC_KEY + ' ' + value + '\n', '.netrc').length, 1, `a value that opens with ${value[0]}`);
  }
  for (const token of [NETRC_KEY.toUpperCase(), 'Pass' + 'word']) assert.strictEqual(scanText('machine h login u ' + token + ' ' + v + '\n', '.netrc').length, 1, token);
  // a reference with text after it is a real password, quoted or not; a value of two references with text between them too
  for (const value of ['"${{ placeholder }}' + v + '"', '${{ placeholder }}' + v, '{{a}}' + v + '{{b}}', '<a>' + v]) {
    assert.strictEqual(scanText('machine h login u ' + NETRC_KEY + ' ' + value + '\n', '.netrc').length, 1, `a reference with a literal tail: ${value.slice(0, 18)}`);
  }
  for (const ref of ['${NETRC_PASS}', '<your-password>', '%NETRC_PASS%', '[redacted]', '${{ secrets.NETRC }}', '"${{ secrets.NETRC }}"', '{{ secret }}', '<your password>', '[not set]']) {
    assert.deepStrictEqual(scanText('machine h login u ' + NETRC_KEY + ' ' + ref + '\n', '.netrc'), [], `a whole reference: ${ref}`);
  }
  // the push scan reads the same file's added lines the same way, with the tree's fingerprint
  const patch = [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git a/ci/.netrc b/ci/.netrc', '--- a/ci/.netrc', '+++ b/ci/.netrc', '@@ -1,0 +2,1 @@',
    '+machine example.com login ci ' + NETRC_KEY + ' ' + pw, 'diff --git a/n.md b/n.md', '--- a/n.md', '+++ b/n.md', '@@ -1,0 +2,1 @@', '+password ' + pw, ''].join('\n');
  const pushed = scanPatch(patch);
  assert.deepStrictEqual(pushed.map((h) => `${h.file}:${h.line}:${h.pattern}`), ['ci/.netrc:2:netrc-password']);
  assert.strictEqual(pushed[0].fp, scanText('password ' + pw, 'ci/.netrc')[0].fp, 'the push and the tree name the value with one fingerprint');
});

test('a .netrc password whose value is on a later line is found, in the tree and in the pushed lines, unless that token is a keyword', () => {
  const pw = 'hunter' + '7Rq2';
  const at = (text) => scanText(text, '.netrc').map((h) => `${h.line}:${h.pattern}`);
  assert.deepStrictEqual(at('machine h login u ' + NETRC_KEY + '\n  ' + pw + '\n'), ['2:netrc-password'], 'the value on the next line');
  assert.deepStrictEqual(at('machine h login u ' + NETRC_KEY + '\n\n   \n' + pw + ' machine b\n'), ['4:netrc-password'], 'blank lines between');
  assert.deepStrictEqual(at('machine h login u ' + NETRC_KEY + '\nmachine b login v ' + NETRC_KEY + ' ' + pw + '\n'), ['2:netrc-password'], 'a keyword is not the value');
  // a line that ends with the word owes the next line, whatever stands before the word: the text cannot tell a value of that name from the keyword
  assert.deepStrictEqual(at(['machine h login u', NETRC_KEY, NETRC_KEY].join(' ') + '\n' + pw + '\n'), ['1:netrc-password', '2:netrc-password'], 'a password of that name, or the keyword again');
  assert.deepStrictEqual(at('machine m login u ' + NETRC_KEY + ' ' + NETRC_KEY + ' ' + NETRC_KEY + '\n  ' + pw + '\n'), ['1:netrc-password', '1:netrc-password', '2:netrc-password'], 'a password of that word, twice by a plain reading, then the keyword again: the next line holds its value');
  assert.deepStrictEqual(at('machine m login ' + NETRC_KEY + '\n  ' + pw + '\n'), ['2:netrc-password'], 'a login left empty, or named password');
  assert.deepStrictEqual(at('machine m login ' + NETRC_KEY + '\naccount x\n'), [], 'a login named password: a keyword opens the next line');
  assert.deepStrictEqual(at('machine m login\n  ' + NETRC_KEY + '\n' + pw + '\n'), ['3:netrc-password'], 'a login left empty: the keyword on the next line is a keyword');
  assert.deepStrictEqual(at('machine m default ' + NETRC_KEY + ' ' + pw + '\n'), ['1:netrc-password'], 'default takes no value');
  assert.deepStrictEqual(at('machine m login\n' + ['u', NETRC_KEY, NETRC_KEY].join(' ') + '\n' + pw + '\n'), ['2:netrc-password', '3:netrc-password'], 'past a carried value too');
  assert.deepStrictEqual(at('machine h login u ' + NETRC_KEY + '\n  $NETRC_PASS\n'), [], 'a reference on the next line names a secret');
  assert.deepStrictEqual(scanText(NETRC_KEY + '\n' + pw + '\n', 'notes.md'), [], 'only in a file of that name');
  const tree = scanText('machine h login u ' + NETRC_KEY + '\n  ' + pw + '\n', 'ci/.netrc')[0];
  const hunk = (...added) => [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git a/ci/.netrc b/ci/.netrc', '--- a/ci/.netrc', '+++ b/ci/.netrc', '@@ -1,0 +1,' + added.length + ' @@', ...added.map((x) => '+' + x), ''].join('\n');
  const pushed = scanPatch(hunk('machine h login u ' + NETRC_KEY, '', '  ' + pw));
  assert.deepStrictEqual(pushed.map((h) => `${h.file}:${h.line}:${h.pattern}`), ['ci/.netrc:3:netrc-password']);
  assert.deepStrictEqual(scanPatch(hunk('machine m login u ' + NETRC_KEY + ' ' + NETRC_KEY + ' ' + NETRC_KEY, '  ' + pw)).map((h) => h.line), [1, 1, 2], 'the push reads the tokens as the tree does');
  assert.deepStrictEqual(scanPatch(hunk('machine m login ' + NETRC_KEY, '  ' + pw)).map((h) => h.line), [2], 'the push: a login left empty, or named password');
  assert.strictEqual(pushed[0].fp, tree.fp, 'the push and the tree name the value with one fingerprint');
  const two = [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git a/ci/.netrc b/ci/.netrc', '--- a/ci/.netrc', '+++ b/ci/.netrc', '@@ -1,0 +1 @@', '+machine h login u ' + NETRC_KEY, '@@ -5,0 +6 @@', '+' + pw, ''].join('\n');
  assert.deepStrictEqual(scanPatch(two), [], 'a new hunk ends the wait (its line may follow anything): the named limit of the push scan');
});

test('a bracketed .netrc placeholder ends at a keyword inside it, so the passwords after it on the line are read; a template form the file cannot expand is reported', () => {
  const v = 'Wq4' + 'nT8z' + 'Kc3Lp';
  const n = (line) => scanText(line + '\n', '.netrc').length;
  for (const [open, close] of [['<', '>'], ['[', ']'], ['{{', '}}'], ['${{', '}}']]) {
    assert.strictEqual(n('machine a login u ' + NETRC_KEY + ' ' + open + v + ' machine b login v ' + NETRC_KEY + ' OTHER' + v + close), 2, `two machines, the first password opening with ${open}`);
    assert.strictEqual(n('machine a login u ' + NETRC_KEY + ' ' + open + v + ' account a' + close), 1, `one machine, a keyword inside ${open}`);
    // a keyword is a keyword in any letter case, inside a bracket too
    assert.strictEqual(n('machine a login u ' + NETRC_KEY + ' ' + open + v + ' MACHINE b LOGIN v ' + NETRC_KEY.toUpperCase() + ' OTHER' + v + close), 2, `two machines in upper case, the first password opening with ${open}`);
    assert.strictEqual(n('machine a login u ' + NETRC_KEY + ' ' + open + v + ' Account a' + close), 1, `one machine, a capitalised keyword inside ${open}`);
  }
  const hunk = (line) => [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git a/ci/.netrc b/ci/.netrc', '--- a/ci/.netrc', '+++ b/ci/.netrc', '@@ -1,0 +1 @@', '+' + line, ''].join('\n');
  assert.strictEqual(scanPatch(hunk('machine a login u ' + NETRC_KEY + ' {{x} MACHINE b LOGIN v ' + NETRC_KEY.toUpperCase() + ' OTHER' + v + '}}')).length, 2, 'the push: upper-case keywords inside {{');
  assert.strictEqual(n('machine a login u ' + NETRC_KEY + ' ' + v + ' machine b login v ' + NETRC_KEY + ' OTHER' + v), 2, 'the control: no bracket');
  // the 200-character bound decides what a long spaced placeholder is: past it the value is read only to its first space, and reported
  for (const [open, close] of [['<', '>'], ['[', ']'], ['{{', '}}']]) {
    assert.strictEqual(n('machine h login u ' + NETRC_KEY + ' ' + open + 'your token here '.repeat(13) + close), 1, `a spaced placeholder past 200 characters inside ${open}`);
    assert.strictEqual(n('machine h login u ' + NETRC_KEY + ' ' + open + 'your token here '.repeat(12) + close), 0, `the same inside 200 characters, inside ${open}`);
  }
  for (const ref of ['<your password>', '[not set]', '{{ secret }}', "${{ format('{0}', secrets.NETRC) }}", "\"${{ format('{0}', secrets.NETRC) }}\""]) {
    assert.strictEqual(n('machine h login u ' + NETRC_KEY + ' ' + ref), 0, `a whole reference: ${ref}`);
  }
  // only a matching pair of quotes comes off: a value that ends with a quote, or opens one and never closes it, is not a reference
  for (const value of ['$NETRC_PASS"', '"$SECRET_' + '123456']) assert.strictEqual(n('machine h login u ' + NETRC_KEY + ' ' + value), 1, value);
  // the file has no expansion: the forms a shell would expand are real passwords here
  for (const value of ['$netrc_pass', '$(cat /run/secrets/netrc)', '$NETRC_PASS;']) assert.strictEqual(n('machine h login u ' + NETRC_KEY + ' ' + value), 1, value);
});

// THE .netrc INVARIANT, against a plain reading written here on its own terms (string steps, none of the scanner's expressions): split each line on
// whitespace, and the token after every `password` token is part of a value the scanner reports, on the same line or, when the line ends with a
// `password` token, on the next line that holds a token. The exceptions are the ones the scanner's header names, and no others. A second reading,
// after this one, takes the passwords from the format's own token stream.
const NETRC_PW = ['pass', 'word'].join('');
const NETRC_WORDS = ['machine', 'login', NETRC_PW, 'account', 'default', 'macdef'];
// a token as the format reads it: a backslash gives way to the character after it
const unescaped = (t) => { let out = ''; for (let i = 0; i < t.length; i++) { if (t[i] === BS && i + 1 < t.length) i++; out += t[i]; } return out; };
const isNetrcWord = (t) => NETRC_WORDS.includes(unescaped(t).toLowerCase());
const isPw = (t) => unescaped(t).toLowerCase() === NETRC_PW || (t.length > 2 && t[0] === '"' && t.endsWith('"') && !t.endsWith(BS + '"') && unescaped(t.slice(1, -1)).toLowerCase() === NETRC_PW);
const netrcTokens = (line) => [...line.matchAll(/\S+/g)].map((m) => ({ t: m[0], at: m.index, end: m.index + m[0].length }));
const plainNetrc = (lines) => {
  const out = [];
  let owed = false;
  lines.forEach((line, i) => {
    const toks = netrcTokens(line);
    if (!toks.length) return;
    if (owed && !isNetrcWord(toks[0].t)) out.push({ line: i + 1, ...toks[0], later: true });
    toks.forEach((tok, j) => { if (j && isPw(toks[j - 1].t)) out.push({ line: i + 1, ...tok, later: false }); });
    owed = isPw(toks[toks.length - 1].t) || (owed && toks[0].t[0] === '#');
  });
  return out;
};
// is the value that opens at `at` wholly one reference? A quoted one is judged between its quotes; a bracketed one with spaces is whole only when no
// keyword stands between spaces inside it; in both, nothing is glued after the close.
const isWholeReference = (line, at) => {
  const rest = line.slice(at);
  const word = netrcTokens(rest)[0].t;
  const cut = (from, close) => { const i = rest.indexOf(close, from); return i < 0 ? '' : rest.slice(0, i + close.length); };
  const open = ['${{', '{{', '<', '['].find((o) => rest.startsWith(o));
  let whole = word, body = word;
  if (rest[0] === '"') { whole = cut(1, '"'); body = whole.slice(1, -1); }
  else if (open) {
    whole = body = cut(open.length, open === '<' ? '>' : open === '[' ? ']' : '}}');
    const inside = netrcTokens(whole);
    if (inside.slice(1, -1).some((k) => isNetrcWord(k.t.replace(/^"|"$/g, '')))) whole = '';
  }
  if (!whole || /\S/.test(rest.charAt(whole.length))) return false;
  const name = (s, first, more) => s.length > 0 && first.includes(s[0]) && [...s].every((c) => more.includes(c));
  const UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ_', ANY = UP + UP.toLowerCase();
  if (body.startsWith('${{') || body.startsWith('{{')) return body.indexOf('}}', body.indexOf('{{') + 2) === body.length - 2;
  if (body.startsWith('${')) return body.length > 3 && body.endsWith('}') && !/[{}\s]/.test(body.slice(2, -1));
  if (body[0] === '$') return name(body.slice(1), UP, UP + '0123456789');
  if (body[0] === '%') return body.length > 2 && body.endsWith('%') && name(body.slice(1, -1), ANY, ANY + '0123456789');
  if (body[0] === '<') return body.length > 2 && body.endsWith('>') && !/[<>]/.test(body.slice(1, -1));
  if (body[0] === '[') return body.length > 2 && body.endsWith(']') && !/[[\]]/.test(body.slice(1, -1));
  return false;
};
const NETRC_SEED = 20261222, NETRC_TEXTS = 20000;
// Whether some hit on the line that ends before `p.end`'s line break is a stretch of it that opens at a token at or before p.at and ends at whitespace, at or after p.end.
const isReported = (have, lineNo, text, p) => {
  const toks = netrcTokens(text);
  const ends = [...toks.filter((k) => k.end >= p.end).flatMap((k) => (text[k.end - 1] === BS ? [k.end, k.end + 1] : [k.end])), text.length]; // a backslash takes the space after it
  const starts = [p.at, ...toks.filter((k) => k.at <= p.at).map((k) => k.at)];
  return starts.some((at) => ends.some((e) => have.has(`${lineNo}:${fingerprint('.netrc', 'netrc-password', text.slice(at, e))}`)));
};
test('every password a plain reading of a .netrc file finds is reported, in the tree and in the pushed lines, but for the exceptions the header names', () => {
  const rnd = seededRandom(NETRC_SEED);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const cased = (w) => pick([w, w, w.toUpperCase(), w[0].toUpperCase() + w.slice(1)]);
  const PIECES = ['"', '"', '<', '>', '[', ']', '{{', '}}', '${{', '{', '}', '#', '%', '$', '$NAME', '${NAME}', '%NAME%', '<x>', '"$NAME"', '"a b"', BS, BS + ' ', '"' + NETRC_PW + '"', 'pass' + BS + 'word', '"pass' + BS + 'word"'];
  const SEPS = [' ', ' ', ' ', ' ', ' ', ' ', '\t', '  ', cc(0xa0), '', ''];
  let serial = 0;
  const line = () => {
    let s = pick(['', '', '', ' ', '\t', '# ']);
    for (let n = Math.floor(rnd() * 11); n > 0; n--) {
      const k = rnd();
      s += (k < 0.28 ? cased(NETRC_PW) : k < 0.5 ? cased(pick(NETRC_WORDS)) : k < 0.72 ? 'v' + ++serial : pick(PIECES)) + pick(SEPS);
    }
    return s;
  };
  const seen = { lines: 0, plain: 0, later: 0, reference: 0, reported: 0 };
  const missed = [];
  for (let n = 0; n < NETRC_TEXTS; n++) {
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 3) }, line);
    seen.lines += lines.length;
    const rows = (hits) => hits.filter((h) => h.pattern === 'netrc-password').map((h) => `${h.line}:${h.fp}`);
    const tree = rows(scanText(lines.join('\n'), '.netrc'));
    const patch = [cc(0) + 'COMMIT ' + 'c'.repeat(40), 'diff --git a/.netrc b/.netrc', '--- a/.netrc', '+++ b/.netrc', `@@ -0,0 +1,${lines.length} @@`, ...lines.map((x) => '+' + x), ''].join('\n');
    assert.deepStrictEqual(rows(scanPatch(patch)), tree, `the push reads as the tree does: ${JSON.stringify(lines)}`);
    const have = new Set(tree);
    for (const p of plainNetrc(lines)) {
      const text = lines[p.line - 1];
      seen.plain++;
      if (p.later) seen.later++;
      if (isWholeReference(text, p.at)) { seen.reference++; continue; }
      if (isReported(have, p.line, text, p)) seen.reported++;
      else missed.push({ lines, line: p.line, token: p.t });
    }
  }
  assert.deepStrictEqual(missed.slice(0, 3), [], `${missed.length} of ${seen.plain} plain passwords missed (${JSON.stringify(seen)})`);
  // the generator reached every arm: a run that made none of them proves nothing
  assert.ok(seen.reported > 20000 && seen.later > 2000 && seen.reference > 500, JSON.stringify(seen));
});

// THE SECOND READING: the format's own token stream, with a table of its own. A token is a run of non-space characters or a quoted run, a backslash
// taking the character after it, and line breaks are spaces like any other; a word that takes a value takes the NEXT token, whatever line it is on and
// whatever it says. So a login named like a keyword, and a word carried over a line break, are values here, which no reading of one line can know.
const STREAM_TAKES = new Set(['machine', 'login', 'user', 'account', NETRC_PW, 'macdef']);
const streamPasswords = (text) => {
  const toks = [];
  for (let i = 0; i < text.length;) {
    if (/\s/.test(text[i])) { i++; continue; }
    const at = i, quoted = text[i] === '"';
    let t = '';
    if (quoted) i++;
    for (; i < text.length && !(quoted ? text[i] === '"' : /\s/.test(text[i])); i++) { if (text[i] === BS && i + 1 < text.length) i++; t += text[i]; }
    if (quoted) i++;
    toks.push({ t, at, end: i });
  }
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const word = toks[i].t.toLowerCase();
    if (!STREAM_TAKES.has(word) || i + 1 === toks.length) continue;
    i++;
    if (word === NETRC_PW) out.push({ ...toks[i], key: toks[i - 1] });
  }
  return out;
};
test('every password the .netrc format\'s own token stream yields is reported, wherever the line breaks fall', () => {
  const rnd = seededRandom(NETRC_SEED + 1);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  let serial = 0;
  // a keyword as written: plain, in another case, in quotes, with a backslash inside, or both
  const written = (w) => { const k = pick([w, w, w, w.toUpperCase(), w.slice(0, 2) + BS + w.slice(2)]); return rnd() < 0.15 ? '"' + k + '"' : k; };
  const value = () => { const k = rnd(); serial++; return k < 0.55 ? 'v' + serial : k < 0.75 ? pick(NETRC_WORDS) : k < 0.82 ? '"a ' + serial + '"' : k < 0.88 ? 'b' + BS + ' ' + serial : pick(['$NAME', '"' + NETRC_PW + '"', '<x>', 'user']); };
  const gap = () => pick([' ', ' ', '  ', '\t', '\n', '\n  ', ' \n\n']);
  const seen = { passwords: 0, later: 0, reference: 0, word: 0, reported: 0 };
  const missed = [];
  for (let n = 0; n < NETRC_TEXTS / 2; n++) {
    let text = '';
    for (let m = 1 + Math.floor(rnd() * 3); m > 0; m--) {
      text += written('machine') + gap() + 'h' + m + gap();
      for (const w of [pick(['login', 'user']), pick(['account', '']), NETRC_PW]) if (w) text += written(w) + gap() + value() + (w === 'login' && rnd() < 0.05 ? '' : gap());
    }
    const lines = text.split('\n');
    const have = new Set(scanText(text, '.netrc').filter((h) => h.pattern === 'netrc-password').map((h) => `${h.line}:${h.fp}`));
    for (const p of streamPasswords(text)) {
      const lineNo = text.slice(0, p.at).split('\n').length;
      const from = text.lastIndexOf('\n', p.at - 1) + 1;
      const later = text.slice(p.key.end, p.at).includes('\n');
      const raw = text.slice(p.at, p.end);
      seen.passwords++;
      if (later) seen.later++;
      if (isWholeReference(lines[lineNo - 1], p.at - from)) seen.reference++;
      else if (later && raw[0] !== '"' && isNetrcWord(raw)) seen.word++; // the token is itself a keyword, on a later line
      else if (isReported(have, lineNo, lines[lineNo - 1], { at: p.at - from, end: p.end - from })) seen.reported++;
      else missed.push({ text, line: lineNo });
    }
  }
  assert.deepStrictEqual(missed.slice(0, 3), [], `${missed.length} of ${seen.passwords} missed (${JSON.stringify(seen)})`);
  assert.ok(seen.reported > 10000 && seen.later > 4000 && seen.reference > 300 && seen.word > 300, JSON.stringify(seen));
});

test('a .netrc password is found past an opened quote and after a login named password, and a line that ends with the word owes the next line', () => {
  const v = 'Rt6' + 'yB2m' + 'Xw9Qe';
  const P = NETRC_PW;
  const at = (...lines) => scanText(lines.join('\n') + '\n', '.netrc').map((h) => h.line);
  // a quote opened on another token and never closed hides nothing after it
  for (const line of [`machine h login "u ${P} ${v}`, `machine h login u account "x ${P} ${v}`, `machine "h login u ${P} ${v}`, `machine h login u "note ${P} ${v}`]) assert.deepStrictEqual(at(line), [1], line.slice(0, 26));
  assert.deepStrictEqual(at(`machine h login "u ${P}`, v), [2], 'an opened quote, the value on the next line');
  // a login named password, or a login left empty: the text cannot tell them apart, so the token after it is reported on the same line only
  assert.deepStrictEqual(at(`machine h login ${P} ${v}`), [1]);
  assert.deepStrictEqual(at(`machine h login u account ${P} ${v}`), [1]);
  assert.deepStrictEqual(at(`machine h login "a ${P}" ${P} ${v}`), [1], 'a closed quoted login that ends in the word');
  // the word at a line's end owes the next line whatever stands before it, a value that a reader of the stream takes for a keyword included
  for (const word of ['machine', 'login', 'account', 'macdef', 'LOGIN', 'user', 'default', 'note', '"login"', 'login "a b" login']) assert.deepStrictEqual(at(`${word} ${P}`, v), [2], word);
  assert.deepStrictEqual(at('machine h login', `login ${P}`, v), [3], 'a login of that name, carried from the line before');
  assert.deepStrictEqual(at(`machine h login "a b"${P}`, v), [2], 'the word glued to a closing quote');
  for (const word of ['machine', 'login', 'account', 'default', 'macdef', 'log' + BS + 'in']) assert.deepStrictEqual(at(`login ${P}`, word + ' x'), [], `${word} opens the next line: a login of that name`);
  // the keyword in quotes, with a backslash inside, or both, on the same line and for the next; a longer quoted token that ends in it is not the keyword
  for (const word of [`"${P}"`, 'pass' + BS + 'word', BS + P, `"pass${BS}word"`, `"${P.toUpperCase()}"`]) {
    assert.deepStrictEqual(at(`machine h login u ${word} ${v}`), [1], word);
    assert.deepStrictEqual(at(`machine h login u ${word}`, v), [2], word + ', the value on the next line');
  }
  for (const word of [`"my ${P}"`, 'pass' + BS + BS + 'word', `x${P}`]) assert.deepStrictEqual(at(`machine h login ${word} ${v}`), [], word);
  assert.deepStrictEqual(at(`machine h login u ${P} <x "${P}" ${v}>`), [1, 1], 'a quoted keyword ends a bracket too');
  // a backslash takes the space after it into the value, so two passwords that differ only past it have two fingerprints
  const fpOf = (value) => scanText(`${P} ${value}\n`, '.netrc').map((h) => h.fp);
  assert.strictEqual(fpOf('ab' + BS + ' ' + v).length, 1);
  assert.notDeepStrictEqual(fpOf('ab' + BS + ' ' + v), fpOf('ab' + BS + ' x' + v));
  assert.deepStrictEqual(at(`machine a login u ${P}`, `MACHINE b LOGIN v ${P.toUpperCase()} ${v}`), [2], 'an upper-case keyword under an empty password is a keyword');
  // a keyword glued to a closing quote (curl ends the login at the quote) is a keyword, on the same line and for the next
  assert.deepStrictEqual(at(`machine h login "u"${P} ${v}`), [1]);
  for (const word of [P, P.toUpperCase()]) assert.deepStrictEqual(at(`machine h login "u"${word}`, v), [2]);
  // text glued to a closing quote is part of the value, so a quoted reference with a tail is a real password
  assert.deepStrictEqual(at(`machine h login u ${P} "$NETRC_PASS"${v}`), [1]);
  // a line that opens with # under the keyword: read as the value and as a comment
  assert.deepStrictEqual(at(`machine h login u ${P}`, '# set by ci', v), [2, 3]);
  assert.deepStrictEqual(at('# set by ci', v), [], 'a comment with no keyword above it');
  // a value reported whole is one hit, whatever it holds; a quoted reference that holds the keyword hides nothing after that keyword
  assert.deepStrictEqual(at(`machine h login u ${P} "my ${P} is ${v}"`), [1]);
  assert.deepStrictEqual(at(`machine h login u ${P} "<${v} ${P} OTHER${v}>"`), [1]);
  // the stated costs
  assert.deepStrictEqual(at(`machine h login u ${P} <your ${P} here>`), [1, 1]);
  assert.deepStrictEqual(at(`machine h login "my ${P} is" ${P} $NETRC_PASS`), [1]);
});

// Each value below is split inside its prefix (`'cf' + prefix`), so no line of this file holds the shape it tests; the split is not a missing space.
test('a Cloudflare credential is found by its prefix and the 41 characters after it; a shorter run and a page that names the format are not', () => {
  for (const prefix of ['k', 'ut', 'at']) {
    assert.deepStrictEqual(scanLine('CF = cf' + prefix + '_' + mixed(41)), ['cloudflare-api-token'], prefix);
    assert.deepStrictEqual(scanLine('CF = cf' + prefix + '_' + mixed(40)), [], prefix + ' at 40 characters, the checksum missing');
  }
  assert.deepStrictEqual(scanLine('a user token reads ' + CF_USER + '[40 characters][checksum]'), []);
  assert.deepStrictEqual(scanLine('x = s' + CF_USER + mixed(41)), [], 'a prefix glued to a letter before it');
});

test('a hex key whose entropy sits between 3 and 3.3 is found: the floor is 3', () => {
  const v = '1234567ab'.repeat(4).slice(0, 32);
  assert.ok(shannon(v) > 3 && shannon(v) < 3.3, String(shannon(v)));
  assert.deepStrictEqual(scanLine(`api_token = ${v}`), ['generic-high-entropy-assignment']);
});

test('each provider shape is found at its issued floor and in each of its letters, and each generic name and terminator holds', () => {
  const rows = [
    ['square-access-token', 's = sq0' + 'atp-' + pickFrom(B62_ALPHA, 22)],
    ['square-oauth-secret', 's = sq0' + 'csp-' + pickFrom(B62_ALPHA, 43)],
    ['slack-token', 's = xo' + 'xs-' + mixed(30)],
    ['slack-token', 's = xo' + 'xr-' + mixed(30)],
    ['github-fine-grained-pat', 't = github' + '_pat_' + mixed(50)],
    ['anthropic-api-key', 'k = sk' + '-ant-' + mixed(32)],
    ['google-api-key', 'g = AI' + 'za' + mixed(35)],
    ['google-api-key', 'g = "AI' + 'za' + mixed(35) + '"'],
    ['google-api-key', 'g = AI' + 'za' + mixed(35) + '.'],
    ['generic-high-entropy-assignment', `password = ${mixed(20)}`],
    ['generic-high-entropy-assignment', `pwd: ${mixed(24)}`],
    ['generic-high-entropy-assignment', `db_credential= ${mixed(24)}`],
    ['generic-high-entropy-assignment', `key = ${mixed(30)}`],
    ['generic-high-entropy-assignment', `token = (${mixed(24)}`],
    // random values that a looser code rule or regex-literal rule would read as code (made-up, from no file); the name is split so no line of this file is an assignment
    ['generic-high-entropy-assignment', 'to' + 'ken = Cng_mrlb(0Bgi3g7om(tNgbvua.aajuuisqa'],
    ['generic-high-entropy-assignment', 'to' + 'ken = n9cCs[wua(seojmvpc_c8grblh.SvtHu[zktpsgC'],
    ['generic-high-entropy-assignment', 'to' + 'ken = /Bwx524xCWKsZU0U6lNembT4/'],
    ['generic-high-entropy-assignment', 'to' + 'ken = /cH]Smn8w[RPha0h=0h9an7/'],
  ];
  for (const [name, line] of rows) assert.deepStrictEqual(scanLine(line), [name], line.slice(0, 40));
  // `&` ends a value, so the second secret of a query string is its own hit
  assert.deepStrictEqual(scanLine(`url: https://h/p?token=${mixed(24)}&api_key=${mixed(24)}`), ['generic-high-entropy-assignment', 'generic-high-entropy-assignment']);
  // two glued classic tokens are two keys, whichever of the five letters they carry
  for (const pair of [['ghp_', 'ghs_'], ['ghr_', 'ghr_'], ['ghs_', 'ghs_']]) {
    const line = 't = ' + pair.map((p) => 'g' + p.slice(1) + pickFrom(B62_ALPHA, 36)).join('');
    assert.deepStrictEqual(scanLine(line), ['github-token', 'github-token'], pair.join('+'));
  }
  // a password that holds a provider key and more is the password AND the key: overlapping a match is not being covered by it
  assert.deepStrictEqual(scanLine(`password = ${SAMPLES['aws-access-key-id']}.${mixed(20)}`).sort(), ['aws-access-key-id', 'generic-high-entropy-assignment']);
});

test('a file is binary by a NUL among its first bytes, never by another control byte', () => {
  assert.strictEqual(scanLib.looksBinary(Buffer.from([0x61, 0x07, 0x62, 0x08, 0x01])), false);
  assert.strictEqual(scanLib.looksBinary(Buffer.from([0x61, 0x00, 0x62])), true);
});

// KEY CONTAINERS (binary). Each container is built here from its format's structure with a made-up body.
const derSeq = (inner) => Buffer.concat([Buffer.from([0x30, 0x82, inner.length >> 8, inner.length & 0xff]), Buffer.from(inner)]);
const filler = (n) => Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff);
// a made-up Java key store in sun.security.provider.JavaKeyStore's layout: magic, version, count, then per entry a tag, an alias, a date and,
// for a trusted certificate (tag 2) or a key's chain, a certificate type (version 2) and its bytes; a private-key entry (tag 1) holds a key blob
// and a chain of one; the store ends with a 20-byte digest
const javaStore = (magic, version, tags) => {
  const u16 = (n) => [n >> 8, n & 0xff];
  const u32 = (n) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const utf = (t) => [...u16(t.length), ...Buffer.from(t)];
  const cert = [...(version === 2 ? utf('X.509') : []), ...u32(40), ...filler(40)];
  const out = [...u32(magic), ...u32(version), ...u32(tags.length)];
  tags.forEach((tag, k) => {
    out.push(...u32(tag), ...utf('entry' + k), ...filler(8));
    if (tag === 1) out.push(...u32(48), ...filler(48), ...u32(1), ...cert);
    else out.push(...cert);
  });
  return Buffer.from([...out, ...filler(20)]);
};
const PFX_DATA = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01, 0xa0]; // id-data, then what it holds
const CONTAINERS = {
  'der-private-key': [
    derSeq([0x02, 0x01, 0x00, 0x02, 0x81, 0x80, ...filler(128), 0x02, 0x03, 1, 0, 1]), // PKCS#1
    derSeq([0x02, 0x01, 0x01, 0x02, 0x81, 0x80, ...filler(128), 0x02, 0x03, 1, 0, 1]), // PKCS#1 multi-prime (RFC 8017: version multi(1), then the modulus)
    derSeq([0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...filler(32)]), // PKCS#8, an Ed25519 shape
    // PKCS#8, an EC shape: its algorithm's OID (1.2.840.10045.2.1) shares its first arcs with the field types a parameters file opens with
    derSeq([0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32)]),
    // SEC1 (RFC 5915): the key, then [0] the curve OID (prime256v1) and [1] the public key; and the key alone
    derSeq([0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32), 0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0xa1, 0x44, 0x03, 0x42, 0x00, 0x04, ...filler(64)]),
    derSeq([0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32)]),
    // the same as a tool writes it, the length in one byte: a key of the 256-bit NIST curve alone (39 bytes), and a secp160r1 key with its curve (a key of 21 bytes and of 20: 37 and 36 bytes)
    Buffer.from([0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32)]),
    ...[21, 20].map((n) => Buffer.from([0x30, n + 14, 0x02, 0x01, 0x01, 0x04, n, ...filler(n), 0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x08])),
    // SEC1 with a specified curve ([0] holding a SEQUENCE) and with an implicit curve ([0] holding NULL)
    derSeq([0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32), 0xa0, 0x07, 0x30, 0x05, 0x02, 0x01, 0x01, 0x30, 0x00]),
    derSeq([0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32), 0xa0, 0x02, 0x05, 0x00]),
    // SEC1 with only its public key ([1] holding a BIT STRING)
    derSeq([0x02, 0x01, 0x01, 0x04, 0x20, ...filler(32), 0xa1, 0x05, 0x03, 0x03, 0x00, 0x04, 0x01]),
    // encrypted PKCS#8: PBES2 (13) and the older PBES1 schemes of PKCS #5
    ...[13, 1, 3, 4, 6, 10, 11].map((n) => derSeq([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, n, 0x30, 0x00, 0x04, 0x40, ...filler(64)])),
  ],
  // a PFX: version 3, then the authSafe ContentInfo, whose type is id-data (1.2.840.113549.1.7.1)
  'pkcs12-key-store': [derSeq([0x02, 0x01, 0x03, ...derSeq([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01, 0xa0, 0x40, ...filler(64)])]),
    // the same in BER, a length left open: both of the outer ones, and the inner one alone
    Buffer.from([0x30, 0x80, 0x02, 0x01, 0x03, 0x30, 0x80, ...PFX_DATA, 0x80, ...filler(64), 0, 0, 0, 0, 0, 0]), derSeq([0x02, 0x01, 0x03, 0x30, 0x80, ...PFX_DATA, 0x80, ...filler(64), 0, 0, 0, 0])],
  // a body the entry walk cannot read keeps the hit (fail closed); a well-formed store with a private-key entry (tag 1) is found too, and so is a
  // truststore with a byte after its digest or its digest cut short: only the exact truststore shape is passed
  'java-key-store': [Buffer.from([0xfe, 0xed, 0xfe, 0xed, 0, 0, 0, 2, ...filler(64)]), Buffer.from([0xce, 0xce, 0xce, 0xce, 0, 0, 0, 2, ...filler(64)]), javaStore(0xfeedfeed, 2, [1, 2]),
    Buffer.concat([javaStore(0xfeedfeed, 2, [2]), Buffer.from([0])]), javaStore(0xfeedfeed, 2, [2]).subarray(0, -1)],
  'pgp-private-key': [Buffer.from([0x95, 0x01, 0x40, 0x04, 1, 2, 3, 4, 22, ...filler(0x13c)]), Buffer.from([0xc5, 0x40, 0x04, 1, 2, 3, 4, 22, ...filler(0x40)])],
};
test('two spelled keys under one header have two fingerprints, however long the blank gap above, inside or beside the marker\'s own line', () => {
  const head = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '), a = 'A1b2'.repeat(16), b = 'C3d4'.repeat(16), shared = 'E5f6'.repeat(16) + '\n';
  const plain = (text) => Buffer.from(text), wide = (text) => Buffer.from(text, 'utf16le');
  for (const [how, spell] of [['plain', plain], ['wide', wide]]) {
    const fp = (text) => { const hits = scanLib.spelledHits(Buffer.concat([Buffer.from([0, 1, 2, 10]), spell(text)]), 'k.bin', { plain: true }); assert.strictEqual(hits.length, 1, how); return hits[0].fp; };
    const cut = [1 << 15, 1 << 16].map((edge) => '\n'.repeat(edge - head.length - 3)); // the first part ends three characters into the body, too few to read as one
    for (const gap of ['\n'.repeat(3), '\n'.repeat(140000), '\n' + shared + '\n'.repeat(140000), '#'.repeat(140000) + '\n', '\n' + '  >\n'.repeat(140000), ...cut]) {
      assert.notStrictEqual(fp(head + gap + a + '\n'), fp(head + gap + b + '\n'), `${how}, a gap of ${gap.length} characters`);
    }
    // what follows a body's end is no part of it, near or far
    assert.strictEqual(fp(head + '\n' + a + '\n; the end\n'), fp(head + '\n' + a + '\n; the end\n' + '\n'.repeat(140000) + b + '\n'), how);
  }
});

test('a JWK kept in a string is told by the name it has as a file, one or two strings deep, and what is no private member stays quiet there too', () => {
  const v = pickFrom(B62_ALPHA, 43), jwk = (kty, name) => JSON.stringify({ kty, [name]: v }), told = (text) => scanText(text, 'k').filter((h) => h.pattern === 'jwk-private-key').map((h) => h.fp);
  for (const [kty, name] of [['EC', 'd'], ['oct', 'k'], ['AKP', 'priv']]) {
    const plain = told(jwk(kty, name)), env = 'KEY="' + jwk(kty, name).replaceAll('"', BS + '"') + '"', deep = JSON.stringify({ a: JSON.stringify({ b: jwk(kty, name) }) });
    assert.strictEqual(plain.length, 1, kty);
    for (const text of [env, JSON.stringify({ a: jwk(kty, name) }), deep, '<p title="' + jwk(kty, name).replaceAll('"', '&quot;') + '">']) assert.deepStrictEqual(told(text), plain, kty + ' in ' + text.slice(0, 8));
    assert.deepStrictEqual(scanPatch(added('k', 1, env)).filter((h) => h.pattern === 'jwk-private-key').map((h) => h.fp), plain, kty + ' at a push');
  }
  for (const object of [{ d: v }, { kty: 'EC', k: v }, { kty: 'EC', priv: v }, { kty: 'AKP', pub: v }, { kty: 'AKP', priv: 'short' }]) for (const text of [JSON.stringify(object), JSON.stringify({ a: JSON.stringify(object) })]) assert.deepStrictEqual(told(text), [], text.replaceAll(v, 'v'));
});

test('a private key kept in a binary container is found from the file\'s own structure, and a certificate or a public key is not', () => {
  for (const [name, list] of Object.entries(CONTAINERS)) {
    for (const bytes of list) {
      assert.deepStrictEqual(scanLib.keyContainerHits(bytes, 'k').map((h) => h.pattern), [name], name);
      assert.ok(scanLib.scanBytes(bytes, 'k').some((h) => h.pattern === name && h.line === 1), name + ' through scanBytes');
      assert.strictEqual(scanLib.keyContainerAt(bytes.subarray(0, 32)), true, name + ' by its first bytes');
      assert.strictEqual(scanLib.keyContainerAt(bytes.subarray(0, 32), bytes.length), true, name + ' by its first bytes and its size');
      if (bytes.length > 36 && (name === 'der-private-key' || name === 'pgp-private-key')) assert.strictEqual(scanLib.keyContainerAt(bytes.subarray(0, 32), 36), false, name + ' does not fit a smaller file');
      if (name !== 'der-private-key') continue;
      // a line end an editor put behind the key, or padding, hides nothing; anything else behind it, or more than 512 bytes, does not end the file
      for (const behind of [[10], [13, 10], [0], Array(512).fill(0)]) {
        const padded = Buffer.concat([bytes, Buffer.from(behind)]);
        assert.deepStrictEqual([scanLib.keyContainerHits(padded, 'k').length, scanLib.keyContainerAt(padded.subarray(0, 32), padded.length)], [1, true], name + ' then ' + behind.length + ' blank bytes');
      }
      for (const behind of [[65], [10, 65], [32], Array(513).fill(0)]) assert.deepStrictEqual(scanLib.keyContainerHits(Buffer.concat([bytes, Buffer.from(behind)]), 'k'), [], name + ' then ' + behind.length + ' other bytes');
    }
  }
  const pkcs1 = CONTAINERS['der-private-key'][0];
  const FIELD = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x01]; // 1.2.840.10045.1, the X9.62 field types
  for (const [what, bytes] of [
    // ECParameters with an explicit curve (RFC 3279): version 1, then a SEQUENCE that opens with a field type's OID; a prime and a binary field
    ...[1, 2].map((type) => ['an explicit curve, field type ' + type, derSeq([0x02, 0x01, 0x01, ...derSeq([0x06, 0x07, ...FIELD, type, 0x02, 0x21, ...filler(33)]), ...derSeq(filler(64)), 0x04, 0x41, ...filler(65)])]),
    ['a certificate', derSeq([0x30, 0x40, ...filler(64), 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70])],
    ['an OpenPGP public key', Buffer.from([0x99, 0x01, 0x40, 0x04, 1, 2, 3, 4, 22, ...filler(0x140)])],
    ['a DER key cut short', pkcs1.subarray(0, pkcs1.length - 1)],
    ['a DER key with bytes after it', Buffer.concat([pkcs1, Buffer.from([0x0a, 0x41])])],
    ['text', Buffer.from('0123456789 a plain text file that opens with a digit\n'.repeat(3))],
    // an SNMPv3 message is SEQUENCE { INTEGER 3, SEQUENCE ... } too, with no PFX ContentInfo after the version
    ['an SNMPv3 message', derSeq([0x02, 0x01, 0x03, ...derSeq([0x02, 0x01, 0x01, 0x02, 0x02, 0x05, 0xdc, 0x04, 0x01, 0x04, 0x02, 0x01, 0x03]), 0x04, 0x20, ...filler(32)])],
    // an RFC 3161 timestamp request: version 1, then the messageImprint SEQUENCE, which opens with a SEQUENCE, not an OID
    ['an RFC 3161 timestamp request', derSeq([0x02, 0x01, 0x01, ...derSeq([...derSeq([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00]), 0x04, 0x20, ...filler(32)]), 0x01, 0x01, 0xff])],
    // SNMPv2c: version 1, the community, then a GetRequest ([0]) or GetNextRequest ([1]) PDU, whose request id is an INTEGER; a short and a key-length community
    ...[[6, 0xa0], [32, 0xa0], [32, 0xa1]].map(([n, pdu]) => ['an SNMPv2c message, community of ' + n + ', PDU ' + pdu, derSeq([0x02, 0x01, 0x01, 0x04, n, ...Array(n).fill(0x70), pdu, 0x0e, 0x02, 0x04, 1, 2, 3, 4, 0x02, 0x01, 0x00, 0x02, 0x01, 0x00, 0x30, 0x00])]),
    // a msgpack array of five reads as an old OpenPGP header of tag 5 and a version 4; its algorithm byte is not one RFC 9580 names
    ['a msgpack array of five', Buffer.from([0x95, 0x00, 0x20, 0x04, 0xa4, 0x61, 0x62, 0x63, 0x64, 0xd9, 0x1e, ...Array(30).fill(0x71)])],
    // and one of small numbers and a text: its bytes give no time a key can have, and no packet ends where its length says
    ['a msgpack array of five with small numbers', Buffer.from([0x95, 0x00, 0x20, 0x04, 0x00, 0xd9, 0x1e, ...Array(30).fill(0x71)])],
    // a truststore holds trusted certificates only (tag 2), which are public
    ['a JKS truststore', javaStore(0xfeedfeed, 2, [2, 2])],
    ['a JKS version 1 truststore', javaStore(0xfeedfeed, 1, [2])],
    ['a JCEKS truststore', javaStore(0xcececece, 2, [2])],
  ]) assert.deepStrictEqual(scanLib.keyContainerHits(bytes, 'k'), [], what);
  // one fingerprint for the file and its exact bytes
  const a = scanLib.keyContainerHits(pkcs1, 'k')[0].fp;
  assert.strictEqual(scanLib.keyContainerHits(Buffer.from(pkcs1), 'k')[0].fp, a);
  assert.notStrictEqual(scanLib.keyContainerHits(pkcs1, 'other')[0].fp, a);
});

test('an OpenPGP secret key packet is told whatever its algorithm number, in every key version and both header forms, as a key and as a subkey', () => {
  const packet = (tag, old, version, alg, time = [0x66, 1, 2, 3]) => {
    const body = [version, ...time, ...(version === 3 ? [0, 0] : []), alg, ...filler(80)];
    return Buffer.from([...(old ? [0x80 | (tag << 2), body.length] : [0xc0 | tag, body.length]), ...body]);
  };
  const quiet = [];
  for (const tag of [5, 7]) for (const old of [true, false]) for (const version of [3, 4, 5, 6]) for (let alg = 0; alg < 256; alg++) {
    const bytes = packet(tag, old, version, alg);
    if (!scanLib.keyContainerHits(bytes, 'k').length || !scanLib.keyContainerAt(bytes.subarray(0, 32))) quiet.push([tag, old, version, alg].join());
  }
  assert.deepStrictEqual(quiet, []);
  // a number the two tables do not name needs one more sign: a time from 1991 to 2037, or a packet that ends with the file or before another packet's header
  const tables = [1, 2, 3, 16, 17, 18, 19, 20, 22, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 36], every = Array.from({ length: 256 }, (_, alg) => alg);
  const heard = (time, ...behind) => every.filter((alg) => scanLib.keyContainerHits(Buffer.concat([packet(5, true, 4, alg, time), Buffer.from(behind)]), 'k').length);
  for (const time of [[0, 0, 0, 0], [0x27, 255, 255, 255], [0x80, 0, 0, 0], [255, 255, 255, 255]]) {
    for (const behind of [[], [0xb4, 1, 65], [0x84], [0xc2], [0x0a], [0, 0, 0]]) assert.deepStrictEqual(heard(time, ...behind), every, time + ' then ' + behind);
    for (const behind of [[0x0a, 0x71], [0x71], [0x83], [0xc0]]) assert.deepStrictEqual(heard(time, ...behind), tables, time + ' then ' + behind);
  }
  for (const time of [[0x28, 0, 0, 0], [0x7f, 255, 255, 255]]) assert.deepStrictEqual(heard(time, 0x71), every, 'a time of ' + time);
  // a public key and a public subkey stay quiet
  for (const tag of [6, 14]) assert.deepStrictEqual(scanLib.keyContainerHits(packet(tag, false, 4, 35), 'k'), []);
});

test('a text with millions of escapes in one string is read to its end, and the key in it or beside it is told', () => {
  const escapes = (String.fromCharCode(92) + 'q').repeat(4e6), key = pickFrom(B62_ALPHA, 43), pw = 'Q7' + 'x9Zk2';
  assert.deepStrictEqual(scanText('{"kty": "oct", "note": "' + escapes + '",\n "k": "' + key + '"}\n', 'j').map((h) => [h.line, h.pattern]), [[2, 'jwk-private-key']]);
  for (const value of ['"' + escapes + pw + '"', pw + escapes]) assert.deepStrictEqual(scanText('machine m login l ' + NETRC_KEY + ' ' + value + '\n', '.netrc').map((h) => [h.line, h.pattern, h.fp]), [[1, 'netrc-password', fingerprint('.netrc', 'netrc-password', value)]]);
  // where a string and a value end: an escaped quote, a backslash at the line's end, a quote with no close, text glued behind the close
  const slash = String.fromCharCode(92);
  for (const [value, rest] of [['"a' + slash + '" b"', ' login l'], ['"a b' + slash, ''], ['"a b' + slash + slash + '"x', ' y'], ['a' + slash + ' b', ' c'], ['ab' + slash, ''], ['<a b>c', ' d'], ['"a b', '']]) {
    assert.deepStrictEqual(scanText(NETRC_KEY + ' ' + value + rest, '.netrc').map((h) => h.fp), [fingerprint('.netrc', 'netrc-password', value)], value);
  }
});

test('a push that changes many members of one file goes through the committed file\'s hits once, not once a hunk', () => {
  let reads = 0;
  const many = Array.from({ length: 4000 }, (_, i) => ({ get line() { reads++; return i + 2; }, pattern: 'jwk-private-key', fp: 'f' + (i + 2) })), changed = Array.from({ length: 2000 }, (_, i) => 2 * i + 2); // every other line stood already
  const patch = ['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k b/k', '--- a/k', '+++ b/k', ...changed.flatMap((n) => [`@@ -${n} +${n} @@`, '-x', '+ "k": 1,']), ''].join('\n');
  assert.deepStrictEqual(scanPatch(patch, { treeHits: () => many }).map((h) => [h.line, h.fp]), changed.map((n) => [n, 'f' + n]));
  assert.ok(reads <= 4 * many.length, `${reads} reads of ${many.length} hits`);
});

test('a key container added as a new file in a pushed commit is found in the patch', () => {
  const bytes = CONTAINERS['der-private-key'][0];
  const pieces = bytes.toString('latin1').split('\n');
  const endsWithBreak = pieces[pieces.length - 1] === '';
  if (endsWithBreak) pieces.pop();
  const lines = pieces.map((p) => '+' + p);
  const patch = ['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k.der b/k.der', 'new file mode 100644', '--- /dev/null', '+++ b/k.der', `@@ -0,0 +1,${lines.length} @@`, ...lines,
    ...(endsWithBreak ? [] : ['\\ No newline at end of file']), ''].join('\n');
  const hits = scanPatch(Buffer.from(patch, 'latin1'));
  assert.ok(hits.some((h) => h.file === 'k.der' && h.line === 1 && h.pattern === 'der-private-key'), JSON.stringify(hits));
  // the fingerprint is the tree scan's for the same file and bytes, so one acknowledgement covers both
  assert.strictEqual(hits.find((h) => h.pattern === 'der-private-key').fp, scanLib.keyContainerHits(bytes, 'k.der')[0].fp);
});

test('a key container a pushed commit EDITED and a later commit removed is found, judged on the committed file with the tree\'s fingerprint', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const key = CONTAINERS['der-private-key'][0];
    // and a Java key store whose edit changes only its second line: that run holds no NUL, only bytes that are not UTF-8
    const store = (tail) => Buffer.from([0xfe, 0xed, 0xfe, 0xed, 0, 0, 0, 2, ...filler(64), 0x0a, ...Array(20).fill(tail)]);
    const base = commitIn(d, { 'a.txt': 'hello\n', 'k.der': Buffer.from([0x30, 0x03, 0x02, 0x01, 0x07, 0x0a, ...filler(40)]), 'k.jks': store(0x41) }, 'base');
    commitIn(d, { 'k.der': key, 'k.jks': store(0xff) }, 'edit');
    const top = commitIn(d, { 'k.der': null, 'k.jks': null }, 'rm');
    const hits = scanPushed(refLine(top, base), gitBytesAt(d)).hits.filter((h) => h.pattern === 'der-private-key' || h.pattern === 'java-key-store');
    assert.deepStrictEqual(hits.map((h) => `${h.kind}:${h.file}:${h.line}:${h.pattern}`).sort(), ['diff:k.der:1:der-private-key', 'diff:k.jks:1:java-key-store']);
    assert.strictEqual(hits.find((h) => h.file === 'k.der').fp, scanLib.keyContainerHits(key, 'k.der')[0].fp);
    assert.strictEqual(hits.find((h) => h.file === 'k.jks').fp, scanLib.keyContainerHits(store(0xff), 'k.jks')[0].fp);
    // a text file's edit is not read as a container
    const t1 = commitIn(d, { 'a.txt': 'hello again\n' }, 'text');
    assert.deepStrictEqual(scanPushed(refLine(t1, top), gitBytesAt(d)).hits, []);
  });
});

test('an edited key container whose first hunk starts at line 1 is not judged on that hunk: the hunk is a fragment, not the file', () => {
  // the Java key store header with a made-up body: an edit to it yields a first hunk that holds the header and only the changed bytes
  const lines = ['+' + CONTAINERS['java-key-store'][0].toString('latin1').split('\n')[0]];
  assert.ok(scanLib.keyContainerHits(Buffer.from(lines[0].slice(1), 'latin1'), 'k.jks').length, 'the fragment alone reads as a container, so the patch must not judge it');
  const patch = ['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k.jks b/k.jks', 'index 111111..222222 100644', '--- a/k.jks', '+++ b/k.jks', '@@ -1 +1 @@', '-old', ...lines, ''].join('\n');
  assert.deepStrictEqual(scanPatch(Buffer.from(patch, 'latin1')).filter((h) => h.pattern === 'java-key-store'), []);
  // with no context lines, an insertion before an existing file's first line is also "@@ -0,0 +1,N @@": only "--- /dev/null" says the file is new
  const top = ['\0COMMIT ' + 'c'.repeat(40), 'diff --git a/k.jks b/k.jks', 'index 111111..222222 100644', '--- a/k.jks', '+++ b/k.jks', '@@ -0,0 +1 @@', ...lines, ''].join('\n');
  assert.deepStrictEqual(scanPatch(Buffer.from(top, 'latin1')).filter((h) => h.pattern === 'java-key-store'), []);
});

// A WIDE OR PUSHED KEY EACH GUARD MUST KEEP: five cases a carrier's review (its F8 and F9) rebuilt, each of which one guard alone decides.
const u32le = (t) => { const o = Buffer.alloc(t.length * 4); [...t].forEach((c, i) => o.writeUInt32LE(c.codePointAt(0), i * 4)); return o; };
test('UTF-32 text one stray byte off its alignment is still read as wide text, and its key found', () => {
  const bytes = Buffer.concat([Buffer.from([0x41]), u32le('api_secret = ' + mixed(30) + '\n')]);
  assert.ok(scanLib.scanBytes(bytes, 'w.txt').some((h) => h.pattern === 'generic-high-entropy-assignment'), 'the four alignments are all tried');
});
test('a key spelled in UTF-16 inside a binary is found by its own literal, a plain sk- key included', () => {
  const head = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i % 7 === 0 ? 0 : ((i * 37 + 11) % 255) + 1)));
  const bytes = Buffer.concat([head, Buffer.from(' sk' + '-' + mixed(40) + '\n', 'utf16le')]);
  assert.ok(scanLib.scanBytes(bytes, 'f.bin').some((h) => h.pattern === 'openai-style-api-key'), 'the spelled-key gate holds the plain prefix');
});
test('a pre-push line whose remote object id is not a hex id is refused, never read as a range', () => {
  assert.throws(() => parsePushRefs('refs/heads/x ' + 'a'.repeat(40) + ' refs/heads/x not-a-sha\n'), /malformed pre-push ref line/);
});
test('a merge pushed on a new branch shows its first-parent diff, so a key whose commit sits under a stale remote-tracking ref is still found', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    commitIn(d, { 'a.txt': 'base\n' }, 'base');
    run(d, ['checkout', '-q', '-b', 'feature']);
    const k = commitIn(d, { 'leak.txt': 'aws = ' + SAMPLES['aws-access-key-id'] + '\n' }, 'key');
    run(d, ['update-ref', 'refs/remotes/origin/feature', k]);
    run(d, ['checkout', '-q', 'main']);
    commitIn(d, { 'b.txt': 'other\n' }, 'other');
    run(d, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature']);
    const m = run(d, ['rev-parse', 'HEAD']).trim();
    assert.deepStrictEqual(where(scanPushed(refLine(m, ZERO40), gitAt(d)).hits), ['diff:leak.txt:aws-access-key-id']);
  });
});
test('a key in a commit message and the same key in a file named commit-message get different fingerprints', () => {
  inTemp((root) => {
    const d = repoIn(root, 'w');
    const aws = SAMPLES['aws-access-key-id'];
    fs.writeFileSync(path.join(d, 'commit-message'), 'aws = ' + aws + '\n');
    run(d, ['add', '-A']);
    run(d, ['commit', '-q', '-m', 'note ' + aws]);
    const c = run(d, ['rev-parse', 'HEAD']).trim();
    const hits = scanPushed(refLine(c, ZERO40), gitAt(d)).hits;
    const file = hits.find((h) => h.kind === 'diff'), message = hits.find((h) => h.kind === 'message');
    assert.ok(file && message, JSON.stringify(where(hits)));
    assert.notStrictEqual(file.fp, message.fp, 'an acknowledgement of the file must not cover the message');
  });
});
