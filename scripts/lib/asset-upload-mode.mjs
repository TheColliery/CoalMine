// A named divergence, closed here: "--clobber only on the first run of a tag" --
// before this, `gh release upload ... --clobber` ran unconditionally on every invocation
// (including a workflow_dispatch re-run), silently overwriting whatever a prior run had
// already published. A published version is immutable (RELEASE-PATTERN.md): once a ZIP is on
// a tag's Release, it must never SILENTLY become a different ZIP.
//
// Pure decision, no network -- fed the SHA256SUMS.txt already on the Release (or null if this
// is genuinely the first run for the tag) and the fresh one this run just built.
//
// MEASURED (CoalFace rehearsal leg c+, run 35760645457): `zip -r` stores entry mtimes,
// so a rebuild NEVER matches the published SHA256SUMS.txt. A re-run of a tag whose assets are
// already published therefore always ends at `fail` -- and that red is the SAFE outcome, the one
// this design keeps: nothing is overwritten, and a fully published tag has nothing left for a re-run
// to do. `skip` stays for a rebuild that genuinely is byte-identical (reproducible zips would make
// it reachable; that cure is a pending decision tied to the prune step). A run that died
// BEFORE SHA256SUMS.txt was uploaded (it uploads last) finds no prior file and uploads normally.
// In the CANON claude-ai-zips.yml the staged files carry the tag commit's time and the zip step zips a sorted list with -X -D under TZ=UTC, so a
// rebuild on the same zip program IS byte-identical and `skip` is reachable; a runner image with a different zip program can still differ, and then `fail` stays the safe
// outcome described above. A room whose own workflow still zips with a plain `zip -r` keeps `fail` as its re-run outcome until it re-copies the workflow.
// `release` is the Release's own state, read in the same listing as its assets: { draft, assets, zips }. A Release with no SHA256SUMS.txt is the ordinary first run only while it is a DRAFT (the canon creates it as a draft,
// attaches everything and publishes last, so a run that died before the sums finds a draft). A PUBLISHED Release with no sums holds ZIPs nothing compared, or none at all, and a re-run never replaces them: `fail`,
// with its own reason for each case. Without `release` (an older caller) the old answer stands.
export function decideUpload(existingSums, freshSums, release = null) {
  if (!freshSums.trim()) return { action: 'fail', reason: 'the SHA256SUMS.txt this run built is empty: it names no ZIP, so there is nothing to compare or to upload; nothing was overwritten' };
  if (existingSums === null && release && !release.draft) {
    if (release.assets === 0) return { action: 'fail', reason: 'published without assets: this version ships without ZIPs. A published Release is immutable, so a re-run does not add them; nothing was overwritten (github.com/TheColliery/.github/blob/main/RELEASE-PATTERN.md, back-filling a missed Release)' };
    if (release.zips > 0) return { action: 'fail', reason: 'the Release of this tag is published and holds ZIPs but no SHA256SUMS.txt beside them, so nothing could be compared and nothing was overwritten: a published version never silently becomes a different one' };
    return { action: 'fail', reason: 'the Release of this tag is published and holds assets but no ZIPs and no SHA256SUMS.txt: a published Release is not changed by a re-run, and nothing was overwritten' };
  }
  if (existingSums === null) return { action: 'upload-clobber', reason: 'no prior SHA256SUMS.txt on this Release -- nothing to clobber, this is the first run for the tag' };
  if (existingSums === freshSums) return { action: 'skip', reason: 'a fresh rebuild matches what is already published byte-for-byte, nothing to upload' };
  return { action: 'fail', reason: 'a fresh rebuild of this tag differs from what is already published, and nothing was overwritten. A rebuild on the same runner image reproduces the published bytes (file times from the tag commit, a fixed file order), so a difference means a different zip program or a changed tree. A published version must never change after the fact; investigate before forcing an overwrite' };
}
