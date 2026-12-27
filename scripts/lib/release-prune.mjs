// Which release ZIP assets a
// stable-tag push should prune. Pure SELECTION logic only -- no network call lives here, so
// the decision is unit-testable without touching the GitHub API. The executor
// (prune-release-zips.mjs) makes the actual DELETE calls, and only when a room has opted in
// (the flag is checked in the workflow's `if:`, not here) -- nothing in this file, or in the
// executor it feeds, runs unprompted.
//
// Keeps: the assets of the LATEST stable release plus ONE previous stable release -- the
// rollback a user who updated and broke can take without a rebuild. In a multi-package repository
// (tags `<pkg>-vX.Y.Z`) that is two for EACH package: its users take the rollback of their own
// package. Everything else: the
// Release record and the tag are NEVER touched (history is evidence, the red-run law's own
// shape); only a .zip asset (any .zip: the claude.ai skill ZIPs are the only ZIPs the workflow
// attaches) or the digest file is a candidate -- a room that attaches something else to an old
// Release keeps it untouched.

const PRUNABLE_NAME = /\.zip$|^SHA256SUMS\.txt$/;
const VERSION = /^(?:([a-z][a-z0-9]*)-v|v?)(\d+)\.(\d+)\.(\d+)$/; // group 1: the package, in a multi-package repository's `<pkg>-vX.Y.Z`
const read = (r) => VERSION.exec(String(r.tag_name || '').trim());
const parts = (r) => read(r)?.slice(2).map(Number) ?? null;
// GitHub's times name their zone. A time that names none is read as UTC, never as the time of the machine this runs on; one that cannot be read ends the run: a list with a broken entry is not one to delete by
function published(r) {
  const s = String(r.published_at ?? '').trim();
  const at = Date.parse(/:\d\d(?:\.\d+)?$/.test(s) && !/[+-]\d\d:\d\d$/.test(s) ? `${s}Z` : s);
  if (Number.isNaN(at)) throw new Error(`the Release ${JSON.stringify(r.tag_name)} has no time that can be read (${JSON.stringify(r.published_at)}): nothing is pruned`);
  return at;
}
function compareVersionDesc(a, b) {
  const pa = parts(a); const pb = parts(b);
  if (pa && pb) { for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i]; return 0; }
  if (pa || pb) return pa ? -1 : 1;
  return published(b) - published(a);
}

// releases: the array `GET /repos/{o}/{r}/releases` returns (or a same-shaped fixture) --
// each a {tag_name, prerelease, draft, published_at, assets: [{id, name}]} object.
// Returns { keptReleases: [tag_name, ...], assetsToDelete: [{tag_name, id, name}, ...] }.
export function selectAssetsToPrune(releases, keep = 2) {
  // Ranked by VERSION, never by publish date: a Release back-filled for an older tag is published after
  // the newer ones, and a date order would keep it and prune the real newest. A tag that is not vX.Y.Z ranks below every SemVer tag, by date.
  const lines = new Map(); // package ('' for every tag that names none) -> its stable releases
  for (const r of releases.filter((x) => !x.prerelease && !x.draft)) {
    published(r); // every time is read before anything is ranked, so an unreadable one ends the run even where no comparison asks for it
    const pkg = read(r)?.[1] ?? '';
    lines.set(pkg, [...(lines.get(pkg) ?? []), r]);
  }
  const ranked = [...lines.values()].map((l) => l.sort(compareVersionDesc));
  const keptReleases = ranked.flatMap((l) => l.slice(0, keep)).map((r) => r.tag_name);
  const olderStable = ranked.flatMap((l) => l.slice(keep));
  const assetsToDelete = [];
  for (const r of olderStable) {
    for (const a of r.assets || []) {
      if (PRUNABLE_NAME.test(a.name)) assetsToDelete.push({ tag_name: r.tag_name, id: a.id, name: a.name });
    }
  }
  return { keptReleases, assetsToDelete };
}
