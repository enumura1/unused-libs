import { styleText } from 'node:util';
import type { LibraryResult, Report } from './analyze.js';
import { VERSION } from './version.js';

const kb = (n: number): string => `${(n / 1024).toFixed(1)} KB`;
const LABEL = { unused: 'UNUSED', likely: 'LIKELY', review: 'REVIEW', used: 'used', service: 'skipped' } as const;
const COLOR = { unused: 'red', likely: 'magenta', review: 'yellow', used: 'green', service: 'gray' } as const;

/** URLs come from the scanned files, so do not let them control the terminal. */
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');

interface Totals { unused: LibraryResult[]; likely: number; review: number }

function totals(libraries: LibraryResult[]): Totals {
  return {
    unused: libraries.filter((l) => l.verdict === 'unused'),
    likely: libraries.filter((l) => l.verdict === 'likely').length,
    review: libraries.filter((l) => l.verdict === 'review').length,
  };
}

function savings(unused: LibraryResult[]): string {
  const n = unused.length;
  const bytes = unused.reduce((sum, l) => sum + (l.gzipBytes ?? 0), 0);
  return `Removing ${n} unused ${n === 1 ? 'library' : 'libraries'} saves ${n} ${n === 1 ? 'request' : 'requests'} and about ${kb(bytes)} (gzip).`;
}

const heading = (files: string[]): string =>
  files.length > 3 ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more (checked together)` : files.join(', ');

const summary = (report: Report): string => {
  const t = totals(report.pages.flatMap((p) => p.libraries));
  return `${report.scannedFiles} file(s) scanned: ${t.unused.length} unused, ${t.likely} likely unused, ${t.review} to review.`;
};

export function formatReport(report: Report, options: { color?: boolean } = {}): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    options.color ? styleText(style, text, { validateStream: false }) : text;
  const out: string[] = [];
  for (const p of report.pages) {
    out.push(paint('bold', clean(heading(p.files))));
    for (const l of p.libraries) {
      const size = l.gzipBytes === undefined ? '' : `  ${kb(l.gzipBytes)}`;
      out.push(`  ${paint(COLOR[l.verdict], LABEL[l.verdict].padEnd(8))}${clean(l.url)}${paint('gray', size)}`);
      if (l.verdict !== 'used' && l.verdict !== 'service')
        l.reasons.forEach((r, i) => out.push(paint('gray', `          ${clean(i ? `  - ${r}` : `${l.file}:${l.line}  ${r}`)}`)));
    }
    const { unused } = totals(p.libraries);
    if (unused.length) out.push(`  -> ${paint('bold', savings(unused))}`);
    out.push('');
  }
  out.push(summary(report));
  return out.join('\n');
}

/** For pull request descriptions and GitHub job summaries. */
export function formatMarkdown(report: Report): string {
  const text = (s: string) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\|/g, '\\|');
  const code = (s: string) => `\`${clean(s).replace(/`/g, '').replace(/\|/g, '\\|')}\``;
  const out: string[] = ['## Unused libraries', ''];
  for (const p of report.pages) {
    const rows = p.libraries.filter((l) => l.verdict !== 'used' && l.verdict !== 'service');
    if (!rows.length) continue;
    out.push(`### ${text(heading(p.files))}`, '', '| Result | Library | Size (gzip) | Why | File checked |', '|---|---|---:|---|---|');
    for (const l of rows)
      out.push(`| ${LABEL[l.verdict]} | ${code(l.url)} | ${l.gzipBytes === undefined ? '?' : kb(l.gzipBytes)} | ${text(`${l.file}:${l.line}: ${l.reasons.join('; ')}`)} | ${l.sha256 ? code(`sha256:${l.sha256.slice(0, 12)}`) : '?'} |`);
    const { unused } = totals(p.libraries);
    if (unused.length) out.push('', `**${savings(unused)}**`);
    out.push('');
  }
  out.push(`${summary(report)} Checked with unused-libs ${VERSION}, by fixed rules.`);
  return out.join('\n');
}
