// secret-scan.mjs — a zero-dependency secret scanner for a git gate.
// Past the 800-line signal on purpose: one scanner that every copy takes whole, so a split would change each copy.
//
// PORTABLE BY CONTRACT: node builtins only, no repository path, name or constant. A sibling
// repo copies this file byte-for-byte; everything repo-specific (which files, how a hit is
// reported, what the gate's summary says) belongs to the CALLER. Git is reached only through a
// `git(args) -> stdout` function the caller injects, so this module never spawns anything itself. The one call that wants bytes (a commit's
// patch, to decode wide text in it) passes { buffer: true } as a second argument; a git() that ignores it and returns a string still works.
//
// WHY IT EXISTS: a PRIVATE repository on GitHub's Free plan gets neither server-side secret
// scanning nor push protection, so the repository's own pre-push gate is the only wall.
//
// WHAT IT NEVER DOES: return a matched value. A hit carries the location, the pattern NAME and a
// truncated one-way fingerprint (see fingerprint() below), and nothing else, so no caller can
// leak a value by accident. Locations come from files the caller may not have authored: the
// CALLER escapes them before printing.
//
// WHAT IT REFUSES: a pushed ref whose object is not a commit (a blob, a tree, or a tag that peels
// to one) is refused by name, never scanned, because a range scan would pass it unread.
// scanPushed() throws code 'ENONCOMMIT' naming every such ref, so a caller that does not know the
// code still fails.
//
// A pushed tag that points at another tag is followed down the chain and every tag message on it is
// scanned. A chain longer than MAX_TAG_DEPTH tag objects, a tag object met twice, or a tag object
// whose headers cannot be read throws code 'ETAGCHAIN', so a caller that does not know the code
// still fails: a message that was not read is not a message that was clean.
//
// LIMITS, stated: a line scanner cannot see a key split across lines, a credential inside a URL
// (scheme://user:pass@host), a key in a file NAME (names are escaped for printing, never scanned),
// a provider key glued to a following word character
// (a glued run of keys of ONE provider is found, one hit per key, for aws, github classic, google, sendgrid, stripe-live and the PEM header,
// and as one hit for the open-ended providers (github fine-grained is the exception, see GLUED KEYS); two keys of DIFFERENT providers glued together are not,
// e.g. aws then github or google then aws: the guards are per provider, a named limit), a hex-only value shorter than 32
// characters, with dashes, under a name that says hash, or (40 or 64 characters) under a name that is a file's (HEX KEYS, below), a secret passed to a
// command as a bare word, but for the commands that set a variable (COMMAND_SET, below), an account id of any shape but 32 hex characters, or a
// single-case `sk-` body (that pattern requires mixed case), and
// these forms inside a named container: an OpenPGP secret key packet of an algorithm number in neither
// registered table, with a time outside 1991 to 2038 and bytes behind it that open no packet (pgpKind, below), a JWK whose `"k"` is shorter than 22 characters, whose `"k"`
// was added without its `"kty"` in one hunk of a patch that is read without its repository, a `"d"` in a JSON object seen whole when neither that object nor one around it holds a sign of a JWK (JWK MEMBER, below), or whose `"d"` or `"k"` value was pushed without its name in one hunk, or a symmetric key that came before its `"kty"`, in an earlier commit, or that is replaced alone in UTF-16 or UTF-32 text (the tree scan finds each of them), a WireGuard
// `PresharedKey`, and a Cloudflare token made before its prefixed format; a `password` written in .netrc syntax (no `=` or `:`) in a file not
// named `.netrc` or `_netrc` (in prose the same words are English, so the rule reads only those files), or, in such a file, a password that is wholly
// of a reference's shape (`$NAME` in capitals, `${...}`, `{{...}}`, `%NAME%`, `<...>`, `[...]`), one on the line after its keyword when the password is itself a .netrc keyword, or, in a pushed range, one whose
// value line was added under a `password` keyword line the push left unchanged (the tree scan finds it); and, in a pushed range, a binary key container that a commit EDITED
// only in printable UTF-8 bytes with no NUL and a later commit removed before the push (the push scan reads an edited file's committed bytes only
// when a hunk holds a NUL or bytes that are not UTF-8; the tree scan finds one still tracked). For the
// generic rule only, two residues (THREE STEPS, below): a generic key inside a secret-named value is
// reported only if the whole value passes the content test; and a secret name glued onto the end
// of the preceding value, with no whitespace, quote, `,` `;` `)` or `&` between, is read as part
// of that value, so the key after it is missed. Against the previous single-regex version, fewer
// glued keys are missed overall, but some it found are now missed: this walk reaches the class
// from more places. A provider-shaped key is found anywhere on the line.
//
// A NUL byte that stands inside a provider key in ordinary text is read away (STRAY NUL, below). For the generic rule one inside a value is a
// character of that value, and one inside the NAME hides the name, so the value is not judged.
//
// A wide-spelled key that runs past the re-read cap (SPELL_REREAD_MAX: 8 MiB of text from a window's start) is not read whole and is not reported as a
// cut value. spelledHits gives one hit of pattern SPELL_INCOMPLETE (spelled-run-past-reread-cap) at its line, with `stop`, the byte offset where reading
// stopped; the gate refuses the push on it whatever secret-scan.acks says, because the bytes past the stop were not read. The cap keeps the
// spelling scan from overflowing the stack on a run of any length, the plain spelling too (measured at 24 MiB).
//
// Also for the generic rule only: a BARE (unquoted) value that reads as code is not judged (the
// five conditions are at CODE_VALUE below), so a bare secret that is itself words and brackets AND
// joined by `_`, `.` or camelCase humps, for example `Correct_horse(battery_staple7_mountain` after a
// secret name, escapes; the same value quoted is found (a quoted one is always judged),
// and so is a passphrase of plain words joined by `(` or `[` (it has no `_`, `.` or
// hump). Random keys do not read as code: of 100,000 per named generator, none did.
// A value also stops at a closing tag, `</name>`, that is followed by the end of the line, whitespace or `<`;
// what follows such a tag is not judged as part of the value. A tag followed by any other character
// does not stop it. A value that such a tag ends is measured, for its length and its entropy, with the tag and up to three more right behind it as
// well as alone, so a mixed value shorter than ENTROPY_MIN_LENGTH can be a hit there, from TAGGED_MIN_LENGTH characters on;
// one of digits only, or a short hex one, is not.
//
// Also for the generic rule only (2026-10-28): a BARE value that opens with `/` and whose regex literal, read forward from that
// slash, is followed by a terminator or the end of the line AND holds one of `\ [ ] ( ) { } | ? * ^ $`, is a regex literal, not a secret, and
// is not judged (a shape of constants that hold a regex). The forward read crosses spaces and terminators both inside
// and outside a class: a backslash escapes the next character, a `/` inside `[...]` does not end the literal, and the literal ends at the first
// unescaped `/` outside a class anywhere later on the line, then takes flags `[dgimsuyv]*`. It gives up after LITERAL_SCAN_MAX (4,096)
// characters, and a literal that does not close within that bound is judged as a value. The residue, stated: a bare secret that opens with
// `/`, closes with `/` and flags before a terminator, and holds one of those characters, escapes. Two shapes are the measured cases (a review,
// the 2026-10-28 review): a bare value holding a `,` with the close after it; and a bare value, then a space, then text that holds a metacharacter
// and a later `/`. A literal followed directly by `<` is judged, not skipped (the safe direction). A quoted value is always judged.
//
// Also for the generic rule only: a constant that NAMES the environment variable of a secret is not judged. Three
// conditions, all required: a left name that says it holds a name (it ends in `_ENV`, `_VAR`, `_VARIABLE`, `_ENVIRONMENT`, `_NAME`,
// `_ENVVAR`, in any case, with a `-` or a `.` in the place of the `_` too, or is camelCase `…Env`, `…EnvVar`, `…Var`, `…Variable`, `…Environment`, `…Name`); a value of at least two all-caps segments joined by `_`, each a short token (up
// to three characters, a letter first: `R2`, `ID`, `KEY`) or a pronounceable word of four or more capitals with a vowel, the whole at
// most 100 characters, at least three quarters of it inside words; AND the value itself is secret-named (it holds `SECRET`, `TOKEN`,
// `PASSWORD`, `KEY` and the rest of the name list above), since the name of a secret's variable says so. Why that is far from a real
// secret: a machine-generated secret is random, and random capitals-and-digits seldom split into pronounceable word segments that
// also hold a secret word (measured, 10,000 lines per carrier: 0 of 58,296 random 20-character keys over A-Z, 0-9 and `_` went
// quiet on a left name of this kind, and none of every other random generator swept). A human passphrase is the one real secret of
// this shape, and its residue is stated, not hidden: a passphrase of ALL-CAPS words joined by `_` that holds a short
// letter-and-digit token (`R2`) AND a word that is itself secret-named (`PASSWORD`, `TOKEN`), assigned to a left name that ends in
// one of those words, is not found. A mixed-case passphrase (`Correct_Horse_R2_Password`) is not an environment-variable name and is found. A passphrase without a secret word is found, short token or not. The price runs the other
// way: an environment-variable name with no secret word in it (`AWS_S3_BUCKET_NAME_V2`) on such a left name is judged as it was
// before, so it can false-alarm; it never escapes.
//
// ⚠️ NO SECRET-SHAPED LITERAL APPEARS IN THIS FILE. Every pattern is assembled from fragments at
// load time, so a gate that scans its own tree scans this file and passes because nothing here
// matches, never because this file is skipped.

import { Buffer, isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

// ------------------------------------------------------------------ PATTERNS
// Provider prefixes covered by GitHub's own secret-scanning detectors. Each regex requires the
// prefix AND the body length/charset the provider issues, so a prose mention of a prefix
// ("keys start with the AWS access-key prefix") is not a hit. `check`, where present, is a
// second test on the matched text for a prefix too common in ordinary words.
const b = String.raw;
const DASH5 = '-'.repeat(5);
const hasMix = (s) => /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s);

// Where a provider key may START: after a non-word character or at the start of the line, and
// also right after a WRITTEN character (inside a string in code, a URL-encoded value, quoted-printable
// mail), whose last sign is a word character. A key glued to an ordinary word character is still not a key.
const WRITTEN_SIGN = b`(?:\\(?:[abefnrtvN]|[0-7]{1,3}|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})|%(?:25){0,2}[0-9A-Fa-f]{2}|=0[AaDd])`;
const L = b`(?:(?<![A-Za-z0-9_])|(?<=${WRITTEN_SIGN}))`;
// GLUED KEYS: two keys of one provider written back to back, or joined by `_` or `-`. The start guard also accepts the
// exact shape of the key just before (`prev`, with an optional `_`), and the end guard, where a key is named, also
// accepts the next key only when that key is WHOLE, so a prefix alone is not a key. Each adjacency is one alternative
// naming its own provider, so a word that merely holds a prefix stays refused.
// WIRED PER PROVIDER (the pair counts were measured on the lib before and after): aws, github classic, google, sendgrid
// and stripe-live are FOUND AS A GLUED RUN, one hit per key, on all three joins. The open-ended runs swallow a glued run as ONE hit: gitlab,
// the two square shapes, anthropic, openai-style and slack do not stop at a key boundary, so back to back and joined by `_` they read as
// one hit; joined by `-` gitlab reads one. GITHUB FINE-GRAINED IS THE EXCEPTION, a stated limit pinned by a test: a glued PAIR back to back or
// by `_` reads one hit, a glued RUN of three or more back to back or by `_` reads ZERO (its body cap ends inside the run, never on a word
// boundary), and joined by `-` it reads one hit per key. No provider finds a glued pair at zero; github fine-grained finds none for a run of three or more.
const GLUE_START = (prev) => b`(?:${L}|(?<=${prev}))`;
// EVERY pattern below that has a start guard reads its key's head first and the guard after it, as a lookbehind that names the guard and the same head. A position
// that cannot open the head is refused at once, so a guard is reached only where a key can begin. No head may end in a second head of another length: the
// lookbehind would then judge the shorter one's start. With the guard first, Node 22 (V8 12.4) stops at every character: 86 ms a pattern for six million of them, and 1 this way.
const AT = (head, guard = L) => b`${head}(?<=${guard}${head})`;
// The start of a base64 text: no base64 character stands before it, but for the last one of a written character, and for the `+` signs of a patch: one or two that
// begin a line, or a quoted one, and stand behind no base64 character themselves.
const NOT_B64 = b`(?<=^|[^A-Za-z0-9+/]|(?<![A-Za-z0-9+/])\+{1,2}|${WRITTEN_SIGN})`;
// A line end that a text holds as signs: a key in a string in code, in an address, in mail or in a page is read as its lines.
const WRITTEN_LINE_END = b`(?:(?<!\\)\\+(?:[nrvf]|u(?:000[AaDd]|\{0*[AaDd]\})|U0000000[AaDd]|x0[AaDd]|0?1[25])|%(?:25){0,2}0[AaDd]|=0[AaDd]|&#(?:1[03]|[xX]0?[AaDd]);)`;
const WRITTEN_LINE_ENDS = new RegExp(WRITTEN_LINE_END);
const AWS_PREFIX = b`(?:AK` + b`IA|AS` + b`IA)`;
const AWS_KEY = AWS_PREFIX + b`[0-9A-Z]{16}`;
const GH_KEY = b`gh[pousr]_[A-Za-z0-9]{36,255}`;
const GOOGLE_PREFIX = b`AI` + b`za`;
const GOOGLE_KEY = GOOGLE_PREFIX + b`[0-9A-Za-z_-]{35}[_-]?`;
// Each prefix is split in the source, as the other provider prefixes are, so the file holds no contiguous key-shaped text.
const SENDGRID_BODY = b`[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}`;
const SENDGRID_KEY = b`S` + b`G\.` + SENDGRID_BODY;
// The stripe head is split out so the lookbehind that names the previous key has a BOUNDED body (24 to 256): a lookbehind is tried at
// every position of the line, and an unbounded one would cost the length of a long alphanumeric run at each of them.
const STRIPE_HEAD = b`(?:sk|rk)` + b`_live_`;
const STRIPE_KEY = STRIPE_HEAD + b`[A-Za-z0-9]{24,}`;
// PRIVATE-KEY CONTAINERS WITH NO PEM HEADER. A scanner is judged by the containers it knows, not by one header: each container below has
// its own marker, and the marker alone names the file a private key, whatever its body holds (a made-up body is found as a real one is).
// The containers, each with the format's own marker: PuTTY's .ppk (its first line, `PuTTY-User-Key-File-<n>: <type>`), the ssh.com/Tectia
// SSH2 block (four dashes, `BEGIN SSH2 ... PRIVATE KEY`), an age identity (`AGE-SECRET-KEY-1`, or the post-quantum
// `AGE-SECRET-KEY-PQ-1`, and its bech32 body, all upper case or all lower case), a JWK private member (`"d": "<base64url>"`, 40 characters or
// more, in an object that is not seen to be something else: JWK MEMBER, below; a symmetric key's `"k"` is read there too), a minisign or signify secret key (its key line: the base64 of the format's algorithm ids at the format's exact length, below), a BIP-32 extended private key (`xprv`, `tprv` and the other prefixes, then base58), a Nostr secret key (`nsec1`
// and its bech32 body), a WireGuard `PrivateKey = <44 base64>` line (a low-entropy body included, which the generic rule would not judge),
// a GnuPG private key in its s-expression form (an open parenthesis, protected-private-key or private-key, led by its length or not, then the next open
// parenthesis), and a PKCS#12 store written in base64 with no armour.
// Binary containers are KEY CONTAINERS below.
const DASH4 = '-'.repeat(4);
const BECH32_UPPER = '[02-9AC-HJ-NP-Z]';
const BECH32_LOWER = '[02-9ac-hj-np-z]';
const BASE58 = '[1-9A-HJ-NP-Za-km-z]';
const PUTTY_HEAD = b`PuTTY` + b`-User-Key-File-`;
const SSH2_HEAD = DASH4 + b` BEGIN SSH2 `;
// age (C2SP age.md, read 2026-12-21): the X25519 identity's HRP is `AGE-SECRET-KEY-`, the post-quantum one's `AGE-SECRET-KEY-PQ-`, and "Bech32
// strings can only be all uppercase or all lowercase": both cases are read, a mixed-case string is not Bech32 and is not read. A recipient
// (`age1`, `age1pq1`, `age1tag1`, `age1tagpq1`) is public and matches neither head.
const AGE_HEAD = b`AGE-SECRET` + b`-KEY-(?:PQ-)?1`;
const AGE_HEAD_LOWER = b`age-secret` + b`-key-(?:pq-)?1`;
const JWK_HEAD = b`"d"`;
// A minisign or signify secret key is found by its KEY line, never by its comment line: the comment is free text, and minisign's own signature file
// names the secret key in it ("signature from minisign secret key"). minisign (jedisct1.github.io/minisign, read 2026-12-21): base64 of
// signature_algorithm `Ed` or `SL`, kdf_algorithm `Sc` (or two zero bytes, KDFNONE, for a key written without a password: minisign.h and
// `-W`), cksum_algorithm `B2`, a 32-byte salt, two 8-byte limits and a 104-byte keynum_sk, 158 bytes, so 211 characters and one `=`, the first
// eight fixed by the first six bytes. signify (OpenBSD signify.c 1.137, struct enckey): `Ed`,
// `BK`, a 4-byte round count, a 16-byte salt, an 8-byte checksum, an 8-byte key number and a 64-byte secret key, 104 bytes, so 139 characters and
// one `=`, the first five fixed by `EdBK`. A signature (74 bytes, 100 characters) or a public key (42 bytes, 56 characters) of either tool never
// has those lengths. The one `=` may be left out or written as an escape. A key line that is wrapped, joined from strings in code or cut is told by the two
// together: a comment line that names a secret key and, as the first text under it (at most KEY_GAP lines down) or behind it, a key line's opening with 40
// characters or more (signifySplit). LIMIT: such a line with no comment line of its own is not found, and the comment line alone holds no key and is quiet.
const SIGNIFY_HEAD = b`RWRC` + b`S`;
const MINISIGN_HEAD = b`(?:(?:RWRT|U0xT)Y0` + b`Iy|(?:RWQA|U0wA)AE` + b`Iy)`;
const SIGNIFY_COMMENT = b`untrusted` + b` comment: (?!signature)[^\r\n]{0,80}?\b(?:secret|private) key\b`;
const SIGNIFY_NAMES = new RegExp(SIGNIFY_COMMENT);
const BIP32_HEAD = b`[tuvxyzYZUV]` + b`prv`;
const NSEC_HEAD = b`nsec` + b`1`;
const WIREGUARD_HEAD = b`Private` + b`Key`;
const GNUPG_HEAD = b`private` + b`-key`;
// The first token of a GnuPG key: `private-key` or `protected-private-key`, bare in the advanced form and led by its length and a colon in the
// canonical one (11 and 21), the form gpg-agent wrote before its extended key format and still reads.
const GNUPG_OPEN = b`\((?:21:protected-|11:|protected-)?` + GNUPG_HEAD;
// libgcrypt prints the advanced form over several lines, and the name ends its own, in code or in a JSON string with a quote, a table's bar or a written line end behind it: it is a
// key where what stands first under it opens a parenthesis (gnupgSplit).
// LIMIT: that form is read in text, not in a file the gate reads as binary.
const GNUPG_SPLIT = new RegExp(b`\((?:protected-)?` + GNUPG_HEAD + b`(?=[ \t|]*(?:\r?$|["'\x60]|${WRITTEN_LINE_END}))`);
const GNUPG_SPLITS = new RegExp(GNUPG_SPLIT, 'g');
// A PKCS#12 store (.p12, .pfx) in base64 with no PEM armour (a dotenv line, a CI variable): the run opens with the base64 of a PFX's own first bytes,
// the ones pkcs12-key-store reads in a file (RFC 7292: SEQUENCE, INTEGER 3, then an authSafe of PKCS #7 type data or signedData). Each of the two outer
// lengths may take one byte, two to five, or be left open (BER), so the object id stands in any of base64's three alignments, 7 to 15 bytes in; the
// pattern finds it there and opensPfx reads the bytes before it. A certificate, a public key or a PKCS #7 bundle opens otherwise.
const B64_PFX_OID = [b`BgkqhkiG9` + b`w0BBw[E-L]`, b`[AEIMQUYcgkosw048]GCSq` + b`GSIb3DQEHA[Q-v]`, b`[AQgw]YJ` + b`KoZIhvcNAQc[BC]`];
const B64_PFX_HEAD = b`M[A-P]`;
const B64_PFX_BODY = b`[A-Za-z0-9+/]{7,18}?(?:` + B64_PFX_OID.join('|') + b`)`;
function opensPfx(text) {
  const x = Buffer.from(text, 'base64');
  const past = (i) => i + 1 + (x[i] > 0x80 ? x[i] & 0x7f : 0); // the first byte after a length
  const version = past(1);
  return startsWith(x, version, [2, 1, 3, 0x30]) && startsWith(x, past(version + 4), PKCS7_CONTENT_OID);
}
// A whole PEM wrapped in base64 (a Kubernetes secret's tls.key, a CI variable): the run opens with the base64 of the five dashes and BEGIN, and
// within 80 characters holds the base64 of " PRIVATE KEY" in one of base64's three alignments (the label before it decides which). A base64
// certificate or public key holds none of the three. A run that starts inside a PEM rather than at its first dash is not read.
const B64_PEM_HEAD = b`LS0t` + b`LS1CRUdJTi`;
const B64_PRIVATE_KEY = [b`IFBSSVZB` + b`VEUgS0VZ`, b`BQUklWQV` + b`RFIEtF`, b`UFJJVkFU` + b`RSBLRV`];

