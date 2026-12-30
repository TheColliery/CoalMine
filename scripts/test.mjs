#!/usr/bin/env node
// CoalMine test runner — the canonical node-test gate. Enumerates EVERY node test
// file explicitly and FAILS LOUD on drift in BOTH directions:
//   listed-but-missing — `node --test` silently ignores missing file args (and on
//     Node 24 a missing arg alongside a present one is reinterpreted as a
//     zero-match name filter → the run exits 0 with the test silently dropped);
//   on-disk-but-unlisted — an orphan *.test.mjs would silently never run.
// The local pre-commit/pre-push hooks already guard with `[ -f "$t" ]`; CI passed
// the raw list unguarded, so a renamed/deleted test could green the main gate.
// This is the single guarded source both CI and the hooks can call. Fail-loud CLI
// (not a hook) — mirrors CoalTipple's scripts/test.mjs.
//
// PowerShell parity tests (scripts/lib/*.test.ps1) are run separately by the caller
// (a `pwsh` step in ci.yml / the hooks) — a cross-language runner is out of scope here.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The complete node suite — keep in sync when adding a test (the orphan check
// below fails the gate if you forget).
const TESTS = [
  'scripts/lib/render.test.mjs',
  'scripts/lib/shipped-labels.test.mjs',
  // 15b5b: render.test.mjs split at its seams (the 14 tests that spawn the real verify.mjs went to these two) so no file nears node 22's per-file clock.
  'scripts/lib/verify-wiring.test.mjs',
  'scripts/lib/verify-pointers.test.mjs',
  // 17e BUILD 2: verify-pointers split again (the git half: FIX 2 pair + git-unavailable) after it crossed node 22's per-file 120 s clock on CI.
  'scripts/lib/verify-pointers-git.test.mjs',
  // 16e item 4 (CWK2-041): removeTree, the retrying teardown of a fixture a killed git child can hold (test-sandbox.mjs), proven with a child that holds the tree as its cwd.
  'scripts/lib/remove-tree.test.mjs',
  // 16f (CWK2-044): the autoFixMode clamp and its emitted line (row 17) and the bounded marker append (row 18).
  'scripts/lib/autofix-clamp.test.mjs',
  'scripts/lib/marker-append-bound.test.mjs',
  // 16f part B: the canon's front-door-links engine test (adopted by blob from .github templates/published-code).
  'scripts/front-door-links.test.mjs',
  // 17a (CWK2-042): the project-write folder pin (writeRepoFile / mkdirRepoParents), the write twin of folder-pin.test.mjs.
  'scripts/lib/write-folder-pin.test.mjs',
  'scripts/lib/hooks.test.mjs',
  // the Stop hook asks once per batch of edits; a stamp dated later than now is no stamp.
  'scripts/lib/scan-every-edit.test.mjs',
  'scripts/lib/scan-exclude-scope.test.mjs',
  // 63m6 part B: the session-end report and the session-start folder note print names as JSON strings, and the autoFixMode line is always present.
  'scripts/lib/hook-output-quoting.test.mjs',
  'scripts/lib/config-line.test.mjs',
  // T-55m1-1: a global-only on/off or mode value is read in any letter case; a typo reads quiet (Node copies; the PS twins run in their own suites).
  'scripts/lib/global-enum.test.mjs',
  // The project-folder walk: real hooks and configure.mjs (config-root-walk), the owner reads (project-root-owner, CJS), and the PowerShell walk against the Node walk (project-root-ps).
  'scripts/lib/config-root-walk.test.mjs',
  'scripts/lib/project-root-owner.test.js',
  'scripts/lib/project-root-ps.test.mjs',
  'scripts/lib/home-root-walk.test.mjs',
  'scripts/lib/home-absolute.test.mjs',
  'scripts/lib/verify-cwd.test.mjs',
  // c98 (CW-055): does the Antigravity route's Stop hook reach a sweep that removes the stale conductor markers? Witness, with a Claude Code control.
  'scripts/lib/ag-marker-sweep.test.mjs',
  // 29l (a): the Stop hook sweeps its markers folder only when the folder passes the owner, type and mode checks.
  'scripts/lib/stop-sweep-folder.test.mjs',
  'scripts/lib/install.test.mjs',
  'scripts/lib/configure.test.mjs',
  // 63m6 CW-195: --scan-exclude is read from the global config only, so configure.mjs needs --global for it and writes nothing without it.
  'scripts/lib/configure-global-only.test.mjs',
  // the one strict text decoder the hooks and the scripts share; its every row is pinned here.
  'scripts/lib/read-text.test.mjs',
  // a user's text file that is not plain UTF-8 is refused by name or kept as its bytes, never written back changed.
  'scripts/lib/text-forms-writeback.test.mjs',
  'scripts/lib/regions.test.mjs',
  'scripts/lib/consistency.test.mjs',
  // CWK-142: the consistency CLI's --base / cwd / fail-loud / usage surface, spawned against temp fixtures.
  'scripts/lib/consistency-cli.test.mjs',
  'scripts/lib/jsonc.test.mjs',
  'scripts/lib/conductor-update.test.mjs',
  'scripts/lib/conductor-config-path.test.mjs',
  'scripts/lib/desc-cap.test.mjs',
  'scripts/lib/dist-changelog.test.mjs',
  'scripts/lib/config-keys.test.mjs',
  'scripts/lib/pointer-check.test.mjs',
  'scripts/lib/config-paths.test.mjs',
  'scripts/lib/claude-ai-trim.test.mjs',
  'scripts/lib/build-claude-ai-zips.test.mjs',
  // 29ap (CWK2-114): the canon's build-claude-ai-zips test, re-copied by blob from .github (templates/overlay-coal-skill).
  'scripts/build-claude-ai-zips.test.mjs',
  'scripts/lib/publish-release.test.mjs',
  'scripts/lib/link-check.test.mjs',
  'scripts/lib/repo-fs.test.mjs',
  'scripts/lib/git-env.test.mjs',
  'scripts/lib/git-env-census.test.mjs',
  // 09a: the canon census's own witness list runs in the line above (adopted by blob id); this room's use of it, its pins and its wider git-env rule run here.
  'scripts/lib/git-env-census.room.test.mjs',
  // c105 (CW-071): pre-commit and pre-push fail closed when a gate script is missing; the witness drives both hooks from a temp-root fixture.
  'scripts/lib/githooks-fail-closed.test.mjs',
  'scripts/lib/markers.test.mjs',
  'scripts/lib/r14-fixes.test.mjs',
  'scripts/lib/r14-low.test.mjs',
  'scripts/lib/r14-install.test.mjs',
  'scripts/lib/install-lowthree.test.mjs',
  'scripts/lib/hook-backup-trust.test.mjs',
  'scripts/lib/install-ownership.test.mjs',
  // 29am (T-29al-3): a record line cannot be written or read twice by a name that holds a line separator.
  'scripts/lib/marker-line-break.test.mjs',
  // 29am (T-29al-7): a file named __proto__ is an own key of the folder hashes, so a change to it is seen.
  'scripts/lib/install-record-proto.test.mjs',
  // 29am (T-29al-1): the two count scans in consistency.mjs are single passes with a step counter.
  'scripts/lib/consistency-linear.test.mjs',
  // 29am (T-29al-9): the escaped-string scan in config-keys.mjs is one counted pass per literal.
  'scripts/lib/config-keys-linear.test.mjs',
  // 29am (T-29al-5): a wrapper that recorded no backup does not adopt a backup planted beside it later.
  'scripts/lib/hook-adopt.test.mjs',
  'scripts/lib/old-hook-removal.test.mjs',
  // 29am (T-29al-6): two names for one document are read once; trailing slashes are stripped by a counted loop.
  'scripts/lib/pointer-check-dedupe.test.mjs',
  // 29ao (T-29al-10): a skill source tree that holds a link is refused before anything is written.
  'scripts/lib/render-link.test.mjs',
  // 29ao (T-29al-4): a link at a region sync target is refused; the bytes it points at keep theirs.
  'scripts/lib/build-region-link.test.mjs',
  // 29br (CWK3-007 stage 1): the debug hatch in the three shipped hooks, spawned from the built plugin copies (hermetic, opt-in, never stdout).
  'scripts/lib/debug-hatch.test.mjs',
  // 3.26.1 (c67): the Antigravity conductor checks its marker folder the way the Stop hook does (owner and mode), spawned from the built copy.
  'scripts/lib/ag-marker-dir.test.mjs',
  // 3.26.2 (c69): the Stop hook's temp-sweep age is set by the global config; a project may only raise it (spawned from the built copy).
  'scripts/lib/temp-sweep-days.test.mjs',
  // CM-T1 (3.27.4): every shipped CommonJS hook opens with 'use strict' (hooks/ and plugin/hooks/, derived by readdir).
  'scripts/lib/use-strict.test.mjs',
  'scripts/lib/unused-names.test.mjs',
  'scripts/lib/trigger-block-texts.test.mjs',
  'scripts/lib/trigger-file.test.mjs',
  'scripts/lib/trigger-marker-rule.test.mjs',
  'scripts/lib/read-census.test.mjs',
  'scripts/lib/manifest-alias.test.mjs',
  'scripts/lib/render-bound.test.mjs',
  'scripts/lib/conductor-walk.test.mjs',
  'scripts/lib/link-check-cache.test.mjs',
  'scripts/lib/hooks-exec-form.test.mjs',
  'scripts/lib/verify-hooks-manifest.test.mjs',
  'scripts/lib/folder-pin.test.mjs',
  'scripts/lib/plugin-readme.test.mjs',
  // CWK-202 (09b): the native Antigravity plugin (plugin/plugin.json + plugin/hooks.json), each shipped hook command run from plugin/ with AG's stdin, the Stop adapter, verify's gate over them.
  'scripts/lib/ag-plugin.test.mjs',
  // 27b: agy's own validator reads the shipped plugin (agents/ frontmatter included) and must report no error and at least one agent.
  'scripts/agy-validate.test.mjs',
  // 27b round 2: the agy probe's three answers (absent skips; failed and present do not) -- the forced-timeout red lives here.
  'scripts/lib/agy-probe.test.mjs',
  // 28c (a): the JSONC strip is linear on unclosed openers and matches the old regex on well-formed input.
  'scripts/lib/jsonc-linear.test.mjs',
  // 28c (c): agy runs under a temp HOME, probe and validate alike.
  'scripts/lib/agy-env.test.mjs',
  // 28c (a): verify.mjs refuses an over-bound .coalmine.json before the strip, by name.
  'scripts/lib/verify-config-bound.test.mjs',
  // 28c round 2 (fix 1): the autoFixMode line comes from the merged value, never a config field.
  'scripts/lib/autofix-note.test.mjs',
  // UMB3-195: the Stop report's fix clause follows the effective autoFixMode and sorts throwaway from instrument (source and built copy, five languages).
  'scripts/lib/stop-reason-modes.test.mjs',
  // study q21: the Stop hook and the conductor decide the fix line from CLAUDE_CODE_SESSION_ATTENDED ("1" attended, anything else report only).
  'scripts/lib/stop-attended.test.mjs',
  // The canon's link checker does not hang on the shapes this room met: open brackets, a heading of blanks, open tags.
  'scripts/lib/link-check-linear.test.mjs',
  // 28c round 2 (fix 3): the runner's notices quote each file name.
  'scripts/lib/test-notice.test.mjs',
  // 28c round 2 (fix 4): a generated reference is never written through a link copied from the source skill.
  'scripts/lib/render-write-through.test.mjs',
  // CWK-199's class: the child spawn plan, run by the wave runner (heap via --heap-mb, a clock per test and per file, a whole-run deadline).
  'scripts/lib/test-spawn.test.mjs',
  // 09a (BB-87): the wave runner that runs this very list, adopted by blob id with its preload and CoalFace's machine reading; its own tests, including the TAP-names witnesses.
  'scripts/lib/wave-run.test.mjs',
  // The canon's teardown helper of the copied tests, adopted by blob id with its own tests.
  'scripts/lib/test-teardown.test.mjs',
  // CWK-174 (THE HOUSE SECRET SCAN, SERIES-CANON 'Secret scan'): byte-equal copies of the published-code template's scanner and caller tests.
  'scripts/secret-scan.test.mjs',
  // The canon's own split of the two files above: each part imports its first file under ?part=N, so no file nears Node 22's per-file clock.
  'scripts/secret-scan-2.test.mjs',
  'scripts/secret-scan-3.test.mjs',
  'scripts/secret-gate.test.mjs',
  'scripts/secret-gate-2.test.mjs',
  'scripts/secret-gate-3.test.mjs',
  'scripts/secret-gate-4.test.mjs',
  'scripts/secret-gate-5.test.mjs',
  // CWK-124: the sole-creator release workflow's scripts, pulled byte-identical from the
  // .github overlay (templates/overlay-coal-skill), never edited here.
  'scripts/lib/release-shape.test.mjs',
  'scripts/lib/release-prune.test.mjs',
  'scripts/lib/asset-upload-mode.test.mjs',
  'scripts/release-notes.test.mjs',
  'scripts/verify-release-shape.test.mjs',
  'scripts/decide-upload.test.mjs',
  'scripts/prune-release-zips.test.mjs',
  // 29kk B1-B3: a user's file changed between the read that seeds a destructive step and the act is kept (configure migration; install hook restore and config block).
  'scripts/lib/configure-migrate.test.mjs',
  'scripts/lib/install-window.test.mjs',
  'scripts/lib/move-aside.test.mjs',
  // T-29mk-D2: a config, backup or trigger file with no write bit is refused by name, never replaced (the read-only refusal, repo-fs checkRepoWriteTarget).
  'scripts/lib/configure-readonly.test.mjs',
  // T-76 / 29nj: the reader's check-then-use window. The opened handle's dev and ino are compared with the check's identity (repo-fs and the hook partial).
  'scripts/lib/repo-fs-toctou.test.mjs',
  // T-29nj-1 / 29nu: a link retargeted after its one realpath is refused (the identity comes from the resolved target, never a second stat of the name).
  'scripts/lib/repo-fs-linkretarget.test.mjs',
  // T-29qn-1 / 29qn: one swap of the entry's folder to a junction after the chain check is refused (a link reads OUTSIDE today; the identity is checked first).
  'scripts/lib/repo-fs-folderswap.test.mjs',
  // CWK-142 round 2 (29sg, c152 a): an uninstall catch that warns must also fail the run.
  'scripts/lib/install-uninstall-exit.test.mjs',
  // r30a A1 (i81/i83 class (i)): every git spawn in the gate and installer is bounded in code; a killed git is a FAIL naming its cause.
  'scripts/lib/git-deadline.test.mjs',
  // r30a A2 (i83 class (iv)): a read, a chmod or a removal that fails is reported where it is swallowed (no empty catch; the failure is named).
  'scripts/lib/surface-failures.test.mjs',
  // r30a B (i81 class (ii)): each gate entry run alone in an empty tree exits non-zero with a FAIL line and its summary, never a raw module error.
  'scripts/lib/gate-cold-start.test.mjs',
  // r30a c157 item 1 (class v, rev-rulings (v)): a kill mid-write leaves the global config and its .bak whole (temp + rename, the spy tears one write).
  'scripts/lib/configure-atomic.test.mjs',
  // A setting is changed where it stands: the editing module, the configurator and the installer through their scripts, two runs at one moment.
  'scripts/lib/config-edit.test.mjs',
  'scripts/lib/configure-edit.test.mjs',
  'scripts/lib/configure-two-runs.test.mjs',
  'scripts/lib/install-edit.test.mjs',
  'scripts/lib/configure-words.test.mjs',
  // What the README promises of the hooks.
  'scripts/lib/promises.test.mjs',
  // r30a c157 item 2 (R-045, R-046; powershell/runtime.md): the shipped alt .ps1 files open with #Requires -Version 5.1 and hold ASCII bytes or a BOM.
  'scripts/lib/alt-powershell.test.mjs',
  // r30a c158 item 4 (the head's ruling): the in-place fallback is opt-in; a refused rename over a config is a named failure, and the git-hook install keeps its route.
  'scripts/lib/old-hook-texts.test.mjs',
  'scripts/lib/write-refuse.test.mjs',
];

