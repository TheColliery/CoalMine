#!/usr/bin/env node
// ponytail: 974 lines on purpose -- one gate: the section order is the report, and the libraries loaded once near the top are read by sections further down, so a per-section split would thread them through every seam
// CoalMine verify — check repo integrity (skills, manifests, hooks), the committed
// plugin/ dist (byte-sync vs source, no unresolved markers, no orphans), and,
// optionally, an install target. Cross-platform. Exit 0 = PASS, 1 = FAIL.
//
// Usage:
//   node scripts/verify.mjs                 → verify the repo
//   node scripts/verify.mjs <agent|PATH>    → also verify skills landed at that target

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
// r30a B (i81 class (ii)): NO lib is imported statically. A static import links before the first try, so one absent lib killed the gate
// with ERR_MODULE_NOT_FOUND and no FAIL line. Each lib loads below in its own try (loadLib): a broken one is ONE named FAIL, and a check that
// needs it fails by name (its call is undefined) while the other checks still run.
let loadShared, renderSkillMd, listSkills, SHARED_REFERENCES, TARGETS, CONFIG_SCHEMA, validateValue, stripJsonc, REGION_TARGETS, extractRegion;
let checkTracked, checkDistChangelog, checkConfigKeys, checkConfigReadPath, checkPointers, pointerCandidates, looksPathShaped, DEFAULT_SURFACE_PLAN;
let collectSurfaces, applyCheckIgnoreProbe, verifyAgainstManifest, MAX_CONFIG_BYTES, MAX_DOC_BYTES, readRepoFileBounded, readRepoBytesBounded;
let descriptionCapCheck, DESC_CAP;

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libUrl = (file) => pathToFileURL(path.join(repo, 'scripts', 'lib', file)).href;
// c36 item 3.2: every file this gate reads goes through the bounded reader (repo-fs.mjs), rooted at the repo. A refusal (missing,
// a link, not a plain file inside the repo, over the bound) throws a named error where the old read threw, so each site keeps its failure path.
const readText = (abs, root = repo, max = MAX_DOC_BYTES) => {
  const text = readRepoFileBounded(abs, root, max);
  if (text === null) throw new Error(`${path.relative(repo, abs)} is missing, not a plain file inside the repo, or over ${max} bytes`);
  return text;
};
// Leading-BOM strip for the new 1.6 block below, built from a char code rather than
// a hand-typed escape sequence (this file's other BOM strips elsewhere are untouched).
const BOM_RE = new RegExp('^' + String.fromCharCode(0xfeff));
let ok = true;
const pass = (m) => console.log('  ok   ' + m);
const fail = (m) => { ok = false; console.log('  FAIL ' + m); };
// Loads one lib; a failure is one named FAIL and null, so its bindings stay undefined and only the checks that call it fail.
async function loadLib(file) {
  try { return await import(libUrl(file)); }
  catch (e) { fail(`${file} did not load: ${e.message}`); return null; }
}
({ loadShared, renderSkillMd, listSkills, SHARED_REFERENCES } = (await loadLib('render.mjs')) ?? {});
({ TARGETS } = (await loadLib('targets.mjs')) ?? {});
({ CONFIG_SCHEMA, validateValue } = (await loadLib('config-schema.mjs')) ?? {});
({ stripJsonc } = (await loadLib('jsonc.mjs')) ?? {});
({ REGION_TARGETS, extractRegion } = (await loadLib('shared-regions.mjs')) ?? {});
({ checkTracked } = (await loadLib('consistency.mjs')) ?? {});
({ checkDistChangelog } = (await loadLib('dist-changelog.mjs')) ?? {});
({ checkConfigKeys, checkConfigReadPath } = (await loadLib('config-keys.mjs')) ?? {});
({ checkPointers, pointerCandidates, looksPathShaped, DEFAULT_SURFACE_PLAN, collectSurfaces, applyCheckIgnoreProbe } = (await loadLib('pointer-check.mjs')) ?? {});
({ verifyAgainstManifest } = (await loadLib('manifest.mjs')) ?? {});
// A literal specifier with a const destructure: the git-spawn census reads where gitEnv comes from only in this form.
const { gitEnv } = await import('./lib/git-env.mjs').catch((e) => { fail(`git-env.mjs did not load: ${e.message}`); return {}; });
({ MAX_CONFIG_BYTES, MAX_DOC_BYTES, readRepoFileBounded, readRepoBytesBounded } = (await loadLib('repo-fs.mjs')) ?? {});
({ descriptionCapCheck, DESC_CAP } = (await loadLib('desc-cap.mjs')) ?? {});
// r30a A1: every git child is bounded in code. A git that was killed (a deadline, a signal) did not answer, which is a FAIL that names it.
const GIT_TIMEOUT_MS = 30000;

// 1. skills
const skillsSrc = path.join(repo, 'skills');
let skills = [];
try {
  skills = fs.existsSync(skillsSrc) ? listSkills(skillsSrc) : [];
} catch (e) {
  fail(`failed to list skills at ${skillsSrc}: ${e.message}`);
}
console.log(`skills (${skills.length} found):`);
for (const s of skills) {
  const md = path.join(skillsSrc, s, 'SKILL.md');
  if (!fs.existsSync(md)) { fail(`${s}: SKILL.md missing`); continue; }
  let src;
  try { src = readText(md, repo); }
  catch (e) { fail(`${s}: SKILL.md unreadable: ${e.message}`); continue; }

  // Extract YAML frontmatter (between the first two "---" delimiters)
  const parts = src.split('---');
  if (parts.length < 3 || src.trim().indexOf('---') !== 0) {
    fail(`${s}: no YAML frontmatter`);
  } else {
    const head = parts[1];
    if (!/\bname:\s*\S/.test(head)) fail(`${s}: frontmatter 'name:' missing`);
    else if (!/\bdescription:\s*\S/.test(head)) fail(`${s}: frontmatter 'description:' missing`);
    else if (!src.includes('<!-- SHARED:')) fail(`${s}: source lost its SHARED template markers (conformed in place? restore the template)`);
    // skill-authoring.md §5b CLASSIFY-BLOCK: 8 of 9 skills declare grants & denials;
    // source-grounding is the one named exclusion (read+network only, D1 already covers
    // the hot class — skills/_shared/README.md). A byte-compare alone (below, "plugin
    // dist") only checks the marker's CONTENT where present; this checks PRESENCE, closing
    // §5b's own fourth-tense gap ("no gate greps for the section") for the shared half.
    else if (s !== 'source-grounding' && !src.includes('<!-- SHARED:CLASSIFY_BLOCK -->')) fail(`${s}: missing <!-- SHARED:CLASSIFY_BLOCK --> (skill-authoring.md §5b — every skill but source-grounding declares grants & denials)`);
    else pass(`${s}`);
  }
}
if (skills.length !== 9) fail(`expected 9 skills, found ${skills.length}`);

// 1.5 description/when_to_use length cap (skill + command listings) — dynamic scan
// (skills/*/SKILL.md for any dir that has one, e.g. skips skills/_shared/) so a
// new skill/command is covered without editing this gate.
console.log('description length cap (skills + commands):');
const descTargets = [];
if (fs.existsSync(skillsSrc)) {
  for (const d of fs.readdirSync(skillsSrc, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const md = path.join(skillsSrc, d.name, 'SKILL.md');
    if (fs.existsSync(md)) descTargets.push([`skills/${d.name}/SKILL.md`, md, true]);
  }
}
const commandsDir = path.join(repo, 'commands');
if (fs.existsSync(commandsDir)) {
  for (const f of fs.readdirSync(commandsDir)) {
    if (f.endsWith('.md')) descTargets.push([`commands/${f}`, path.join(commandsDir, f), false]);
  }
}
for (const [label, p, isSkill] of descTargets) {
  try {
    const { len, over } = descriptionCapCheck(readText(p, repo));
    if (isSkill && len === 0) fail(`${label}: frontmatter description missing/unparsed`);
    else if (over) fail(`${label}: description+when_to_use ${len} chars exceeds the ${DESC_CAP}-char cap`);
    else pass(`${label}: ${len} chars (cap ${DESC_CAP})`);
  } catch (e) { fail(`${label} description check: ${e.message}`); }
}

// 1.6 .claude-plugin/plugin.json's OWN description field vs the same cap (board #64: this
// gate lived in 1.5 for skill/command FRONTMATTER only, so a plugin.json description could
// silently exceed 1024 — CoalLedger shipped one at 1067 before a human eye caught it).
// plugin.json is plain JSON, not YAML frontmatter, so it reads the field directly rather
// than through frontmatterField/descriptionCapCheck; the cap constant is the same import,
// never redefined.
{
  const pluginJsonPath = path.join(repo, '.claude-plugin', 'plugin.json');
  try {
    const pj = JSON.parse(readText(pluginJsonPath, repo).replace(BOM_RE, ''));
    const len = typeof pj.description === 'string' ? pj.description.length : 0;
    if (!pj.description) fail('.claude-plugin/plugin.json: description missing');
    else if (len > DESC_CAP) fail(`.claude-plugin/plugin.json: description ${len} chars exceeds the ${DESC_CAP}-char cap`);
    else pass(`.claude-plugin/plugin.json: ${len} chars (cap ${DESC_CAP})`);
  } catch (e) { fail(`.claude-plugin/plugin.json description check: ${e.message}`); }
}

// 2. manifests (valid JSON)
console.log('manifests:');
for (const m of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'hooks/hooks.json']) {
  const p = path.join(repo, m);
  if (!fs.existsSync(p)) { fail(`${m} missing`); continue; }
  try { JSON.parse(readText(p, repo).replace(/^\uFEFF/, '')); pass(m); } catch (e) { fail(`${m} invalid JSON: ${e.message}`); }
}

