import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { analyze, resolveLocal } from '../src/analyze.js';

/** Serves CDN URLs from node_modules. */
const fetchScript = async (url: string): Promise<string> => {
  if (url in custom) return custom[url]!;
  const m = /npm\/([^@/]+)@[^/]+(\/.*)?$/.exec(url);
  if (!m) throw new Error('HTTP 404');
  const dir = new URL(`../node_modules/${m[1]}/`, import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', dir), 'utf8'));
  return readFile(new URL(m[2]?.slice(1) ?? pkg.jsdelivr ?? pkg.main, dir), 'utf8');
};
const custom: Record<string, string> = {
  'https://unpkg.com/auto': 'window.Auto = {}; document.querySelectorAll(".auto").forEach(function (e) { e.hidden = true })',
  'https://unpkg.com/patch': 'window.Fmt = {}; Date.prototype.format = function () {}',
  'https://unpkg.com/pick': '(function ($) { $.fn.pick = function () {} })(jQuery)',
};

const CDN = 'https://cdn.jsdelivr.net/npm/';
const CHART = `${CDN}chart.js@4`;
const tag = (...urls: string[]) => urls.map((u) => `<script src="${u}"></script>`).join('\n');
const page = (head: string, script = '', body = '') => `<!doctype html><html>${head}<body>${body}<script>${script}</script></body></html>`;

/** A Go project that lets html/template escape everything. */
const GO = { 'go.mod': 'module x', 'main.go': 'package main\n\nimport "html/template"\n\nvar t = template.Must(template.ParseGlob("*"))\n' };

async function run(files: Record<string, string>, target = '.') {
  const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(cwd, name)), { recursive: true });
    await writeFile(path.join(cwd, name), text);
  }
  const report = await analyze([target], { fetchScript, cwd });
  const all = report.pages.flatMap((p) => p.libraries);
  return { report, of: (part: string) => all.find((l) => l.url.includes(part))!, reasons: all.flatMap((l) => l.reasons).join('\n') };
}
const verdict = async (script: string, body = '', url = CHART) => (await run({ 'a.html': page(tag(url), script, body) })).of(url).verdict;

test('the Safecast case', async () => {
  const r = await run({
    ...GO,
    'map.html': page(
      tag(`${CDN}leaflet@1.9.4/dist/leaflet.js`, `${CDN}leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js`, CHART, `${CDN}hammerjs@2.0.8`, `${CDN}chartjs-plugin-zoom@2.0.1`),
      `const cfg = { auto: {{if .Auto}}true{{else}}false{{end}}, zoom: {{.Zoom}} };
       window.mail = {{if .Mail}}{{printf "%q" .Mail}}{{else}}""{{end}};
       const map = L.map('map');
       function draw(canvas) { canvas.getContext('2d'); }
       draw(document.createElement('canvas'));
       function renderOld(s) { new Chart(s, { plugins: { zoom: {} } }); }
       async function loadOld(id) { renderOld(await (await fetch('/x/' + id)).json()); }`,
    ),
  });
  expect(r.of('leaflet@').verdict).toBe('used');
  expect(r.of('markercluster').verdict).toBe('review');
  for (const l of ['chart.js@', 'hammerjs', 'plugin-zoom']) expect(r.of(l).verdict, l).toBe('unused');
  expect(r.of('chart.js@').reasons[0]).toMatch(/only used in renderOld\(\) \(map\.html:\d+\)/);
  expect(r.of('chart.js@').gzipBytes).toBeGreaterThan(50_000);
});

