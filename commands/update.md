---
description: CoalMine self-update — check for a newer CoalMine version and offer to apply it, or set how updates are handled
---

CoalMine keeps itself current through the conductor (session start), gated by `.coalmine.json` `updateMode` (ask | auto | remind | off, default ask) and throttled to once per `updateCheckDays` (default 14). This command is the agent procedure each mode triggers — and a manual entry point. Always answer in the user's language; offer choices via your question tool; never spend tokens or change config without a chosen option.

**Config reads — every config key, always the CASCADE, never the bare project file:** `~/.claude/.coalmine.json` first, then the project config (own agent dir → other known agent dirs → legacy `<gitroot>/.claude/.coalmine.json`, then `<gitroot>/.coalmine.json`); project wins per key **EXCEPT** the conductor's own safety clamps — `scanEverything`/`updateMode`/`enableConductor`/`rotCanaryMode` are clamped safer-value-wins (a project can only quieten, never escalate, among the clamp's own known values; an absent global reads as the schema default and is clamped the same way — an unrecognized project value is not validated here), and `disabledCanaries` union-merges (a project adds, never drops); `scanExcludePaths` comes from the global config only.

**ask** — present the 3-way choice via your question tool:
- **auto** — the agent web-checks on a ~`updateCheckDays` cadence and offers updates (~1-2K tokens/check).
- **remind** — a free periodic reminder; the user runs the update themselves.
- **off** — no reminders.

Save the pick (no forced check — the chosen mode drives future sessions):
Set `"updateMode"` to the picked value (`auto`, `remind` or `off`) in `~/.claude/.coalmine.json` (the plugin ships no `scripts/`, so there is no `configure.mjs` to run from a plugin install).

**auto** (the version CHECK — the only token spend, standing-consented):
With no network, or no
answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy),
without asking for it now; step 3 needs no network. Never assume a network or a version.

1. **Check.** Read the newest published version at `https://api.github.com/repos/TheColliery/CoalMine/releases/latest` (its `tag_name`), with your web-fetch tool, or with `curl` where you have none. Run no `git` for this check, from any folder. If that address gives no answer, step 1 has no answer.
   Compare the newest `vX.Y.Z` with the `version` in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`: that is the copy that runs. A marketplace folder, a clone and the project's own folder hold other copies, which may be newer: do not read the version there. If this line still shows the name with its dollar sign and no path, your agent does not fill it in: use the folder from which this command was loaded.
2. **Offer (consent-gated, the only token spend).** Newer available: OFFER `claude plugin update coalmine@coalmine`
   (the plugin id, in lower case), then a restart; on a file-copy install, offer to copy the updated files again.
   Already current: say so in one line.

3. Rule freshness (a separate, free, local nudge the conductor also raises, unless `updateMode` is `off`, which silences it too): if gold-standard `coalmine: verified` stamps in `.claude/rules/`, `.agents/rules/`, or `AGENTS.md` are past their `revalidate Nd` date, offer `/gold-standard` RE-VALIDATE — see `/coalmine:stats` for the per-rule table. This is local-only and never spends tokens.

**remind** — nothing for the agent to do; the conductor already surfaced the free reminder line. (If invoked manually, run the **auto** check above on request.)

**off** — no update activity.