// 15b5 CWK2-039 (CWK2-027 gate half): the Claude Code hook manifests are held to the exec form (hooks-safety.md section 3, the vendor's hooks reference):
// type "command", command exactly "node", the script path in args under ${CLAUDE_PLUGIN_ROOT}/hooks/, no shell string, no `shell`, no `onFailure`.
// A missing `type` or a `prompt`/`agent`/`http`/`mcp_tool` hook FAILs (a clamp in such a hook is prose in a hook's costume, hooks-safety.md section 9).
// The Antigravity plugin/hooks.json is a different host and keeps its own block below. Both files are read; the dist twin is also held byte-equal to the source.
console.log('Claude Code hook manifests (exec form):');
for (const m of ['hooks/hooks.json', 'plugin/hooks/hooks.json']) {
  const p = path.join(repo, m);
  if (!fs.existsSync(p)) { if (m.startsWith('plugin/')) continue; fail(`${m} missing`); continue; }
  try {
    const cfg = JSON.parse(readText(p, repo).replace(/^\uFEFF/, ''));
    let handlers = 0;
    for (const [event, groups] of Object.entries(cfg.hooks || {})) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of Array.isArray(g.hooks) ? g.hooks : []) {
          handlers++;
          const at = `${m} ${event}`;
          if (h.type !== 'command') fail(`${at}: type is ${JSON.stringify(h.type)} (want "command"; a missing type or a prompt/agent hook is refused)`);
          else if (h.command !== 'node') fail(`${at}: command is ${JSON.stringify(h.command)} (want exactly "node", the exec form: no shell string)`);
          else if (!Array.isArray(h.args) || h.args.length !== 1 || typeof h.args[0] !== 'string' || !h.args[0].startsWith('${CLAUDE_PLUGIN_ROOT}/hooks/')) fail(`${at}: args must be ["\${CLAUDE_PLUGIN_ROOT}/hooks/<script>.js"]`);
          else if ('shell' in h || 'onFailure' in h) fail(`${at}: no "shell" or "onFailure" field (a fail-silent hook is never opted into block)`);
          else pass(`${at} -> ${h.args[0]}`);
        }
      }
    }
    if (handlers === 0) fail(`${m}: declares no hook handler`);
  } catch (e) { fail(`${m} exec-form check failed: ${e.message}`); }
}

// 2.5 config (if present)
const configPath = path.join(repo, '.coalmine.json');
if (fs.existsSync(configPath)) {
  console.log('config (.coalmine.json):');
  // The byte bound comes before the strip, as in configure.mjs and the hooks (28c).
  const raw = readRepoFileBounded(configPath, repo, MAX_CONFIG_BYTES);
  if (raw === null) fail(`.coalmine.json is not a readable regular file of at most ${MAX_CONFIG_BYTES} bytes`);
  else try {
    const content = raw.replace(/^\uFEFF/, '');
    const cleanJson = stripJsonc(content);
    const cfg = JSON.parse(cleanJson);
    // Keys and types come from one table — scripts/lib/config-schema.mjs —
    // shared with configure.mjs so the two can never drift apart.
    const validKeys = CONFIG_SCHEMA.map((s) => s.key);
    const invalidKeys = Object.keys(cfg).filter((k) => !validKeys.includes(k));
    if (invalidKeys.length > 0) {
      fail(`.coalmine.json has unrecognized keys: ${invalidKeys.join(', ')}`);
    } else {
      for (const spec of CONFIG_SCHEMA) {
        const v = cfg[spec.key];
        if (v === undefined) continue;
        const err = validateValue(spec, v);
        if (err) fail(`.coalmine.json ${spec.key} ${err}`);
      }
      if (ok) pass('.coalmine.json');
    }
  } catch (e) {
    fail(`.coalmine.json invalid JSON: ${e.message}`);
  }
}

// 2.7 self-consistency (tracked cross-document facts — must agree)
console.log('consistency:');
try {
  const findings = checkTracked(repo);
  if (findings.length === 0) pass('cross-document facts agree (counts + version pins)');
  else for (const f of findings) fail(f.msg);
} catch (e) { fail(`consistency check crashed: ${e.message}`); }

// 2.8 dist-vs-CHANGELOG (task #38): did the shipped dist change since the last version tag,
// and if so, does CHANGELOG.md document it? Keys on the DIST, never on "any file changed" —
// a doc-only commit must stay silent (scripts-quality.md section 3). Both named absences
// (no git repo, no tag reachable — e.g. a shallow CI checkout) degrade to a visible,
// non-blocking line, never a silent carve-out and never a false clean bill.
console.log('dist-changelog:');
try {
  const findings = checkDistChangelog(repo);
  if (findings.length === 0) pass('plugin/ dist matches the last tag, or the change is documented');
  else for (const f of findings) {
    if (f.level === 'SKIP') console.log('  --   ' + f.msg);
    else fail(f.msg);
  }
} catch (e) { fail(`dist-changelog check crashed: ${e.message}`); }

// 2.9 config-key drift (CWK-059): every config key NAMED on a user-facing surface must
// RESOLVE in config-schema.mjs, or be declared in PENDING_KEYS / NOT_CONFIG. Born from
// CWK-054's own MEDIUM -- six sites promising `scanEverything` while the key was measured
// unimplemented -- and three sibling-room instances the same night. Proven against that
// history, not a fixture: run over `693931b`'s own blobs it names the defect by key and file.
//
// SCOPE DERIVATION, stated rather than implied (AGENTS.md, THE MEASUREMENT'S OWN FOURTH
// TENSE): the surfaces are WALKED, never enumerated -- every skill dir under skills/ and
// every .js under hooks/ -- so a new skill or hook is covered the day it lands and no roster
// has to be kept complete. What the walk does NOT reach is stated in config-keys.mjs's own
// surface list, with the measurement behind each exclusion. Source only; the plugin/ twins
// are byte-identical by the parity check below, so scanning them would double every finding.
console.log('config keys:');
try {
  // NAME the intended surfaces; let the checker report what it could not read. A caller
  // that existsSync-filters first hides its own scope gap -- the exact silent narrowing
  // this gate exists to catch, committed by the gate's own wiring.
  // Derived from listSkills(), the repo's OWN answer to "what is a skill dir" -- a raw
  // readdir also returns skills/_shared/, which has no SKILL.md, and its permanent
  // unreadability would have SKIPPED the declaration-pruning rule forever. Caught by
  // running the gate and reading its own SKIP line rather than trusting the green.
  const skillMd = skills.map((d) => path.join('skills', d, 'SKILL.md'));
  skillMd.push('README.md');
  const hooksDir = path.join(repo, 'hooks');
  const hookJs = (fs.existsSync(hooksDir) ? fs.readdirSync(hooksDir) : [])
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join('hooks', f));
  const findings = checkConfigKeys({
    schemaKeys: CONFIG_SCHEMA.map((e) => e.key),
    mdFiles: skillMd,
    hookFiles: hookJs,
    read: (f) => readText(path.join(repo, f), repo),
    // The room's own key table: a first cell there is a key CLAIM regardless of shape, so
    // this is the one surface where a lowercase key is catchable. Region-bounded (measured:
    // unbounded it would fire on the Commands table's 2 slash-command rows; bounded, 8/8
    // rows are keys and the false-positive count is zero).
    keyTables: [{ file: 'README.md', heading: 'Configure' }],
  });
  const hard = findings.filter((f) => f.level !== 'SKIP');
  // The pass line is QUALIFIED when the gate has declared blind spots (INSPECT MEDIUM-1):
  // an unqualified "every config key ... resolves" is false while a declared key is being
  // read and discarded, and a gate whose success line overclaims is the same defect it exists
  // to catch. The SKIP below names which keys; this stops the headline asserting past them.
  const blindSkips = findings.filter((f) => f.level === 'SKIP' && f.msg.startsWith('blind to'));
  const scope = blindSkips.length ? 'every DETECTABLE config key' : 'every config key';
  if (hard.length === 0) pass(`${scope} named across ${skillMd.length} doc + ${hookJs.length} hook surfaces resolves in the schema`);
  for (const f of findings) {
    if (f.level === 'SKIP') console.log('  --   ' + f.msg);
    else fail(f.msg);
  }
} catch (e) { fail(`config-key check crashed: ${e.message}`); }

