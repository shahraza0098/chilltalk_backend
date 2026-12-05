import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Pages render alongside their layout, so the layout's gate does not cover a page's static parts.
 * Every console page must put its content inside `<AdminOnly>` (see admin-only.tsx).
 */
const CONSOLE_DIR = join(process.cwd(), 'src', 'app', 'admin', '(console)');

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name === 'page.tsx' ? [path] : [];
  });
}

describe('console pages', () => {
  const files = pages(CONSOLE_DIR);

  it('are found', () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });

  it.each(files.map((f) => [f.slice(CONSOLE_DIR.length), f]))('%s renders its content inside AdminOnly', (_name, file) => {
    const source = readFileSync(file, 'utf8');
    const body = source.slice(source.indexOf('export default function'));
    expect(body).toMatch(/^export default function \w+\([^)]*\)[^{]*\{\s*return \(\s*<AdminOnly\b/);
  });
});
