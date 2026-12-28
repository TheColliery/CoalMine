// Texts that ship (65s4 part 2): the due lines, the update command, and the README and SECURITY faces.
// Each check reads the tree this file sits in. The frozen due-line strings are the canon's text, copied once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const FROZEN_AUTO = "[self-update due] Standing consent for the check (updateMode auto): do now steps 1 and 2 of the /coalmine:update command (`commands/update.md` in the plugin's folder) as they are written there, and check in no other way. With no network, or no answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy), without asking for it now. The hook only scheduled this.";
const UPDATE_STEP_1 = "**Check.** Read the newest published version at `https://api.github.com/repos/TheColliery/CoalMine/releases/latest` (its `tag_name`), with your web-fetch tool, or with `curl` where you have none. Run no `git` for this check, from any folder. If that address gives no answer, step 1 has no answer.";
const FROZEN_REMIND = "[self-update due] Reminder only (updateMode remind): tell the user in one line that an update check is due and that /coalmine:update runs it. Do not check and do not ask.";

// every shipped file an agent reads: the source folders and their built copies
const SHIPPED_DIRS = ['skills', 'commands', 'agents', 'hooks', 'plugin/skills', 'plugin/commands', 'plugin/agents', 'plugin/hooks'];
function walk(dir) {
  const full = path.join(REPO, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test('no file an agent reads holds "node scripts/" (the shared README is ours alone and does not ship)', () => {
  const hits = SHIPPED_DIRS.flatMap(walk)
    .filter((rel) => rel !== path.join('skills', '_shared', 'README.md'))
    .filter((rel) => /\.(md|js|cjs|mjs|json|template)$/.test(rel))
    .filter((rel) => read(rel).includes('node scripts/'));
  assert.deepEqual(hits, []);
});

test('the auto and remind due lines are the agreed text, letter for letter', () => {
  const conductor = read('hooks/coalmine-conductor.js');
  assert.ok(conductor.includes(JSON.stringify(FROZEN_AUTO)), 'the auto line differs from the agreed text');
  assert.ok(conductor.includes(JSON.stringify(FROZEN_REMIND)), 'the remind line differs from the agreed text');
});

test('the update command: step 1 is the agreed line, and the file names no git command and no ls-remote', () => {
  const update = read('commands/update.md');
  assert.ok(update.includes('1. ' + UPDATE_STEP_1), 'step 1 differs from the agreed line');
  assert.doesNotMatch(update, /\bgit\s+\S/, 'the update command names a git command');
  assert.doesNotMatch(update, /ls-remote/, 'the update command names ls-remote');
});

test('the README holds no table row that tells a reader to run a relative script', () => {
  const rows = read('README.md').split('\n').filter((l) => l.startsWith('|'));
  assert.deepEqual(rows.filter((l) => l.includes('node scripts/')), []);
});

test('the README and SECURITY name core.hooksPath at most once, and no sentence says the installer writes a git hook', () => {
  for (const rel of ['README.md', 'SECURITY.md']) {
    const text = read(rel);
    assert.ok((text.match(/core\.hooksPath/g) || []).length <= 1, rel + ' names core.hooksPath more than once');
    assert.doesNotMatch(text, /installs a small pre-commit/, rel + ' says the installer writes a pre-commit hook');
  }
});