// 2.10 config READ PATH (CWK-064): a surface that names the config must name the GLOBAL tier
// too. The hook side is already machine-enforced by loadCfg's cascade; this covers the SECOND
// read path -- an agent following ship-text -- which had no machine at all. Skills are checked
// RENDERED because the rail lives in the shared escalation footer: checking raw source would
// red-flag all nine skills for correctly inheriting it. Commands get no shared partial and are
// checked raw.
console.log('config read path:');
try {
  const surfaces = [];
  let sharedForRead = null;
  try { sharedForRead = loadShared(path.join(skillsSrc, '_shared')); }
  catch (e) { fail(`skills/_shared did not load, so no skill can be rendered for the read-path check: ${e.message}`); }
  // r30a A2: a skill is checked RENDERED or not at all. The raw text would fail every skill for the shared footer it inherits, so there is no raw fallback.
  for (const sk of skills) {
    if (!sharedForRead) break;
    try { surfaces.push({ label: `skills/${sk}/SKILL.md`, text: renderSkillMd(path.join(skillsSrc, sk), sharedForRead) }); }
    catch (e) { fail(`could not render skills/${sk}/SKILL.md: ${e.message}`); }
  }
  const cmdDir = path.join(repo, 'commands');
  for (const f of (fs.existsSync(cmdDir) ? fs.readdirSync(cmdDir) : []).filter((x) => x.endsWith('.md'))) {
    try { surfaces.push({ label: `commands/${f}`, text: readText(path.join(cmdDir, f), repo) }); }
    catch (e) { fail(`could not read commands/${f}: ${e.message}`); }
  }
  // platform-configs/*.template (INSPECT MEDIUM-1): a FOURTH surface class both sweeps missed
  // and the first cut of this gate was structurally blind to -- CoalLedger's own MED-1 shape
  // happening to us in the unit that cites it. These ship INTO other agents' config homes, so
  // a bare-read instruction here reaches an agent we never see. Walked, never enumerated.
  const pcDir = path.join(repo, 'platform-configs');
  for (const f of (fs.existsSync(pcDir) ? fs.readdirSync(pcDir) : []).filter((x) => x.endsWith('.template'))) {
    try { surfaces.push({ label: `platform-configs/${f}`, text: readText(path.join(pcDir, f), repo) }); }
    catch (e) { fail(`could not read platform-configs/${f}: ${e.message}`); }
  }
  const findings = checkConfigReadPath({ surfaces });
  if (findings.length === 0) pass(`across ${surfaces.length} agent surfaces, every config mention is governed by a rail (universal, or the global tier on its own line)`);
  else for (const f of findings) fail(f.msg);
} catch (e) { fail(`config read-path check crashed: ${e.message}`); }

