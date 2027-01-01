// Usage: node survey/summary.mjs survey-*.json
import fs from 'node:fs';

const everything = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
for (const set of ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh']) {
const rows = everything.filter((r) => r.set === set);
if (!rows.length) continue;
const count = (list) => list.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
const show = (o) => ['unused', 'likely', 'review', 'used', 'service', 'missing'].filter((v) => o[v]).map((v) => `${v} ${o[v]}`).join(', ') || '-';
const out = [`## ${rows.length} projects, ${set} set`, ''];
out.push(`- Stopped with an error: ${rows.filter((r) => r.error).length}`);
const ms = rows.filter((r) => r.ms).map((r) => r.ms).sort((a, b) => a - b);
out.push(`- Time per project: median ${ms[ms.length >> 1]} ms, slowest ${ms.at(-1)} ms`, '');
const languages = ['Go', 'Python', 'HTML'].filter((l) => rows.some((r) => r.language === l));
out.push(`| | ${languages.join(' | ')} |`, `|---|${languages.map(() => '---|').join('')}`);
const line = (name, get) => out.push(`| ${name} | ${languages.map((l) => show(count(rows.filter((r) => r.language === l).flatMap(get)))).join(' | ')} |`);
line('Libraries found as they are', (r) => (r.real ?? []).map((l) => l.verdict));
for (const way of ['not used: Bootstrap', 'not used: jQuery plugin'])
  line(`Added, **${way}**`, (r) => (r.added?.[way] ? [r.added[way].verdict] : []));
for (const way of ['used: Bootstrap by attribute', 'used: jQuery plugin', 'used: jQuery through a plugin'])
  line(`Added, ${way}`, (r) => (r.added?.[way] ? [r.added[way].verdict] : []));
line('Added, **not used**', (r) => (r.added?.unused ? [r.added.unused.verdict] : []));
for (const way of ['direct call', 'onclick', 'event listener', 'window alias', 'template branch', 'own script file'])
  line(`Added, used: ${way}`, (r) => (r.added?.[way] ? [r.added[way].verdict] : []));
out.push('', '### Called UNUSED in the projects as they are', '');
for (const r of rows) for (const l of r.real ?? []) if (l.verdict === 'unused') out.push(`- ${r.repo} ${l.file}:${l.line} ${l.url} (${l.reasons[0]})`);
out.push('', '### Used, but called UNUSED (must be empty)', '');
for (const r of rows) for (const [way, a] of Object.entries(r.added ?? {})) if (way !== 'unused' && !way.startsWith('not used') && ['unused', 'missing'].includes(a.verdict)) out.push(`- ${r.repo}: ${way}, ${a.lib} ${a.verdict}`);
out.push('', '### Errors', '', ...rows.filter((r) => r.error || r.skipped).map((r) => `- ${r.repo}: ${(r.error ?? r.skipped).split('\n')[0]}`));
console.log(out.join('\n') + '\n');
}