describe('must never be called unused', () => {
  test.each([
    ['called through functions in the same script', 'function a() { b() } function b() { new Chart(x) } var x; a()'],
    ['called from an arrow function', 'const a = () => new Chart(); addEventListener("load", a)'],
    ['read from window', 'const C = window.Chart'],
    ['destructured from window', 'const { Chart: C } = window'],
    ['found by a computed name', 'const n = location.hash; window[n]()'],
    ['found through eval', 'eval(location.hash)'],
    ['named in a string', 'const lib = "Chart"'],
    ['used after a syntax we cannot parse', 'var a = ; new Chart()'],
    ['next to a script loader', 'const s = document.createElement("script"); s.src = "/more.js"; document.body.append(s)'],
    ['next to an unknown global', 'mystery()'],
    ['used only in the else branch', '{{if .A}}var a{{else}}new Chart(){{end}}'],
  ])('%s', async (_, script) => expect(await verdict(script)).not.toBe('unused'));

  test('called from an onclick attribute', async () => {
    expect(await verdict('function draw() { new Chart() }', '<button onclick="draw()">')).toBe('used');
  });
  test('called from HTML built inside a string', async () => {
    expect(await verdict('function draw() { new Chart() } document.body.innerHTML = `<a onclick="draw(1)">`')).toBe('used');
  });
  test('named in a framework attribute', async () => {
    expect(await verdict('', '<div x-data="Chart">')).toBe('review');
  });
  test('called back through the URL', async () => {
    const r = await run({ 'a.html': page(tag(CHART, 'https://maps.googleapis.com/maps/api/js?callback=init'), 'function init() { new Chart() }') });
    expect(r.of('chart.js').verdict).toBe('used');
  });

  test('libraries that act by themselves', async () => {
    expect(await verdict('', '', `${CDN}bootstrap@5/dist/js/bootstrap.bundle.min.js`)).toBe('review');
    expect(await verdict('', '', 'https://unpkg.com/auto')).toBe('review');
    expect(await verdict('', '', 'https://unpkg.com/patch')).toBe('review');
  });

  test('a library another kept library needs', async () => {
    const r = await run({ 'a.html': page(tag(CHART, `${CDN}hammerjs@2.0.8`, `${CDN}chartjs-plugin-zoom@2.0.1`), 'new Chart()') });
    expect(r.of('hammerjs').verdict).toBe('review');
    expect(r.of('plugin-zoom').verdict).toBe('review');
  });

  test('anything next to a script we cannot read', async () => {
    const r = await run({ 'a.html': page(tag(CHART, 'https://unpkg.com/missing', '/js/gone.js', '{{.CDN}}/x.js')) });
    expect(r.report.pages[0]!.libraries.map((l) => l.verdict)).toEqual(['review', 'review', 'review', 'review']);
  });

  test('used by the project\'s own script file', async () => {
    const r = await run({ 'templates/a.html': page(tag(CHART, '/static/app.js')), 'public/app.js': 'new Chart()' });
    expect(r.of('chart.js').verdict).toBe('used');
  });

  test('loaded in a layout, used in a page', async () => {
    const r = await run({
      'layout.html': `<html>${tag(CHART)}{{template "content" .}}</html>`,
      'page.html': '{{define "content"}}<script>new Chart()</script>{{end}}',
    });
    expect(r.of('chart.js').verdict).toBe('used');
  });
  test('loaded in a layout whose page we were not given', async () => {
    const r = await run({ 'layout.html': `<html>${tag(CHART)}{{template "content" .}}</html>` });
    expect(r.of('chart.js').verdict).toBe('review');
  });
  test('mentioned in a fragment that Go code may insert', async () => {
    const r = await run({ ...GO, 'a.html': page(tag(CHART) + '{{.Body}}'), 'part.html': '<script>new Chart()</script>' });
    expect(r.of('chart.js').verdict).toBe('review');
  });
  describe('values printed by a template', () => {
    const goWith = (code: string, pkg = 'html') => ({ 'go.mod': 'module x', 'main.go': `package main\n\nimport "${pkg}/template"\n\n${code}\n` });
    const html = page(tag(CHART), '', '{{.Body}}');
    const js = page(tag(CHART), 'var a = {{.Data}};');
    const of = async (files: Record<string, string>) => (await run(files)).of('chart.js');

    test('without Go code to check', async () => {
      const l = await of({ 'a.html': html });
      expect(l.verdict).toBe('review');
      expect(l.reasons[0]).toContain('no Go code was found');
    });
    test('from template.HTML in page text', async () => {
      const l = await of({ 'a.html': html, ...goWith('func f(s string) any { return template.HTML(s) }') });
      expect(l.verdict).toBe('review');
      expect(l.reasons[0]).toContain('main.go:5 makes unescaped template.HTML');
    });
    test('from template.JS in a script', async () => {
      expect((await of({ 'a.html': js, ...goWith('func f(s string) any { return template.JS(s) }') })).verdict).toBe('review');
    });
    test('from text/template', async () => {
      expect((await of({ 'a.html': html, ...goWith('', 'text') })).verdict).toBe('review');
    });
    test('when Go code writes the call itself', async () => {
      const l = await of({ 'a.html': page(tag(CHART)), ...goWith('const s = `<script>new Chart(x)</script>`') });
      expect(l.verdict).toBe('review');
      expect(l.reasons[0]).toContain('main.go:5');
    });
  });

  test('pages written for another template engine', async () => {
    expect(await verdict('', '{% include "charts.html" %}')).toBe('review');
    expect(await verdict('', '<%= render "charts" %>')).toBe('review');
  });
});

