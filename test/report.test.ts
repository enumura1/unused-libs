import { expect, test } from 'vitest';
import type { LibraryResult, Report } from '../src/analyze.js';
import { formatMarkdown, formatReport } from '../src/report.js';

const lib = (over: Partial<LibraryResult>): LibraryResult =>
  ({ url: 'https://unpkg.com/x', file: 'a.html', line: 3, verdict: 'unused', reasons: ['nothing uses `X`'], globals: ['X'], gzipBytes: 2048, sha256: 'ab'.repeat(32), ...over });
const report = (...libraries: LibraryResult[]): Report => ({ scannedFiles: 1, pages: [{ files: ['a.html'], deadFunctions: [], libraries }] });
const used = lib({ url: 'https://unpkg.com/y', verdict: 'used', reasons: [] });

test('prints reasons and savings', () => {
  const text = formatReport(report(lib({}), used));
  expect(text).toContain('a.html:3  nothing uses `X`');
  expect(text).toContain('Removing 1 unused library saves 1 request and about 2.0 KB (gzip).');
  expect(text).toContain('1 file(s) scanned: 1 unused, 0 likely unused, 0 to review.');
  expect(text).not.toContain('\u001b');
});

test('colours only when asked', () => {
  expect(formatReport(report(lib({})), { color: true })).toContain('\u001b[31mUNUSED');
});

test('Markdown lists only what needs attention', () => {
  const md = formatMarkdown(report(lib({}), used));
  expect(md).toContain('| UNUSED | `https://unpkg.com/x` | 2.0 KB | a.html:3: nothing uses `X` | `sha256:abababababab` |');
  expect(md).toContain('**Removing 1 unused library');
  expect(md).not.toContain('unpkg.com/y');
});

test('text from scanned files cannot break the output', () => {
  const bad = report(lib({ url: 'https://x/\u001b[2J|`<b>', reasons: ['<img src=x>|'] }));
  expect(formatReport(bad)).not.toContain('\u001b');
  expect(formatMarkdown(bad)).toContain('`https://x/?[2J\\|<b>` | 2.0 KB | a.html:3: &lt;img src=x>\\| | `sha256:abababababab` |');
});
