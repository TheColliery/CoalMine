// link-hosts.mjs -- the hosts the front-door link check may ask, each with the day a person or a seat read it and what was decided.
//
// THE RULE: before a machine of ours asks a host we do not operate, somebody has read that host's robots file and its terms. This file is the record
// of that reading, and the engine (scripts/lib/front-door-links.mjs) asks no host that is not on it: such a link is printed as "not checked", never as a failure.
// A verdict is one of four:
//   open    its pages may be asked by this check
//   own     a host whose pages we decide ourselves
//   api     its pages are never asked: a link into it is answered by the host's documented REST API (github.com alone today)
//   closed  this check does not ask it
// A key is the host exactly as a URL parser writes it: lower case, and a port only where it is not the scheme's own. A subdomain is another host with a line of its own.
// The check judges no robots file and changes no line here. An open line may keep the sha256 of the robots file its host was read with (`robots`): the check then reads that file first at each run
// and asks the host nothing more when it is not the same, byte for byte. That is for a host that is open only while the file stays as it was read. A line is added or changed by whoever read the host, with the day of that reading.
// WHAT A LINE DOES NOT SAY: a host is read for the paths linked on the day of its reading, and the check cannot tell a path nobody read. So a new link into a listed host, on a path that was not
// read, goes to whoever keeps these readings first (in the house, its legal seat, which read the lines of 2026-12-25 too), before the link ships. The same reader reads each line again when the host's robots file or terms are
// known to have changed, and at the latest 90 days after its day. The 90 is a number of this list's own, taken from no rule and binding no other list; nothing here reminds anyone.
// On a pull request the check uses the list of the branch the pull request goes into (the workflow), so a line added there opens its host only once it is merged. One exception: while that branch
// holds no list yet, there is none to take, and the pull request that brings the first one is checked with its own.
export const VERDICTS = ['open', 'own', 'api', 'closed'];
export const LINK_HOSTS = new Map([
  ['agentskills.io', { verdict: 'open', read: '2026-12-24' }],
  ['creativecommons.org', { verdict: 'open', read: '2026-12-25' }],
  ['curl.se', { verdict: 'open', read: '2026-12-24' }],
  ['opensource.guide', { verdict: 'open', read: '2026-12-25', robots: 'bf48120eb556d682f3cda685f75e42fadfad6a32739577a57660db710053df08' }], // open only while its robots file is the one read that day
  ['registry.npmjs.org', { verdict: 'open', read: '2026-12-24' }], // the registry's public API: its root answers a plain GET
  ['www.contributor-covenant.org', { verdict: 'open', read: '2026-12-24' }],
  ['www.cve.org', { verdict: 'open', read: '2026-12-24' }],
  ['www.w3.org', { verdict: 'open', read: '2026-12-25' }],
  ['docs.thecolliery.org', { verdict: 'own', read: '2026-12-24' }],
  ['kolwen.com', { verdict: 'own', read: '2026-12-25' }],
  ['thecolliery.org', { verdict: 'own', read: '2026-12-24' }],
  ['github.com', { verdict: 'api', read: '2026-12-24' }],
  ['developers.cloudflare.com', { verdict: 'closed', read: '2026-12-24' }],
  ['docs.github.com', { verdict: 'closed', read: '2026-12-24' }],
  ['img.shields.io', { verdict: 'closed', read: '2026-12-24' }],
  ['www.bestpractices.dev', { verdict: 'closed', read: '2026-12-24' }],
  ['www.gitbook.com', { verdict: 'closed', read: '2026-12-25' }],
]);
