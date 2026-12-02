import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * KAN-7 rework regression: every className token used by the KAN-7 views
 * and the app shell MUST exist in app.css (the rework round 1 defect was
 * exactly this: a modal rendered unstyled because its classes were never
 * defined). Template-literal tokens (e.g. `status-${x}`) are checked as
 * prefixes against the defined class set.
 */

const CLIENT_DIR = resolve(__dirname, '..', '..');
const FILES = [
  'rewards/CatalogView.tsx',
  'rewards/WalletView.tsx',
  'components/AppShell.tsx',
];

const css = readFileSync(resolve(CLIENT_DIR, 'styles/app.css'), 'utf8');
const definedClasses = new Set<string>();
for (const match of css.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
  definedClasses.add(match[1]);
}

function classNamesUsedIn(source: string): string[] {
  const tokens = new Set<string>();
  for (const match of source.matchAll(/className=(?:"([^"]*)"|'([^']*)'|(\{[^}]*\}))/g)) {
    if (match[1] !== undefined || match[2] !== undefined) {
      // Static string: every whitespace-separated token is a class.
      for (const part of (match[1] ?? match[2] ?? '').split(/\s+/)) {
        if (part) tokens.add(part);
      }
      continue;
    }
    // Brace expression: collect quoted literals and template fragments, but
    // skip comparison operands (e.g. the 'all' in `filter === 'all' ? ...`).
    const expr = (match[3] ?? '').replace(/\$\{[^}]*\}/g, '\u0000');
    for (const m of expr.matchAll(/'([^']*)'|"([^"]*)"|((?:[a-zA-Z0-9_-]+\s*)?\u0000(?:\s*[a-zA-Z0-9_-]+)?)/g)) {
      if (m[3] !== undefined) {
        // Template fragment adjacent to a placeholder — one dynamic token
        // of the form [prefixClass]\u0000[completeClass] (either side optional).
        tokens.add(m[3].replace(/\s+/g, ''));
        continue;
      }
      const literal = m[1] ?? m[2] ?? '';
      const before = expr.slice(0, m.index ?? 0).replace(/\s+$/, '');
      const after = expr.slice((m.index ?? 0) + m[0].length).replace(/^\s+/, '');
      // Comparison operand, not a class: `x === 'lit'` / `? 'lit' : ...`.
      if (before.endsWith('===') || before.endsWith('!==') || before.endsWith('?') || after.startsWith(':')) {
        continue;
      }
      for (const part of literal.split(/\s+/)) {
        if (part) tokens.add(part);
      }
    }
  }
  return Array.from(tokens);
}

describe('stylesheet class contract (KAN-7)', () => {
  it('defines every className used by the rewards views and the app shell', () => {
    const missing: string[] = [];
    for (const file of FILES) {
      const source = readFileSync(resolve(CLIENT_DIR, file), 'utf8');
      for (const token of classNamesUsedIn(source)) {
        if (token.includes('\u0000')) {
          // Dynamic template: `prefix\u0000complete`. The prefix may end
          // mid-class (e.g. `status-` + status name) — checked as a prefix;
          // the complete part must exist verbatim.
          const [prefix, complete] = token.split('\u0000');
          if (prefix && !Array.from(definedClasses).some((cls) => cls.startsWith(prefix))) {
            missing.push(`${file}: ${prefix}*`);
          }
          if (complete && !definedClasses.has(complete)) {
            missing.push(`${file}: .${complete}`);
          }
        } else if (!definedClasses.has(token)) {
          missing.push(`${file}: .${token}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
