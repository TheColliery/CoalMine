// git-env-census.pins.mjs -- this room's PINS for the canon git-spawn census (scripts/lib/git-env-census.mjs). ONE home, read by the room test
// (git-env-census.room.test.mjs) and by verify.mjs, so the gate and the test can never disagree about what is exempt.
// A pin is { rel, blob, why }: the file at `rel` is exempt ONLY while its content hashes to `blob` (git hash-object), so one edited byte or one re-sync
// makes the file a finding again ("re-derive") and the exemption cannot outlive its reason. Each `why` quotes the finding it answers.
// A second export, ASYNC_GIT_PINS, takes the same { rel, blob, why } rows for the room's MEDIUM-1 rule only (git-env-census.room.test.mjs), never the census or verify.mjs.
// The row is a byte-equal org carrier, never edited here; the finding went upward in the 09a return. The second row (scripts/secret-scan.test.mjs) came out at 09b: a canon test builds every child env from named keys, which the census reads whole.
export const ROOM_PINS = [
  {
    rel: 'scripts/secret-gate.mjs',
    blob: 'b91dc4bcfcaba12c9822b3bbe0e6aaf6d9ba24fb',
    why: "The pin follows the canon re-copy of this file from .github 1af0733 (its git spawns are re-read at INSPECT; the blob moved from 856956a1 to 6b452f2f at f1c9a4d, and from 6b452f2f to 4bf97717 at 1af0733; and from 4bf97717 to 175f0a52 at 609d86b, and from 175f0a52 to 33e8a4ae at a7161df, and from 33e8a4ae to 0dd7e4e1 at 03438a1, and from 0dd7e4e1 to 719f7667 at 78c53e6, and from 719f7667 to 2800aab98129 at .github 90c1933, and from 2800aab98129 to 7334d8d34d05 at .github 1c7a36a, and from 7334d8d34d05 to 235bf5b5b4df at .github ea92a58, and from 235bf5b5b4df to 8a10f8625de4 at .github 1a5a941, and from 8a10f8625de4 to 675818d00324 at .github 3973e88, and from 675818d00324 to b91dc4bcfcab at .github 84b6f393). The canon gate (published-code template) builds its git env as a FILTER of process.env that keeps GIT_INDEX_FILE and GIT_CEILING_DIRECTORIES (commit mode must read the index a hook names), which the canon census refuses at its execFileSync spawn `gitIn` (line 108 at .github 84b6f393, reported as \"execFileSync('git', ...) env: holds process.env without gitEnv() -- ambient GIT_* reaches the child\"); its async `readBlobs` spawn (cat-file --batch, line 162) is one the census does not read at all, which the ASYNC_GIT_PINS row below covers. The canon ships no pins, so each room that carries the gate pins it here.",
  },
  {
    rel: 'scripts/lib/link-check.mjs',
    blob: 'a60133da77e88f755570459f714111c14f222bf7',
    why: "A canon copy (.github 84b6f393, published-code template) that asks git which files are tracked. Its one git spawn (line 230, reported as \"spawnSync('git', ...) env: holds process.env without gitEnv() -- ambient GIT_* reaches the child\") hands git a copy of process.env with every GIT_* name filtered out, in any case, and sets LC_ALL and LANGUAGE: no ambient GIT_* reaches the child, and the census cannot read a filter.",
  },
];

// The room's MEDIUM-1 rule (async or shell git spawns) reads these rows, and nothing else does: the census and verify.mjs count ROOM_PINS only.
export const ASYNC_GIT_PINS = [
  {
    rel: 'scripts/secret-gate.mjs',
    blob: 'b91dc4bcfcaba12c9822b3bbe0e6aaf6d9ba24fb',
    why: "Its one async git spawn (cat-file --batch, streamed on stdin, line 108, read at 1c7a36a, from 0dd7e4e1 to 719f7667 at 78c53e6, from 719f7667 to 2800aab98129 at .github 90c1933, from 2800aab98129 to 7334d8d34d05 at .github 1c7a36a, and from 7334d8d34d05 to 235bf5b5b4df at .github ea92a58, and from 235bf5b5b4df to 8a10f8625de4 at .github 1a5a941; at 1a5a941 the spawn sits at line 131, and from 8a10f8625de4 to 675818d00324 at .github 3973e88 it still sits at line 131, and from 675818d00324 to b91dc4bcfcab at .github 84b6f393 it sits at line 162) passes gitEnv(), the canon's own filter of process.env that keeps GIT_INDEX_FILE and GIT_CEILING_DIRECTORIES; the canon census reads only spawnSync and execFileSync, so this spawn is unseen by it.",
  },
  {
    rel: 'scripts/secret-gate.test.mjs',
    blob: '3d1e5c3480ad781295a63ba24cadbce1764ab03d',
    why: "Its two async git spawns (hash-object -w --stdin, at lines 429 and 801, read at 1c7a36a, from 77eeb126 to 18842d60 at 78c53e6, from 18842d60 to f98cfc8a3fae at .github 90c1933, from f98cfc8a3fae to c99cabd2c18e at .github 1c7a36a, and from c99cabd2c18e to bcd5ce799c8d at .github ea92a58, and from bcd5ce799c8d to 236decad30dd at .github 1a5a941, and from 236decad30dd to bfc2eb4dcd5d at .github 3973e88; at 3973e88 the spawns sit at lines 430 and 812, and from bfc2eb4dcd5d to 287db943 at .github 7adddb7 they sit at lines 436 and 818, and from 287db943 to 3d1e5c3480ad at .github 84b6f393 they sit at lines 585 and 1118) each pass the test's own gitEnv(), an environment built from named keys only (no copy of process.env; GIT_CONFIG_NOSYSTEM and GIT_CEILING_DIRECTORIES are its only GIT_ names); the canon census reads only spawnSync and execFileSync, so this spawn is unseen by it.",
  },
];