export const PATTERNS = Object.freeze([
  { name: 'aws-access-key-id', re: new RegExp(AT(AWS_PREFIX, GLUE_START(b`${AWS_KEY}_?`)) + b`[0-9A-Z]{16}(?:\b|(?=_?${AWS_KEY}))`) },
  // Two shapes. The classic token: a prefix and 36-255 base62 characters. The stateless App installation token: `ghs_APPID_JWT`,
  // about 520 characters (GitHub's changelogs of 2026-10-02 and 2026-05-15, its 2026-04-24 notice and its installation-token docs,
  // read 2026-10-04). None of those pages says what APPID is, and the vendor's own recommended pattern, `ghs_[A-Za-z0-9\.\-_]{36,}`,
  // constrains nothing after the prefix. So this asks only for `ghs_` and a run of the JWT's alphabet (letters, digits, `_`, `.`,
  // `-`) with a floor of 100, far above the 40-character legacy form; it never asks for an APPID alphabet. The cost: a snake_case
  // identifier of 100 or more characters right after `ghs_` also fires. The run is open-ended on purpose (no `\b`, no upper bound): a
  // bound would let a longer token through, and a match starts only at the prefix, so the cost stays linear.
  { name: 'github-token', re: new RegExp(AT('gh', GLUE_START(b`${GH_KEY}_?`)) + b`(?:[pousr]_[A-Za-z0-9]{36,255}(?:\b|(?=_?${GH_KEY}))|s_[A-Za-z0-9_.-]{100,})`) },
  { name: 'github-fine-grained-pat', re: new RegExp(AT(b`github` + b`_pat_`) + b`[A-Za-z0-9_]{50,255}\b`) },
  { name: 'gitlab-pat', re: new RegExp(AT(b`gl` + b`pat-`) + b`[A-Za-z0-9_-]{20,}`) },
  { name: 'sendgrid-api-key', re: new RegExp(AT(b`S` + b`G\.`, GLUE_START(b`${SENDGRID_KEY}_?`)) + SENDGRID_BODY + b`(?:\b|(?=_?${SENDGRID_KEY}))`) },
  { name: 'square-access-token', re: new RegExp(AT(b`sq0` + b`atp-`) + b`[A-Za-z0-9_-]{22,}`) },
  { name: 'square-oauth-secret', re: new RegExp(AT(b`sq0` + b`csp-`) + b`[A-Za-z0-9_-]{43,}`) },
  { name: 'anthropic-api-key', re: new RegExp(AT(b`sk` + b`-ant-`) + b`[A-Za-z0-9_-]{32,}`) },
  // Cloudflare's prefixed credentials (developers.cloudflare.com/fundamentals/api/get-started/token-formats, updated 2026-10-23, read 2026-12-21):
  // `cfk_` a global API key, `cfut_` a user API token, `cfat_` an account API token, each "followed by 40 characters and a checksum". The page
  // states no character set and no checksum length, so the body is any run of 41 or more characters up to a value's end (whitespace, a quote,
  // `,` `;` `)` `&` `<` `>`), never a set of ours. A token made before the format has no prefix and is not found here; Wrangler's OAuth token
  // (`cfoat_`) has no stated length and is not read.
  { name: 'cloudflare-api-token', re: new RegExp(AT(b`cf` + b`(?:k|ut|at)_`) + b`[^\s"'\x60,;)&<>]{41,}`) },
  // `sk-` opens ordinary hyphenated words, so the body must look issued: long, and mixing
  // digits with both letter cases. A 32-char random base62 body lacks one class ~5% of the time;
  // that miss is the price of not flagging every long hyphenated identifier.
  { name: 'openai-style-api-key', re: new RegExp(AT(b`sk` + b`-`) + b`(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}`), check: hasMix },
  { name: 'slack-token', re: new RegExp(AT(b`xo` + b`x[abprs]-`) + b`[A-Za-z0-9-]{10,}`) },
  { name: 'stripe-live-key', re: new RegExp(AT(STRIPE_HEAD, GLUE_START(b`${STRIPE_HEAD}[A-Za-z0-9]{24,256}_?`)) + b`[A-Za-z0-9]{24,}` + b`(?:\b|(?=_?${STRIPE_KEY}))`) },
  { name: 'google-api-key', re: new RegExp(AT(GOOGLE_PREFIX, GLUE_START(GOOGLE_KEY)) + b`[0-9A-Za-z_-]{35}(?:(?![0-9A-Za-z_-])|(?=[_-]?${GOOGLE_PREFIX}[0-9A-Za-z_-]{35}))`) },
  { name: 'private-key-pem', re: new RegExp(DASH5 + b`BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?` + DASH5) },
  { name: 'putty-private-key', re: new RegExp(AT(PUTTY_HEAD) + b`[0-9]+:[ \t]*[A-Za-z0-9]`) },
  { name: 'ssh2-private-key', re: new RegExp(SSH2_HEAD + b`(?:[A-Z0-9]+ )*PRIVATE KEY ` + DASH4) },
  { name: 'age-secret-key', re: new RegExp(b`(?:` + AT(AGE_HEAD) + BECH32_UPPER + b`{50,}|` + AT(AGE_HEAD_LOWER) + BECH32_LOWER + b`{50,})`) },
  { name: 'jwk-private-key', re: new RegExp(JWK_HEAD + b`[ \t]*:[ \t]*"[A-Za-z0-9_-]{40,}"`) },
  { name: 'signify-secret-key', re: new RegExp(b`(?:` + AT(SIGNIFY_HEAD, NOT_B64) + b`[A-Za-z0-9+/]{134}|` + AT(MINISIGN_HEAD, NOT_B64) + b`[A-Za-z0-9+/]{203})=?(?![A-Za-z0-9+/=])`) },
  { name: 'bip32-private-key', re: new RegExp(AT(BIP32_HEAD) + BASE58 + b`{100,}`) },
  { name: 'nostr-secret-key', re: new RegExp(AT(NSEC_HEAD) + BECH32_LOWER + b`{58,}`) },
  { name: 'wireguard-private-key', re: new RegExp(AT(WIREGUARD_HEAD) + b`[ \t]*=[ \t]*[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=(?![A-Za-z0-9+/=])`) },
  { name: 'gnupg-private-key', re: new RegExp(GNUPG_OPEN + b`[ \t]*\(`) },
  { name: 'private-key-pem-base64', re: new RegExp(B64_PEM_HEAD + b`[A-Za-z0-9+/]{0,80}?(?:` + B64_PRIVATE_KEY.join('|') + ')') },
  { name: 'pkcs12-key-store-base64', re: new RegExp(AT(B64_PFX_HEAD, NOT_B64) + B64_PFX_BODY), check: opensPfx },
]);

