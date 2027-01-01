import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyze } from '../src/analyze.js';

/** Serves CDN URLs from node_modules. */
export const fetchScript = async (url: string): Promise<string> => {
  if (url in custom) return custom[url]!;
  const m = /npm\/([^@/]+)@[^/]+(\/.*)?$/.exec(url);
  if (!m) throw new Error('HTTP 404');
  const dir = new URL(`../node_modules/${m[1]}/`, import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', dir), 'utf8'));
  return readFile(new URL(m[2]?.slice(1) ?? pkg.jsdelivr ?? pkg.main, dir), 'utf8');
};
export const custom: Record<string, string> = {
  'https://unpkg.com/auto': 'window.Auto = {}; document.querySelectorAll(".auto").forEach(function (e) { e.hidden = true })',
  'https://unpkg.com/patch': 'window.Fmt = {}; Date.prototype.format = function () {}',
  'https://unpkg.com/parse': '(function ($) { $.fn.parse = function () {} })(jQuery)',
  'https://unpkg.com/pick': '(function ($) { $.fn.pick = function () {} })(jQuery)',
};

export const CDN = 'https://cdn.jsdelivr.net/npm/';
export const CHART = `${CDN}chart.js@4`;
export const tag = (...urls: string[]) => urls.map((u) => `<script src="${u}"></script>`).join('\n');
export const page = (head: string, script = '', body = '') => `<!doctype html><html>${head}<body>${body}<script>${script}</script></body></html>`;

/** A Go project that lets html/template escape everything. */
export const GO = { 'go.mod': 'module x', 'main.go': 'package main\n\nimport "html/template"\n\nvar t = template.Must(template.ParseGlob("*"))\n' };

export async function run(files: Record<string, string>, target = '.') {
  const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(cwd, name)), { recursive: true });
    await writeFile(path.join(cwd, name), text);
  }
  const report = await analyze([target], { fetchScript, cwd });
  const all = report.pages.flatMap((p) => p.libraries);
  return { report, of: (part: string) => all.find((l) => l.url.includes(part))!, reasons: all.flatMap((l) => l.reasons).join('\n') };
}
export const verdict = async (script: string, body = '', url = CHART) => (await run({ 'a.html': page(tag(url), script, body) })).of(url).verdict;