// 2.11 POINTER gate (CWK-075): ship-text names something that cannot be reached. The
// sibling of 2.9 — that one resolves a KEY against the schema, this one resolves a
// PATH against the tree, and the sharp case is a citation under a gitignored root,
// which from any other machine is indistinguishable from a file that never existed.
//
// SCOPE DERIVATION, stated so a clean run is never read as coverage of every surface:
//   WALKED (no roster to rot): skills/**/*.md · commands/*.md · agents/*.md ·
//     comments in scripts/**/*.mjs and hooks/**/*.js.
//   ROSTER, chosen by DECISION: the four SHIPPED root docs. AGENTS/CLAUDE/MEMORY are
//     gitignored and never ship; CHANGELOG is walked but HISTORY-ONLY (below).
//   HISTORY-ONLY: CHANGELOG.md. Published history is never fixed forward, so a path
//     that was correct when the entry was written is not a defect now — measured: 5 of
//     its 8 non-resolving citations are files since renamed or deleted (hooks/pre-commit.sh
//     -> .githooks/pre-commit at d1c917f). It IS checked for the gitignored-root case,
//     which was never correct on any day.
//   NOT WALKED: the DECLARED_OUT table below, each entry carrying its own reason. It is
//     DATA, not this comment -- a prose list restating it would be a second source of
//     truth that drifts, which is the defect this gate exists to catch. The union of the
//     walk and that table is CHECKED against every tracked file, so a surface belonging
//     to neither reddens the gate instead of going unread.
console.log('pointers:');
try {
  const lsAll = spawnSync('git', ['ls-files', '-z'], { cwd: repo, env: gitEnv(path.dirname(repo)), encoding: 'utf8', timeout: GIT_TIMEOUT_MS }); // R14 / B-u2-L7: -z, so a newline or quote in a name cannot split or quote it
  if (lsAll.signal || (lsAll.error && lsAll.error.code !== 'ENOENT')) {
    // r30a A1: a timeout or a signal is not an answer. Only a missing git binary keeps the visible skip below.
    fail(`pointer check: git ls-files did not answer (${lsAll.signal ? 'killed by ' + lsAll.signal : lsAll.error.code}), so the pointer gate did not run`);
  } else if (lsAll.error || lsAll.status !== 0) {
    // A VISIBLE skip, never a silent carve-out: no git means no durability answer.
    console.log('  --   pointer check: git unavailable — cannot tell a tracked path from an untracked one; skipped');
  } else {
    const tracked = new Set(lsAll.stdout.split(String.fromCharCode(0)).filter(Boolean));
    const trackedDirs = new Set();
    for (const f of tracked) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i++) trackedDirs.add(parts.slice(0, i).join('/'));
    }
    // OUR ROOTS, derived from the tree, never enumerated: every tracked top-level entry,
    // plus every existing NON-HIDDEN top-level directory. The second half is what puts
    // gitignored-but-ours scratchpad/ in scope; a hidden dir counts only if it is TRACKED,
    // because .claude/ and .agents/ are the agent-home paths shipped prose names in the
    // USER's tree, not ours.
    const ourRoots = new Set();
    for (const f of tracked) ourRoots.add(f.split('/')[0]);
    for (const e of fs.readdirSync(repo, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) ourRoots.add(e.name);
    }
    // AGENT-HOME ROOTS, derived from the tool's own TARGETS map. Needed for the ignore
    // probe below, because a root can be BOTH gitignored in our tree and a legitimate
    // USER-tree path in ship-text -- `.claude/` and `.agents/` are exactly that, and the
    // whole `agentHomes` collision fix from CWK-075 r2 depends on them staying out of
    // scope. Feeding them to check-ignore would FAIL ten correct ship-text citations
    // (measured: gold-standard/SKILL.md, both commands, README, CONTRIBUTING).
    // TARGETS are built from the folder verify.mjs is run from (scripts/lib/targets.mjs), so they are read against that folder: from a user's project the agent folders are still the agent folders.
    const agentHomeRoots = new Set();
    for (const t of Object.values(TARGETS)) {
      const r = path.relative(process.cwd(), t).split(path.sep).join('/');
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) agentHomeRoots.add(r.split('/')[0]);
    }
    const walkMd = (dir, out = []) => {
      if (!fs.existsSync(dir)) return out;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkMd(p, out);
        else if (e.name.endsWith('.md')) out.push(p);
      }
      return out;
    };
    const walkSrc = (dir, keep = (n) => /\.(mjs|js)$/.test(n), out = []) => {
      if (!fs.existsSync(dir)) return out;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkSrc(p, keep, out);
        else if (keep(e.name)) out.push(p);
      }
      return out;
    };
    const rel = (p) => path.relative(repo, p).split(path.sep).join('/');
    // DECLARED OUT, as DATA rather than a comment nobody can check (CWK-078 LOW-1). The
    // CoalWash defect is a tracked file in NEITHER the walked nor the not-walked list:
    // the pass line then reads as coverage while a surface goes unread. Measured here
    // before the fix: 199 tracked = 76 walked + 95 declared out + 28 in NEITHER.
    // Each entry carries WHY, because an allowlist of bare prefixes is a bypass with no
    // author -- the same standard PENDING_POINTERS is held to.
    const DECLARED_OUT = [
      ['.github/workflows/', 'CI machinery; its comments cite upstream trees, not ours'],
      ['alt/', 'the PowerShell fallback mirrors hooks/ and is checked at its source'],
      ['evals/', 'eval fixtures are deliberately broken code, not ship-text'],
      ['platform-configs/', 'templates that ship INTO a user tree; their paths are the USER\'s'],
      ['plugin/', 'generated from skills/ -- a finding here duplicates its source'],
      ['assets/', 'the plugin logo (an SVG) and the drawings\' terms page; both are checked against plugin/assets/ by the compare in the plugin block'],
      ['icon.png', 'the plugin icon: a binary PNG with no prose; its bytes are checked against plugin/icon.png in the plugin block'],
      ['.gitattributes', 'a pattern file; no prose'],
      ['.gitignore', 'a pattern file; no prose'],
      ['hooks/_shared/read-text.cjs', 'the flock text decoder, copied by blob from CoalHearth and never edited here; its limits are its own header, not a pointer into this repo'],
      ['scripts/lib/read-text.cjs', 'the canon text decoder beside the scripts copied from .github (link-check.mjs imports it), copied by blob and never edited here; scripts/ is not shipped, and its limits are its own header'],
      ['scripts/lib/owner-stand-in.cjs', 'a test-only stand-in for process.getuid and lstat, required by project-root-owner.test.js; no prose'],
      ['.markdownlint.json', 'JSON carries no comments'],
      ['scripts/test-expect.json', 'the fewest tests each test file may report, read by the test runner and written by node scripts/test.mjs --write-floors; JSON carries no comments'],
      ['.claude-plugin/', 'JSON manifests; no comments, and their paths are gate-checked elsewhere'],
      ['.github/dependabot.yml', 'GitHub config, no prose'],
      ['.github/scripts/lcov-to-cobertura.mjs', 'byte-identical copy of the org template converter (UMB-124) on no walked surface (DEFAULT_SURFACE_PLAN has no .github/scripts/ row), so the accounting fails without a declaration; its comments hold 0 pointer candidates (re-derive: pointerCandidates over its // and * lines), so nothing is hidden today, and were it ever walked a finding could only be closed by editing a file this room does not own'],
      ['LICENSE', 'legal text, not ours to edit'],
      ['NOTICE', 'legal text, not ours to edit'],
      ['hooks/hooks.json', 'JSON carries no comments'],
      ['hooks/settings.snippet.json', 'JSON carries no comments'],
      ['plugin-src/plugin.json', 'CWK-202: the Antigravity plugin manifest, a bare name; JSON, no comments (built into plugin/plugin.json and gated by the Antigravity block)'],
      ['plugin-src/hooks.json', 'CWK-202: the Antigravity hooks, JSON, no comments (built into plugin/hooks.json and gated by the Antigravity block)'],
      ['skill-meta.json', 'three intent strings per skill; JSON, no comments'],
      ['.gitbook.yaml', 'UMB-169: three fixed keys, no comments, no pointer candidates'],
      ['SUMMARY.md', 'UMB-169: a GitBook nav list, not ship-text prose; not in DEFAULT_SURFACE_PLAN because pointerCandidates() over it returns 0 (a plan row would be vacuous), but its links ARE re-checked on every push by link-check.mjs (see .github/workflows/link-check.yml), which fails on a dead entry -- coverage lives in a live gate, not a one-time human check'],
      ['scripts/lib/fixtures/', 'c36 item 1: byte-exact captures of released CoalMine artefacts (the 35d6bc9 hook wrapper the adoption test reads); the bytes ARE the fixture, so they are never edited, and a pointer candidate in them could only be closed by editing the captured release'],
      ['scripts/lib/r12-open-spy.cjs','R12: a test-only --require preload (CJS by necessity: NODE_OPTIONS --require); scripts/ is not shipped and its comments cite only fixtures and a sibling test helper by bare name'],
      ['scripts/lib/write-spy.cjs','r30a c157 (v): a test-only --require preload that tears one write (CJS by necessity: NODE_OPTIONS --require); scripts/ is not shipped, and its comments cite no pointer candidate'],
      ['scripts/lib/rename-spy.cjs','r30a c158: a test-only --require preload that refuses one rename with EPERM (CJS by necessity: NODE_OPTIONS --require); scripts/ is not shipped, and its comments cite no pointer candidate'],
      ['.coderabbit.yaml', 'CWK-120 (c): a fixed-schema YAML config; its comments cite hooks-safety.md/scripts-quality.md/DOC-PATTERN.md/SKILL-REPO-PATTERN.md by bare filename (no backticks, no /) and the vendor docs by URL, so pointerCandidates() -- which reads only backtick-wrapped, /-bearing tokens -- returns 0 over it; a plan row would be vacuous'],
    ];
    const declaredOut = (f) => DECLARED_OUT.some(([pre]) => f.startsWith(pre) || f.endsWith('/' + pre));
    const read = (p) => { try { return readText(p, repo); } catch { return null; } };
    // SURFACE PLAN, DECLARED (CWK-090 fix 3) -- what this block used to hard-code as five
    // separate for-loops is now DATA (`DEFAULT_SURFACE_PLAN`, pointer-check.mjs), driven
    // here with THIS room's own fs IO. CoalHearth's finding: "scripts/ comments are a
    // walked surface" is THIS room's variable, not the flock's (its own ship-text returns
    // eight surfaces, none under scripts/) -- a room that narrows the plan deletes a row
    // and states the reason in that row's own `why`, never by editing this driver.
    // Behaviour is BYTE-IDENTICAL to the five loops it replaces: same surfaces, same
    // order, same labels, same comment-line filters -- proven by the wiring test in
    // render.test.mjs, not merely asserted here.
    const commentLines = (src) => src.split('\n').filter((l) => /^\s*(\/\/|\*)/.test(l)).join('\n');
    const hashComments = (src) => src.split('\n').filter((l) => /^\s*#/.test(l)).join('\n');
    const surfaces = collectSurfaces(repo, DEFAULT_SURFACE_PLAN, {
      // 09a: a source file DECLARED OUT above is not walked, as the table's own header says (it used to bind only files outside the plan's walk).
      join: path.join, realpath: (p) => fs.realpathSync.native(p), walkMd, walkSrc: (...args) => walkSrc(...args).filter((p) => !declaredOut(rel(p))), read, rel, commentLines, hashComments,
    });

    // AGENT INSTALL HOMES, derived from the tool's OWN TARGETS map rather than enumerated:
    // a path this tool WRITES INTO A USER's tree is that user's, never ours, even where the
    // root collides with one of ours. `.github/skills` (Copilot) vs `.github/workflows`
    // (ours) is the live collision -- same root, opposite owner, and nothing in the token
    // says which. Only the project-relative targets qualify; a home-anchored one
    // (Claude's ~/.claude/skills) is already excluded by the OUTSIDE test upstream.
    const agentHomes = new Set();
    for (const t of Object.values(TARGETS)) {
      const r = path.relative(process.cwd(), t).split(path.sep).join('/');
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) agentHomes.add(r);
    }
    // agentHomeRoots (above) is the ROOT of each of these; both are derived from the same
    // map so a vendor path change moves both at once.
    // EXHAUSTIVE BY CONSTRUCTION, not by luck: every tracked file is walked or declared
    // out, and the residue is FAILED rather than trusted to stay empty. A new tracked
    // file that fits neither list reddens this gate instead of quietly going unread.
    const walkedSet = new Set(surfaces.map((x) => x.label));
    const residue = [...tracked].filter((f) => !walkedSet.has(f) && !declaredOut(f));
    if (residue.length) {
      fail(`surface accounting: ${residue.length} tracked file(s) in NEITHER the walked nor the declared-out list — ${residue.slice(0, 5).join(', ')}${residue.length > 5 ? `, +${residue.length - 5} more` : ''}`);
    } else {
      const walkedTracked = [...walkedSet].filter((f) => tracked.has(f)).length;
      pass(`surface accounting: ${walkedTracked} walked + ${tracked.size - walkedTracked} declared out = ${tracked.size} tracked, residue 0`);
    }

    // IGNORED ROOTS, PATTERN-BASED (CWK-079) — asked of the CANDIDATES actually cited,
    // never of what exists on disk. A clean clone carries no gitignored files by
    // definition, so a disk-derived probe (`readdirSync(repo)`) ran at ZERO on every
    // clean clone and every CI leg (measured elsewhere: CoalBoard 28 fed/7 ignored on a
    // maintainer box against 21/0 in CI). `.gitignore` is TRACKED, so `git check-ignore`
    // answers for an ABSENT path exactly as it would for a present one — the pattern is
    // what matters, not the directory listing. Live exhibit on this tree: `.gitignore`
    // lists a claude.ai ZIP-packaging staging dir that does not exist here (see
    // scripts/build-claude-ai-zips.mjs), so the old readdirSync-based probe could never
    // see it; check-ignore answers for it regardless. Deliberately not backticked here —
    // this comment is itself a WALKED surface, and citing the literal name would
    // manufacture the exact finding it is describing.
    //
    // MUST run AFTER `surfaces` exists and `pointerCandidates` has run over them — the
    // candidates this probe needs are not assembled until here.
    //
    // TRAILING SLASH, half structural, half a shape choice -- CORRECTED (CWK-079
    // findings-back MEDIUM-1). The no-`/` drop in `pointerCandidates` (pointer-check.mjs
    // :209) proves a candidate token CONTAINS a slash; it proves NOTHING about what the
    // slash separates. Appending something and feeding it to check-ignore is only sound
    // for a candidate that IS a path in the first place -- `looksPathShaped()`
    // (pointer-check.mjs) decides that, below, before a first segment ever reaches
    // `candidateRoots`. The half that stays true and measured: git cannot infer that an
    // ABSENT path is a directory (measured on the claude.ai staging-dir name: queried
    // bare it reads not-ignored; queried as a directory reference, IGNORED), so a bare
    // root name is never the right feed for a query that means "is this directory
    // ignored" -- something must be appended.
    //
    // WHAT is appended CHANGED (CWK-090 fix 2, CoalFace's finding, its cure `bc4793c`
    // main's ruling, box-independent): a bare `first + '/'` false-matches a NONEXISTENT
    // root under a CRLF `.gitignore` with core.autocrlf=true (measured by CoalFace, 26
    // bogus FAILs across 8 roots on first wiring -- not reproduced on THIS box/git
    // version, and the non-reproduction is stated rather than hidden, see the test).
    // Feeding `first + '/.pointer-check-probe'` -- a path UNDER the root -- carries the
    // identical "is this a directory" information without ever matching the bare-root
    // CRLF shape. Each returned line has that fixed suffix stripped to recover the root.
    //
    // BATCHED, one process for every distinct first segment actually cited, not one per
    // candidate — the per-name spawn loop this replaces cost 462.2ms across 7 calls on
    // this tree (39% of the gate's own 1178ms wall time); one `--stdin` call measured
    // 71.3ms.
    //
    // NAMED BOUND, WIDENED (CWK-079 findings-back MEDIUM-1) -- covers TWO populations,
    // and closing one is not closing the other. Deliberately NOT backticking the two
    // real gitignored exhibit names anywhere in this comment (the claude.ai staging dir,
    // and the arithmetic ratio the reviewer used) -- this comment is itself a WALKED
    // surface, and a backticked mention of either would manufacture the exact citation
    // it is describing, exactly as happened once already this unit.
    //
    // (1) FOREIGN-NAME COLLISION, still open, still measured zero. A citation describing
    // the SCANNED USER's own tree (e.g. a doc line naming the user's `dist/build.js`)
    // still probes `dist` against OUR .gitignore, and if a future pattern of ours (or a
    // sibling room's, once this ships there per the PORT) happens to share that name, the
    // citation FAILs as "not reachable from a clone" although it was never ours to be
    // wrong about. Reproduced on a scratch fixture: a `.gitignore` containing `dist/` plus
    // a doc line reading "the scanned project ships its build to `dist/build.js`" FAILs
    // that way, though `dist/` does not exist in that fixture's tree and is cited nowhere
    // as ours. Measured population on THIS tree today: ZERO. The miss is LOUD BY DESIGN,
    // not by luck: a wrong FAIL names the file and the token, so it gets investigated
    // within the hour, unlike a dead citation silently falling out of scope -- the same
    // trade CWK-078 already made in this direction. This population is NOT narrowed --
    // any existence- or ourRoots-based test would re-open the exact vacuity this ticket
    // was built to close (it would specifically re-exclude the claude.ai staging dir
    // above, absent, untracked, and not in ourRoots -- the case that motivated CWK-079).
    //
    // (2) NOT-A-PATH-AT-ALL, was FALSE-STATED, now NARROWED at DISCOVERY by
    // `looksPathShaped()` -- discovery, not judgement; see that function's own comment
    // (pointer-check.mjs) for the non-local property this bound must not be read past.
    // The prior wording here claimed "every candidate's first segment IS a directory by
    // construction" -- that was wrong, and the reviewer proved it: 36 of a 51-segment
    // measured population were not a directory OR a file in any namespace -- a
    // backticked ratio like N-over-4 (arithmetic), `prefer/should` (two rule-force
    // words), `try/finally` (a language construct), `js/insecure-temporary-file` (a
    // CodeQL query id), `log/slog` (a Go package pair). REPRODUCED LIVE: appending the
    // ratio's own first segment plus a slash to `.gitignore` FAILed the shipped gate on
    // the CHANGELOG's citation of that ratio, with the remedy "commit the file" --
    // incoherent for arithmetic. UNLIKE population (1), this one IS narrowed at
    // discovery, by TOKEN SHAPE never existence -- `looksPathShaped()`'s own comment
    // carries its residue in both directions (a function-call token like
    // `os.tmpdir()/` still gets through; an extensionless real path like `scripts/lib`
    // is no longer a source of its OWN root, but is still checked the moment some
    // OTHER, unrelated, path-shaped citation shares that root -- non-local, proven
    // live with a two-plant pair, `pointer-check.test.mjs`). That narrowing does not
    // touch population (1): the claude.ai staging dir's own filename exhibit and the
    // `dist/build.js` exhibit above both carry a `.ext`-shaped last segment and still
    // reach the probe.
    //
    // EXPOSURE, not population -- "measured ZERO" above is zero BY CONSTRUCTION on a
    // green tree (nothing ordinary is in .gitignore today, so nothing collides); it says
    // nothing about how close this tree sits to the class firing. Measured instead by
    // appending one ordinary directory-name line to `.gitignore` (deliberately not
    // spelled out here as a literal -- appending it as a candidate to THIS comment
    // would itself widen what this comment discovers): THREE FAILs, TWO of them on
    // published `[x.y.z]` CHANGELOG history, and the exhibits are this room's OWN files
    // under abbreviated citations (a shorthand path missing its own scripts/ prefix),
    // not a foreign tree. `.gitignore` reverted immediately after the measurement,
    // byte-identical. Several other ordinary directory names commonly seen in a
    // `.gitignore` are cited first segments on this tree today the same way.
    //
    // SELF-REFERENCE, LOAD-BEARING: this comment block and `looksPathShaped()`'s own
    // (pointer-check.mjs) both cite real tracked paths (e.g. `.githooks/pre-commit`)
    // that resolve through the ORDINARY scope test above, not through this ignore
    // probe -- moving the resolve-check's own in-scope count upward each time either
    // comment gains a new real citation (71 before this population existed, still
    // climbing across the two findings-back rounds that documented it; re-derive from
    // the gate's own pass line below, never quote a number forward from here).
    // Harmless today (every one resolves tracked), but it means a later reword of
    // EITHER comment can redden the resolve gate on itself. Named so that FAIL is
    // recognised, not chased as a regression in unrelated code.
    const candidateRoots = new Set();
    for (const s of surfaces) {
      if (typeof s.text !== 'string') continue;
      for (const tok of pointerCandidates(s.text)) {
        if (!looksPathShaped(tok)) continue;
        candidateRoots.add(tok.split('/')[0]);
      }
    }
    // NOTE-1: `agentHomeRoots.size` is the DERIVED-SET size (every root TARGETS names),
    // not the number that actually held anything out of THIS run's candidates. Printing
    // the first while the sentence's other counts describe this run is the CoalHearth
    // 52-vs-51 shape, so both are printed and each means exactly one thing.
    let homesPresent = 0;
    const toProbe = [];
    for (const name of candidateRoots) {
      if (agentHomeRoots.has(name)) { homesPresent++; continue; }
      toProbe.push(name);
    }
    // PROBE SUFFIX (CWK-090 fix 2): a path UNDER the root, not the bare root -- see
    // the TRAILING SLASH comment above for why the bare-root feed is retired. Since
    // CWK-092 flow-back 3 this gate no longer declares or imports the literal --
    // `applyCheckIgnoreProbe`'s own `probeSuffix` parameter DEFAULTS to
    // pointer-check.mjs's exported `PROBE_SUFFIX`, so this call site cannot hold a
    // copy that drifts from what it actually probes with.
    //
    // FAIL-OPEN, CLOSED (CWK-090 fix 1, ported in substance from CoalTipple `3669fb5`
    // and CoalLedger `94e994f`); WIRING moved into `applyCheckIgnoreProbe`
    // (pointer-check.mjs, CWK-090 findings-back HIGH-1) so a unit test drives this
    // exact branch with an injected `runCheckIgnore`, not a duplicated copy -- the
    // classify-then-fail-or-record logic that used to sit here as an inline
    // `if (!verdict.ok)` is unit-tested directly there, never by mutating this call
    // site. Exit 0 and exit 1 both SUCCEED (1 = "none of the fed paths are ignored",
    // not an error); any OTHER status (128 included -- a bad pattern, an unreadable
    // `.gitignore`, a broken worktree) or a genuine spawn error means the run
    // answered NOTHING, and silently continuing with an empty `ignoredRoots` would
    // print a git-derived count over a run that derived no facts at all. The Set is
    // now RETURNED (CWK-092 flow-back 3) rather than mutated in place -- this call
    // site consumes it, it does not own it.
    const ignoredRoots = applyCheckIgnoreProbe({
      toProbe, fail,
      runCheckIgnore: (input) => spawnSync('git', ['check-ignore', '--stdin'], { cwd: repo, env: gitEnv(path.dirname(repo)), encoding: 'utf8', input, timeout: GIT_TIMEOUT_MS }),
    });

    const findings = checkPointers({
      surfaces,
      ourRoots,
      ignoredRoots,
      agentHomes,
      // Structural, never circular: does the token's FIRST SEGMENT exist beside the citing
      // file? That is what puts `references/checks.md` in scope from its own skill dir
      // while leaving `log/slog` (a Go package named in canary prose) out.
      hasEntry: (relDir, name) => {
        try { return fs.existsSync(path.join(repo, relDir, name)); } catch { return false; }
      },
      resolve: (p) => (tracked.has(p) || trackedDirs.has(p) ? 'tracked'
        : fs.existsSync(path.join(repo, p)) ? 'untracked' : 'missing'),
    });
    const hard = findings.filter((f) => f.level !== 'SKIP');
    // NOTE-2: the pass line's own pointer is a PATH, not a bare filename -- a bare
    // `pointer-check.mjs` is exactly the shape step 5 of this gate's own funnel drops, so
    // the gate could not check the pointer inside its own stated bound. The path form is
    // checkable; this comment is what puts it IN scope, because the walk reads COMMENT
    // lines only and a template literal in code is not one -- see `scripts/lib/pointer-check.mjs`.
    // BOTH counts DERIVED, never typed, and printed on EVERY run -- green or red. CWK-078's
    // whole finding was a list that had quietly stopped covering what its own pass line
    // implied, so the probe's reach is stated rather than left discoverable only by a
    // reviewer who thinks to ask. A count that appeared only when the gate passes would be
    // that same shape again, and on a RED run the reach is MORE useful, not less.
    pass(`gitignored-root citations: ${candidateRoots.size} distinct first segment(s) shape-qualified and cited, ${toProbe.length} probed through one git check-ignore call (${homesPresent} of ${agentHomeRoots.size} agent-home roots held out) — ${ignoredRoots.size} gitignored`);
    if (hard.length === 0) pass(`every path this repo points at from ${surfaces.length} surfaces (${findings.checked} in-scope citations) resolves to a TRACKED file — sections and symbols are NOT checked, see scripts/lib/pointer-check.mjs`);
    for (const f of findings) {
      if (f.level === 'SKIP') console.log('  --   ' + f.msg);
      else fail(f.msg);
    }
  }
} catch (e) { fail(`pointer check crashed: ${e.message}`); }

