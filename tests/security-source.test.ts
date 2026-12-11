/**
 * Repository-wide static checks that enforce the security rules in PRIVACY.md:
 *  - no HTML-string injection APIs in extension or UI code,
 *  - no eval / Function constructors / remote script loading,
 *  - no invisible or bidirectional-override characters in source ("Trojan Source").
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SCAN_DIRS = ['packages', 'apps'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'artifacts' || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|html|css|json)$/.test(name)) out.push(p);
  }
  return out;
}

const files = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d)));
const sourceFiles = files.filter((f) => f.endsWith('.ts') && !f.includes('/tests/'));

describe('source security rules', () => {
  it('scans a meaningful number of files', () => {
    expect(sourceFiles.length).toBeGreaterThan(20);
  });

  it('never uses HTML string injection APIs', () => {
    const offenders = sourceFiles.filter((f) => /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|createContextualFragment/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('never evaluates strings as code', () => {
    const offenders = sourceFiles.filter((f) => /\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*['"`]/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('never loads remote scripts in extension pages', () => {
    const html = files.filter((f) => f.endsWith('.html'));
    const offenders = html.filter((f) => /<script[^>]+src=["']https?:/i.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('contains no invisible or bidi-override characters', () => {
    const bad = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\u2028\u2029\uFEFF]/;
    const offenders = files.filter((f) => bad.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });
});
