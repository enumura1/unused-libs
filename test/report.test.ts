import { expect, test } from 'vitest';
import { formatReport } from '../src/report.js';

test('prints reasons and savings', () => {
  const text = formatReport({
    scannedFiles: 1,
    pages: [{
      files: ['a.html'], deadFunctions: [],
      libraries: [
        { url: 'https://unpkg.com/x', file: 'a.html', line: 3, verdict: 'unused', reasons: ['nothing uses `X`'], globals: ['X'], gzipBytes: 2048 },
        { url: 'https://unpkg.com/y', file: 'a.html', line: 4, verdict: 'used', reasons: [], globals: ['Y'], gzipBytes: 1024 },
      ],
    }],
  });
  expect(text).toContain('a.html:3  nothing uses `X`');
  expect(text).toContain('Removing 1 unused library saves 1 request and about 2.0 KB (gzip).');
  expect(text).toContain('1 file(s) scanned: 1 unused, 0 to review.');
});