// 2.12 GIT-SPAWN CENSUS (CWK-133 + CWK-136): every git spawn under scripts/ carries an
// explicit env: (rung 1), and an env: holding process.env must route through gitEnv()
// (rung 2). A git spawn that inherits process.env picks up the ABSOLUTE GIT_DIR a linked-
// worktree hook exports -- and this gate runs AS that hook. Detection lives in
// git-env-census.mjs, dynamically imported so a missing lib is one FAIL line, never a
// linking-time crash (node/runtime.md §1).
console.log('git spawn census (CWK-133/136 — every spawnSync/execFileSync git spawn under scripts/ takes gitEnv(...) or an allowlist env, never process.env; the canon census reads those two spawners only, see git-env-census.mjs; a git child started by spawn, execFile, exec or execSync is refused by the room rule in scripts/lib/git-env-census.room.test.mjs, which test.mjs runs):');
try {
  const { censusGitSpawns, collectScriptsMjs } = await import(pathToFileURL(path.join(repo, 'scripts', 'lib', 'git-env-census.mjs')).href);
  const { ROOM_PINS } = await import(pathToFileURL(path.join(repo, 'scripts', 'lib', 'git-env-census.pins.mjs')).href);
  const files = collectScriptsMjs(repo);
  const findings = censusGitSpawns(files, ROOM_PINS);
  for (const f of findings) fail(`git spawn census: ${f}`);
  if (findings.length === 0) pass(`git spawn census: every spawnSync/execFileSync git spawn across ${files.length} scripts/**/*.mjs file(s) takes gitEnv() or an allowlist env (the canon census reads those two spawners only; spawn, execFile, exec and execSync of git are refused by the room rule in scripts/lib/git-env-census.room.test.mjs, run by test.mjs, not asserted here)`);
} catch (e) { fail(`git spawn census crashed: ${e.message}`); }