// ------------------------------------------------------------ GENERIC ENTROPY
// A value assigned to a key-like NAME, scored by Shannon entropy per character.
//
// THE THRESHOLD, and why it cannot fire on a hash: 3.5 bits/char, with four more gates:
//   - length >= 20;
//   - at least one digit AND one letter (a 20+ char random base62 value lacks a digit ~3% of
//     the time; a word-like config value almost always does);
//   - a HEX-ONLY value (dashes allowed) is judged by its own rule, HEX KEYS below: a sha256 pin, a git SHA or a UUID lives in a
//     16-symbol alphabet too, and the maximum entropy of a hex string is log2(16) = 4.0 bits/char, so no threshold on entropy alone
//     tells a hex key from a hash;
//   - NOT a reference: a value opening with `$`, `<`, `%`, `{` or `[` names a secret, it is not one.
// 3.5 sits below random base62/base64 of length 20-40 (typically ~4.0-5.0) and above repetitive
// or word-like values. It was calibrated against every added line in the first host repo's
// history (the caller's return records the count); raise it only against such a measurement.
export const ENTROPY_THRESHOLD = 3.5;
export const ENTROPY_MIN_LENGTH = 20;
// HEX KEYS. Some providers issue keys that are hex only (an object-storage access key id of 32 hex characters and its secret of 64), so a
// hex-only value under a secret name is a key when ALL of these hold: it has no dash (a UUID keeps its dashes, and stays out); it is at
// least HEX_KEY_MIN_LENGTH characters (a 16-character framework token or a short id stays out); the left name says nothing of a hash
// (HASH_NAME: sha, hash, digest, checksum, fingerprint, integrity, commit, etag, cache), as `api_token_sha256 = <64 hex>` or
// `secret_commit: <40 hex>` does, each word a whole segment of the name (split at `_` `-` `.` and a lower-to-upper case change, so
// `apiTokenSha256` names a hash while `shared_secret` does not); and its entropy is at least HEX_ENTROPY_MIN, below the 3.5 of other values because a random hex string
// of 32 characters often reads under 3.5 (its ceiling is 4.0), and above a repeated pattern such as `deadbeef` (about 2.2). The price, the
// safe direction: a hash assigned to a secret name with none of those words (`api_key = <a sha256>`) is reported; acknowledge it by its
// fingerprint.
export const HEX_KEY_MIN_LENGTH = 32;
export const HEX_ENTROPY_MIN = 3;
const HASH_WORD = /^(?:sha[0-9]*|hash(?:es|ed)?|digest|checksum|fingerprint|integrity|commit|etag|cache[d]?)$/;
const nameSegments = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
// A FILE PIN is not a key: a name that is a source, script, data or doc file's (it ends in one of these extensions) names a file, and 40 or 64 hex
// characters beside it are that file's git object id or SHA-256 (`'scripts/secret-gate.mjs': '<40 hex>'`). Both halves are asked for: the same value
// under a secret's own name is a key, and any other value under a file's name is judged as before. Two forms are no pin: the value glued to its operator
// (`notes/api_key.txt:<64 hex>`, what a text search prints, or `secret.txt=<64 hex>`), and, with no folder before it, a data or doc file's name
// (`client_secret.json: <40 hex>`) or a name that says nothing but a secret (`token.js`). LIMIT: a hex key of 40 or 64 characters beside any other file's name, a quote or a
// space between, is taken for a pin and is quiet.
const FILE_NAME = /\.(?:[cm]?[jt]s|[jt]sx|json[c5]?|ya?ml|toml|ini|md|txt|py|rb|go|rs|java|kt|cs|php|sh|bash|ps[m]?1|bat|cmd|html?|css)$/i;
const DATA_NAME = /\.(?:json[c5]?|ya?ml|toml|ini|md|txt)$/i;
const SECRET_STEM = /^[_.-]?(?:secret|token|passw(?:or)?d|passwd|pwd|credential|(?:(?:api|access|private|auth)[_-]?)?key)s?$/i;
const isFilePin = (v, name, apart, inFolder) => (v.length === 40 || v.length === 64) && apart && FILE_NAME.test(name) && (inFolder || !(DATA_NAME.test(name) || SECRET_STEM.test(name.replace(FILE_NAME, ''))));
const isHexKey = (v, name, apart, inFolder) => !v.includes('-') && v.length >= HEX_KEY_MIN_LENGTH && !nameSegments(name).some((w) => HASH_WORD.test(w)) && !isFilePin(v, name, apart, inFolder);
const NAME = String.raw`(?:secret|token|passw(?:or)?d|passwd|pwd|credential|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?key|(?:^|[_.-])key)`;
// A value ends at whitespace, a quote, `,` `;` `)` or `&`. The `&` matters: in a query string
// (`token=...&api_key=...`) a value that ran on would swallow the next assignment.
//
// THREE STEPS, SO THE COST STAYS LINEAR WITHOUT A LENGTH BOUND, AND NO VALUE HIDES A SECRET.
// 1. NAME_OP matches a name and its operator, never the value. The name is a WHOLE run of name
//    characters: the lookbehind lets a run start only where the previous character is not a name
//    character, so each run is tried once, and the greedy run can give back only characters that
//    cannot open an operator. The operator is `:=` (Go), `=>` (PHP, Ruby), `:` or `=`.
// 2. namesSecret() decides whether that run names a secret, anywhere inside it. A NON-secret name
//    consumes nothing past its operator, so the walk goes on INSIDE its value: `$env:API_KEY = …`,
//    `url: https://h/p?api_key=…` and `opts: token=…` each reach the secret assignment behind them.
// 3. Only for a secret name is the value read. A value skipped cheaply, as a `${...}`-style
//    reference or as too short, is walked again from its first character, so a real key behind it
//    is still found. A value judged on its CONTENT (digits and letters, not hex-only, entropy) is
//    consumed, hit or not, because each such judgment costs the value's length and must happen
//    once per character for the whole line to stay linear. The residues: a key inside a
//    secret-named value that fails on content is reported only if the whole value passes; and a
//    secret name glued onto the end of the preceding value, with no whitespace, quote, `,` `;`
//    `)` or `&` between, is read as part of that value, so a key right behind it, with no space,
//    is judged only as part of that value (behind a space or a quote it is found: lastName). Against
//    the previous single-regex version, fewer glued keys are missed overall, but some it found
//    are now missed, because this walk reaches the class from more places.
// A single regex with NAME between two name-character runs backtracks through both runs at every
// start position (cubic time, a hung push); bounding the runs stopped that but missed a key token
// deep in a long snake_case name, the commonest env-var shape.
const NAME_OP = new RegExp(String.raw`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)["']?\s*(?::=|=>|[:=])\s*["'\x60]?`, 'g');
// A closing markup tag (`</name>`) also ends a value: it is not part of the text before it. In an
// XML or ResX element `...PublicKeyToken=<16 hex></value>`, the tag made a hex-only token read as
// mixed content. Only a tag that closes the value ends it: it must be followed by the end of the
// line, whitespace or the next `<`, so a `<`, a `</`, or a tag-shaped piece with more value after
// it stays in the value (2 of 100,000 random printable-ASCII passwords held a tag-shaped piece).
const VALUE_END = new RegExp(String.raw`[\s"'\x60,;)&]|<\/[A-Za-z][\w.:-]*>(?=$|[\s<])`, 'g');
// The value itself still has to hold a digit and a letter and not be hex only. The tags lend it length and entropy, nothing else (LIMITS above). Four
// tags at most are read, so a line of many costs a constant a value.
const TAGS_BEHIND = /(?:<\/[A-Za-z][\w.:-]*>){1,4}/y;
const TAGGED_MIN_LENGTH = 8; // a shorter one is a version or a word in a table cell (`token=v1</td>`)
// A VALUE NEVER KEEPS THE NAME OF THE ASSIGNMENT BEHIND IT. An operator crosses the space after an empty secret (`token= production_password: <key>`), so the next name reads as
// the value; a value can also end in one (`token=https://h/start?password= <key>`). Where a judged run ends in a name with its operator, or in one with the operator behind it,
// the walk goes on from that name, so what follows is judged under it. Only the last name is read again, once a run, so the line stays linear.
const NAME_CHAR = /[A-Za-z0-9_.-]/;
const NAME_AT = /[A-Za-z0-9_.-]+["'\x60]?\s*(?::=|=>|[:=])/y;
function lastName(line, start, end) {
  let p = end;
  while (p > start && end - p < 2 && /[:=>]/.test(line[p - 1])) p--;
  while (p > start && NAME_CHAR.test(line[p - 1])) p--;
  NAME_AT.lastIndex = p;
  return NAME_AT.test(line) ? p : end;
}
function strongWithTags(line, start, end) {
  TAGS_BEHIND.lastIndex = end;
  if (!TAGS_BEHIND.test(line)) return false;
  const text = line.slice(start, TAGS_BEHIND.lastIndex);
  return text.length >= ENTROPY_MIN_LENGTH && shannon(text) >= ENTROPY_THRESHOLD;
}
// A BARE (unquoted) value that READS AS CODE is not judged: `path_key = str(load_state_file_v2(`,
// `let pad_token_id = f(0)`, `token_ids: ids[1..]`. It reads as code only if ALL five hold:
// (1) it opens with an identifier path followed at once by `(` or `[`;
// (2) the WHOLE value holds nothing but letters, digits, `_`, `.`, `(`, `[` and `]`, so one `*`,
//     `#`, `!`, `-` or `=` ends the claim;
// (3) at least CODE_WORD_SHARE of its characters, brackets not counted, sit in runs of six or more
//     of letters, `_` and `.`, and vowels are at least CODE_VOWEL_SHARE of the letters in those
//     runs, as in the words of an identifier and not in a random string;
// (4) at most CODE_UPPER_SHARE of its letters are upper case: camelCase humps and acronyms, not a
//     random mix of cases;
// (5) it holds `_`, `.` or a camelCase hump, as code names do: plain lower-case words joined by a
//     bracket (a passphrase such as `word1(word2(word3`) are not code.
// The three numbers are ours, set by measurement and not taken from any vendor. Of 100,000 random
// keys per generator and carrier (a .env line, a YAML line, quoted, followed by a call), none read
// as code for a default web-framework key (50 characters, 49 symbols), a 24-character symbol
// password or a 24-character printable-ASCII password. A generator whose alphabet is exactly the
// code characters, which no tool is known to use, read as code for none of 20,000. Code written as one
// heavy-hump or digit-laden identifier may fail (3) or (4), and an all-lower-case call chain with
// no `_`, `.` or hump fails (5); each is then judged like any other value, which is the old behaviour.
// A QUOTED value is a literal whatever it looks like, and is judged as before. Cost: the sticky
// test stops at the first character outside its class, an operator character is outside it, and the next
// name starts after an operator, so the runs of successive starts are disjoint and the line stays
// linear.
const CODE_VALUE = new RegExp(String.raw`[A-Za-z_][A-Za-z0-9_.]*[(\[][A-Za-z0-9_.(\[\]]*`, 'y');
const CODE_WORD_RUN = /[A-Za-z_.]{6,}/g;
const CODE_WORD_SHARE = 0.75;
const CODE_VOWEL_SHARE = 0.28;
const CODE_UPPER_SHARE = 0.3;
function readsAsCode(line, start, end) {
  CODE_VALUE.lastIndex = start;
  if (!CODE_VALUE.test(line) || CODE_VALUE.lastIndex !== end) return false;
  const v = line.slice(start, end);
  let inRuns = 0;
  let runLetters = 0;
  let runVowels = 0;
  for (const m of v.matchAll(CODE_WORD_RUN)) {
    inRuns += m[0].length;
    for (const c of m[0]) if (/[A-Za-z]/.test(c)) { runLetters++; if ('aeiouAEIOU'.includes(c)) runVowels++; }
  }
  const bodyLength = v.length - (v.match(/[([\]]/g) || []).length; // the brackets are syntax, not part of the words
  if (inRuns < CODE_WORD_SHARE * bodyLength || runVowels < CODE_VOWEL_SHARE * runLetters) return false;
  const letters = v.replace(/[^A-Za-z]/g, '');
  if ((letters.match(/[A-Z]/g) || []).length > CODE_UPPER_SHARE * letters.length) return false;
  return /[_.]|[a-z][A-Z]/.test(v); // code names are joined by `_`, `.` or a camelCase hump; plain words are not
}
// A BARE value that is a regex literal (LIMITS above; 2026-10-28): the literal is read FROM ITS OPENING SLASH, not from the
// value's end. The value walker ends a bare value at its first terminator, and a terminator can sit inside a regex (`)` in `(pem|key)`,
// `,` in `{40,}`), so the slice the walker judges can hold a regex's head with no closing `/`. regexLiteralEnd scans the literal through its
// own grammar: a backslash escapes the next character. The scan crosses spaces and terminators both inside and outside a class, and a `/`
// inside `[...]` does not end it: the literal ends at the first unescaped `/` outside a class anywhere later on the line, within
// LITERAL_SCAN_MAX characters, then takes flags `[dgimsuyv]*`. The literal is skipped only when a terminator or the end of the line
// follows AND it holds a character a base64 secret never holds (REGEX_ONLY_CHARS). Constants that hold a regex of that kind have this shape.
const REGEX_ONLY_CHARS = /[\\[\](){}|?*^$]/;
const LITERAL_FLAGS = 'dgimsuyv';
const TERMINATOR_AFTER = /[\s"'\x60,;)&]/;
// (2026-10-28): the forward read is bounded. A literal that does not close within this many characters of its opening slash is
// judged as a value, the safe direction, so M never-closing candidates on one line cost M x a constant, not M x the line length.
const LITERAL_SCAN_MAX = 4096;
// Test hook: counted units of work, read by the tests only through the two functions exported below; no caller reads them.
const work = { literal: 0, cover: 0, under: 0 };
function regexLiteralEnd(line, start) {
  if (line[start] !== '/') return -1;
  let inClass = false;
  for (let i = start + 1; i < line.length; i++) {
    work.literal++;
    if (i - start > LITERAL_SCAN_MAX) return -1;
    const c = line[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '/') {
      let j = i + 1;
      // A literal has at most eight distinct flags, so a longer run is not a literal, and the run is read at most eight characters.
      while (j < line.length && j - i - 1 < LITERAL_FLAGS.length && LITERAL_FLAGS.includes(line[j])) { work.literal++; j++; }
      return j;
    }
  }
  return -1;
}
const isRegexLiteralAt = (line, start) => {
  const end = regexLiteralEnd(line, start);
  return end > 0 && (end === line.length || TERMINATOR_AFTER.test(line[end])) && REGEX_ONLY_CHARS.test(line.slice(start, end));
};
// NAME's bare `key` alternative matches only at the start of a run that opens the line, as it
// always has: `key = ...` at the top of a file is a key, `map(key => value)` is not.
const NAME_RE = new RegExp(NAME, 'i');
// `auth` as a WHOLE segment of the name (split as HEX KEYS splits it) also names a secret: Docker's config.json member `"auth"` (base64 of
// user:password), `basic_auth`, `AUTH_VALUE`, `proxyAuth`. A segment, never a substring: `author`, `oauth_state` and `authorization` are other words
// (an `oauth_token` is named by `token`). Its value is judged like any other: a bare value with no digit, or one that reads as code, stays quiet.
// Unlike a name of NAME_RE it often holds a call, an address or a list with names of its own (`auth = Basic(password=...)`), so its value is judged and then
// walked inside too; an account id's likewise.
const namesSecret = (name, runStart) => NAME_RE.test(runStart === 0 ? name : ` ${name}`);
const namesAuth = (name) => nameSegments(name).includes('auth');

// AN ACCOUNT ID is judged only when it has the shape of one that opens part of a credential: exactly 32 hex characters (a Cloudflare account id, half of
// an R2 endpoint) under a name with `account id` in it (`R2_ACCOUNT_ID`, `accountId`). It opens nothing alone, and any other value under such a name
// is an ordinary identifier, so it is not judged. A repository that publishes one (a deploy configuration) acknowledges it by its fingerprint.
const ACCOUNT_ID_VALUE = /[0-9a-f]{32}(?![\w-])/iy;
const holdsAccountId = (line, start, name) => {
  ACCOUNT_ID_VALUE.lastIndex = start;
  return ACCOUNT_ID_VALUE.test(line) && /(?:^|_)account_?id(?:_|$)/.test(nameSegments(name).join('_'));
};

export function shannon(s) {
  const n = s.length;
  if (!n) return 0;
  const counts = new Map();
  for (const c of s) counts.set(c, (counts.get(c) || 0) + 1);
  let h = 0;
  for (const k of counts.values()) { const p = k / n; h -= p * Math.log2(p); }
  return h;
}

// A constant that NAMES an environment variable holds a name, not a secret. The left name must end in a word that says so
// (`SECRET_ENV`, `token_env_name`, camelCase `secretEnvVar`, `apiKeyName`), and the value must be an environment-variable name:
// two or more `_`-joined all-caps segments, each a short token (up to three characters, a letter first: R2, ID, KEY) or a word of
// four or more capitals that pronounce (a quarter of them vowels, Y counted, and no run of four consonants), with at least three
// quarters of the characters inside words, the whole at most ENV_NAME_MAX characters. A longer value is never read this way, so
// the check costs nothing on a long line. The hook adds a third condition: the value itself names a secret (NAME_RE).
const ENV_NAME_MAX = 100;
const POINTER_SNAKE = /[_.-](?:env|envvar|var|variable|environment|name)$/i;
const POINTER_CAMEL = /[a-z](?:Env|EnvVar|Var|Variable|Environment|Name)$/;
const ENV_SHORT = /^[A-Z][A-Z0-9]{0,2}$/;
const ENV_WORD = /^[A-Z]{4,}$/;
const ENV_WORD_SHARE = 0.75;
const ENV_VOWEL_SHARE = 0.25;
const isWord = (s) => ENV_WORD.test(s) && (s.match(/[AEIOUY]/g) || []).length >= ENV_VOWEL_SHARE * s.length && !/[^AEIOUY]{4}/.test(s);
const isEnvName = (v) => {
  if (v.length > ENV_NAME_MAX) return false;
  const segments = v.split('_');
  if (segments.length < 2) return false;
  let inWords = 0;
  for (const s of segments) {
    if (isWord(s)) inWords += s.length;
    else if (!ENV_SHORT.test(s)) return false;
  }
  // at least three quarters of the characters must sit in real words: a short token is allowed, a run of them is not
  return inWords >= ENV_WORD_SHARE * (v.length - (segments.length - 1));
};
const isPointerName = (name) => POINTER_SNAKE.test(name) || POINTER_CAMEL.test(name);

// A COMMAND THAT SETS A NAMED VARIABLE FROM ITS NEXT WORD, with no operator between them, so NAME_OP never sees the pair: Windows `setx NAME value`
// (its options first; only /S, /U, /P, /F and /D take an operand), csh `setenv NAME value`, fish `set -gx NAME value`, a Dockerfile's `ENV NAME value` and .NET's
// `SetEnvironmentVariable('NAME', 'value')`. The name and the value are judged as an assignment's are; an operator (`&`,
// `|`, `;`, a redirection) or an option is never the value, so what stands after the pair does not shift it. At most five options are read, so a line of many costs a
// constant a start. Any other command that takes a secret as a bare word is not read (LIMITS).
const COMMAND_SET = new RegExp(String.raw`(?:(?<![\w.-])(?:setx(?:\.exe)?(?:[ \t]+\/(?:[supfd][ \t]+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s\/"']+)|[A-Za-z]+)){0,5}|setenv|set(?:[ \t]+-[A-Za-z]{1,6}){1,3}|ENV)[ \t]+["']?([\w.-]+)["']?[ \t]+|(?<!\w)SetEnvironmentVariable[ \t]*\([ \t]*["']([\w.-]+)["'][ \t]*,[ \t]*)(?:["'\x60](?=\S)|(?=[^\s&|;])(?!\d?[<>]|\/[A-Za-z](?:[ \t]|$)))`, 'gi');

// Every qualifying value on the line, with its [start, end) span.
// See THREE STEPS above for what is consumed and what is walked again.
function genericValues(line) {
  const out = [];
  const valueEnd = new RegExp(VALUE_END); // own lastIndex per call
  // The end of the value run that holds `start`. Value starts only move forward within one walk, and a run holds
  // no end character, so one cached end serves every start inside it: each character is read once.
  let runEnd = -1;
  const endOf = (start) => {
    if (start >= runEnd) {
      valueEnd.lastIndex = start;
      const d = valueEnd.exec(line);
      runEnd = d ? d.index : line.length;
    }
    return runEnd;
  };
  // Judge the value of a secret name that starts at `start`: its end when it was judged on content (consumed, hit or not), or -1 to walk on inside it.
  const judge = (name, start, inFolder = false) => {
    const end = endOf(start);
    const short = end - start < ENTROPY_MIN_LENGTH;
    const tagged = line[end] === '<'; // a closing tag ended it
    if ((short && !(tagged && end - start >= TAGGED_MIN_LENGTH)) || /^[$<%{[]/.test(line[start])) return -1; // cheap skip
    const quiet = short ? -1 : end; // a short value that is no hit is walked again from its first character
    const quoted = /["'\x60]/.test(line[start - 1]);
    if (!quoted && (readsAsCode(line, start, end) || isRegexLiteralAt(line, start))) return -1; // a bare code or regex value
    const v = line.slice(start, end);
    if (!/[0-9]/.test(v) || !/[A-Za-z]/.test(v)) return quiet;
    const hex = /^[0-9a-f-]+$/i.test(v);
    if (hex && !isHexKey(v, name, quoted || /\s/.test(line[start - 1]), inFolder)) return quiet;
    if (isEnvName(v) && isPointerName(name) && NAME_RE.test(v)) return quiet; // a constant that names a secret's environment variable holds a name
    const strong = (!short && shannon(v) >= (hex ? HEX_ENTROPY_MIN : ENTROPY_THRESHOLD)) || (tagged && !hex && strongWithTags(line, start, end));
    if (!strong) return quiet;
    out.push({ value: v, start, end });
    return end;
  };
  const walk = (re, atStart) => {
    runEnd = -1;
    let back = -1; // the name the walk went back to (lastName): where the value under it is no hit, a key inside that value is still looked for
    const judgedTo = [-1, -1]; // under auth, under an account id: the end of the last run judged. Each judges a run once, so a line of them stays linear
    for (let m = re.exec(line); m; m = re.exec(line)) {
      const name = m[1] ?? m[2];
      const start = re.lastIndex;
      if (namesSecret(name, atStart ? 0 : m.index)) {
        const hits = out.length, end = judge(name, start, /[\\/]/.test(line[m.index - 1] ?? ''));
        if (end >= 0 && !(m.index === back && out.length === hits)) { back = lastName(line, start, end); re.lastIndex = back; }
      }
      else {
        const kind = namesAuth(name) ? 0 : holdsAccountId(line, start, name) ? 1 : -1;
        if (kind >= 0 && endOf(start) > judgedTo[kind]) judgedTo[kind] = Math.max(judgedTo[kind], judge(name, start));
      }
      // any other name: walk on inside its value
    }
  };
  walk(new RegExp(NAME_OP), false);
  walk(new RegExp(COMMAND_SET), true); // a variable's own name, so a bare `KEY` is one wherever it stands
  return out;
}

// ---------------------------------------------------------------- SCANNING
// Global copies of the patterns, so a line is searched for EVERY match, not only the first.
// An open run with a floor (`[...]{20,}`) keeps an entry a character on the engine's stack, which is full between 5 and 6 million (measured on Node 26): one longer run threw,
// and the gate refused with no finding to name. The same run written `[...]{20}[...]*` matches the same text and keeps none, so every open run is read in that spelling.
const openRuns = (source) => source.replace(/(\[(?:[^\]\\]|\\.)*\])\{(\d+),\}/g, '$1{$2}$1*');
const GLOBAL = PATTERNS.map((p) => ({ ...p, re: new RegExp(openRuns(p.re.source), `${p.re.flags}g`) }));

// PRIVATE: the only place a matched value exists. It never leaves this module; callers get a
// pattern name and a fingerprint.
//
// ONE MATCH NEVER HIDES ANOTHER. Every match of every pattern is its own hit, with its own
// fingerprint, and a `check` is applied to each match separately — so a decoy that fails the
// check cannot hide a real value after it, and acknowledging one value cannot silence a
// different value on the same line. THE GENERIC RULE skips a value only when ONE pattern match
// covers the whole value (the match starts at or before it and ends at or after it): that is the
// same text reported once. It does NOT skip a value that merely OVERLAPS a match, or that HOLDS a
// match inside it. The earlier rule dropped a value that overlapped ANY match, so an acknowledged
// provider key inside a larger password silenced the password, which then never got a fingerprint
// of its own. The price of the rule as it now stands is the safe direction: a secret-named value that is a
// provider key plus extra characters reports twice, with two fingerprints.
function matchLine(line, generic = true) {
  const found = [];
  const spans = [];
  for (const p of GLOBAL) {
    for (const m of line.matchAll(p.re)) {
      if (p.check && !p.check(m[0])) continue;
      found.push({ pattern: p.name, value: m[0], at: m.index });
      spans.push([m.index, m.index + m[0].length]);
    }
  }
  if (!generic) return found;
  // Sorted by start, with the running maximum of the ends, one binary search answers each value: O((N + M) log N) for N matches
  // and M values, where a compare against every span was O(N * M).
  spans.sort((a, b) => a[0] - b[0]);
  const reach = [];
  let top = -1;
  for (const [, e] of spans) { top = Math.max(top, e); reach.push(top); }
  for (const g of genericValues(line)) {
    if (coveredBy(spans, reach, g)) continue;
    found.push({ pattern: 'generic-high-entropy-assignment', value: g.value });
  }
  return found;
}
// The last span that starts at or before g.start has the greatest end of every span that starts at or before it (`reach`), so the
// value is covered by one span exactly when that greatest end reaches g.end.
function coveredBy(spans, reach, g) {
  let lo = 0;
  let hi = spans.length - 1;
  let idx = -1;
  while (lo <= hi) {
    work.cover++;
    const mid = (lo + hi) >> 1;
    if (spans[mid][0] <= g.start) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return idx >= 0 && reach[idx] >= g.end;
}
// Test hook: kind is "literal" (regex-literal read steps), "cover" (containment probes) or "under" (what is read under a key's name, in characters, lines or hits). Never called by the scanner.
export function _workCountForTests(kind) { return work[kind]; }
export function _resetWorkCountForTests() { work.literal = 0; work.cover = 0; work.under = 0; }

// A fingerprint names ONE value in ONE file, so a caller can acknowledge a known, non-secret
// match (a third party's public client key in a captured page) without a path-wide exemption.
// 64 bits of sha256 over file, pattern and value. Every pattern above requires a long
// high-entropy body, so the fingerprint cannot be walked back to the value.
export function fingerprint(file, pattern, value) {
  return createHash('sha256').update(`${file}\0${pattern}\0`).update(KEPT_BYTE.test(value) ? bytesOfText(value) : value).digest('hex').slice(0, 16);
}
// A FINGERPRINT FOLLOWS THE BYTES. Decoded as UTF-8, every byte that is not UTF-8 becomes the one character U+FFFD, so two values that differ only in such
// bytes (two canonical GnuPG keys, two Latin-1 passwords) shared one fingerprint, and one acknowledgement cleared both. So when a hit's value holds a
// U+FFFD, the bytes are read again with each byte that is not UTF-8 kept as a character of its own (U+DC00 plus the byte), and the
// fingerprint is taken from the value's own bytes. Every other text is read, and fingerprinted, as before.
// FINGERPRINTS THAT MOVED, for a repository that committed an acknowledgement of one: a value that holds bytes that are not UTF-8.
const KEPT_BYTE = /(?<![\ud800-\udbff])([\udc80-\udcff])/;
const NOT_ASCII = /[\xc2-\xdf][\x80-\xbf]|\xe0[\xa0-\xbf][\x80-\xbf]|[\xe1-\xec\xee\xef][\x80-\xbf]{2}|\xed[\x80-\x9f][\x80-\xbf]|\xf0[\x90-\xbf][\x80-\xbf]{2}|[\xf1-\xf3][\x80-\xbf]{3}|\xf4[\x80-\x8f][\x80-\xbf]{2}|[\x80-\xff]/g;
const textKeepingBytes = (bytes) => bytes.toString('latin1').replace(NOT_ASCII, (m) => (m.length > 1 ? Buffer.from(m, 'latin1').toString('utf8') : String.fromCharCode(0xdc00 + m.charCodeAt(0))));
const bytesOfText = (text) => Buffer.concat(text.split(KEPT_BYTE).map((part, i) => (i % 2 ? Buffer.from([part.charCodeAt(0) - 0xdc00]) : Buffer.from(part))));
// read(text) gives hits that still hold their value
function readKeepingBytes(bytes, read) {
  const hits = read(bytes.toString('utf8'));
  return hits.some((h) => h.value.includes('\ufffd')) ? read(textKeepingBytes(bytes)) : hits;
}

// WHAT A LINE'S HIT TAKES FROM THE LINES AROUND IT. Two kinds of hit are not settled by their own line, so a text's lines are read together.
// (1) A MARKER names a private key by its first line and says nothing of which key, so its fingerprint covers the key's body too: the base64 or hex runs
// after the marker, on its line and on the lines below while they read as a body, up to the next marker. A line with written line ends in it (a key in a
// JSON string, in code: WRITTEN_LINE_END) is read as its lines. A line reads as a body when it is blank (or holds only marks of a quote, a comment or a patch), is one of the formats'
// header fields (after such marks too), or is made of base64 for at least half of what is not space: a run of 16 characters or more, or ONE run of 8 or more, or of any length
// under a body already begun (a key's last line). A line of at most three words with a run of 16 or more is one too. OUT, stated: a body wrapped at fewer
// than 8 characters a line, and one whose lines hold more other text than base64.
// FINGERPRINTS THAT MOVED, for a repository that committed an acknowledgement of one: a marker's, when its body has lines (the last one too) shorter than 16 characters or lines of four words or more. Commit the new
// acknowledgement (a run of the new scanner prints it) BEFORE the new scanner: the gate reads acknowledgements from the commit, never from the index.
// An acknowledgement of one made-up key then does not clear another put in its place. A marker with no
// body under it (a header named in prose) keeps the fingerprint of the marker alone. A canonical GnuPG key is binary, so its body is all that follows, line ends as
// they stand. A pushed hunk can hold a marker and not the body under it, so the push takes such a hit's fingerprint from the committed file
// (markerFingerprints). A GnuPG key in the advanced form ends where its own parenthesis closes (keyUnder), whatever its lines hold.
// FINGERPRINTS THAT MOVED with that: those of a GnuPG key in the advanced form.
// LIMIT: like every body, it ends at the next marker, so of a key that holds another marker inside it only the part above that one is in its fingerprint.
const MARKERS = new Set(['private-key-pem', 'putty-private-key', 'ssh2-private-key', 'gnupg-private-key', 'private-key-pem-base64', 'pkcs12-key-store-base64']);
const BODY_RUN = /[A-Za-z0-9+/]{16}[A-Za-z0-9+/]*/g; // no `{16,}`: openRuns says why
const BODY_FIELD = /^[\s>#*|+"'\x60-]*(?:Proc-Type|DEK-Info|Encryption|Comment|Subject|Version|Hash|Charset|MessageID|(?:Public|Private)-Lines|Private-MAC|Key-Derivation|Argon2-[A-Za-z]+|Created|Key):/;
const BODY_BLANK = /^[\s>#*|/]*(?:[+-]{1,2}[\s>#*|/]*)?$/;
// The base64 runs a line gives to a body, or null when it does not read as one.
function bodyRuns(line, begun) {
  if (BODY_BLANK.test(line)) return [];
  const t = line.trim(), long = t.match(BODY_RUN) ?? [];
  if (BODY_FIELD.test(t)) return long;
  const solid = t.replace(/\s+/g, '').length;
  const half = (run) => run.length * 2 >= solid;
  if (long.length) return t.split(/\s+/, 4).length <= 3 || long.some(half) ? long : null;
  const runs = (t.match(/[A-Za-z0-9+/]+/g) ?? []).filter((run) => /[A-Za-z0-9]/.test(run));
  return runs.length === 1 && runs[0].length >= (begun ? 1 : 8) && half(runs[0]) ? runs : null;
}
// The body that starts right after a marker: `first` is the rest of its line, `below` gives each line under it, or undefined at the end.
function bodyUnder(first, below) {
  const body = [];
  for (let k = 0, line = first; line !== undefined; line = below(k++)) {
    const parts = line.split(WRITTEN_LINE_ENDS);
    for (let j = 0; j < parts.length; j++) {
      if (parts.length > 1 && !/[A-Za-z0-9]/.test(parts[j])) continue; // what is left of a quote and a `+` around a line in code
      const runs = bodyRuns(parts[j], body.length > 0);
      if (!runs && k + j > 0) return body; // the rest of the marker's own line ends nothing
      for (const run of runs ?? []) body.push(run);
    }
  }
  return body;
}
// A GnuPG key from behind its first token to the parenthesis that closes it, a parenthesis in a quoted string not counted, nor one in a comment line: { closed, text }.
// opened: how many the token opened. Not closed: all there is, up to the next marker. A key in a string has its own quotes escaped, by one backslash or, in a string in
// a string, by three, and nothing on its line says for sure which. So it is read in each of the three ways, and the longest reading counts, closed or not: no part of a key is
// left out of its fingerprint. Closed: one of the three closes. The price: where a quoted name of the key holds a quote, or a parenthesis that nothing in it closes, the lines under the key can move its fingerprint.
const GNUPG_REMARK = /^[\s>*|+-]*(?:;|\/\/|#(?:\s|$))/;
function keyUnder(opened, first, below) {
  const ways = [0, 1, 3].map((escape) => keyRead(opened, escape, first, below));
  return { closed: ways.some((w) => w.closed), text: ways.reduce((a, w) => (w.text.length > a.length ? w.text : a), '') };
}
// escape: how many backslashes stand before a quote that opens or closes a string of the key
function keyRead(opened, escape, first, below) {
  const text = [];
  let depth = opened, quoted = false;
  for (let k = 0, line = first; line !== undefined; line = below(k++)) {
    const t = line.endsWith('\r') ? line.slice(0, -1) : line;
    work.under += t.length + 1;
    if (!k || !GNUPG_REMARK.test(t)) for (const m of t.matchAll(/(?<!\\)(\\*)(["()])/g)) {
      if (m[2] === '"') { if (escape ? m[1].length === escape : m[1].length % 2 === 0) quoted = !quoted; }
      else if (!quoted && (depth += m[2] === '(' ? 1 : -1) === 0) return { closed: true, text: [...text, t.slice(0, m.index + m[0].length)].join('\n') };
    }
    text.push(t);
  }
  return { closed: false, text: text.join('\n').trimEnd() };
}
// Returns the last line it asked for (past the end when every line was body), so a caller that holds part of a text knows whether the body went on.
function markerBodies(lines, found, raw) {
  let asked = 0;
  const marked = found.map((list) => list.filter((h) => MARKERS.has(h.pattern)).sort((a, b) => a.at - b.at));
  marked.forEach((list, i) => list.forEach((h, j) => {
    const whole = /^\(\d/.test(h.value), split = GNUPG_SPLIT.test(h.value);
    const first = raw[i].slice(h.at + h.value.length, list[j + 1]?.at);
    const below = (k) => { asked = Math.max(asked, i + 1 + k); return j === list.length - 1 && !marked[i + 1 + k]?.length ? raw[i + 1 + k] : undefined; };
    let body = first;
    if (whole) { for (let k = 0, line; (line = below(k)) !== undefined; k++) body += '\n' + line; body = body.trimEnd(); } else {
      const key = h.pattern === 'gnupg-private-key' ? keyUnder(h.value.split('(').length - 1, first, below) : null;
      body = split || key?.closed ? key.text : bodyUnder(first, below).join('\n'); // a name with a parenthesis behind it that nothing closes is read as any marker
    }
    if (body) h.value += `\n${body}`;
  }));
  return asked;
}
// (2) A JWK MEMBER is judged by the object it sits in. `"d"` is also an ordinary JSON name: its hit is dropped only when its object is seen whole and neither
// that object nor one around it holds a sign of a JWK: `kty`, the member every JWK has (RFC 7517); another member of one (`crv`, `dp`, `dq` or `qi` anywhere,
// `x`, `y`, `n`, `e`, `p`, `q`, `kid`, `alg`, `use`, `key_ops`, `x5c` or `x5t` as a name); or a spread (`...` or `**`), which brings in members the text does not show. It is kept when its object is not
// seen whole (a pushed hunk, a cut). What stands outside every brace is a sign only when it is `kty`, or an escape that could spell it. `"k"` is a key only beside
// `"kty": "oct"` (a symmetric key, 128 bits or more: 22 characters), so it is reported only where both are read in one object. An object is what
// stands between a brace and its match, braces inside double quotes not counted. A name's value may stand on a later line. A name or a value written with
// escapes is decoded before it is judged (RFC 8259: `"\u006bty"` is `"kty"`); an escape this reader does not decode, or a `\u` escape outside double quotes
// (the one escape a bare name can hold), could spell any name, so its object is not seen whole, and its `"k"` is reported too unless a `kty` is read there as a
// name, with its colon: the word alone (in a string, in a comment) does not say that the type is known. Any other backslash outside double quotes (a regular
// expression, a path) says nothing. Three limits stay. A private member is read only with its name and its value in double quotes. A `kty` and its
// `oct` count only where this reader takes them for a name and its value, or for one string; a string's words say nothing of the type where the same object is
// read member by member from its brace to its match, and each object in it too, every name in double quotes and every value a whole string, one word, a list or an object, and its last
// `kty` is `EC`, `RSA`, `OKP` or `AKP`, with no spread behind it. Anything else in it (a comment, an expression, a computed or a bare name) can change the
// type, hold a type that is none, or hold a brace that is none and so give a member to the wrong object, so there the words count.
// So they do in an object that opens behind a mark of a comment on its line: a line comment ends with no mark, and the half object in it would take the members of the lines below.
// The other way round, a brace that is none opens an object that is none, and a `"k"` behind it lands there, away from its type: the `"k"` of an object that is not read
// whole is judged with the object around it too. One limit more: a type that the text does not name is told by no rule, as in `{"kty": "EC", ...base, "k": "<key>"}` where
// `base` is a symmetric key: only the source of the spread says so.
// The words in an object's strings count for the object around it too, unless that one is read whole and is `EC`, `RSA`, `OKP` or `AKP`: they say nothing against a type that is
// read, and may name the one that is not. Where that one is read whole and has no type, they count only from an object that is not read as one of those four itself.
// And in an object with no `kty` at all, another member speaks
// only in its common spellings: a short name (`x`) in single quotes, in brackets or with no colon says nothing, and neither, inside a string's text, does a
// name in brackets or in double quotes, or a spread with a space behind it. A real key holds its `kty` (RFC 7517).
const JWK_NAME = /"(?:\\?[dk]|priv|\\(?:u00|u\{0{0,4}|x)6[4bB]\}?)"[ \t]*(?::|\r?$)/; // "d" or "k" in every spelling the reader decodes, or "priv", the private member of the type AKP and read only beside it: without one there is nothing to judge
const JWK_TOKEN = /"|\w+|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})|\.{3}|\*\*|[^\s\w]/g;
// Where a string ends: at the first character `stop` finds that no backslash takes, or at a backslash with no character of its line behind it. A pattern with a
// repeated group keeps something for each escape, and a string of millions of them ended the scan with an error.
function stringEnd(line, at, stop) {
  for (;;) {
    stop.lastIndex = at;
    const m = stop.exec(line);
    if (!m) return line.length;
    if (m[0] !== BACKSLASH || !/./.test(line.charAt(m.index + 1))) return m.index;
    at = m.index + 2;
  }
}
const STRING_STOP = /["\\]/g;
// The tokens of a line, each as a match: a string (with its closing quote, when it has one) holds its text at [1].
function* jwkTokens(line) {
  JWK_TOKEN.lastIndex = 0;
  for (let m; (m = JWK_TOKEN.exec(line)); ) {
    if (m[0] === '"') {
      m[1] = line.slice(m.index + 1, stringEnd(line, m.index + 1, STRING_STOP));
      m[0] = line.slice(m.index, m.index + 1 + m[1].length + (line[m.index + 1 + m[1].length] === '"' ? 1 : 0));
      JWK_TOKEN.lastIndex = m.index + m[0].length;
    }
    yield m;
  }
}
const JWK_SIGN = new Set(['crv', 'dp', 'dq', 'qi']);
const JWK_LETTER = new Set(['x', 'y', 'n', 'e', 'p', 'q', 'kid', 'alg', 'use', 'key_ops', 'x5c', 'x5t']); // everyday words, so only as a name
// What this reader takes for one string can hold more than one value, so a string's text is asked for the signs too: a `kty` as a word, and another member
// or a spread only where a name can stand.
const JWK_KTY_IN = /\bkty\b/;
const JWK_NEAR_IN = /[{,/][ \t]*(?:['`]?(?:crv|dp|dq|qi)\b|['`]?[xynepq]['`]?[ \t]*:|(?:\.{3}|\*\*)\w)/;
const JWK_MIN = { d: 40, k: 22, priv: 40 };
const AT_NAME = 0, AT_COLON = 1, AT_VALUE = 2, AT_END = 3, UNREAD = 4; // what an object read member by member holds next
// The text of a quoted string, or null when it holds an escape this reader does not decode or a NUL byte.
function unescaped(text) {
  let known = !text.includes(NUL);
  const out = text.replace(/\\(?:u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|x([0-9a-fA-F]{2})|([^]))/g, (m, u, p, x, c) => {
    const code = parseInt(u ?? p ?? x ?? '', 16);
    if (code <= 0x10ffff) return String.fromCodePoint(code);
    if (c === undefined || /[0-9uxUN]/.test(c)) known = false;
    return /[bfnrtv]/.test(c) ? ' ' : c;
  });
  return known ? out : null;
}
function jwkMembers(lines, found) {
  if (!found.some((list) => list.some((h) => h.pattern === 'jwk-private-key')) && !lines.some((l) => JWK_NAME.test(l))) return;
  const seen = new Set(found.flatMap((list, i) => list.filter((h) => h.pattern === 'jwk-private-key').map((h) => `${i} ${h.at}`)));
  const quiet = new Set();
  const report = ({ i, at, value }) => { if (!seen.has(`${i} ${at}`)) found[i].push({ pattern: 'jwk-private-key', value, at }); };
  const inner = []; // the "d" of every closed object with no sign of its own: an object around it may still hold one
  const settle = (o, closed, around) => {
    const sign = o.kty || o.odd || (o.near && o !== stack[0]);
    for (const h of o.d) if (closed && !sign && !o.hasKty) inner.push(h); else report(h);
    if (sign) inner.splice(o.from).forEach(report);
    const read = closed && !o.list && (o.next === AT_NAME || o.next === AT_END);
    const oct = o.oct || ((o.hasOct || o.textOct) && !(read && o.typed)) || (o.inText && !(read && (o.typed || !o.named)));
    const told = oct || (o.odd && !o.named);
    if (o.akp) o.priv.forEach(report);
    if (told) o.k.forEach(report);
    else if (!read && around) { // the shorter list moves into the longer one, so a deep nest costs no copy a level
      if (o.k.length > around.k.length) [o.k, around.k] = [around.k, o.k];
      for (const h of o.k) around.k.push(h);
      o.k = [];
    }
    // A brace in single quotes or in a comment can open an object that is none and take the "kty" with it, so a member beside such an object is judged with it
    if (closed) { around.hasKty ||= o.kty || o.hasKty; around.hasOct ||= oct || o.hasOct; around.inText ||= o.textOct || o.inText; if (!read) around.next = UNREAD; }
  };
  const open = () => ({ kty: false, named: false, typed: false, next: AT_NAME, key: '', list: 0, item: false, oct: false, textOct: false, inText: false, odd: false, near: false, hasKty: false, hasOct: false, akp: false, from: inner.length, d: [], k: [], priv: [] });
  const stack = [open()]; // the first is what stands outside every object seen to open
  let last = null, name = null; // the string just read, and the name whose value comes next, each { text, i, at }
  let word = ''; // the token before this one, a string by its text
  lines.forEach((line, i) => {
    let remark = false; // has a mark that can open a comment (`//`, `#`, `<!--`) been read on this line?
    for (const m of jwkTokens(line)) {
      const o = stack[stack.length - 1];
      remark ||= /^[/#<]$/.test(m[0]);
      const text = m[1] === undefined ? m[0] : unescaped(m[1]);
      if (JWK_SIGN.has(text) || m[0] === '...' || m[0] === '**' || (m[0] === ':' && JWK_LETTER.has(word))) o.near = true;
      const whole = m[1] !== undefined && text !== null && m[0].length === m[1].length + 2; // a string that ends, and that is read
      if (m[0] !== '}') {
        const value = whole || m[0] === '{' || /^\w+$/.test(m[0]);
        if (o.list) { // inside a value's brackets
          o.list += m[0] === '[' ? 1 : m[0] === ']' ? -1 : 0;
          if (value || m[0] === '[' ? o.item : !/^[\],]$/.test(m[0])) o.next = UNREAD; // two side by side are an expression
          o.item = value || m[0] === ']';
        } else if (o.next === AT_NAME && whole) { o.key = text; o.next = AT_COLON; }
        else if (o.next === AT_NAME && (m[0] === '...' || m[0] === '**')) { o.typed = false; o.key = ''; o.next = AT_VALUE; } // it can bring in another type
        else if (o.next === AT_COLON && m[0] === ':') o.next = AT_VALUE;
        else if (o.next === AT_VALUE && (value || m[0] === '[')) {
          if (o.key === 'kty') o.typed = whole && /^(?:EC|RSA|OKP|AKP)$/.test(text); // the last one written is the one that counts
          if (m[0] === '[') { o.list = 1; o.item = false; }
          o.next = AT_END;
        } else o.next = o.next === AT_END && m[0] === ',' ? AT_NAME : UNREAD;
      }
      word = text;
      if (m[1] !== undefined || m[0] === 'kty') {
        if (text === 'kty') o.kty = true;
        else if (m[1] !== undefined) {
          const inside = text ?? m[1];
          if (JWK_KTY_IN.test(inside)) { o.kty = true; o.textOct ||= /\boct\b/.test(inside); }
          o.near ||= JWK_NEAR_IN.test(inside);
        }
        if (name?.text === 'kty') { o.oct ||= text === 'oct' || text === null; o.akp ||= text === 'AKP'; }
        else if (JWK_MIN[name?.text] <= text?.length && /^[\w-]+$/.test(text) && m[0].endsWith('"')) {
          const here = name.i === i;
          o[name.text].push({ i, at: here ? name.at : m.index, value: here ? line.slice(name.at, m.index + m[0].length) : `"${name.text}": "${text}"` });
        }
        // a value can turn out to be the next name (`"jwk":` with a block under it, in YAML with quoted keys)
        last = { text, i, at: m.index };
        name = null;
        continue;
      } else if (m[0] === ':') {
        if (last && last.text === null) o.odd = true;
        o.named ||= last?.text === 'kty';
        name = last;
        last = null;
        continue;
      } else if (m[0] === '{') { stack.push(open()); if (remark) stack[stack.length - 1].next = UNREAD; }
      else if (m[0] === '}') { if (stack.length > 1) settle(stack.pop(), true, stack[stack.length - 1]); }
      else if (/^\\u./.test(m[0])) o.odd = true;
      last = name = null;
    }
  });
  for (let i = stack.length - 1; i >= 0; i--) settle(stack[i], false, stack[i - 1]);
  for (const h of inner) quiet.add(`${h.i} ${h.at}`);
  found.forEach((list, i) => {
    const kept = list.filter((h) => h.pattern !== 'jwk-private-key' || !quiet.has(`${i} ${h.at}`));
    if (kept.length < list.length) found[i] = kept;
  });
}
// A JWK kept as a string (in JSON, in code, in an env line, in a page) has its own quotes escaped, once or, in a string in a string, twice. Each level is read as a text of its
// own: its quotes stand for quotes, and those of the text around it for blanks.
const JWK_HELD = /(?:(?<!\\)\\+"|&quot;)(?:[dk]|priv)(?:\\+"|&quot;)/;
const unheld = (line) => line.replace(/\\(["\\nrt])|&quot;|"/g, (m, c) => (m === '"' ? ' ' : c === BACKSLASH ? c : c === undefined || c === '"' ? '"' : ' '));
function jwkInStrings(lines, found) {
  if (!lines.some((l) => JWK_HELD.test(l))) return;
  const told = found.map(() => null); // the values of a line's hits, once that line has one here
  for (let level = 0, text = lines; level < 2; level++) {
    text = text.map(unheld);
    const held = text.map(() => []);
    jwkMembers(text, held);
    held.forEach((list, i) => { if (list.length) told[i] ??= new Set(found[i].map((h) => h.value)); for (const h of list) if (!told[i].has(h.value)) { told[i].add(h.value); found[i].push(h); } });
  }
}
// What stands first in a text under a GnuPG key's name: true, a parenthesis opens; false, anything else; undefined, only blanks, marks of a quote and comment lines.
// code: the name stands in a string, so quotes and written line ends are marks too, and another key's name (a list of names) is not what opens a key.
function opensUnder(text, code) {
  work.under += text.length + 1;
  for (const part of code ? text.split(WRITTEN_LINE_ENDS) : [text]) {
    const t = part.replace(code ? /^[\s>*|"'\x60+,.\\-]+/ : /^[\s>*|+-]+/, '');
    if (t && !GNUPG_REMARK.test(t)) return t[0] === '(' && !(code && /^\((?:protected-|shadowed-)?(?:private|public)-key/.test(t));
  }
  return undefined;
}
// A GnuPG key whose name ends its line (GNUPG_SPLIT). The lines are read from the last one up, so a long gap under many names is read once.
function gnupgSplit(lines, found) {
  if (!lines.some((l) => l.includes('-key') && GNUPG_SPLIT.test(l))) return;
  const under = [undefined, undefined]; // what the lines below open with, for a name in plain text and for one in code
  for (let i = lines.length - 1; i >= 0; i--) {
    const names = lines[i].includes('-key') ? [...lines[i].matchAll(GNUPG_SPLITS)] : [];
    names.forEach((m, j) => {
      const rest = lines[i].slice(m.index + m[0].length, names[j + 1]?.index), code = rest.trim() !== '';
      if (opensUnder(rest, code) ?? (names[j + 1] ? false : under[+code])) found[i].push({ pattern: 'gnupg-private-key', value: m[0], at: m.index });
    });
    under.forEach((below, code) => { under[code] = opensUnder(lines[i], code === 1) ?? below; });
  }
}
// A minisign or signify key whose key line is not whole: its comment line, and a key line's opening behind it or as the first text under it. The value is the
// comment and the key's characters, as many as its format has, however they are split.
const KEY_GAP = 8;
// behind its own comment line a key line needs no guard
const KEY_LINE_OPEN = new RegExp(`(${SIGNIFY_HEAD})|${MINISIGN_HEAD}`);
const WRITTEN = new RegExp(WRITTEN_SIGN, 'g');
function signifySplit(lines, found) {
  const whole = new Map(); // a line: where its whole key lines stand, which are told by themselves; gathered once a line
  const wholeOn = (k) => { if (!whole.has(k)) work.under += found[k].length; if (!whole.has(k)) whole.set(k, new Set(found[k].filter((h) => h.pattern === 'signify-secret-key').map((h) => h.at))); return whole.get(k); };
  lines.forEach((line, i) => {
    if (!SIGNIFY_NAMES.test(line)) return;
    [...line.matchAll(new RegExp(SIGNIFY_COMMENT, 'g'))].forEach((m, j, all) => {
      let k = i, from = m.index + m[0].length, text = line.slice(from, all[j + 1]?.index), open = KEY_LINE_OPEN.exec(text);
      if (!open && !all[j + 1]) for (from = 0; !open && k < i + KEY_GAP && k + 1 < lines.length; ) {
        text = lines[++k];
        work.under++;
        open = KEY_LINE_OPEN.exec(text);
        if (/[A-Za-z0-9]/.test(text)) break;
      }
      if (!open || wholeOn(k).has(from + open.index)) return;
      const size = open[1] ? 139 : 211;
      let key = '';
      for (let t = text.slice(open.index, open.index + 4 * size); t !== undefined && key.length < size; t = lines[++k]?.slice(0, 4 * size)) {
        const runs = (t.replace(WRITTEN, ' ').match(/[A-Za-z0-9+/]+/g) ?? []).filter((run) => /[A-Za-z0-9]/.test(run));
        if (!runs.length) break;
        key += runs.join('');
      }
      if (key.length >= 40) found[i].push({ pattern: 'signify-secret-key', value: `${m[0]}\n${key.slice(0, size)}`, at: m.index });
    });
  });
}
function readTogether(lines, raw = lines, generic = true) {
  // with the generic rule left out, a line that holds no pattern's literal has nothing to match: most of a binary's lines
  const found = lines.map((l) => (generic || !SPELL_GATE || SPELL_GATE.test(l) ? matchLine(l, generic) : []));
  gnupgSplit(lines, found);
  signifySplit(lines, found);
  markerBodies(lines, found, raw);
  jwkMembers(lines, found);
  jwkInStrings(lines, found);
  return found;
}

// The lines of one text (a file, a message, one hunk's added lines), each read as it stands and, when it holds a NUL, read again with
// every NUL removed. This second reading is an EXTRA pass, never the one that finds wide text: removing NULs can glue a wide character's ASCII-valued
// byte onto a key (ใ is 43 0E in UTF-16LE, so "C" joins the token and the pattern misses it), so wide text is DECODED first (WIDE TEXT, below). A hit
// here only ever refuses, acknowledgeable by its fingerprint like any other. One list of { pattern, value } a line.
// STRAY NUL (nulDrop 'stray', for bytes the wide-text rule does not read as wide text): a NUL byte inside a key in ordinary text hides it from the first
// reading, so the second runs here too, for the provider patterns only (never the generic rule: a binary's bytes scatter their NULs, and dropping them
// glues words into values), and it keeps only a match that had a NUL inside it and is not a wide spelling (one NUL, or three, between every two characters), read below.
// raw: the lines with their line ends as they stand, for a body that is binary. nulDrop false: no second reading.
const withoutNul = (l) => l.split(NUL).join('');
function readLines(lines, nulDrop = true, raw = lines) {
  const found = readTogether(lines, raw);
  if (!nulDrop || !lines.some((l) => l.includes(NUL))) return found;
  const stray = nulDrop === 'stray';
  readTogether(lines.map(withoutNul), raw.map(withoutNul), !stray).forEach((extra, i) => {
    if (!lines[i].includes(NUL)) return;
    // a Set, not a scan of `found` per hit: a line of many distinct tokens (each NUL-separated) would otherwise cost the square of their count
    const seen = new Set(found[i].map((f) => `${f.pattern}${NUL}${f.value}`));
    const before = stray && extra.length ? nulsBefore(lines[i]) : null;
    for (const h of extra) {
      const length = h.value.split('\n', 1)[0].length; // less a marker's body
      if (before && (before(h.at + length) === before(h.at + 1) || spelledWide(before, h.at, length))) continue;
      const k = `${h.pattern}${NUL}${h.value}`;
      if (!seen.has(k)) { seen.add(k); found[i].push(h); }
    }
  });
  return found;
}
// How many of a line's NULs stand before its n-th character, counted from 1 in the line without its NULs.
function nulsBefore(line) {
  const nuls = []; // for each NUL, how many other characters stand before it
  for (let p = line.indexOf(NUL); p >= 0; p = line.indexOf(NUL, p + 1)) nuls.push(p - nuls.length);
  return (n) => { let lo = 0, hi = nuls.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (nuls[mid] < n) lo = mid + 1; else hi = mid; } return lo; };
}

// Whether one NUL, or three, stands between every two of a match's characters, as UTF-16 and UTF-32 write them. A count of the NULs does not say so: twenty in one place are as many.
function spelledWide(before, at, length) {
  const gap = before(at + 2) - before(at + 1);
  if (gap !== 1 && gap !== 3) return false;
  for (let n = 2; n < length; n++) if (before(at + n + 1) - before(at + n) !== gap) return false;
  return true;
}

// The pattern NAMES that hit one line. Never the matched text.
export function scanLine(line) {
  return readLines([line])[0].map((h) => h.pattern);
}

// A .netrc file (curl, git, ftp; `_netrc` on Windows) holds `machine <host> login <user> password <value>` with no operator, so the generic rule never
// reads it. Its `password` token is read in a file of that name only: the same words in prose are English (a measured 2026-12-21 count over 18 trees found
// every hit of the wider form on a sentence). The token is read in any case (curl compares it so). Any value is reported, whatever its length or
// entropy, except one that is WHOLLY one reference: `$NAME` in capitals, `${...}`, `${{ ... }}` (a `}` inside the expression included), `{{ ... }}`,
// `%NAME%`, `<...>` or `[...]`, closed at the value's end. The file has no expansion, so a value that only opens with one of those characters, or carries
// text after the reference (`${{ x }}tail`), is a real password, and so are the template forms a shell would expand and this file does not: a
// lower-case `$name`, a command substitution `$(...)`, and `$NAME;` (reported, the cost of a `.netrc` template kept in one of those forms). A real
// password wholly of a reference's shape stays quiet: the text cannot tell `password $NETRC_PASS` the template from the same literal password.
// THE INVARIANT (tested, tree and push, against a plain reading of seeded random lines and against a reader of the format's own token stream): split
// each line on whitespace; the token after EVERY `password` token is part of a reported value, wherever that `password` stands: after an opened quote,
// inside a quoted login, as the value of `login`. So is the first token of the next line that holds one, when a line ends with a `password` token,
// whatever stands before it. A `password` token is the word in any case, bare or alone between two quotes, with a backslash before any of its letters
// or none (a reader drops both). The exceptions:
//   - the value read there is wholly one reference (above);
//   - on a later line only: the token is itself a keyword (the value was left empty: a template);
//   - in a pushed range only: the keyword line and the value line were not added in one hunk.
// Limits outside it: a password in quotes that runs over two lines is reported on its first line and fingerprinted by it, so two that differ only on the
// second share one acknowledgement; and a keyword spelled any other way (inside a longer quoted token) is not read.
// What it costs, in false alarms: the word after `password` in a quoted login (`login "my password is"`) and in a comment, and the token after a
// login named `password` (`login password account x`), on the next line too unless a keyword opens it, as one does in a file laid out by lines.
// An unquoted placeholder with spaces inside its brackets (`{{ secret }}`, `<your token>`, `${{ secrets.X }}`) is read whole, up to 200 characters
// inside the brackets, so it is judged as one value, unless its inside holds a .netrc keyword as a whole word between spaces (`machine`,
// `login`, `password`, `account`, `default`, `macdef`): then it is read only to its first space, so a real password that opens with a bracket does
// not swallow the next machine's entry and its password (one line may hold several machines). The cost: such a placeholder, `<your password here>`
// the common one, is reported, twice when the keyword is `password`. A real password that opens with `<` and has a `>` later on the same line, with
// no keyword between, is still read as one placeholder.
// A value in double quotes is read whole, its backslash escapes included (curl and Python read such a token, spaces and all), so two passwords that
// differ only after a space have two fingerprints; an opening quote with no close reads to the end of the line, text glued to the closing quote is
// part of the value, and only a matching pair of quotes is taken off before the reference test (`$ABC"`, an unclosed `"$ABC` and `"$ABC"x` are
// real passwords).
// A line that opens with `#` under a `password` keyword is read both ways: its first
// token is reported and the wait goes on past it (a reader may skip the line as a comment or take the token as the value).
// In an unquoted value a backslash takes the next character with it, a space included (Python's reader does so), so `ab\\ one` is one value.
const NETRC_FILE = /(?:^|[\\/])[._]netrc$/i;
// a keyword as the format reads it: a backslash before any of its letters is dropped (Python's reader does so)
const netrcWord = (w) => [...w].map((c) => `\\\\?${c}`).join('');
const NETRC_KEYWORDS = `(?:${['machine', 'login', 'password', 'account', 'default', 'macdef'].map(netrcWord).join('|')})`;
// before each character inside a bracketed placeholder: not a space that opens a whole-word keyword (the bound keeps each attempt at 200 steps)
const NETRC_IN = `(?!\\s"?${NETRC_KEYWORDS}"?\\s)`;
const NETRC_BRACKET = `(?:\\$?\\{\\{(?:${NETRC_IN}(?:[^}]|\\}(?!\\}))){0,200}\\}\\}|<(?:${NETRC_IN}[^<>]){0,200}>|\\[(?:${NETRC_IN}[^\\]]){0,200}\\])\\S*`;
const NETRC_BRACKET_AT = new RegExp(NETRC_BRACKET, 'iy'); // a keyword in any case ends a bracket
const NETRC_STOP = /[\s\\]/g, NOT_BLANK = /\S*/y;
// A password's value, from its first character.
function netrcValue(line, at) {
  let end;
  if (line[at] === '"') {
    end = stringEnd(line, at + 1, STRING_STOP);
    if (end === line.length - 1 && line[end] === BACKSLASH) end++; // the line's last character is a backslash: it is part of the value
    if (line[end] === '"') { NOT_BLANK.lastIndex = end; end += NOT_BLANK.exec(line)[0].length; }
  } else {
    NETRC_BRACKET_AT.lastIndex = at;
    const bracket = NETRC_BRACKET_AT.exec(line);
    if (bracket) return bracket[0];
    end = stringEnd(line, at, NETRC_STOP);
    if (line[end] === BACKSLASH) end++;
  }
  return line.slice(at, end);
}
// every `password` token with a token after it, wherever it stands: bare or alone between two quotes, a quote glued before it or none
const NETRC_PW = `(?<![^\\s"])(?:${netrcWord('password')}|"${netrcWord('password')}")`;
const NETRC_PASSWORD = new RegExp(`${NETRC_PW}\\s+(?=\\S)`, 'gi');
const NETRC_PASSWORD_LAST = new RegExp(`${NETRC_PW}\\s*$`, 'i');
const NETRC_KEYWORD_FIRST = new RegExp(`^\\s*${NETRC_KEYWORDS}(?!\\S)`, 'i');
const NETRC_REFERENCE = /^(?:\$[A-Z_][A-Z0-9_]*|\$\{[^{}\s]+\}|\$?\{\{(?:[^}]|\}(?!\}))*\}\}|%[A-Za-z_]\w*%|<[^<>]+>|\[[^[\]]+\])$/;
// only a matching pair of quotes comes off before the reference test: `$ABC"` and an unclosed `"$ABC` are values, not references
const netrcUnquote = (v) => (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"' ? v.slice(1, -1) : v);
const netrcHit = (v) => (NETRC_REFERENCE.test(netrcUnquote(v)) ? [] : [{ pattern: 'netrc-password', value: v }]);
// One line of a .netrc file: { found, wait }. found: its password values, as { pattern, value }; wait: the next token, on a later line, is a
// password's value. `wait` in is that from the line before (a blank line passes it on). The tree scan and the push scan's added lines both call it.
function netrcLine(line, wait = false) {
  const first = line.search(/\S/);
  if (first < 0) return { found: [], wait };
  const starts = [...line.matchAll(NETRC_PASSWORD)].map((m) => m.index + m[0].length);
  if (wait && !NETRC_KEYWORD_FIRST.test(line)) starts.unshift(first);
  const found = [];
  let end = 0; // where the last reported value ends: a start inside it is already reported, as part of it
  for (const at of starts) {
    if (at < end) continue;
    const value = netrcValue(line, at);
    const hits = netrcHit(value);
    if (hits.length) end = at + value.length;
    found.push(...hits);
  }
  return { found, wait: NETRC_PASSWORD_LAST.test(line) || (wait && line[first] === '#') };
}
// The lines of one text read whole, as [{ i, pattern, value }] in line order: every line's own hits, then, in a .netrc file, its passwords.
function readText(raw, file, nulDrop) {
  const lines = raw.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const out = [];
  const netrc = NETRC_FILE.test(file);
  let wait = false; // the next token of a .netrc file is a password's value
  readLines(lines, nulDrop, raw).forEach((found, i) => {
    for (const { pattern, value } of found) out.push({ i, pattern, value });
    if (!netrc) return;
    const r = netrcLine(lines[i], wait);
    wait = r.wait;
    for (const { pattern, value } of r.found) out.push({ i, pattern, value });
  });
  return out;
}
// Scan a whole text. hits: [{ line, pattern, fp }]. opts.nulDrop: the NUL-removed second reading of each line (default on), 'stray' or false (readLines).
export function scanText(text, file = '', opts = {}) {
  return named(readText(String(text).split('\n'), file, opts.nulDrop ?? true), file);
}
const named = (found, file) => found.map((h) => ({ line: h.i + 1, pattern: h.pattern, fp: fingerprint(file, h.pattern, h.value) }));
// The same for bytes read as UTF-8.
const scanUtf8 = (bytes, file, nulDrop) => named(readKeepingBytes(bytes, (text) => readText(text.split('\n'), file, nulDrop)), file);

// ------------------------------------------------------------ WIDE TEXT (UTF-16, UTF-32)
// A key written in UTF-16 or UTF-32 has a NUL beside every ASCII byte, so no reading of it as UTF-8 sees the key whole. Wide text is DECODED and
// the decoded text scanned. THE RULE for "these bytes are wide text": they open with a byte-order mark (FF FE or FE FF for UTF-16, FF FE 00 00 or
// 00 00 FE FF for UTF-32), or their NULs fall on a code unit's high-byte positions at least WIDE_SKEW times as often as on the other positions
// (ASCII in UTF-16 puts its NUL on one byte parity; in UTF-32 on three of four positions), and number at least WIDE_MIN_NULS on each high-byte
// position. Bytes that are not text scatter their NULs over every position, so the decoded readings are not run on
// them and the NUL-removed reading looks only for a provider key with a stray NUL in it (STRAY NUL, above); beside it only the provider keys in their wide spellings are searched in such bytes (WIDE-SPELLED KEYS, below; a caller may ask for the plain spelling too, see PLAIN_SPELLING). A known gap: UTF-16 with no mark, dense with characters whose low byte is itself NUL now and then
// (random CJK, about 1 in 256), puts enough NULs on the other parity to defeat the skew; a byte-order mark decides such a file.
// Every run of bytes is decoded at every alignment in both byte orders: a blob can start with a stray byte, and a hunk of added lines starts
// wherever git's line break fell (even inside a character whose low byte is 0x0A). A reading at a wrong alignment or order can only add a hit,
// never hide one, and the order flip is not a shift: a shifted UTF-16LE character glues its low byte onto the unit before it.
const WIDE_SKEW = 4;
// Fewer than the shortest token any pattern matches (15 characters, a Slack token): a key in wide text brings at least that many NULs of its own,
// so a few stray NULs (a short binary header) never make bytes read as wide text.
const WIDE_MIN_NULS = 12;
// The wide kind a byte-order mark at the start of b declares, none without one.
function bomKinds(b) {
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xfe && b[2] === 0 && b[3] === 0) return ['utf32'];
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 0xfe && b[3] === 0xff) return ['utf32'];
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return ['utf16'];
  return [];
}
// ------------------------------------------------------------ WIDE-SPELLED KEYS
// A file with no mark whose NULs the skew test does not read as wide text (big-endian and little-endian text in one file, balancing each other; or text
// of one order beside other NUL-bearing bytes) is NOT guessed to be wide text: a guess from the shape of the NULs reads fonts and PE files as text
// (a review finding on that rule). Its raw bytes are searched instead for the PATTERNS' keys in their four wide spellings (and in the plain one, when a caller asks): each character followed by one
// NUL (UTF-16LE) or preceded by one (UTF-16BE), followed by three (UTF-32LE) or preceded by three (UTF-32BE), at every byte offset. Only the
// provider patterns run on what is found, never the generic high-entropy rule: a binary's bytes match a provider key's prefix and body only when it
// holds the key. A run of such characters (printable ASCII or a tab) holds no line break, so it is one line; a match is reported at the raw line where
// its first character sits. A word in the same spelling is part of the run, so a key glued to it is refused here as anywhere; in a big-endian reading the
// character before the run stays in front of it, for little-endian text read one byte on (spelledIn).
const SPELL_CH = '[\t\x20-\x7e]';
// A run of at least WIDE_MIN_NULS units; the first unit is written out ahead of the repeat, which V8 scans about four times faster than a repeated group alone.
const spelling = (unit, w, lead) => ({ re: new RegExp(`${unit}(?:${unit}){${WIDE_MIN_NULS - 1},}`, 'g'), w, lead });
const SPELLINGS = [
  spelling(`${SPELL_CH}\0`, 2, 0), // UTF-16LE: [c, 0]
  spelling(`\0${SPELL_CH}`, 2, 1), // UTF-16BE: [0, c]
  spelling(`${SPELL_CH}\0\0\0`, 4, 0), // UTF-32LE: [c, 0, 0, 0]
  spelling(`\0\0\0${SPELL_CH}`, 4, 3), // UTF-32BE: [0, 0, 0, c]
];
// The PLAIN spelling: one byte a character, no NUL between, so a provider key written as ordinary ASCII. Searched only where a caller asks for it
// ({ plain: true } to spelledHits or spelledProbe), for a file named as a binary whose bytes read as binary, where the key would otherwise pass unseen
// (the binary-named case); the canon's scripts/secret-gate.mjs asks for it there. A run is WIDE_MIN_NULS or more printable characters, the floor of the wide spellings: no key the patterns accept is shorter (the shortest is 15). A key glued to a word character is refused by the start guard, as in text, so a length byte written as a letter hides the key. A key-shaped body past the re-read cap (SPELL_REREAD_MAX) is the incomplete outcome here too (SPELL_INCOMPLETE), which a caller refuses.
const PLAIN_SPELLING = { re: new RegExp(`${SPELL_CH}{${WIDE_MIN_NULS}}${SPELL_CH}*`, 'g'), w: 1, lead: 0 };
const PLAIN_SPELLINGS = [...SPELLINGS, PLAIN_SPELLING];
// The literal every match of each pattern holds (the STRAY NUL reading asks it of a line too), by pattern name (split like the patterns, so this file holds no key-shaped text). A run without any of
// them is skipped before the patterns run: most wide runs in a binary are its own strings. A pattern with no entry here turns the skip off for every
// run, so a rule added to PATTERNS is never passed over here.
const SPELL_LITERAL = {
  'aws-access-key-id': AWS_PREFIX, 'github-token': b`gh[pousr]_`, 'github-fine-grained-pat': b`github` + b`_pat_`, 'gitlab-pat': b`gl` + b`pat-`,
  'sendgrid-api-key': b`S` + b`G\.`, 'square-access-token': b`sq0` + b`atp-`, 'square-oauth-secret': b`sq0` + b`csp-`, 'anthropic-api-key': b`sk` + b`-ant-`, 'cloudflare-api-token': b`cf` + b`(?:k|ut|at)_`,
  'openai-style-api-key': b`sk` + b`-`, 'slack-token': b`xo` + b`x`, 'stripe-live-key': STRIPE_HEAD, 'google-api-key': GOOGLE_PREFIX, 'private-key-pem': DASH5 + b`BEGIN `,
  'putty-private-key': PUTTY_HEAD, 'ssh2-private-key': SSH2_HEAD, 'age-secret-key': b`(?:` + AGE_HEAD + '|' + AGE_HEAD_LOWER + ')', 'jwk-private-key': JWK_HEAD,
  'signify-secret-key': b`(?:` + SIGNIFY_HEAD + '|' + MINISIGN_HEAD + ')',
  'bip32-private-key': BIP32_HEAD, 'nostr-secret-key': NSEC_HEAD, 'wireguard-private-key': WIREGUARD_HEAD, 'gnupg-private-key': GNUPG_HEAD,
  'private-key-pem-base64': B64_PEM_HEAD, 'pkcs12-key-store-base64': B64_PFX_HEAD + B64_PFX_BODY,
};
const SPELL_GATE = PATTERNS.every((p) => SPELL_LITERAL[p.name]) ? new RegExp(PATTERNS.map((p) => `(?:${SPELL_LITERAL[p.name]})`).join('|')) : null;
// The keys in the spellings (the wide ones, and the plain one when the list has it) in a latin1 view of bytes: onMatch(pattern, value, offset of the key's first character in the view). Native regex passes, no loop a byte.
function spelledIn(text, onMatch, onRaw, spellings = SPELLINGS) {
  for (const { re, w, lead } of spellings) {
    re.lastIndex = 0;
    for (const run of text.matchAll(re)) {
      const first = run.index + lead; // the run's first character
      let chars = '';
      for (let i = lead; i < run[0].length; i += w) chars += run[0][i];
      // The character before the run is put in front of it only in a big-endian reading: there the byte w before the run's first character
      // is the character of little-endian text read one byte on ('x', NUL, 'g', NUL ... read as NUL, 'g' ...), the reading that would let a glued key through.
      // In a little-endian reading a spelled character before the run is part of the run, so the unit before is a character a spelling cannot hold and does
      // not glue: judged by its first byte, U+0441 (bytes 41 04) read as the letter A and the key after it was dropped. Stated limit, pinned by a test: in a
      // big-endian reading a key after U+0441 (04 41) is still refused, because those bytes are also little-endian text with an A glued to the key.
      const before = text.charCodeAt(first - w);
      const ctx = lead > 0 && first - w >= 0 && ((before >= 0x20 && before <= 0x7e) || before === 9) ? 1 : 0;
      const line = ctx ? text[first - w] + chars : chars;
      if (SPELL_GATE && !SPELL_GATE.test(line)) continue;
      for (const p of GLOBAL) {
        for (const m of line.matchAll(p.re)) {
          if (m.index < ctx) continue;
          // before the check: a cut form the check refuses still reaches the window's end, and must be read again
          onRaw(p.name, first + (m.index - ctx) * w, m[0].length * w, w, lead);
          if (p.check && !p.check(m[0])) continue;
          onMatch(p.name, m[0], first + (m.index - ctx) * w, w);
        }
      }
    }
  }
}
// STRAY NUL, in bytes: the plain search reads a window again with its NULs removed and keeps what the text reading keeps (readLines): a match with a NUL inside it that is no
// wide spelling. Its place is that of its first character in the bytes.
function strayIn(text, onMatch, onRaw) {
  if (text.indexOf(NUL) < 0) return;
  const bytes = Buffer.from(text, 'latin1'); // a window of a binary is mostly NULs: moved down in place, ten times as fast as a split
  let kept = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) bytes[kept++] = bytes[i];
  const line = bytes.toString('latin1', 0, kept);
  if (SPELL_GATE && !SPELL_GATE.test(line)) return;
  const before = nulsBefore(text);
  const place = (n) => n + before(n + 1);
  for (const p of GLOBAL) {
    for (const m of line.matchAll(p.re)) {
      const pos = place(m.index), span = place(m.index + m[0].length - 1) - pos + 1;
      if (span === m[0].length || spelledWide(before, m.index, m[0].length)) continue;
      onRaw(p.name, pos, span, 1, 0);
      if (!p.check || p.check(m[0])) onMatch(p.name, m[0], pos, 1, true);
    }
  }
}
// The search over bytes in windows of SPELL_WINDOW + SPELL_CARRY bytes, each starting SPELL_WINDOW after the one before, so neighbours overlap by SPELL_CARRY
// and a window holds a bounded number of bytes whatever the file's size. Found on a carrier's pull request (CodeRabbit Verify's false rejection, and the fingerprint of a
// key cut by a window): a match is reported by ONE window, the one that OWNS its first byte. A window owns from SPELL_EDGE bytes past its start (the first
// owns from 0) up to SPELL_EDGE bytes past the next window's start (the last owns to the end), so the owners tile the file. The window's text runs on past
// what it owns by SPELL_CARRY - SPELL_EDGE bytes, longer than any provider key the patterns accept whole: a match it owns ends inside its text, so a word cut
// by the window's end (the end of the text satisfying a pattern's closing boundary) is never reported, and a key that crosses an edge is fingerprinted whole.
// SPELL_EDGE bytes before what a window owns keep the character before a key in view, so a glued key is refused as anywhere. A window with no NUL is skipped for the wide
// spellings (a plain window is searched without one), and one with no character a spelling can hold is skipped (a run of zeros costs one scan for each). The gap (a match longer than SPELL_CARRY - SPELL_EDGE bytes cut at
// its owner's text end) is closed in spelledHits: a window whose owned match reaches its text end is read again further, up to SPELL_REREAD_MAX (LIMITS).
// The probe cannot read a window again, so a run that reaches a window's end counts as seen: it can say found where spelledHits does not, never the other way.
// FINGERPRINTS THAT MOVED (a match cut at the window's text end, now kept whole), for a repository that committed an acknowledgment of one: a wide-spelled match longer than SPELL_CARRY - SPELL_EDGE bytes that
// runs past its window's text end (it starts in the window's owned range, wherever, and start + length passes the window's start + 1 MiB + 16 KiB; a file not
// read as wide text and larger than 1 MiB) was fingerprinted on the cut value and is now fingerprinted on the whole value (measured by a review of that fix: a
// 48,000-byte match starting 30,000 bytes before the owned end moved too). No other fingerprint moved.
// FINGERPRINTS THAT MOVED (a match across a 1 MiB offset, now kept whole), for a repository that committed an acknowledgment of one: in a file that is not read as wide text and is larger than 1 MiB, a
// wide-spelled match that crosses an offset k x 1 MiB (k >= 1) and whose cut prefix already matched a pattern (an open-ended or long body: openai-style, glpat, slack,
// square) was fingerprinted on the cut value and is now fingerprinted on the whole value; and a match longer than SPELL_CARRY - SPELL_EDGE bytes that starts within
// SPELL_EDGE bytes after such an offset was whole and was then cut (the gap, whole again since the window read-again change above). Every other fingerprint is unchanged; a 40-character github key across an
// edge never moved, because its cut prefix never matched.
// Found on a carrier's pull request, a dropped second glued key: SPELL_EDGE bytes of view before what a window owns held the one character a word boundary reads, but not the WHOLE
// previous key a glued key's start guard asks for, so the second of two glued keys starting just past a window's first owned byte was dropped. Every window
// after the first now also holds SPELL_LEAD bytes before its start, read only as context: ownership is unchanged, so no fingerprint moves; a glued key that was
// dropped there is now found. SPELL_LEAD is more than four bytes for each of the 265 characters the longest start guard reads (a stripe key: its 8-character head,
// 256-character body and a joining `_`).
const SPELL_CARRY = 16384;
const SPELL_WINDOW = 1 << 20;
const SPELL_EDGE = 8; // a UTF-32 unit and the character before it
const SPELL_LEAD = 2048;
// The most text one search reads from a window's start: the re-read of a window stops here, so the spelling scan never reads a run past it. Measured on
// the head before this bound (2026-12-04): a 7 and an 8 MiB run were read whole, a 12 MiB run threw RangeError (Maximum call stack size exceeded) at the
// spelling scan. A match still cut at this bound is the incomplete outcome (LIMITS), never a value.
export const SPELL_REREAD_MAX = 8 << 20;
// The name of the incomplete outcome: a run still cut at the cap (see LIMITS). A hit of this pattern is never a value and is never acknowledged.
export const SPELL_INCOMPLETE = 'spelled-run-past-reread-cap';
const SPELL_ANY = new RegExp(SPELL_CH);
// One window: text is its latin1 view, of which the first `lead` bytes are context before the window's start; base is the window's start in the stream;
// first and last say whether it opens or closes the stream.
function spelledWindow(text, base, lead, first, last, onMatch, onCut = () => {}, plain = false) {
  if ((!plain && text.indexOf(NUL) < 0) || !SPELL_ANY.test(text)) return;
  const from = lead + (first ? 0 : SPELL_EDGE);
  const to = last ? text.length : lead + SPELL_WINDOW + SPELL_EDGE;
  const owned = (pos) => pos >= from && pos < to;
  const cut = new Map(), ended = new Map(); // pattern and character offset: a run that reaches the text's end, and the longest one that stops before it
  const found = (pattern, value, pos, w, stray) => { if (owned(pos)) onMatch(pattern, value, base + pos - lead, w, stray); };
  const raw = (pattern, pos, span, w, unitLead) => {
    // the next unit (w bytes) after the run's last whole unit does not fit before the window end, so the run may go on past it: read it again.
    // Raw, before the check: a cut form that the check refuses still counts as cut. `pos` is a character's byte, `unitLead` bytes into its unit.
    if (last || !owned(pos)) return;
    const k = pattern + NUL + pos;
    if (pos - unitLead + span + w > text.length) cut.set(k, { pos, span }); else ended.set(k, Math.max(span, ended.get(k) ?? 0));
  };
  spelledIn(text, found, raw, plain ? PLAIN_SPELLINGS : SPELLINGS);
  if (plain) strayIn(text, found, raw);
  // One big-endian run is also a little-endian run read one byte on, whose next unit straddles the window end: a run cut only in that reading is not cut
  // when the reading its bytes were written in ends it inside the text, at the same character and no shorter.
  for (const [k, { pos, span }] of cut) if (!(ended.get(k) >= span)) onCut(base + pos - lead);
}
// A marker found by its spelling takes the body under it, as in text (markerBodies): the bytes from the marker to the next one of its unit size, decoded.
// Big-endian text is read one byte on, from the marker's own first byte, as little-endian; its last character then has no zero bytes after it, so at the end of the bytes they are put back. A body mostly ends near its marker, so a part is read first, and four times as much until a line that is no body has been read.
// FINGERPRINTS THAT MOVED, for a repository that committed an acknowledgement of one: a private-key marker with a body under it, found by its spelling (in
// a file named as a binary, or spelled wide in bytes that do not read as wide text). It was fingerprinted by its header alone, so an acknowledgement of
// one key cleared another put in its place, and the push gave the same key another fingerprint than the tree. And a second time: such a marker with 64 KiB or more
// of blank lines (or of the rest of its own line) above or inside its body. The body was cut at that gap, so two keys could share one fingerprint.
const SPELL_BODY = 1 << 16;
function spelledBodies(bytes, markers) {
  const next = new Map(); // unit size: where the marker after this one starts
  for (let i = markers.length - 1; i >= 0; i--) {
    const h = markers[i], start = h.pos, stop = next.get(h.w) ?? bytes.length;
    next.set(h.w, start);
    const read = (end) => { // whether the body ended inside this part: a line that is no body was read, and it was not the part's last, which may be cut
      let part = bytes.subarray(start, end);
      if (h.stray) part = Buffer.from(part.filter((c) => c !== 0));
      if (end === bytes.length && part.length % h.w) part = Buffer.concat([part, Buffer.alloc(h.w - (part.length % h.w))]);
      const raw = (h.w === 1 ? textKeepingBytes(part) : decodeUnits(part, h.w, 0, true)).split('\n');
      if (end === stop && stop < bytes.length && raw.length > 1) raw.pop(); // the next marker's own line is no body of this one
      const hit = { ...h, at: 0 };
      const asked = markerBodies(raw, [[hit]], raw); // the hit is on the first line; no other line has a list, which on millions of blank lines is most of the time
      value = hit.value;
      return asked < raw.length - 1;
    };
    let value = null;
    // the same value from two parts is no end: a long blank gap gives it too
    for (let size = SPELL_BODY; !read(Math.min(stop, start + size)) && start + size < stop; size *= 4);
    h.value = value;
  }
}
// The spelled keys (wide, and plain with opts.plain) of one run of bytes that is not read as wide text: [{ line, pattern, fp }], each key once, in file order.
// opts.plain: also search the PLAIN spelling; the NUL-free bytes are then searched too (a binary-named file the gate reads as binary).
export function spelledHits(bytes, file = '', opts = {}) {
  const plain = opts.plain === true;
  if (!plain && bytes.indexOf(0) < 0) return [];
  const seen = new Map(); // one hit a pattern and an offset: the 16-bit spellings overlap (big-endian text read one byte on is little-endian)
  const incomplete = []; // { pos, pattern: SPELL_INCOMPLETE, stop }: an owned run still cut at the cap
  for (let at = 0; ; at += SPELL_WINDOW) {
    const last = at + SPELL_WINDOW + SPELL_CARRY >= bytes.length;
    const lead = at === 0 ? 0 : SPELL_LEAD;
    // A match the window owns that reaches the end of its text may be cut there, so the window is read again over twice as many bytes
    // past its start, until every match it owns ends inside its text or the text reaches the file's end or SPELL_REREAD_MAX bytes past its start;
    // only then are its matches kept, whole; a match still cut at the bound is the incomplete outcome (LIMITS).
    let end = last ? bytes.length : at + SPELL_WINDOW + SPELL_CARRY;
    for (;;) {
      const mine = [];
      const cutAt = []; // the owned runs that reach this text's end, from their raw reading: each is cut here, whatever its check says
      spelledWindow(bytes.toString('latin1', at - lead, end), at, lead, at === 0, last, (pattern, value, pos, w, stray = false) => {
        mine.push({ pattern, value, pos, w, stray });
      }, (pos) => { cutAt.push(pos); }, plain);
      const cut = cutAt.length > 0;
      const capped = cut && end < bytes.length && end - at >= SPELL_REREAD_MAX; // still cut at the cap: the run goes on past what was read
      // one value an offset: the longer reading of it is the key (a little-endian reading one byte on holds it less its last character)
      if (!cut || end >= bytes.length || capped) {
        if (capped) for (const pos of cutAt) incomplete.push({ pos, pattern: SPELL_INCOMPLETE, stop: end });
        const cutSet = new Set(cutAt);
        for (const h of mine) {
          if (capped && cutSet.has(h.pos)) continue; // a prefix of a key still cut at the cap: never a value
          const k = h.pattern + NUL + h.pos + (h.stray ? NUL : ''); const had = seen.get(k); if (!had || h.value.length > had.value.length) seen.set(k, h);
        }
        break;
      }
      end = Math.min(bytes.length, at + Math.min(2 * (end - at), SPELL_REREAD_MAX));
    }
    if (last) break;
  }
  const found = [...seen.values(), ...incomplete];
  if (!found.length) return [];
  const breaks = [];
  for (let i = bytes.indexOf(0x0a); i >= 0; i = bytes.indexOf(0x0a, i + 1)) breaks.push(i);
  const lineAt = (pos) => { let lo = 0, hi = breaks.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid] < pos) lo = mid + 1; else hi = mid; } return lo + 1; };
  // One incomplete hit a line and stop. The readings of one cut run are several (big-endian: one byte apart, distinct fingerprints) and
  // all name the same line and stop, so they are one refusal; the gate prints one line for each (line, stop) anyway.
  // Two different runs cut at the cap on one line share the refusal: a stated choice.
  const incompleteSeen = new Set();
  found.sort((a, b) => a.pos - b.pos);
  spelledBodies(bytes, found.filter((h) => MARKERS.has(h.pattern)));
  return found.map((h) => (h.pattern === SPELL_INCOMPLETE
    ? { line: lineAt(h.pos), pattern: SPELL_INCOMPLETE, fp: fingerprint(file, SPELL_INCOMPLETE, String(h.pos)), stop: h.stop }
    : { line: lineAt(h.pos), pattern: h.pattern, fp: fingerprint(file, h.pattern, h.value) }))
    .filter((h) => {
      if (h.pattern !== SPELL_INCOMPLETE) return true;
      const key = h.line + ':' + h.stop;
      if (incompleteSeen.has(key)) return false;
      incompleteSeen.add(key);
      return true;
    });
}
// The same search over a stream, for the gate: feed(piece) in order from the blob's first byte, end() when the blob ends, then found() says whether any key
// was seen. The windows are spelledHits' own, so the verdict equals spelledHits' on the whole blob; at most SPELL_LEAD + SPELL_WINDOW + SPELL_CARRY bytes and
// one piece are held. No value leaves.
// opts.plain: as spelledHits' opts.plain.
export function spelledProbe(opts = {}) {
  const plain = opts.plain === true;
  let found = false;
  let pend = ''; // from the current window's start less its lead
  let base = 0;
  let lead = 0;
  const hit = () => { found = true; };
  return {
    feed(piece) {
      if (found) return;
      pend += piece.toString('latin1');
      // a window is run only once a byte past it has arrived, so it is known not to be the last
      while (pend.length > lead + SPELL_WINDOW + SPELL_CARRY && !found) {
        spelledWindow(pend.slice(0, lead + SPELL_WINDOW + SPELL_CARRY), base, lead, base === 0, false, hit, () => { found = true; }, plain);
        pend = pend.slice(lead + SPELL_WINDOW - SPELL_LEAD); // the next window starts SPELL_WINDOW on and keeps SPELL_LEAD bytes before it
        base += SPELL_WINDOW;
        lead = SPELL_LEAD;
      }
    },
    end() { if (!found && (pend.length > lead || base === 0)) spelledWindow(pend, base, lead, base === 0, true, hit, undefined, plain); pend = ''; },
    found: () => found,
  };
}
// extra: kinds the caller knows from the file's own committed mark (see scanPatch's bomOf); they count even where the bytes alone do not show them.
export function wideKinds(bytes, extra = []) {
  const b = bytes;
  const kinds = new Set([...extra, ...bomKinds(b)]);
  const z = [0, 0, 0, 0];
  for (let i = 0; i < b.length; i++) if (b[i] === 0) z[i & 3]++;
  const even = z[0] + z[2];
  const odd = z[1] + z[3];
  if (Math.max(even, odd) >= WIDE_MIN_NULS && Math.max(even, odd) >= WIDE_SKEW * Math.min(even, odd)) kinds.add('utf16');
  for (let k = 0; k < 4; k++) {
    const high = Math.min(z[(k + 1) & 3], z[(k + 2) & 3], z[(k + 3) & 3]);
    if (high >= WIDE_MIN_NULS && high >= WIDE_SKEW * z[k]) { kinds.add('utf32'); break; }
  }
  return [...kinds];
}
// UTF-16 decodes natively (an unpaired surrogate becomes U+FFFD); UTF-32 in chunks of code points, so neither holds one string per character.
const UTF16LE = new TextDecoder('utf-16le');
const CODE_POINT_CHUNK = 8192;
function decodeUnits(bytes, width, offset, littleEndian) {
  const part = bytes.subarray(offset, offset + Math.floor((bytes.length - offset) / width) * width);
  if (width === 2) return UTF16LE.decode(littleEndian ? part : Buffer.from(part).swap16());
  const out = [];
  let cps = [];
  for (let i = 0; i < part.length; i += 4) {
    const cp = littleEndian ? part.readUInt32LE(i) : part.readUInt32BE(i);
    // a code point past U+10FFFF (a reading at a wrong alignment or order) cannot be a character: U+FFFD
    cps.push(cp > 0x10ffff ? 0xfffd : cp);
    if (cps.length === CODE_POINT_CHUNK) { out.push(String.fromCodePoint(...cps)); cps = []; }
  }
  out.push(String.fromCodePoint(...cps));
  return out.join('');
}
// The decoded readings of a run of bytes: none when the rule does not read it as wide text; otherwise one per unit size it matches, alignment
// and byte order.
export function wideTexts(bytes, extra = []) {
  const texts = [];
  for (const kind of wideKinds(bytes, extra)) {
    const width = kind === 'utf16' ? 2 : 4;
    for (let offset = 0; offset < width; offset++) for (const le of [true, false]) texts.push(decodeUnits(bytes, width, offset, le));
  }
  return texts;
}
// THE BOUND on what one blob (or one hunk of added lines) may cost: wide text larger than this is not decoded. Decoding holds every reading at
// once (four for UTF-16, eight for UTF-32, each about the size of the bytes) and the cost grows with the size, so a large file of 16-bit samples,
// which the rule reads as UTF-16, could exhaust memory on every commit. 8 MiB: no tracked file in the repositories surveyed is larger (a census of the tracked files,
// 2026-11-15), and decoding 8 MiB of 16-bit samples took 3.3 s and a 242 MiB peak on one Windows machine (32 MiB took 13 s and 1.4 GB
// before the bound). Past the bound the scan does not pass: the bytes get a hit of their
// own, WIDE_TOO_LARGE, whose fingerprint is that of the file and its exact bytes, so an acknowledgement covers those bytes only and a change asks again.
export const WIDE_DECODE_MAX_BYTES = 8 << 20;
export const WIDE_TOO_LARGE = 'wide-text-too-large-to-decode';
const tooLarge = (bytes, file) => fingerprint(file, WIDE_TOO_LARGE, createHash('sha256').update(bytes).digest('hex'));
// The layout of each of wideTexts' readings, in the same order: { width, offset, le }.
function wideLayouts(bytes, extra = []) {
  const out = [];
  for (const kind of wideKinds(bytes, extra)) {
    const width = kind === 'utf16' ? 2 : 4;
    for (let offset = 0; offset < width; offset++) for (const le of [true, false]) out.push({ width, offset, le });
  }
  return out;
}
// For one decoded reading, the decoded line on which a raw line's bytes sit (a review finding on the line numbers). The raw UTF-8 reading breaks a line at EVERY 0x0A byte, a 0x0A inside a
// wide character included; a decoded newline is a code unit whose value is 0x0A, and its 0x0A byte (the unit's first byte in little-endian order, its last in big-endian) is one of
// those raw breaks. So every raw line lies inside one decoded line, and raw line r sits on decoded line 1 + the number of decoded newlines among the r - 1 raw breaks before it.
function decodedLineMap(bytes, breaks, { width, offset, le }) {
  const end = offset + Math.floor((bytes.length - offset) / width) * width; // decodeUnits drops a partial last unit
  const before = new Int32Array(breaks.length + 1); // before[i] = decoded newlines among the first i raw breaks
  for (let i = 0; i < breaks.length; i++) {
    const u = le ? breaks[i] : breaks[i] - (width - 1); // the unit this 0x0A byte would be the low byte of
    let nl = u >= offset && u + width <= end && (u - offset) % width === 0;
    for (let k = 1; nl && k < width; k++) if (bytes[le ? u + k : u + width - 1 - k] !== 0) nl = false;
    before[i + 1] = before[i] + (nl ? 1 : 0);
  }
  const map = (line) => 1 + before[Math.min(Math.max(line - 1, 0), breaks.length)];
  map.newlines = before[breaks.length]; // how many decoded newlines this reading has
  return map;
}
// The merge of one raw reading's hits with the wide readings' hits (readings in order, best first). Every raw hit keeps its pattern, fingerprint and place in the list, and is reported
// at the line in the DECODED text where its bytes sit: its raw line mapped through the reading that first holds its key, or through the best reading when none does, and
// through the byte-order mark's reading when the file has a mark that fits it (lineOf, built by scanBytes, states the rule once). No
// pairing by count or by ordinal: an equal-count rule, once tried, and the ordinal before it each named a wrong line in some shape (two cases a review found), because the raw
// and the decoded readings can find different occurrences of one key. A key only a wide reading found is added once, at that reading's line, as before. The count and the
// fingerprint of every raw hit are unchanged.
function mergeWide(raw, readings, keyOf, lineOf) {
  const won = new Map();
  readings.forEach((found, ri) => {
    const byKey = new Map();
    for (const h of found) { const k = keyOf(h); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(h); }
    for (const [k, list] of byKey) if (!won.has(k)) won.set(k, { list, ri });
  });
  // It does not report a decoded occurrence of a key the raw reading also found elsewhere: one line per raw hit, so a second occurrence is named once the first is removed
  // (a design change of its own: reporting it would change the hit count).
  const inRaw = new Set();
  const out = raw.map((h) => {
    const k = keyOf(h);
    inRaw.add(k);
    const w = won.get(k);
    return { ...h, line: lineOf(w ? w.ri : -1, h.line) };
  });
  // Named gap (a review finding): a key only a decoded reading holds keeps that reading's own line, so in a file that mixes byte orders it can name line 1.
  for (const [k, w] of won) if (!inRaw.has(k)) out.push(w.list[0]);
  return out;
}
// Scan a whole blob from its bytes: the UTF-8 reading, as scanText reads it, with the whole NUL-removed second reading only when the rule reads the blob
// as wide text (else its STRAY NUL part); then each decoded reading of wide text, merged in by mergeWide (every hit at the decoded line where its bytes sit). Bytes the rule
// does not read as wide text give exactly the UTF-8 reading; wide text past WIDE_DECODE_MAX_BYTES gives the UTF-8 reading and a
// WIDE_TOO_LARGE hit at line 1. hits: [{ line, pattern, fp }]
export function scanBytes(bytes, file = '') {
  const boxes = keyContainerHits(bytes, file); // a binary key container is judged on the whole file's bytes, whatever else the file reads as
  const wide = wideKinds(bytes).length > 0;
  if (wide && bytes.length > WIDE_DECODE_MAX_BYTES) {
    return [...boxes, ...scanUtf8(bytes, file, false), { line: 1, pattern: WIDE_TOO_LARGE, fp: tooLarge(bytes, file) }];
  }
  const hits = [...boxes, ...scanUtf8(bytes, file, wide || 'stray')];
  if (!wide) return [...hits, ...spelledHits(bytes, file)]; // Not wide text, so its keys are searched in their wide spellings, never decoded
  const layouts = wideLayouts(bytes);
  const breaks = [];
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a) breaks.push(i);
  const maps = new Map(); // one line map per reading, built when a hit first needs it
  const mapOf = (ri) => { if (!maps.has(ri)) maps.set(ri, decodedLineMap(bytes, breaks, layouts[ri])); return maps.get(ri); };
  // Which reading a raw hit's line is mapped through (lineOf, below, is the rule; this says why). A file with a byte-order mark: the mark's reading (a case an outside reviewer found, CodeRabbit on
  // one pull request: the first reading that holds a key can be one the file is not written in, little-endian bytes appended to a big-endian file, and a little-endian reading
  // counts none of its newlines), EXCEPT where the reading that holds the key decodes MORE newlines than the mark's (a case a review named: a mark that lies about the body, or a stray byte
  // after a true mark); then the key's reading names the line. A file with no mark: the reading that first holds the key (a UTF-32 file shifted off its grid by a stray byte is decoded only at its own offset), and for a
  // key no reading holds (a finding of a re-check), of the readings at offset 0 (a file starts on a character), the one that decodes the most newlines (the first of a tie); a
  // reading at another offset can count a 0x0A inside a character as a newline. Named gap: a file with NO mark that mixes byte orders still takes its key's first reading.
  let marked;
  const markReading = () => {
    if (marked !== undefined) return marked;
    const b = bytes;
    const mark = b[0] === 0xff && b[1] === 0xfe && b[2] === 0 && b[3] === 0 ? { width: 4, le: true } : b[0] === 0 && b[1] === 0 && b[2] === 0xfe && b[3] === 0xff ? { width: 4, le: false }
      : b[0] === 0xff && b[1] === 0xfe ? { width: 2, le: true } : b[0] === 0xfe && b[1] === 0xff ? { width: 2, le: false } : null;
    marked = mark ? layouts.findIndex((l) => l.width === mark.width && l.offset === 0 && l.le === mark.le) : -1;
    return marked;
  };
  let best = null;
  const bestAtZero = () => {
    if (best !== null) return best;
    best = 0;
    for (let ri = 1; ri < layouts.length; ri++) if (layouts[ri].offset === 0 && mapOf(ri).newlines > mapOf(best).newlines) best = ri;
    return best;
  };
  // A review finding: the mark's reading is used only where it fits the file at least as well as the reading that holds the key, measured by the newlines each
  // decodes. A mark that lies about the body (a big-endian mark over little-endian text), or a stray byte after a true mark (the body at an odd offset), decodes fewer
  // newlines than the reading that holds the key, and that reading's line stands.
  const lineOf = (ri, line) => {
    const m = markReading();
    if (ri < 0) return mapOf(m >= 0 ? m : bestAtZero())(line);
    return mapOf(m >= 0 && m !== ri && mapOf(m).newlines >= mapOf(ri).newlines ? m : ri)(line);
  };
  return mergeWide(hits, wideTexts(bytes).map((text) => scanText(text, file)), (h) => `${h.pattern} ${h.fp}`, lineOf);
}
// The patch is a --unified=0 stream (scanPatch's contract; the push scan's own `git show --unified=0`): a hunk holds no context line, so its added lines are
// contiguous from the hunk's + line and an added line's number is that line plus its index among them, here and in scanPatchText (a patch with context
// lines is outside the contract and would be numbered from its first context line).
// The wide reading of a patch held as BYTES: the added lines of each hunk are joined back into the byte run they were cut from (git cuts at every
// 0x0A byte, even inside a wide character, and marks a last line with no line break with a "\ No newline" line), and each run the rule reads as
// wide text is decoded and scanned, and its UTF-8 reading scanned again with its NULs removed; a run past WIDE_DECODE_MAX_BYTES gets the
// WIDE_TOO_LARGE hit instead (a new file's run is its whole content, so the fingerprint matches the tree's). A line in a decoded run is numbered
// from the hunk's first line. The committed file (opts.bomOf, a git read) is read once per file, and only for a run of an edited file that holds a
// NUL byte or bytes that are not UTF-8 (its mark, and the key containers of its whole bytes); a plain UTF-8 run takes no read. A file whose mark says it is past WIDE_DECODE_MAX_BYTES gets one WIDE_TOO_LARGE hit, keyed by the SHA-256 of its bytes.
// hits: [{ commit, file, line, pattern, fp }]
function scanPatchWide(bytes, opts) {
  const skip = typeof opts.skipFile === 'function' ? opts.skipFile : null;
  const bomOf = typeof opts.bomOf === 'function' ? opts.bomOf : null;
  const hits = [];
  let commit = '', file = null, start = 0, inHeader = false, run = [], lastAdded = false, fileHunks = 0, wholeFile = false, newFile = false;
  // Each file's committed mark is read once, and only when a run needs it (see flush).
  const marks = new Map();
  const markOf = () => {
    const key = commit + '\0' + file;
    if (!marks.has(key)) marks.set(key, bomOf ? bomOf(commit, file) : { kinds: [] });
    return marks.get(key);
  };
  const flush = () => {
    if (file !== null && run.length) {
      const runBytes = Buffer.from(run.join(''), 'latin1');
      // A key container is judged on a new file's one hunk only ("--- /dev/null", then "@@ -0,0 +1,N @@"): that run is the whole file, so its fingerprint is
      // the tree's. An edit's first hunk is a fragment of the file (with no context lines, an insertion before line 1 is "-0,0" too), and judging it would
      // name a fingerprint no acknowledgement of the whole file matches
      if (wholeFile && fileHunks === 1) for (const h of keyContainerHits(runBytes, file)) hits.push({ commit, file, line: 1, pattern: h.pattern, fp: h.fp });
      // An EDITED file's committed post-image is judged instead (opts.bomOf's `containers`, read once per file) when a run holds a NUL or bytes that are
      // not UTF-8, as a binary file's edit does: a container a commit edited and a later commit removed is found, with the tree's fingerprint for those
      // bytes (a second hunk of the same file repeats the hit, and scanPatch keeps one).
      else if (bomOf && (runBytes.includes(0) || !isUtf8(runBytes))) for (const h of markOf().containers ?? []) hits.push({ commit, file, line: 1, pattern: h.pattern, fp: h.fp });
      // The mark sits on line 1: a run holding line 1 carries it in its own bytes. A wide key always carries NUL bytes (ASCII in UTF-16 or UTF-32 does),
      // so a run with none takes no mark and no git call.
      const mark = (fileHunks === 1 && start === 1) || !runBytes.includes(0) ? { kinds: [] } : markOf();
      if (mark.tooLarge !== undefined) hits.push({ commit, file, line: start, pattern: WIDE_TOO_LARGE, fp: fingerprint(file, WIDE_TOO_LARGE, mark.tooLarge) });
      else if (wideKinds(runBytes, mark.kinds).length && runBytes.length > WIDE_DECODE_MAX_BYTES) hits.push({ commit, file, line: start, pattern: WIDE_TOO_LARGE, fp: tooLarge(runBytes, file) });
      else {
        const decoded = wideTexts(runBytes, mark.kinds);
        const read = decoded.length ? [...decoded.map((text) => scanText(text, file)), scanUtf8(runBytes, file, true)] : [];
        // the same rule as scanBytes. stop, when set, counts from the start of runBytes (the added lines of this run), never from the file: scope says so.
        if (!decoded.length) for (const h of spelledHits(runBytes, file)) hits.push({ commit, file, line: start + h.line - 1, pattern: h.pattern, fp: h.fp, ...(h.stop === undefined ? {} : { stop: h.stop, scope: 'run' }) });
        // With the committed file's line map, a decoded reading's line counts from the decoded line where the hunk starts, and the UTF-8 reading's
        // raw line is mapped as a whole; with none (a run that holds line 1, or a file with no mark) the lines are git's, as before
        const at = (raw) => (mark.lineOf ? mark.lineOf(raw) : raw);
        read.forEach((found, i) => {
          const utf8 = i === read.length - 1;
          for (const h of found) hits.push({ commit, file, line: utf8 ? at(start + h.line - 1) : at(start) + h.line - 1, pattern: h.pattern, fp: h.fp });
        });
      }
    }
    run = [];
  };
  for (const raw of bytes.toString('latin1').split('\n')) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (l.startsWith('\0COMMIT ')) { flush(); commit = l.slice(8).trim(); file = null; inHeader = false; fileHunks = 0; continue; }
    if (l.startsWith('diff --git ') || l.startsWith('diff --cc ')) { flush(); file = null; inHeader = true; fileHunks = 0; newFile = false; continue; }
    if (inHeader && l.startsWith('--- ')) { newFile = dropOneTab(l.slice(4)) === '/dev/null'; continue; }
    if (inHeader && l.startsWith('+++ ')) {
      const p = utf8Path(Buffer.from(dropOneTab(l.slice(4)), 'latin1'));
      file = p === '/dev/null' ? null : unquotePath(p).replace(/^b\//, '');
      if (file !== null && skip && skip(file)) file = null;
      continue;
    }
    if (l.startsWith('@@') && (inHeader || file !== null)) {
      const m = /^@@(@?) -(\d+)(?:,(\d+))? (?:-\d+(?:,\d+)? )?\+(\d+)(?:,\d+)? @@/.exec(l);
      if (m) { flush(); start = Number(m[4]); fileHunks++; wholeFile = newFile && m[1] === '' && m[2] === '0' && m[3] === '0'; inHeader = false; lastAdded = false; continue; }
    }
    if (inHeader) continue;
    // "\ No newline at end of file" after an added line: that line had no break, so the run drops the one it was given
    if (raw.startsWith('\\') && lastAdded && run.length) { run[run.length - 1] = run[run.length - 1].slice(0, -1); continue; }
    lastAdded = raw.startsWith('+') && file !== null;
    if (lastAdded) run.push(raw.slice(1) + '\n');
  }
  flush();
  return hits;
}

// Unquote a C-style quoted path from a diff header. git quotes a name holding special bytes and
// escapes them as backslash-a/b/t/n/v/f/r, backslash-quote, backslash-backslash, or three octal
// digits per BYTE (so one non-ASCII character can be several octal escapes). The result is
// rebuilt as bytes and decoded once as UTF-8, so it equals the name a tree scan sees. Anything that
// is not git's quoting comes back raw: the fingerprint then matches no ack, which is the safe side.
const BACKSLASH = String.fromCharCode(92);
const C_ESCAPES = new Map([['a', 7], ['b', 8], ['t', 9], ['n', 10], ['v', 11], ['f', 12], ['r', 13], ['"', 34], [BACKSLASH, 92]]);
// git ends a `+++` path with ONE TAB when the name holds a space: this drops that one trailing TAB and nothing else (a string compare, not a regular-expression replace).
const dropOneTab = (s) => (s.endsWith('\t') ? s.slice(0, -1) : s);
function unquotePath(p) {
  if (!(p.length >= 2 && p.startsWith('"') && p.endsWith('"'))) return p;
  const s = p.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === BACKSLASH) {
      const oct = /^[0-7]{3}/.exec(s.slice(i + 1, i + 4));
      if (oct) {
        const v = parseInt(oct[0], 8);
        if (v > 255) return p;
        bytes.push(v); i += 4; continue;
      }
      const e = C_ESCAPES.get(s[i + 1]);
      if (e === undefined) return p;
      bytes.push(e); i += 2; continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    for (const x of Buffer.from(ch, 'utf8')) bytes.push(x);
    i += ch.length;
  }
  return utf8Path(Buffer.from(bytes));
}
// A path's bytes as text, or an EPATHBYTES error naming them when they are not UTF-8 (found in a carrier's pull request): decoded, two such paths would become one name, and their
// hits one fingerprint that one acknowledgment clears for both. The caller (the gate's push scan) turns the error into a failure that names the path.
function utf8Path(bytes) {
  const s = bytes.toString('utf8');
  if (Buffer.from(s, 'utf8').equals(bytes)) return s;
  const name = bytes[0] === 0x62 && bytes[1] === 0x2f ? bytes.subarray(2) : bytes; // without the b/ of a diff header
  throw Object.assign(new Error('a path is not valid UTF-8'), { code: 'EPATHBYTES', path: Buffer.from(name) });
}

// The probe for "binary" by content, git's own text-or-binary rule (xdiff buffer_is_binary): a NUL byte among the first 8,000 bytes.
// A caller that skips a file decides "binary" from these bytes, never from the name: see looksBinary and the skipFile note below.
const BINARY_PROBE_BYTES = 8000;
export function looksBinary(bytes) {
  const n = Math.min(bytes.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

// ------------------------------------------------------------ KEY CONTAINERS (binary)
// A private key kept in a binary file has no text marker for a line scanner to find, so the FIRST BYTES of a whole file are read for the
// container's own structure. Four kinds, each judged by its structure, never by a file name:
//   - a DER private key: one SEQUENCE that spans the whole file (its declared length ends at the file's end, or before a few line ends or NUL bytes there), whose first element is
//     the version INTEGER 0 or 1 followed by the next element a key format puts there (PKCS#1 and DSA: an INTEGER; PKCS#8: a SEQUENCE; SEC1:
//     an OCTET STRING), or whose first element is the algorithm SEQUENCE of an ENCRYPTED PKCS#8 key (its OID is PBES2, a PBES1 scheme or a PKCS#12 PBE id).
//     A certificate, a public key or a signature opens with another element, so none of them is read as a key;
//   - a PKCS#12 key store (.p12, .pfx): the same whole-file SEQUENCE, with version INTEGER 3 and then a SEQUENCE;
//   - a Java key store: the JKS magic FE ED FE ED or the JCEKS magic CE CE CE CE, then a version 1 or 2;
//   - an OpenPGP secret key or secret subkey packet (a GnuPG secret keyring, an exported binary secret key): the packet tag 5 or 7 in its old
//     or new header form, a length that fits the file, then a key version 3 to 6.
// A hit is at line 1, and its fingerprint is that of the file and its exact bytes (as WIDE_TOO_LARGE's), so an acknowledgement covers those
// bytes only. LIMITS: a container inside another file (an archive, or a base64 text, but for a PKCS#12 store, which has a pattern of its own), a DER key with more behind its SEQUENCE than DER_PAD_MAX blank bytes (NUL, CR, LF), and the
// containers not listed (a BKS or UBER key store, a keychain database) are not found.
// The smallest key judged: a SEC1 key of a 160-bit curve with the curve's name is 36 bytes, a P-256 key alone is 39. Not judged, stated: a shorter one (a 160-bit key without its curve, a smaller curve).
const KEY_CONTAINER_MIN_BYTES = 36;
// 1.2.840.113549.1.5.x: PBES2 (13) and the PBES1 schemes (1, 3, 4, 6, 10, 11; RFC 8018, appendix A.3); then the PKCS#12 schemes, 1.2.840.113549.1.12.1.x
const ENCRYPTED_PKCS8_OIDS = [...[13, 1, 3, 4, 6, 10, 11].map((n) => [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, n]), [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x01]];
// A DER definite length at b[i]: { len, at } with `at` the first byte after it, or null.
function derLength(b, i) {
  if (i >= b.length) return null;
  if (b[i] < 0x80) return { len: b[i], at: i + 1 };
  const n = b[i] & 0x7f;
  if (n < 1 || n > 3 || i + 1 + n > b.length) return null;
  let len = 0;
  for (let k = 0; k < n; k++) len = len * 256 + b[i + 1 + k];
  return { len, at: i + 1 + n };
}
// 1.2.840.113549.1.7 (PKCS #7 content types), as a DER OID header and value without its last arc
const PKCS7_CONTENT_OID = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07];
// 1.2.840.10045.1 (X9.62 field types), as a DER OID header and value without its last arc: a PKCS#8 key's algorithm never opens with it
const X962_FIELD_OID = [0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x01];
const startsWith = (b, at, bytes) => at + bytes.length <= b.length && bytes.every((x, k) => b[at + k] === x);
// Whether the element at b[i] holds, as its first inner byte, one of the tags `firsts`; true when the bytes end before that byte (a first-bytes read).
function derOpensWith(b, i, ...firsts) {
  const inner = derLength(b, i + 1);
  if (!inner) return i + 1 >= b.length;
  return inner.at >= b.length || firsts.includes(b[inner.at]);
}
// A SEC1 ECPrivateKey after its version: the OCTET STRING at b[i], then (before end) nothing, [0] holding ECParameters (RFC 5480: a named curve's
// OID, an implicit curve's NULL, or a specified curve's SEQUENCE), or [1] holding a BIT STRING.
function sec1Key(b, i, end) {
  const key = derLength(b, i + 1);
  if (!key) return i + 1 >= b.length;
  const after = key.at + key.len;
  if (after >= end) return true;
  if (b[after] === 0xa0) return derOpensWith(b, after, 0x06, 0x05, 0x30);
  if (b[after] === 0xa1) return derOpensWith(b, after, 0x03);
  return false;
}
// size: the whole file's, when it is known, so the outer SEQUENCE must end there, with nothing behind it but blank bytes (a line end an editor put there, padding); first bytes of a file whose size is not known are read without that test.
const DER_PAD_MAX = 512;
const endsFile = (b, end, size) => end === size || (end < size && size - end <= DER_PAD_MAX && b.subarray(end).every((x) => x === 0 || x === 0x0a || x === 0x0d));
function derKind(b, size) {
  if (b[0] !== 0x30) return null;
  // a PKCS#12 store may be written in BER (RFC 7292), with a length left open (0x80): the content ids behind it say what the file is
  const open = b[1] === 0x80, lengthAt = (i) => (b[i] === 0x80 ? { at: i + 1 } : derLength(b, i));
  const outer = lengthAt(1);
  if (!outer || (!open && size !== undefined && !endsFile(b, outer.at + outer.len, size))) return null;
  if (open && !startsWith(b, outer.at, [2, 1, 3])) return null;
  const at = outer.at;
  if (b[at] === 0x02 && b[at + 1] === 0x01) {
    const version = b[at + 2];
    const next = b[at + 3];
    // version 0: PKCS#1 (then the modulus INTEGER) or PKCS#8 (then the algorithm SEQUENCE); version 1: PKCS#1 multi-prime (RFC 8017, then the
    // modulus INTEGER), PKCS#8 v2 (then the algorithm SEQUENCE) or SEC1 (then the key OCTET STRING). An algorithm SEQUENCE opens with its OID: an
    // RFC 3161 timestamp request is SEQUENCE { INTEGER 1, SEQUENCE { SEQUENCE ...} } and is not a key. A SEC1 key (RFC 5915) holds its key and then
    // nothing, [0] parameters or [1] a public key (a BIT STRING): an SNMPv2c message is
    // SEQUENCE { INTEGER 1, OCTET STRING community, a PDU } and is not a key. A first-bytes read that ends before the deciding byte keeps the file.
    if ((version === 0 || version === 1) && next === 0x02) return 'der-private-key';
    // ECParameters with an explicit curve (RFC 3279) is SEQUENCE { INTEGER 1, SEQUENCE { a field type's OID ...} ...}: a public curve, not a key.
    if ((version === 0 || version === 1) && next === 0x30) return derOpensWith(b, at + 3, 0x06) && !startsWith(b, derLength(b, at + 4)?.at ?? b.length, X962_FIELD_OID) ? 'der-private-key' : null;
    if (version === 1 && next === 0x04) return sec1Key(b, at + 3, Math.min(outer.at + outer.len, b.length)) ? 'der-private-key' : null;
    // version 3: a PFX (RFC 7292) only when the authSafe ContentInfo follows, typed id-data or id-signedData (1.2.840.113549.1.7.1 or .2); an
    // SNMPv3 message is SEQUENCE { INTEGER 3, SEQUENCE ... } too, and its SEQUENCE opens with an INTEGER
    if (version === 3 && next === 0x30) {
      const auth = lengthAt(at + 4);
      return auth && startsWith(b, auth.at, PKCS7_CONTENT_OID) && (b[auth.at + PKCS7_CONTENT_OID.length] === 1 || b[auth.at + PKCS7_CONTENT_OID.length] === 2) ? 'pkcs12-key-store' : null;
    }
    return null;
  }
  if (b[at] !== 0x30) return null;
  const alg = derLength(b, at + 1);
  if (!alg || b[alg.at] !== 0x06) return null;
  const oid = derLength(b, alg.at + 1);
  return oid && ENCRYPTED_PKCS8_OIDS.some((o) => startsWith(b, oid.at, o)) ? 'der-private-key' : null;
}
// RFC 9580 section 9.1: RSA (1, 2, 3), Elgamal (16), DSA (17), ECDH (18), ECDSA (19), the retired Elgamal sign-or-encrypt (20), EdDSALegacy (22),
// X25519 (25), X448 (26), Ed25519 (27), Ed448 (28). RFC 9980 section 2.1 adds the post-quantum ones: ML-DSA with EdDSA (30, 31), SLH-DSA (32 to 34) and
// ML-KEM with ECDH (35, 36). Both tables read 2026-12-26.
const PGP_KEY_ALGORITHMS = new Set([1, 2, 3, 16, 17, 18, 19, 20, 22, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 36]);
// size: as for derKind, the packet must fit inside the file.
function pgpKind(b, size) {
  const h = b[0];
  let tag;
  let len;
  let body;
  if ((h & 0xc0) === 0xc0) { // the new header form: the tag in the low six bits, then a one-, two- or five-octet length
    tag = h & 0x3f;
    const o = b[1];
    if (o < 192) { len = o; body = 2; } else if (o < 224) { len = ((o - 192) << 8) + b[2] + 192; body = 3; } else if (o === 255) { len = b.readUInt32BE(2); body = 6; } else return null;
  } else if ((h & 0xc0) === 0x80) { // the old header form: the tag in bits 5 to 2, the length's size in the low two bits (3, an indeterminate length, is refused)
    tag = (h >> 2) & 0x0f;
    const n = [1, 2, 4, 0][h & 3];
    if (!n) return null;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[1 + k];
    body = 1 + n;
  } else return null;
  if ((tag !== 5 && tag !== 7) || len < 12 || body + len > (size ?? Infinity)) return null;
  if (b[body] < 3 || b[body] > 6) return null;
  // the public-key algorithm id follows the version and a 4-byte time (and, in version 3, a 2-byte validity): an id the two tables name, or the bytes
  // end first (a first-bytes read). A key of any other id (a private or experimental one, one registered later) is told by one of two signs every such key has: its time
  // lies between 1991, when PGP came out, and 2038; or its packet ends with the file (endsFile), or another packet's header stands behind it. What has neither is not told: a msgpack
  // array of five reads as the old header of tag 5, and its numbers and its text give no such time and no such end.
  const alg = body + (b[body] === 3 ? 7 : 5), next = b[body + len];
  if (alg >= b.length || PGP_KEY_ALGORITHMS.has(b[alg])) return 'pgp-private-key';
  const dated = b[body + 1] >= 0x28 && b[body + 1] < 0x80, ends = next === undefined || (next >= 0x84 && next !== 0xc0) || endsFile(b, body + len, size); // tag 0 is reserved
  return dated || ends ? 'pgp-private-key' : null;
}
// A Java key store (JKS or JCEKS) whose every entry is a trusted certificate (tag 2) holds nothing secret: a truststore. The walk follows
// sun.security.provider.JavaKeyStore's layout (count; per entry a tag, an alias, a date and, for tag 2, a certificate type (version 2) and its
// bytes) and says so only when every entry is tag 2 and a 20-byte digest ends the file right after the last one. Any other shape, a body it
// cannot read included, is not a truststore, so the store stays reported (fail closed toward finding).
function javaStoreCertsOnly(b, version) {
  const u16 = (i) => (i + 2 <= b.length ? b.readUInt16BE(i) : -1);
  const u32 = (i) => (i + 4 <= b.length ? b.readUInt32BE(i) : -1);
  const count = u32(8);
  let i = 12;
  for (let e = 0; e < count; e++) {
    if (u32(i) !== 2) return false;
    const alias = u16(i + 4);
    if (alias < 0) return false;
    i += 4 + 2 + alias + 8;
    if (version === 2) {
      const type = u16(i);
      if (type < 0) return false;
      i += 2 + type;
    }
    const len = u32(i);
    if (len < 0 || i + 4 + len > b.length) return false;
    i += 4 + len;
  }
  return count >= 0 && i + 20 === b.length;
}
function containerKind(b, size) {
  if (!b || b.length < 8 || size < KEY_CONTAINER_MIN_BYTES) return null;
  if (startsWith(b, 0, [0xfe, 0xed, 0xfe, 0xed]) || startsWith(b, 0, [0xce, 0xce, 0xce, 0xce])) {
    if (!(b[4] === 0 && b[5] === 0 && b[6] === 0 && (b[7] === 1 || b[7] === 2))) return null;
    return b.length === size && javaStoreCertsOnly(b, b[7]) ? null : 'java-key-store';
  }
  return derKind(b, size) ?? pgpKind(b, size);
}
// The key containers a whole file holds: [{ line: 1, pattern, fp }], or none.
export function keyContainerHits(bytes, file = '') {
  const kind = containerKind(bytes, bytes.length);
  return kind ? [{ line: 1, pattern: kind, fp: fingerprint(file, kind, createHash('sha256').update(bytes).digest('hex')) }] : [];
}
// Whether a file's FIRST bytes open a key container, for a caller that reads only a prefix before deciding to hold a file (the gate's probe):
// true keeps the file for a whole read, where keyContainerHits judges it. size: the whole file's, for a caller that knows it: a container that does not fit it is none.
export function keyContainerAt(prefix, size = undefined) {
  return containerKind(prefix, size) !== null;
}

// Scan the ADDED lines of a `git log -p --unified=0` patch stream whose commits are introduced by
// a line `\0COMMIT <sha>` (the caller's --format). hits: [{ commit, file, line, pattern, fp }]
// opts.skipFile(path) -> true skips that file's added lines: the ONLY way a path escapes the scan,
// and the caller's explicit choice (e.g. a path it knows is a genuine binary). A skip decided by a NAME alone is a hole: a text file
// named like a binary carries its secrets past the scan. Decide "binary" from the content, with looksBinary above.
// A patch held as BYTES (the caller's git(args, { buffer: true }) returned a Buffer) is also read as wide text, hunk by hunk; a patch held as a
// string is read as it always was. opts.bomOf(commit, file) gives a file's committed mark ({ kinds } or { tooLarge }, each with `containers`, the key containers of the whole committed file; scanPushed supplies it). opts.treeHits(commit, file) gives scanBytes of the whole committed file, for markerFingerprints and for the members of a JWK. The wide reading adds only a key (by commit, file, pattern and fingerprint) the UTF-8 reading did not find.
export function scanPatch(patch, opts = {}) {
  const named = [];
  const read = (nulDrop) => (text) => scanPatchText(text, opts, nulDrop, named);
  const byBytes = Buffer.isBuffer(patch);
  const hits = (byBytes ? readKeepingBytes(patch, read('stray')) : read(true)(String(patch))).map(({ value, ...h }) => ({ ...h, fp: fingerprint(h.file, h.pattern, value) }));
  const wide = byBytes ? scanPatchWide(patch, opts) : [];
  markerFingerprints([...hits, ...wide], opts.treeHits);
  const key = (h) => `${h.commit} ${h.file} ${h.pattern} ${h.fp}`;
  const seen = new Set(hits.map(key));
  // A JWK member is judged by its object, and a hunk holds only the lines that changed: a "k" that is replaced alone stands without its "kty". So a hunk that
  // adds a member's name is read in the whole committed file too, and takes that file's hits on the hunk's own lines, with the tree's fingerprint. So is one that adds a
  // GnuPG key's name alone on its line, or a minisign or signify key's comment line: the key under it can be lines the commit left unchanged. The file's hits are sorted by line once, not gone through for each hunk.
  const files = new Map();
  if (typeof opts.treeHits === 'function') for (const { commit, file, from, to, nul } of named) {
    const spec = `${commit} ${file}`;
    if (!files.has(spec)) files.set(spec, { lines: Map.groupBy(opts.treeHits(commit, file).filter((t) => NAMED_KEYS.has(t.pattern)), (t) => t.line), lineOf: null });
    const f = files.get(spec);
    if (nul && byBytes && !f.lineOf) { const mark = typeof opts.bomOf === 'function' ? opts.bomOf(commit, file) : {}; f.lineOf = mark.lineOf ?? mark.wideLineOf?.() ?? ((line) => line); }
    const at = nul && f.lineOf ? f.lineOf : (line) => line; // in wide text a hunk's line is git's, and the file's hits stand at the decoded line
    const lines = new Set();
    for (let line = at(from), last = at(to - 1); line <= last; line++) lines.add(line);
    if (nul) for (let line = from; line < to; line++) lines.add(line); // the map is that of text that begins with the file: text behind a stray byte or two has git's own lines
    for (const line of lines) for (const t of f.lines.get(line) ?? []) {
      const h = { commit, file, line, pattern: t.pattern, fp: t.fp };
      if (!seen.has(key(h))) { seen.add(key(h)); hits.push(h); }
    }
  }
  for (const h of wide) if (!seen.has(key(h))) { seen.add(key(h)); hits.push(h); }
  return hits;
}
// A marker's fingerprint covers the body under it, and a hunk can add the marker alone (a header put above a body the commit left unchanged), so the push
// would name another fingerprint than the tree. So each marker hit is asked for in its own place (line and pattern) in the committed file: one whose
// fingerprint is listed there keeps it, and then the others take what is left there, in order. What one hit has no other takes, or one of the two would be dropped as seen: so
// the hits are ALL the push has, of both its readings, and a fingerprint is given no more often than the file lists it. Where nothing is left, a hit read before in that
// place under the same fingerprint gives its answer; any other keeps its own, which an acknowledgement of the tree's does not clear.
function markerFingerprints(hits, treeHits) {
  if (typeof treeHits !== 'function') return;
  const files = new Map(); // a committed file: { places, free }: its markers' fingerprints by place, in order, and how often it lists each, less the hits that have it
  const others = [];
  const less = (map, fp) => map.set(fp, (map.get(fp) ?? 0) - 1);
  for (const h of hits) {
    if (!MARKERS.has(h.pattern) && h.pattern !== 'signify-secret-key') continue;
    const file = `${h.commit} ${h.file}`;
    if (!files.has(file)) {
      const places = new Map(), free = new Map();
      for (const { line, pattern, fp } of treeHits(h.commit, h.file)) {
        const at = `${line} ${pattern}`;
        if (!places.has(at)) places.set(at, { fps: [], left: new Map(), next: 0, took: new Map() });
        const { fps, left } = places.get(at);
        fps.push(fp);
        for (const map of [left, free]) map.set(fp, (map.get(fp) ?? 0) + 1);
      }
      files.set(file, { places, free });
    }
    const { places, free } = files.get(file);
    const place = places.get(`${h.line} ${h.pattern}`);
    if (place && !(place.left.get(h.fp) > 0)) { others.push([h, place, free]); continue; }
    if (place) less(place.left, h.fp);
    less(free, h.fp);
  }
  for (const [h, place, free] of others) {
    const { fps, left, took } = place;
    while (place.next < fps.length && !(left.get(fps[place.next]) > 0 && free.get(fps[place.next]) > 0)) place.next++;
    const own = h.fp;
    h.fp = fps[place.next] ?? took.get(own) ?? own;
    if (place.next === fps.length) continue;
    took.set(own, h.fp);
    less(left, h.fp);
    less(free, h.fp);
  }
}
// nulDrop: the NUL-removed second reading of each added line; on for a patch held as a string (its bytes are gone, so the wide-text rule cannot
// run), 'stray' for the UTF-8 reading of a patch held as bytes (scanPatchWide runs it whole on the hunks the rule reads as wide text). Its hits still hold
// their values: scanPatch, its one caller, turns each into a fingerprint.
// It takes no line that did not change: the patch is a --unified=0 stream (scanPatch's contract), and one with context lines loses them here. named: gets each
// hunk that adds a line with the name of a JWK member or of a GnuPG key, or a minisign or signify key's comment line, { commit, file, from, to, nul }, its lines from `from` to before `to`; nul: it holds a NUL, so the
// name was looked for in the lines without their NULs too (wide text).
const NAMED_KEYS = new Set(['jwk-private-key', 'gnupg-private-key', 'signify-secret-key']); // the patterns of those names
const namesKey = (l) => JWK_NAME.test(l) || JWK_HELD.test(l) || GNUPG_SPLIT.test(l) || SIGNIFY_NAMES.test(l);
function scanPatchText(patch, opts, nulDrop, named) {
  const skip = typeof opts.skipFile === 'function' ? opts.skipFile : null;
  const hits = [];
  // inHeader: a `+++ ` line is a file header only between `diff --git` and the first `@@`. Inside
  // a hunk, an ADDED line whose content starts with "++ " reads as `+++ ` too, and must be scanned.
  // run: the added lines of the current hunk, read as one text when it ends
  let commit = '', file = null, start = 0, inHeader = false, run = [];
  const flush = () => {
    if (run.length) for (const h of readText(run, file, nulDrop)) hits.push({ commit, file, line: start + h.i, pattern: h.pattern, value: h.value });
    const nul = run.some((l) => l.includes(NUL));
    if (run.some((l) => namesKey(l) || (nul && namesKey(withoutNul(l))))) named.push({ commit, file, from: start, to: start + run.length, nul });
    run = [];
  };
  for (const raw of patch.split('\n')) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (l.startsWith('\0COMMIT ')) { flush(); commit = l.slice(8).trim(); file = null; inHeader = false; continue; }
    if (l.startsWith('diff --git ') || l.startsWith('diff --cc ')) { flush(); file = null; inHeader = true; continue; }
    if (inHeader && l.startsWith('+++ ')) {
      // git ends a `+++` path with ONE TAB when the name holds a space, quoted or not (git 2.56.0). An unquoted name never holds a
      // raw TAB (git writes it as \t), so that one trailing TAB is the separator and never part of the name.
      const p = dropOneTab(l.slice(4));
      file = p === '/dev/null' ? null : unquotePath(p).replace(/^b\//, '');
      if (file !== null && skip && skip(file)) file = null;
      continue;
    }
    if (l.startsWith('@@') && (inHeader || file !== null)) {
      const m = /^@@@? -\d+(?:,\d+)? (?:-\d+(?:,\d+)? )?\+(\d+)(?:,\d+)? @@/.exec(l);
      if (m) { flush(); start = Number(m[1]); inHeader = false; continue; }
    }
    if (inHeader) continue;
    if (raw.startsWith('+') && file !== null) run.push(raw.slice(1));
  }
  flush();
  return hits;
}

// ------------------------------------------------------------ PUSHED RANGE
const ZERO = /^0+$/;
const SHA = /^[0-9a-f]{40,64}$/i;

// Parse pre-push stdin: "<local ref> <local sha> <remote ref> <remote sha>" per line.
// Throws on a malformed line: a range that cannot be read must fail the gate, never pass it.
export function parsePushRefs(stdinText) {
  const refs = [];
  for (const l of String(stdinText).split(/\r?\n/)) {
    if (!l.trim()) continue;
    const f = l.trim().split(/\s+/);
    if (f.length !== 4 || !SHA.test(f[1]) || !SHA.test(f[3])) throw new Error('malformed pre-push ref line');
    refs.push({ localRef: f[0], localSha: f[1], remoteRef: f[2], remoteSha: f[3] });
  }
  return refs;
}

// Every git call that reads a pushed object takes these first. A replace ref (git replace) changes a commit's parents, tree or message
// for every reader that honours it, so the range, the objects and the text must all be read with replace refs off.
export const NO_REPLACE = ['-c', 'core.useReplaceRefs=false'];

// Whether this clone holds a commit. The scanner and the gate's name rule read one pushed range through this one test. git ends 1 for an object it does not have; any other end (killed,
// out of time, a damaged object: 128) is no answer, and is thrown, because a commit read as absent changes the range.
export function holdsCommit(git) {
  return (sha) => { try { git([...NO_REPLACE, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`]); return true; } catch (e) { if (e && e.status === 1) return false; throw e; } };
}

// The rev-list arguments for one pushed ref, or null for a deletion (nothing is pushed).
// A brand-new remote branch (remote sha all zeros), or a remote sha this clone does not hold,
// scans every commit not already on a remote-tracking ref: the PUSH remote's own tracking refs
// when the caller names it. A push to a bare URL names no remote and has no tracking refs of its
// own, so bareUrl scans the WHOLE range instead: every commit the push sends. Its cost is the full
// history of a new branch pushed to a new URL, a rare event. With neither a name nor bareUrl (a
// run by hand), every remote's tracking refs count. A commit held only by some OTHER remote is not
// on the push remote, so naming it matters.
export function rangeArgs(ref, hasCommit, remote = null, bareUrl = false) {
  if (ZERO.test(ref.localSha)) return null;
  if (ZERO.test(ref.remoteSha) || !hasCommit(ref.remoteSha)) {
    if (bareUrl) return [ref.localSha];
    return [ref.localSha, '--not', remote ? `--remotes=${remote}` : '--remotes'];
  }
  return [`${ref.remoteSha}..${ref.localSha}`];
}

// A remote name reaches rev-list as a glob pattern, so it must hold no glob or whitespace
// character, and cannot open with `-`. git's own refname rules already forbid all of these.
function checkRemote(r) {
  if (typeof r !== 'string' || !/^[^\s*?[\-][^\s*?[]*$/.test(r) || r.includes(BACKSLASH)) throw new TypeError('invalid remote name');
  return r;
}

// Messages carry keys too (`git commit -m "... <token>"`). Their hits have no file; the label
// below stands in for one in the fingerprint and holds a NUL, which no path can, so a message
// acknowledgment can never match a file of the same name.
const NUL = String.fromCharCode(0);
const MESSAGE_LABEL = { message: `${NUL}commit-message`, tag: `${NUL}tag-message` };

// An annotated tag may point at ANOTHER tag, and the chain still peels to a commit, so the
// non-commit guard passes it. Every tag object on the chain is read, outer first, so no tag message
// goes unscanned. The walk is bounded: at most MAX_TAG_DEPTH tag objects. Real chains are one or
// two deep, so 16 is far past any use and still a handful of git calls. A longer chain, a tag
// object met twice (git's content hashing cannot make one, so this is a guard, not an expected
// path) and a tag object whose headers cannot be read all throw code 'ETAGCHAIN': a message that
// was not read is not a message that was clean, and the caller must turn the error into a failure.
export const MAX_TAG_DEPTH = 16;
function tagChain(sha, git) {
  const chain = [];
  const seen = new Set();
  for (let cur = sha; ; ) {
    if (seen.has(cur) || chain.length >= MAX_TAG_DEPTH) {
      const e = new Error('a pushed tag chain is too deep or repeats, so it was not fully read');
      e.code = 'ETAGCHAIN';
      throw e;
    }
    seen.add(cur);
    const text = git([...NO_REPLACE, 'cat-file', 'tag', cur]);
    chain.push({ sha: cur, text });
    const head = text.split(/\r?\n\r?\n/, 1)[0];
    const obj = /^object ([0-9a-f]{40,64})$/m.exec(head);
    const type = /^type (\S+)$/m.exec(head);
    if (!obj || !type) {
      const e = new Error('a pushed tag object has no readable object and type headers');
      e.code = 'ETAGCHAIN';
      throw e;
    }
    if (type[1] !== 'tag') return chain;
    cur = obj[1];
  }
}

// Scan everything being pushed. git(args) -> stdout is injected by the caller and must THROW when
// git fails. opts: { remote, bareUrl, skipFile } (see rangeArgs and scanPatch).
//
// Per commit: the ADDED lines of its diff, with --text so a file git would call binary (a NUL
// byte, a -diff attribute) is still read; and its full message (%B), fetched separately so a
// message can never confuse the patch parser. Per pushed annotated tag: every tag message on its
// chain, outer first (a tag may point at another tag; see tagChain).
//
// Returns { refs, commits, tags, hits }. `tags` counts the tag objects read, per pushed ref, so a
// tag object shared by two pushed chains is counted once for each. EVERY hit names the pushed ref
// it was found under (refSha = that ref's local sha), and a commit reached by two refs yields its
// hits once per ref: the caller decides acknowledgments PER REF, from what that ref itself carries.
// kind is 'diff', 'message' or 'tag'; file is null for the last two. Every error propagates: the
// caller turns it into a FAIL, because a scan that could not run has not passed. A pushed ref that
// is not a commit throws code 'ENONCOMMIT' with refs: [{ ref, sha, type }], so a caller that knows
// the code can name each ref, and one that does not still fails.
export function scanPushed(stdinText, git, opts = {}) {
  const refs = parsePushRefs(stdinText);
  const remote = opts.remote === undefined || opts.remote === null || opts.remote === '' ? null : checkRemote(opts.remote);
  const bareUrl = opts.bareUrl === true;
  const hasCommit = holdsCommit(git);
  // The committed file's mark (its byte-order mark): a patch's zero-context hunk does not carry a mark on an unchanged line 1. Read once per file, and
  // only for a run of an edited file that holds a NUL byte or bytes that are not UTF-8 (see scanPatchWide; the same read gives the key containers of
  // the whole committed file): one git call, cat-file blob, which returns the whole blob (git has no head
  // read), so a blob past the caller's git buffer throws and the scan fails. A marked blob past WIDE_DECODE_MAX_BYTES is not decoded: it gets the
  // fail-closed WIDE_TOO_LARGE hit, keyed by the SHA-256 of its bytes, the tree scan's key for the same file (before that change, its git blob id, a second fingerprint
  // for one file). An unmarked blob past the bound passes on its bytes, as the tree scan passes it.
  const bomOf = (commit, file) => {
    const spec = `${commit}:${file}`;
    const head = git([...NO_REPLACE, 'cat-file', 'blob', spec], { buffer: true });
    if (!Buffer.isBuffer(head)) { const e = new Error('the committed file could not be read as bytes'); e.code = 'EBOMREAD'; throw e; }
    const kinds = bomKinds(head);
    const containers = keyContainerHits(head, file);
    if (kinds.length && head.length > WIDE_DECODE_MAX_BYTES) return { tooLarge: createHash('sha256').update(head).digest('hex'), containers }; // The tree scan's key for the same bytes
    const breaksOf = () => { const breaks = []; for (let i = head.indexOf(0x0a); i >= 0; i = head.indexOf(0x0a, i + 1)) breaks.push(i); return breaks; };
    // no mark: the line map of the reading scanBytes takes for such a file, the one from its first byte that decodes the most newlines
    if (!kinds.length) return { kinds, containers, wideLineOf: () => { const breaks = breaksOf(); return wideLayouts(head).filter((l) => l.offset === 0).map((l) => decodedLineMap(head, breaks, l)).reduce((a, b) => (a && a.newlines >= b.newlines ? a : b), null); } };
    // A hunk's start is git's line number, which counts every 0x0A byte, one inside a wide character too, so it can sit past the decoded line a reader
    // sees. The mark gives the file's layout; its line map turns a raw line of the committed file into the decoded line where its bytes sit (as scanBytes maps a raw hit).
    return { kinds, containers, lineOf: decodedLineMap(head, breaksOf(), { width: kinds[0] === 'utf32' ? 4 : 2, offset: 0, le: head[0] === 0xff }) };
  };
  // The whole committed file's own hits, for markerFingerprints and for the members of a JWK: one git call per file that holds a marker hit or adds a line with a member's name.
  const trees = new Map();
  const treeHits = (commit, file) => {
    const spec = `${commit}:${file}`;
    if (!trees.has(spec)) {
      const blob = git([...NO_REPLACE, 'cat-file', 'blob', spec], { buffer: true });
      trees.set(spec, Buffer.isBuffer(blob) ? scanBytes(blob, file) : scanText(blob, file));
    }
    return trees.get(spec);
  };
  // FAIL CLOSED on a pushed object that is not a commit. `rev-list` returns NOTHING, with no error,
  // for a blob, a tree, or a tag of either, so a range scan would pass it unread
  // (`git tag x $(git hash-object -w secrets.env)` then a push). Every such ref is named in one
  // error; the caller must turn it into a failure. A branch, and a tag of a commit, peel to a
  // commit and pass through unchanged.
  const notCommits = [];
  for (const ref of refs) {
    if (ZERO.test(ref.localSha)) continue;
    const type = git([...NO_REPLACE, 'cat-file', '-t', `${ref.localSha}^{}`]).trim();
    if (type !== 'commit') notCommits.push({ ref: ref.localRef, sha: ref.localSha, type });
  }
  if (notCommits.length) {
    const e = new Error('a pushed ref is not a commit');
    e.code = 'ENONCOMMIT';
    e.refs = notCommits;
    throw e;
  }
  const ranges = [];
  const shas = new Set();
  for (const ref of refs) {
    const args = rangeArgs(ref, hasCommit, remote, bareUrl);
    if (!args) continue;
    const list = git([...NO_REPLACE, 'rev-list', ...args]).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const s of list) shas.add(s);
    ranges.push({ ref, list });
  }
  const bySha = new Map();
  for (const sha of shas) {
    // asked for as bytes, so wide text in it can be decoded; a caller whose git() returns a string still gets the UTF-8 reading
    // The patch's shape is pinned by options, which beat the pusher's own git configuration: log.showRoot=false would hide a root commit's
    // added lines (--root); diff.srcPrefix, diff.dstPrefix, diff.noprefix and diff.mnemonicPrefix would change the prefixes the parser strips
    // (--src-prefix, --dst-prefix); diff.relative would shorten the paths from a subfolder (-c diff.relative=false). The message is pinned to UTF-8
    // (--encoding) against i18n.logOutputEncoding. A replace ref (git replace) would show another commit in place of the pushed one, so every git
    // call on a pushed object pins it (NO_REPLACE); diff.interHunkContext would merge hunks and move a line number, so the patch pins --inter-hunk-context=0.
    const patch = git(['-c', 'core.quotepath=off', '-c', 'diff.relative=false', '-c', 'core.useReplaceRefs=false', 'show', '--root', '--src-prefix=a/',
      '--dst-prefix=b/', '--inter-hunk-context=0', '--format=%x00COMMIT %H', '--unified=0', '--text', '--no-color', '--no-ext-diff', '--no-textconv',
      '--diff-merges=first-parent', sha],
    { buffer: true });
    const found = scanPatch(patch, { ...opts, bomOf, treeHits }).map((h) => ({ ...h, kind: 'diff' }));
    for (const h of scanText(git(['-c', 'core.useReplaceRefs=false', 'show', '-s', '--encoding=UTF-8', '--format=%B', sha]), MESSAGE_LABEL.message)) {
      found.push({ commit: sha, file: null, line: h.line, pattern: h.pattern, fp: h.fp, kind: 'message' });
    }
    bySha.set(sha, found);
  }
  const hits = [];
  let tags = 0;
  for (const { ref, list } of ranges) {
    for (const sha of list) for (const h of bySha.get(sha)) hits.push({ refSha: ref.localSha, ...h });
    if (ref.remoteSha !== ref.localSha && git([...NO_REPLACE, 'cat-file', '-t', ref.localSha]).trim() === 'tag') {
      for (const t of tagChain(ref.localSha, git)) {
        tags++;
        for (const h of scanText(t.text, MESSAGE_LABEL.tag)) {
          hits.push({ refSha: ref.localSha, commit: t.sha, file: null, line: h.line, pattern: h.pattern, fp: h.fp, kind: 'tag' });
        }
      }
    }
  }
  return { refs: refs.length, commits: shas.size, tags, hits };
}