// CWK-071: wrapped in main() so a missing/orphan check can `return` and skip the
// spawnSync entirely -- `process.exitCode = 1` alone does not stop execution the
// way `process.exit()` did.
async function main() {
  // A dynamic import: a static local import would load before this runner's own checks can report it (node/runtime.md §1).
  const { quoteNames } = await import(pathToFileURL(path.join(repo, 'scripts', 'lib', 'test-notice.mjs')).href);
  const missing = TESTS.filter((t) => !fs.existsSync(path.join(repo, t)));
  if (missing.length) {
    console.error(`test runner: ${missing.length} listed test file(s) MISSING — ${quoteNames(missing)}`);
    process.exitCode = 1;
    return;
  }

  const onDisk = [];
  for (const dir of ['scripts', 'scripts/lib']) {
    for (const f of fs.readdirSync(path.join(repo, dir))) if (/\.test\.(mjs|js)$/.test(f)) onDisk.push(`${dir}/${f}`);
  }
  const orphans = onDisk.filter((f) => !TESTS.includes(f));
  if (orphans.length) {
    console.error(`test runner: ${orphans.length} on-disk test(s) NOT in the suite — ${quoteNames(orphans)}. Add to scripts/test.mjs.`);
    process.exitCode = 1;
    return;
  }

  // CWK-199's class, since 09a: the plan lives in scripts/lib/test-spawn.mjs and RUNS in scripts/lib/wave-run.mjs (one TAP child per file admitted by the live
  // machine reading, the heap cap, a clock per test and per file, a whole-run deadline; a file that exits before its tests report is VACUOUS and the run is red).
  // Dynamic and inside the step that needs it, per node/runtime.md section 1 (a gate entry imports node builtins only at the top).
  const { testSpawnPlan } = await import(pathToFileURL(path.join(repo, 'scripts', 'lib', 'test-spawn.mjs')).href);
  const plan = testSpawnPlan(TESTS, process.env, { writeFloors: process.argv.includes('--write-floors') });
  const r = spawnSync(process.execPath, plan.args, { cwd: repo, stdio: 'inherit', env: plan.env, timeout: plan.timeout, killSignal: plan.killSignal });
  // 08b INSPECT M-1: a whole-run deadline is a LOUD failure (a named FAIL line, non-zero), never a silent pass or an unbounded wait.
  if (r.error) {
    console.error(`FAIL test runner: the run did not finish (${r.error.code || r.error.message}); the outer backstop around the wave runner is ${plan.timeout} ms (scripts/lib/test-spawn.mjs OUTER_TIMEOUT_MS)`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = r.status ?? 1;
}

// THE OUTER CLOCK (the canon's SKILL-REPO-PATTERN.md, Layer 4): this script starts itself once more as a child and only waits, and at its own deadline it ends that child with everything
// under it. The clocks inside the runner stop with it when its process never yields; this one does not. With either file missing there is no clock to take, and main() reports what is missing.
async function outerClock() {
  const files = ['wave-run.mjs', 'test-spawn.mjs'].map((f) => path.join(repo, 'scripts', 'lib', f));
  if (!files.every((f) => fs.existsSync(f))) return null;
  const [{ underOuterClock, OUTER_MARGIN_MS }, { RUN_TIMEOUT_MS }] = await Promise.all(files.map((f) => import(pathToFileURL(f).href)));
  return underOuterClock(import.meta.url, RUN_TIMEOUT_MS + OUTER_MARGIN_MS);
}

const outer = await outerClock();
if (outer === null) await main(); else process.exitCode = outer;