// 3. hooks present
console.log('hooks:');
for (const h of ['hooks/rot-canary-touch.js', 'hooks/rot-canary-stop.js', 'hooks/coalmine-conductor.js']) {
  fs.existsSync(path.join(repo, h)) ? pass(h) : fail(`${h} missing`);
}

// 3.5 shared regions inside standalone hooks — must match their partial byte-for-byte
console.log('shared regions:');
if (!REGION_TARGETS || !SHARED_REFERENCES) fail('shared regions not checked: shared-regions.mjs or render.mjs did not load (named above)');
for (const t of REGION_TARGETS ?? []) {
  try {
    const partial = readText(path.join(repo, t.partial), repo);
    const cur = readText(path.join(repo, t.file), repo);
    const got = extractRegion(cur, t.name, t.comment);
    const want = (partial.endsWith('\n') ? partial : partial + '\n').replace(/\r\n/g, '\n');
    if (got === null) fail(`${t.file}: shared region '${t.name}' markers missing`);
    else if (got.replace(/\r\n/g, '\n') !== want) fail(`${t.file}: shared region '${t.name}' DRIFTED from ${t.partial} — run: node scripts/build-plugin.mjs`);
    else pass(`${t.file} region '${t.name}' in sync`);
  } catch (e) {
    fail(`${t.file}: region check failed: ${e.message}`);
  }
}

// Basenames the build injects from skills/_shared/references/ into every skill's
// references/ — they have no per-skill source, so compareAux must not treat them
// as orphans; they are byte-checked against the shared source separately below.
const SHARED_REF_NAMES = new Set((SHARED_REFERENCES ?? []).map((r) => r.name));

// Aux files (references/, skill-meta.json) ship verbatim — byte-compare both
// directions so a hand-edited or orphaned dist file can never reach the marketplace.
// A shipped copy compares BYTE for byte. The UTF-8 text decode cannot see a change inside a binary file (a PNG icon: two different bytes can decode to the same
// U+FFFD), so the text compare runs only when both files decode losslessly, where CRLF is the one difference it tolerates, as before. Plain files inside the repo, bounded.
function shippedBytes(abs) {
  // The room's bounded reader: it refuses a link, checks the open handle, and reads by size. Null means absent, refused, over the bound or unreadable.
  const buf = readRepoBytesBounded(abs, repo, MAX_DOC_BYTES);
  if (buf === null) throw new Error(`${path.relative(repo, abs)} is not a plain file within ${MAX_DOC_BYTES} bytes`);
  return buf;
}
function sameShippedBytes(a, b) {
  const x = shippedBytes(a);
  const y = shippedBytes(b);
  if (x.equals(y)) return true;
  const lossless = (buf) => Buffer.from(buf.toString('utf8'), 'utf8').equals(buf);
  if (!lossless(x) || !lossless(y)) return false;
  return x.toString('utf8').replace(/\r\n/g, '\n') === y.toString('utf8').replace(/\r\n/g, '\n');
}
function compareAux(srcDir, dstDir, label) {
  try {
    const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const e of srcEntries) {
      if (e.name === 'SKILL.md') continue;
      const sp = path.join(srcDir, e.name);
      const dp = path.join(dstDir, e.name);
      if (e.isDirectory()) {
        if (!fs.existsSync(dp)) { fail(`${label}/${e.name}/ missing — run: node scripts/build-plugin.mjs`); continue; }
        compareAux(sp, dp, `${label}/${e.name}`);
      } else {
        try {
          if (!fs.existsSync(dp)) fail(`${label}/${e.name} missing — run: node scripts/build-plugin.mjs`);
          else if (!sameShippedBytes(sp, dp)) fail(`${label}/${e.name} STALE vs source — run: node scripts/build-plugin.mjs`);
        } catch (err) { fail(`${label}/${e.name} compare failed: ${err.message}`); }
      }
    }
  } catch (err) {
    fail(`${label} source directory read failed: ${err.message}`);
  }
  try {
    const dstEntries = fs.readdirSync(dstDir, { withFileTypes: true });
    for (const e of dstEntries) {
      if (e.name === 'SKILL.md') continue;
      // A shared reference (build-injected into references/) legitimately has no
      // per-skill source — checked against skills/_shared below, not here.
      if (SHARED_REF_NAMES.has(e.name) && path.basename(dstDir) === 'references' && !fs.existsSync(path.join(srcDir, e.name))) continue;
      if (!fs.existsSync(path.join(srcDir, e.name))) fail(`${label}/${e.name} has no source — run: node scripts/build-plugin.mjs`);
    }
  } catch (err) {
    fail(`${label} dist directory read failed: ${err.message}`);
  }
}

