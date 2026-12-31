import type { Report } from './analyze.js';

const kb = (n: number): string => `${(n / 1024).toFixed(1)} KB`;
const LABEL = { unused: 'UNUSED', review: 'REVIEW', used: 'used', service: 'skipped' } as const;

export function formatReport(report: Report): string {
  const out: string[] = [];
  let unused = 0;
  let review = 0;
  for (const p of report.pages) {
    out.push(p.files.length > 3 ? `${p.files.slice(0, 3).join(', ')} and ${p.files.length - 3} more (checked together)` : p.files.join(', '));
    let bytes = 0;
    let n = 0;
    for (const l of p.libraries) {
      const size = l.gzipBytes === undefined ? '' : `  ${kb(l.gzipBytes)}`;
      out.push(`  ${LABEL[l.verdict].padEnd(8)}${l.url}${size}`);
      if (l.verdict === 'unused' || l.verdict === 'review') for (const r of l.reasons) out.push(`          ${l.file}:${l.line}  ${r}`);
      if (l.verdict === 'unused') { n++; bytes += l.gzipBytes ?? 0; }
      if (l.verdict === 'review') review++;
    }
    if (n) out.push(`  -> Removing ${n} unused ${n === 1 ? 'library' : 'libraries'} saves ${n} ${n === 1 ? 'request' : 'requests'} and about ${kb(bytes)} (gzip).`);
    unused += n;
    out.push('');
  }
  out.push(`${report.scannedFiles} file(s) scanned: ${unused} unused, ${review} to review.`);
  return out.join('\n');
}
