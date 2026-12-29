// Names that a file declares once and never names again: an import, a const/let/var, a function or a class, and a
// destructured name, when no other code of the same file reads it. Zero dependencies (Phoenix #2).
// It DOES see a name used only by a comment or a string: those are blanked first, so such a name counts as unused.
// It does NOT see: a name set and never read (the second of one const, a parameter, a catch name, a nested pattern, a name
// used only in itself, two unused of one name, a key of the same name as a variable); a name read by another file (an export
// is never called unused); a name used only in a dynamic import or eval; a name read through a property of an object it is
// part of. Its answer is a list to read, not a verdict on the file.
import fs from 'node:fs'; import path from 'node:path';
// Comments, strings, regexes and the text of templates become spaces (line breaks stay); the code inside ${ } stays.
export function codeOnly(src) {
  let out = '', i = 0; const stack = []; let last = ''; // last: the last code token, to tell a regex from a division
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const template = () => { // from the char after ` or }
    const s = i; while (i < src.length && src[i] !== '`' && !(src[i] === '$' && src[i + 1] === '{')) i += src[i] === '\\' ? 2 : 1;
    out += blank(src.slice(s, i)); if (src[i] === '`') { out += ' '; i++; last = 'x'; } else if (i < src.length) { out += '  '; i += 2; stack.push('$'); last = '('; }
  };
  if (src.startsWith('#!')) { i = src.indexOf('\n'); if (i < 0) return ''; out = ' '.repeat(i); }
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { let e = src.indexOf('\n', i); if (e < 0) e = src.length; out += blank(src.slice(i, e)); i = e; continue; }
    if (c === '/' && d === '*') { let e = src.indexOf('*/', i + 2); e = e < 0 ? src.length : e + 2; out += blank(src.slice(i, e)); i = e; continue; }
    if (c === "'" || c === '"') { const s = i++; while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1; i++; out += blank(src.slice(s, i)); last = 'x'; continue; }
    if (c === '`') { i++; out += ' '; template(); continue; }
    if (c === '/' && (last === '' || /^(?:[(,=:[!&|?{};+\-*%<>~^]|return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield|=>)$/.test(last))) {
      const s = i++; let cls = false; while (i < src.length && (cls || src[i] !== '/') && src[i] !== '\n') { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++; } i++; while (/[a-z]/.test(src[i] ?? '')) i++;
      out += blank(src.slice(s, i)); last = 'x'; continue;
    }
    if (c === '{') stack.push('{'); if (c === '}') { if (stack.pop() === '$') { out += ' '; i++; template(); continue; } }
    const w = /^[A-Za-z_$][\w$]*|^\d[\w.]*/.exec(src.slice(i, i + 200)); if (w) { out += w[0]; i += w[0].length; last = w[0]; continue; }
    if (src.startsWith('...', i)) { out += '   '; i += 3; last = ','; continue; } // a spread is not a property read
    out += c; if (!/\s/.test(c)) last = c === ')' || c === ']' ? 'x' : c; i++;
  }
  return out;
}
const names = (pat) => pat.split(',').map((p) => p.trim().replace(/=.*$/s, '').trim()).filter((p) => p && !/[{[]/.test(p)).map((p) => (p.includes(':') ? p.split(':').pop() : p.split(/\s+as\s+/).pop()).trim()).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
export function unusedNames(src) {
  const code = codeOnly(src); const found = []; const add = (n, at) => { if (!n.startsWith('_')) found.push([n, at]); };
  for (const m of code.matchAll(/(?<![\w$.])import\s+(?!\()([^;'"]*?)\s*from\b/g)) { const b = /\{([^}]*)\}/.exec(m[1]); if (b) for (const n of names(b[1])) add(n, m.index); for (const n of names(m[1].replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+/, ''))) add(n, m.index); }
  for (const m of code.matchAll(/(?<![\w$.])(export\s+(?:default\s+)?)?(?:async\s+)?(const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*|\{[^{}]*\}|\[[^[\]]*\])/g)) { if (m[1]) continue; if (/^(?:function|class)/.test(m[2]) && /(?:[=(,:?&|[!>]|\b(?:return|yield|await|default|new|typeof|void))\s*$/.test(code.slice(Math.max(0, m.index - 80), m.index))) continue; /* a function expression names itself */ if (/^[{[]/.test(m[3])) { for (const n of names(m[3].slice(1, -1))) add(n, m.index); } else add(m[3], m.index); }
  return found.filter(([n]) => (code.match(new RegExp(`(?<![\\w$.])${n.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\w$])`, 'g')) ?? []).length === 1).map(([n, at]) => ({ name: n, line: code.slice(0, at).split('\n').length }));
}
export function filesOf(root) { const out = []; for (const d of ['scripts', 'hooks', '.github/scripts']) for (const f of fs.readdirSync(path.join(root, d), { recursive: true })) { const p = path.join(root, d, f); if (/\.(?:mjs|cjs|js)$/.test(f) && !(d === 'hooks' && /^_shared[\\/]/.test(f)) /* pasted into the hooks, which are read */ && fs.lstatSync(p).isFile()) out.push(p); } return out; }