// Every skill's dist references/<shared> must match the single shared source
// byte-for-byte (the ×9 footer-carve guarantee: one source, identical at each).
function checkSharedReferences(skills, shared) {
  for (const r of SHARED_REFERENCES) {
    const want = (shared.sharedReferences?.[r.name] ?? '').replace(/\r\n/g, '\n');
    for (const s of skills) {
      const dp = path.join(pluginDir, 'skills', s, 'references', r.name);
      if (!fs.existsSync(dp)) { fail(`plugin/skills/${s}/references/${r.name} missing — run: node scripts/build-plugin.mjs`); continue; }
      try {
        if (readText(dp, repo).replace(/\r\n/g, '\n') !== want) fail(`plugin/skills/${s}/references/${r.name} STALE vs skills/_shared/references/${r.name} — run: node scripts/build-plugin.mjs`);
        else pass(`plugin/skills/${s}/references/${r.name} in sync (shared)`);
      } catch (e) { fail(`plugin/skills/${s}/references/${r.name} compare failed: ${e.message}`); }
    }
  }
}

// 4. plugin dist (committed; served by the marketplace via plugins[].source = "./plugin")
console.log('plugin dist:');
const pluginDir = path.join(repo, 'plugin');
let shared = null;
try { shared = loadShared(path.join(skillsSrc, '_shared')); }
catch (e) { fail(`_shared load failed: ${e.message}`); }
if (!fs.existsSync(pluginDir)) {
  fail('plugin/ missing — run: node scripts/build-plugin.mjs');
} else if (shared) {
  for (const s of skills) {
    const distMd = path.join(pluginDir, 'skills', s, 'SKILL.md');
    if (!fs.existsSync(distMd)) { fail(`plugin/skills/${s} missing — run: node scripts/build-plugin.mjs`); continue; }
    let got;
    try { got = readText(distMd, repo); }
    catch (e) { fail(`plugin/skills/${s} unreadable: ${e.message}`); continue; }
    if (got.includes('<!-- SHARED:')) { fail(`plugin/skills/${s} contains unresolved template markers — run: node scripts/build-plugin.mjs`); continue; }
    let want;
    try { want = renderSkillMd(path.join(skillsSrc, s), shared); }
    catch (e) { fail(`plugin/skills/${s} render failed: ${e.message}`); continue; }
    if (got.replace(/\r\n/g, '\n') !== want.replace(/\r\n/g, '\n')) { fail(`plugin/skills/${s} STALE vs source — run: node scripts/build-plugin.mjs`); continue; }
    compareAux(path.join(skillsSrc, s), path.join(pluginDir, 'skills', s), `plugin/skills/${s}`);
    pass(`plugin/skills/${s} in sync`);
  }
  // Shared references (build-injected into every skill) must match the one source.
  checkSharedReferences(skills, shared);
  // Reverse check: nothing ships from the dist that has no source (orphan guard).
  try {
    const pluginEntries = fs.readdirSync(pluginDir, { withFileTypes: true });
    for (const e of pluginEntries) {
      if (e.isDirectory()) {
        if (!['skills', 'hooks', '.claude-plugin', 'agents', 'commands', 'assets'].includes(e.name)) {
          fail(`plugin/${e.name} is an orphan directory — run: node scripts/build-plugin.mjs`);
        }
      } else if (!['README.md', 'plugin.json', 'hooks.json', 'icon.png', 'NOTICE', 'LICENSE', 'DRAWINGS.md'].includes(e.name)) { // plugin.json + hooks.json: the Antigravity plugin files (CWK-202), authored at plugin-src/
        fail(`plugin/${e.name} is an orphan file — run: node scripts/build-plugin.mjs`);
      }
    }
  } catch (e) { fail(`plugin/ root check failed: ${e.message}`); }

  try {
    const skillsDistDir = path.join(pluginDir, 'skills');
    if (fs.existsSync(skillsDistDir)) {
      const distEntries = fs.readdirSync(skillsDistDir, { withFileTypes: true });
      for (const e of distEntries) {
        if (e.isDirectory()) {
          if (!skills.includes(e.name)) {
            fail(`plugin/skills/${e.name} has no source — run: node scripts/build-plugin.mjs`);
          }
        } else {
          fail(`plugin/skills/${e.name} is an orphan file — run: node scripts/build-plugin.mjs`);
        }
      }
    }
  } catch (e) { fail(`plugin/skills check failed: ${e.message}`); }

  try {
    const hooksDistDir = path.join(pluginDir, 'hooks');
    if (fs.existsSync(hooksDistDir)) {
      const distEntries = fs.readdirSync(hooksDistDir, { withFileTypes: true });
      for (const e of distEntries) {
        if (e.isDirectory()) {
          fail(`plugin/hooks/${e.name} is an orphan directory — run: node scripts/build-plugin.mjs`);
        } else if (!['hooks.json', 'rot-canary-touch.js', 'rot-canary-stop.js', 'coalmine-conductor.js'].includes(e.name)) {
          fail(`plugin/hooks/${e.name} is an orphan file — run: node scripts/build-plugin.mjs`);
        }
      }
    }
  } catch (e) { fail(`plugin/hooks check failed: ${e.message}`); }

  try {
    const manifestDistDir = path.join(pluginDir, '.claude-plugin');
    if (fs.existsSync(manifestDistDir)) {
      const distEntries = fs.readdirSync(manifestDistDir, { withFileTypes: true });
      for (const e of distEntries) {
        if (e.isDirectory()) {
          fail(`plugin/.claude-plugin/${e.name} is an orphan directory — run: node scripts/build-plugin.mjs`);
        } else if (e.name !== 'plugin.json') {
          fail(`plugin/.claude-plugin/${e.name} is an orphan file — run: node scripts/build-plugin.mjs`);
        }
      }
    }
  } catch (e) { fail(`plugin/.claude-plugin check failed: ${e.message}`); }
  // Bundled extras (agents/, commands/) ship verbatim — both-direction guarantee.
  for (const extra of ['agents', 'commands', 'assets']) {
    const src = path.join(repo, extra);
    const dist = path.join(pluginDir, extra);
    if (fs.existsSync(src)) {
      if (!fs.existsSync(dist)) fail(`plugin/${extra} missing — run: node scripts/build-plugin.mjs`);
      else compareAux(src, dist, `plugin/${extra}`);
    } else if (fs.existsSync(dist)) {
      fail(`plugin/${extra} has no source — run: node scripts/build-plugin.mjs`);
    }
  }
  // Two root files ship as they are, one of them binary: plugin/<name> is their bytes, both ways.
  for (const name of ['icon.png', 'NOTICE', 'LICENSE', 'DRAWINGS.md']) {
    try {
      const src = path.join(repo, name);
      const dist = path.join(pluginDir, name);
      if (!fs.existsSync(src)) fail(fs.existsSync(dist) ? `plugin/${name} has no source — run: node scripts/build-plugin.mjs` : `${name} missing — the plugin ships it`);
      else if (!fs.existsSync(dist)) fail(`plugin/${name} missing — run: node scripts/build-plugin.mjs`);
      else if (!shippedBytes(src).equals(shippedBytes(dist))) fail(`plugin/${name} STALE vs source — run: node scripts/build-plugin.mjs`);
      else pass(`plugin/${name} in sync`);
    } catch (e) { fail(`plugin/${name} check failed: ${e.message}`); }
  }
  // R14 / CWK-180: plugin/README.md ships from plugin-src/README.md (the directory refuses a plugin folder without a 40-word README).
  try {
    const readmeSrc = path.join(repo, 'plugin-src', 'README.md');
    const readmeDist = path.join(pluginDir, 'README.md');
    if (!fs.existsSync(readmeSrc)) fail('plugin-src/README.md missing — the plugin folder ships a README');
    else if (!fs.existsSync(readmeDist)) fail('plugin/README.md missing — run: node scripts/build-plugin.mjs');
    else if (readText(readmeSrc, repo).replace(/\r\n/g, '\n') !== readText(readmeDist, repo).replace(/\r\n/g, '\n')) fail('plugin/README.md STALE vs plugin-src/README.md — run: node scripts/build-plugin.mjs');
    else if (readText(readmeDist, repo).split(/\s+/).filter(Boolean).length < 40) fail('plugin/README.md is under 40 words (the directory minimum)');
    else pass('plugin/README.md in sync (>= 40 words)');
  } catch (e) { fail(`plugin/README.md check failed: ${e.message}`); }
  // CWK-202 (09b): the native Antigravity plugin. plugin/plugin.json + plugin/hooks.json ship from plugin-src/ (build-plugin.mjs copies them) and AG runs a hook command from
  // the directory holding hooks.json, so every command is `node <path relative to plugin/> <Event>` naming a script that SHIPS there. A hooks.json naming a missing script
  // would load on AG and fail on every model call, so it is gated here, in both directions (stale or missing against the source, and the shape itself).
  console.log('Antigravity plugin (plugin/plugin.json + plugin/hooks.json):');
  try {
    const AG_EVENTS = ['PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop'];
    for (const f of ['plugin.json', 'hooks.json']) {
      const srcF = path.join(repo, 'plugin-src', f);
      const distF = path.join(pluginDir, f);
      if (!fs.existsSync(srcF)) { fail(`plugin-src/${f} missing - the plugin folder ships it for Antigravity`); continue; }
      if (!fs.existsSync(distF)) { fail(`plugin/${f} missing - run: node scripts/build-plugin.mjs`); continue; }
      if (readText(srcF, repo).replace(/\r\n/g, '\n') !== readText(distF, repo).replace(/\r\n/g, '\n')) fail(`plugin/${f} STALE vs plugin-src/${f} - run: node scripts/build-plugin.mjs`);
      else pass(`plugin/${f} in sync`);
    }
    if (fs.existsSync(path.join(pluginDir, 'plugin.json'))) {
      const am = JSON.parse(readText(path.join(pluginDir, 'plugin.json'), repo));
      if (am.name === 'coalmine') pass("plugin/plugin.json name = 'coalmine'"); else fail(`plugin/plugin.json name = '${am.name}' (want 'coalmine')`);
    }
    if (fs.existsSync(path.join(pluginDir, 'hooks.json'))) {
      const ah = JSON.parse(readText(path.join(pluginDir, 'hooks.json'), repo));
      let handlers = 0;
      for (const [hookName, spec] of Object.entries(ah)) {
        for (const [event, entries] of Object.entries(spec)) {
          if (event === 'enabled') continue;
          if (!AG_EVENTS.includes(event)) { fail(`plugin/hooks.json ${hookName}.${event} is not one of AG's five events`); continue; }
          for (const entry of Array.isArray(entries) ? entries : []) {
            const hs = (event === 'PreToolUse' || event === 'PostToolUse') ? (entry.hooks || []) : [entry];
            for (const h of hs) {
              handlers++;
              const parts = String(h.command || '').split(' ');
              const script = parts[1];
              if (h.type !== 'command') fail(`plugin/hooks.json ${event}: handler type '${h.type}' (AG supports only command)`);
              else if (!(Number.isInteger(h.timeout) && h.timeout > 0 && h.timeout <= 30)) fail(`plugin/hooks.json ${event}: timeout '${h.timeout}' (want an integer 1-30, AG's default is 30)`);
              else if (parts[0] !== 'node' || !script || path.isAbsolute(script) || script.includes('..') || script.includes('\\')) fail(`plugin/hooks.json ${event}: command '${h.command}' is not 'node <path relative to plugin/>'`);
              else if (parts[2] !== event) fail(`plugin/hooks.json ${event}: the trailing argument '${parts[2]}' is not the event name (it switches the hook to AG mode)`);
              else if (!fs.existsSync(path.join(pluginDir, script))) fail(`plugin/hooks.json ${event}: ${script} does not exist (the command names a missing script)`);
              else pass(`plugin/hooks.json ${event} -> ${script}`);
            }
          }
        }
      }
      if (handlers === 0) fail('plugin/hooks.json declares no handler');
    }
  } catch (e) { fail(`Antigravity plugin check failed: ${e.message}`); }
  for (const f of ['hooks/hooks.json', 'hooks/rot-canary-touch.js', 'hooks/rot-canary-stop.js', 'hooks/coalmine-conductor.js', '.claude-plugin/plugin.json']) {
    const distFile = path.join(pluginDir, f);
    if (!fs.existsSync(distFile)) { fail(`plugin/${f} missing — run: node scripts/build-plugin.mjs`); continue; }
    try {
      if (readText(path.join(repo, f), repo).replace(/\r\n/g, '\n') !== readText(distFile, repo).replace(/\r\n/g, '\n')) {
        fail(`plugin/${f} STALE vs ${f} — run: node scripts/build-plugin.mjs`);
      } else pass(`plugin/${f} in sync`);
    } catch (e) { fail(`plugin/${f} compare failed: ${e.message}`); }
  }
  try {
    const mkt = JSON.parse(readText(path.join(repo, '.claude-plugin', 'marketplace.json'), repo).replace(/^\uFEFF/, ''));
    const srcField = mkt.plugins?.[0]?.source;
    if (srcField === './plugin') pass('marketplace serves ./plugin (conformed dist)');
    else fail(`marketplace plugins[0].source is ${JSON.stringify(srcField)} — must be "./plugin" so installs get conformed skills`);
  } catch { /* manifest parse already checked above */ }
}

