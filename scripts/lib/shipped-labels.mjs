// House labels in SHIPPED text (36a pass 2, class 1). A label means something only inside this house: a queue row, an owner
// card, a board or campaign number, a room ticket, a CodeRabbit ticket, a round tag, an "owner sheet" mention, a sheet code, or
// (in a code comment) a bare review code. A stranger who reads the plugin cannot resolve one, so each is a finding.
//
// Two strengths, by file kind: PROSE (.md under the shipped prefixes) and a quoted string in code must hold ZERO labels; a code
// file's remaining label-bearing lines (its comments) are held under a per-file COUNT that may only fall (the ratchet, in the test).
// The reader is bounded (repo-fs.mjs), so this gate obeys the same read census as the rest of scripts/lib. Zero-dep.
import fs from 'node:fs';
import path from 'node:path';
import { readRepoFileBounded, MAX_DOC_BYTES } from './repo-fs.mjs';

export const PREFIXES = ['plugin', 'skills', 'hooks', 'alt'];
const PROSE_EXT = new Set(['.md']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ps1', '.json']);
const CODE_COMMENT = /^\s*(\/\/|#|\*|\/\*)/;
const QUOTED = /'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g;

// The label shapes. Each is a finding wherever it sits in prose.
export const SHAPES = [
  { name: 'queue row', re: /\b(UMB|CWK|CW|LWK)[0-9]?-[0-9]+\b/ },
  { name: 'owner card', re: /\bBB-[0-9]+\b/ },
  { name: 'board or campaign number', re: /\b[Bb]oard #[0-9]+|\bcampaign #[0-9]+/ },
  { name: 'room ticket', re: /\bT-[0-9]{2,}[a-z]?(?:-[0-9]+)?\b/ },
  { name: 'CodeRabbit ticket', re: /\bt[0-9]{3}\b/ },
  { name: 'round tag', re: /\b[rR][0-9]{1,3}[a-z]?\b/ },
  { name: 'owner sheet', re: /owner sheet/i },
  { name: 'sheet code', re: /\b[A-Z]{2,3}-[0-9]+\b/ },
];
// A bare review code (F2, M1, L1) is a label only inside a code comment: in prose or code it is just a letter and a digit.
export const COMMENT_ONLY_SHAPES = [{ name: 'review code', re: /\b[FML][0-9]\b/ }];

// The real non-ID tokens the shapes above would otherwise catch. Each entry names the reason it is not a house label.
export const ALLOW = [
  { re: /\bUTF-(?:8|16)\b/g, reason: 'a character encoding\'s standard name' },
  { re: /\bSHA-256\b/g, reason: 'a hash function\'s standard name' },
  { re: /\bCWE-[0-9]+\b/g, reason: 'an identifier from the public CWE weakness list' },
  { re: /\bISO-8601\b/g, reason: 'the date and time standard\'s name' },
];

// The text with the allowed standard tokens blanked out, so a standard's name never reads as a sheet code.
export function stripAllowed(text) {
  let t = text;
  for (const a of ALLOW) t = t.replace(a.re, ' ');
  return t;
}

// The name of the first label shape the text holds, or null. A review code counts only when the line is a code comment.
export function shapeOf(text, isCodeComment) {
  const t = stripAllowed(text);
  for (const s of SHAPES) if (s.re.test(t)) return s.name;
  if (isCodeComment) for (const s of COMMENT_ONLY_SHAPES) if (s.re.test(t)) return s.name;
  return null;
}

// Every shipped file under the prefixes, repo-relative and sorted. A symlink is not followed and not listed.
export function shippedFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = `${rel}/${ent.name}`;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full, r); continue; }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name);
      if (PROSE_EXT.has(ext) || CODE_EXT.has(ext)) out.push(r);
    }
  };
  for (const p of PREFIXES) {
    const d = path.join(root, p);
    if (fs.existsSync(d)) walk(d, p);
  }
  return out.sort();
}

// A quoted string in a code line that holds a label: a label a hook can print.
function quotedLabel(line) {
  for (const m of line.matchAll(QUOTED)) {
    const s = m[1] ?? m[2] ?? m[3];
    if (shapeOf(s, false)) return true;
  }
  return false;
}

// The scan: zero = every label in prose or in a quoted code string; counts = label-bearing lines per code file (the ratchet).
export function scanShipped(root, maxBytes = MAX_DOC_BYTES) {
  const zero = [];
  const counts = {};
  for (const rel of shippedFiles(root)) {
    // The reader lstats the path it is given, so the path is joined to the root: a bare relative name would resolve against the cwd.
    const text = readRepoFileBounded(path.join(root, rel), root, maxBytes);
    if (text === null) { zero.push({ file: rel, line: 0, shape: 'unreadable', text: '' }); continue; }
    const prose = PROSE_EXT.has(path.extname(rel));
    text.split(/\r?\n/).forEach((line, i) => {
      const comment = !prose && CODE_COMMENT.test(line);
      const shape = shapeOf(line, comment);
      if (!shape) return;
      if (prose) { zero.push({ file: rel, line: i + 1, shape, text: line }); return; }
      if (!comment && quotedLabel(line)) { zero.push({ file: rel, line: i + 1, shape, text: line }); return; }
      counts[rel] = (counts[rel] || 0) + 1;
    });
  }
  return { zero, counts };
}