test('escaped values are not a reason for doubt', async () => {
  const text = page(tag(CHART), 'var a = {{.Data}};', '<h1 title="{{.T}}">{{.T}}</h1>');
  expect((await run({ 'web/a.html': text, ...GO })).of('chart.js').verdict).toBe('unused');
  // template.HTML cannot reach a page that prints nothing as text.
  const go = { 'go.mod': 'module x', 'main.go': 'package main\n\nimport "html/template"\n\nfunc f(s string) any { return template.HTML(s) }' };
  expect((await run({ 'a.html': page('<title>{{.T}}</title>' + tag(CHART)), ...go })).of('chart.js').verdict).toBe('unused');
});

test('jQuery plugins', async () => {
  const urls = tag(`${CDN}jquery@3`, 'https://unpkg.com/pick');
  const used = await run({ 'a.html': page(urls, '$("#a").pick()') });
  expect(used.of('pick').verdict).toBe('used');
  const idle = await run({ 'a.html': page(urls, '$("#a").hide()') });
  expect(idle.of('pick').verdict).toBe('review');
  const none = await run({ 'a.html': page(urls, 'var a = 1') });
  expect([none.of('jquery').verdict, none.of('pick').verdict]).toEqual(['unused', 'unused']);
});

test('each complete page is judged on its own', async () => {
  const r = await run({ 'a.html': page(tag(CHART), 'new Chart()'), 'b.html': page(tag(CHART)) });
  expect(r.report.pages.map((p) => p.libraries[0]!.verdict)).toEqual(['used', 'unused']);
});

test('local files are matched by the end of their path', () => {
  const files = ['/p/public/js/app.js', '/p/public/admin/app.js'];
  expect(resolveLocal('/static/js/app.js?v=1', '/p/a.html', files)).toBe(files[0]);
  expect(resolveLocal('/app.js', '/p/a.html', files)).toBeNull();
});

test('the same input always gives the same report, with the hash of each file', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
  const files = { ...GO, 'b.html': page(tag(CHART), 'new Chart()'), 'a.html': page(tag(CHART, `${CDN}jquery@3`)), 'part.html': '<p>x</p>' };
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(cwd, name), text);
  const runs = await Promise.all(Array.from({ length: 5 }, async () => JSON.stringify(await analyze(['.'], { fetchScript, cwd }))));
  expect(new Set(runs).size).toBe(1);
  expect(JSON.parse(runs[0]!).pages[0].libraries[0].sha256).toMatch(/^[0-9a-f]{64}$/);
});