// 5. optional install target
const arg = process.argv[2];
if (arg && arg.startsWith('-')) {
  // R14 / B-u2-6: a flag-shaped word is not a path; `--help` used to be resolved to ./--help.
  console.error(`Usage: node scripts/verify.mjs [${Object.keys(TARGETS).join('|')}|PATH]   (no argument = verify the repo and dist only)`);
  if (arg !== '--help' && arg !== '-h') fail(`unknown option ${arg}`);
} else if (arg && arg.toLowerCase() === 'claude' && !path.isAbsolute(TARGETS.claude)) {
  fail('your home folder is not an absolute path, so there is no claude target to check');
} else if (arg) {
  const targetKey = arg.toLowerCase();
  // R14 / B-u2-7: own-key lookup, so `verify.mjs constructor` is a path, not Object.
  const dest = Object.hasOwn(TARGETS, targetKey) ? TARGETS[targetKey] : path.resolve(arg);
  console.log(`target ${dest}:`);
  for (const s of skills) {
    const targetMd = path.join(dest, s, 'SKILL.md');
    if (!fs.existsSync(targetMd)) {
      fail(`${s} NOT at target`);
      continue;
    }
    // CWK-137: the target may be a project dir that came with a cloned repo -- bounded,
    // regular-file only, contained in the target.
    const content = readRepoFileBounded(targetMd, dest, MAX_DOC_BYTES);
    if (content === null) { fail(`${s} at target unreadable (a link out of the target, not a regular file, or over ${MAX_DOC_BYTES} bytes)`); continue; }
    if (content.includes('<!-- SHARED:')) {
      fail(`${s} at target contains unresolved template markers!`);
    } else {
      pass(`${s} installed and conformed`);
    }
  }
  // SFC-lite: re-hash installed files vs the manifest baseline (post-install tamper).
  try {
    const { findings, checked } = verifyAgainstManifest(dest);
    for (const f of findings) {
      if (f.level === 'FAIL') fail(`integrity: ${f.msg}`);
      else console.log(`  --   integrity: ${f.msg}`);
    }
    if (checked > 0 && findings.every((f) => f.level !== 'FAIL')) pass(`installed integrity: ${checked} file(s) match manifest hashes`);
  } catch (e) { fail(`integrity check crashed: ${e.message}`); }
}

console.log(ok ? '\nVERIFY: PASS' : '\nVERIFY: FAIL');
// CWK-071: this is the last statement in the file, so `process.exitCode` alone
// halts nothing that would otherwise run -- there is nothing after it.
process.exitCode = ok ? 0 : 1;
