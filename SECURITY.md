# Verifying CoalMine

CoalMine is verified under the same framework as **[CoalTipple](https://github.com/TheColliery/CoalTipple/blob/main/SECURITY.md)**: all execution hooks follow the [Phoenix-13 commandments](https://github.com/TheColliery/.github/blob/main/hooks-safety.md), the plugin build (`node scripts/build-plugin.mjs`) is reproducible from source byte for byte (the claude.ai ZIPs are reproducible too: the workflow zips a sorted file list and sets every stored file time to the tag commit's time), and security scans are event-driven, not run on every release (the last scan actually verified is pinned under Independent Scanning below).

---

## 🔒 Reporting a Vulnerability

Report a security issue in this repo through GitHub's private vulnerability reporting—[Security → Report a vulnerability](https://github.com/TheColliery/CoalMine/security/advisories/new)—never a public issue. In scope: everything this repo ships—the canary skills, the shipped hooks, the installer and other `scripts/`, the `plugin/` dist, and the PowerShell fallback hooks and platform hook-config templates we publish for manual install. Out of scope: a vulnerability in a third-party skill or codebase a canary merely scans—report that to its own maintainer. This is a one-person-maintained project. We acknowledge a report within 5 days, send an assessment within 10 days, and disclose publicly once the fix ships, or at 90 days at most. During an absence announced on the maintainer's GitHub profile, the 5 days count from the first day back. Where we decide not to fix, you are told that and why. A public GitHub issue remains the right channel for an ordinary, non-security bug.

Fixed vulnerabilities are published as [Security Advisories](https://github.com/TheColliery/CoalMine/security/advisories).

---

## 🔑 Commit & Tag Signatures

Release tags are SSH-signed (`gpg.format=ssh`) with the key below, and a release tag is what to check before you trust a release:

```bash
echo "* ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEtqTWGKhX1Dk9nZP8ns13Wl5zsO1Cz3VlTS6m1p2fP9" > CoalMine_signers
git config gpg.ssh.allowedSignersFile ./CoalMine_signers
git tag -v "$(git describe --tags --abbrev=0)"
```

It passes only when the line reads `Good "git" signature for *` and nothing after it says `No principal matched`: git prints `Good "git" signature` for a tag that any other key signed, too. A pass covers the tag, the commit it names and every file in that commit, and not what came after it: check that tag out (`git checkout --detach refs/tags/<tag>`) before you use the files, because a fresh clone stands on the newest commit. It does not cover a file attached to the release, such as a ZIP, which is built from that commit afterwards. A single commit needs no check of its own, and many do not verify with this key: a commit merged on GitHub carries GitHub's own signature, which shows that GitHub made the commit and that nobody has changed it since, and does not show that the maintainer looked at it.

When the signing key changes, the older key stays listed here beside the new one, as a second `echo` line that ends in `>> CoalMine_signers`: a tag signed before the change verifies only against the key that signed it. A key that was replaced because somebody else may hold it is taken out instead, and this section says from which date. The check above then refuses every tag that key signed; go by it and not by GitHub's badge, which may still read Verified.

---

## 📦 Dist Integrity

The `plugin/` distribution directory is generated output gated by checks:
* **Pre-commit/Pre-push Gates:** `node scripts/verify.mjs` automatically re-renders skills from source and byte-compares the committed output to prevent drift.
* **Reproducible Builds:** Any user can clone, run `node scripts/build-plugin.mjs`, and verify the output is byte-identical.
* **Test Suite:** `node --test` runs the zero-dependency unit and hermetic-hook tests (an explicit file list, wired into the git hooks).

---

<!-- version-transition: SkillSpector scan—the re-scan is automatic on one event (E2: this repo's own version bump, gated by a per-repo baseline diff); a genuinely new attack surface is a second, by hand. Record the version/score/date/commit here only after a real scan, and REPLACE this section, never append to it. Last run: SkillSpector v2.13.4 (pin 5482446) · CoalMine v3.28.13 (commit 768842e) · 2026-11-26 · 100/100 · 36 findings, none a defect, static coverage partial (52/58 files). -->
## 🔬 Independent Scanning—NVIDIA SkillSpector

CoalMine is evaluated against [NVIDIA SkillSpector](https://github.com/NVIDIA/skillspector), run locally via `uvx` (no install), static stage only (`--no-llm`).

* **Scan:** 2026-11-26 (`2026-11-26T21:27:29Z`), CoalMine v3.28.13 (commit `768842e`, the `v3.28.13` tag), SkillSpector v2.13.4 pinned to commit `5482446` (`54824463814a0be01360792523ec7245a69190fc`).
* **Score:** 100/100 (CRITICAL static). **36 findings, none a defect**, each read at its source line.
* **Finding classes:**
  * RA1 Self-Modification ×10—the consent-gated Self-Updating text: the hook only schedules, the agent offers the platform's own `claude plugin update`.
  * RA2 Session Persistence ×18—prose and comments about local files, none of which sets up anything that runs (the README sentence on what the hooks write, the Stop hook's kill-switch text, one sentence in each skill's `problem-report.md`, comments in the hooks).
  * AS1 Agent Config Directory Access ×2—a read-only `grep` of the project's rules home for CoalMine's freshness stamps.
  * AR1 Anti-Refusal Statement ×1—"Always answer **in the user's language**", a localization rule.
  * TM3 Unsafe Defaults ×2—comments naming the world-writable temp residual; the code answers it with `0o700` folders, `0o600` files, a symlink refusal and, where user ids exist, a refusal of a folder owned by another user or open to group or other writes.
  * AS3 Skill Enumeration ×2—the README disclosure that `gold-standard` reads project memory only to verify it, and a comment in the Stop hook naming `skills/rot-canary/SKILL.md` as the file that repeats its English sentences (the hook reads nothing under `skills/`).
  * BH1 Bundled hooks can execute when matching lifecycle events occur ×1—the scanner's standing note that a plugin registering hooks should have its reach reviewed.
* **Coverage:** partial, 52 of 58 files fully inspected. The three hook files are among the partial ones, so each change to the hooks is read by hand at review.

Earlier scans are in this file's git history. Scanning is event-driven (this repository's own version bump, or a genuinely new attack surface); this record names the last scan actually run.

---

## 🛡️ Structural Safety (Phoenix-13)

Security is built structurally. Every hook obeys the [Phoenix-13 rules](https://github.com/TheColliery/.github/blob/main/hooks-safety.md) (zero-dependency, no network, no child processes, fail-silent, session cleanup). No hook has a data-exfiltration path.

The same three Node hooks also carry an **Antigravity mode** (selected by the event-name argument wired in [`platform-configs/hooks/antigravity-hooks.json`](platform-configs/hooks/antigravity-hooks.json)): identical Phoenix-13 posture, output restricted to a single `{"injectSteps":[{"ephemeralMessage":...}]}` JSON line from the conductor (the current AG `PreInvocation` output contract; the Stop hook, after an edit, emits `{"decision":"continue","reason":...}`, which holds that stop once to ask for the scan, the same as Claude Code's block, and otherwise the no-op `{}`: it never does so after an `error` or `max_steps_exceeded` stop, nor a second time for a batch already acknowledged), and apart from that held stop, at most once per edit batch, CoalMine never blocks on Antigravity.

---

## 🧱 Reads of a user's config — what is not covered

The hooks and `configure.mjs` read a project config, and the rule files the conductor scans, that a cloned repository can plant. A reader decides the entry is a plain file, or a link that stays inside its own folder, and then opens it by name. A link's identity is taken from the target its one realpath resolved, never from a second stat of the name, and the opened handle's device and inode are compared with that identity. So a file swapped, or a link retargeted, after the identity was taken is refused and never read. The chain walk also pins the entry's own folder and checks it again before and after a link's identity is taken, so one swap of that folder after the chain check is refused too. Where a volume reports no inode, the compare is skipped.

**Not covered:** a timed multi-swap of a folder in the chain, back and forth around the check and the open, and a swap of the resolved file's own name before its identity is read (the window a plain file has). Either needs a local process with write access to the config folder, racing the run. The reason is the platform's: Node offers no handle-relative open (no `*at()` call), and `/proc/self/fd` exists on Linux only. CoalLedger's T-82 answer measured this; it is kept in the umbrella's dispatch scratchpad as 29np-t82-answer.md, which is local to the maintainers.

**Writes and removes.** `install.mjs`, `configure.mjs` and the hooks also write and delete files. Covered: agent config files, the install manifest, the default settings and the project config are written by one helper that refuses a link or a non-regular file at the target, or a link at a folder between the root and the file, then writes a temp file created exclusively and renames it over the target (`configure.mjs --global` has no project root and writes through a link at `~/.claude/.coalmine.json`, on purpose). The installer and `configure.mjs` start no other program. The installer checks a skill folder's path before it removes it, and removes a work folder only when it carries the installer's own mark or is empty. A trigger file keeps CoalMine's section between two marker lines; the installer replaces that section only where its text is one CoalMine wrote (blanks and line ends do not count), or nothing stands between the markers, and leaves any other text as it is. Uninstall takes out every section whose text CoalMine wrote and names each place it keeps; every other byte of the file stays, but for one blank line right above a section. Before it writes, uninstall copies the file to `<file>.bak` (or moves it there where nothing but blanks would be left), and it looks at the file once more just before the new text is put in place: a file that changed while the run was at work is left as it is. On install and uninstall it deletes a git hook only in the repository's own hooks folder and only when the whole file is exactly one that a CoalMine version wrote, discards a `.pre-coalmine` backup only when that backup is such a file too, and moves back only the backup the installed hook recorded. Where the project's `.git` is not a plain folder (a worktree, most submodules, a separate git folder or a link), the installer looks at no hook and changes nothing. An old hook stays there and goes on working until you remove it by hand. On uninstall it removes the install manifest by name. The conductor removes the old update stamp by name. The hooks remove a marker temp or sweep stamp only if the same call created it. The rendered `SKILL.md` and the work folder's mark are written by plain name inside the installer's work folder, without that helper. The Stop hook's sweeps delete old temp files by name and age.

**Not covered:** the check and the write or remove are separate lookups. A local process with write access to a folder in the chain that renames or swaps it between the two can make a write land, or a recursive delete remove, somewhere the check never looked. The reason is again the platform's: Node offers no handle-relative open, rename or recursive delete.

---

## 🩺 Debug Hatch

Off by default. Set `COALMINE_DEBUG` in the environment that starts the agent and the three Node hooks append two or three short JSON lines per run to `~/.claude/coal/coalmine/debug-hatch.jsonl`, rotated to `debug-hatch.1.jsonl` before a write would take it past 256 KiB, so the two files stay under 512 KiB. Each line holds a timestamp, a severity, the hook name, the platform, the Node version, an event name and, for a refusal, a crash or a finished run, a guard name, the error name and code, the hook's own file name and line, or short counts and true/false flags. It records structure only: a value is kept if it is a number, a true/false or a short plain word, anything else (a path, a line break, free text) is written as `redacted`, and nothing is read out of the hook payload. Nothing is written to stdout or stderr, and nothing leaves the machine unless you attach the file to a report yourself. The stop hook removes either file once it is older than `tempSweepStaleDays` days in your global config (7 if unset; a project config is ignored), whether or not the hatch is still on. On Linux and macOS the file is created at mode `0600` and opened without following links, and a folder the hatch creates itself gets mode `0700`; on Windows those modes and that flag do not apply, so the hook refuses a path that is not a plain file just before it opens it.
