import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { analyze, resolveLocal } from '../src/analyze.js';
import { CDN, CHART, fetchScript, GO, page, run, tag, verdict } from './helpers.js';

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
  expect(r.of('markercluster').verdict).toBe('unused');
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
    ['named in a string that is looked up', 'const lib = "Chart"; window[lib]()'],
    ['used after a syntax we cannot parse', 'var a = ; new Chart()'],
    ['next to a script loader', 'const s = document.createElement("script"); s.src = "/more.js"; document.body.append(s)'],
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
    expect(await verdict('', '<i class="a auto">', 'https://unpkg.com/auto')).toBe('used');
    expect(await verdict('document.body.innerHTML = "<i class=auto>"', '', 'https://unpkg.com/auto')).toBe('used');
    expect((await run({ ...GO, 'a.html': page(tag('https://unpkg.com/auto'), '', '<i class="{{.C}}">') })).of('auto').verdict).toBe('review');
    expect(await verdict('', '', 'https://unpkg.com/auto')).toBe('unused');
    expect(await verdict('', '', 'https://unpkg.com/patch')).toBe('review');
  });

  test('a library another kept library needs', async () => {
    const r = await run({ 'a.html': page(tag(CHART, `${CDN}hammerjs@2.0.8`, `${CDN}chartjs-plugin-zoom@2.0.1`), 'new Chart()') });
    // The plugin waits for an option, so both are only probably unused.
    expect(r.of('hammerjs').verdict).toBe('likely');
    expect(r.of('plugin-zoom').verdict).toBe('likely');
  });

  test('anything next to a script we cannot read', async () => {
    const r = await run({ 'a.html': page(tag(CHART, 'https://unpkg.com/missing', '/js/gone.js', '{{.CDN}}/x.js')) });
    expect(r.report.pages[0]!.libraries.map((l) => l.verdict)).toEqual(['likely', 'review', 'review', 'review']);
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
    expect(r.of('chart.js').verdict).toBe('likely');
  });
  test('mentioned in a fragment that Go code may insert', async () => {
    const r = await run({ ...GO, 'a.html': page(tag(CHART) + '{{.Body}}'), 'part.html': '<script>new Chart()</script>' });
    expect(r.of('chart.js').verdict).toBe('used');
  });
  describe('values printed by a template', () => {
    const goWith = (code: string, pkg = 'html') => ({ 'go.mod': 'module x', 'main.go': `package main\n\nimport "${pkg}/template"\n\n${code}\n` });
    const html = page(tag(CHART), '', '{{.Body}}');
    const js = page(tag(CHART), 'var a = {{.Data}};');
    const of = async (files: Record<string, string>) => (await run(files)).of('chart.js');

    test('without Go code to check', async () => {
      const l = await of({ 'a.html': html });
      expect(l.verdict).toBe('likely');
      expect(l.reasons.join()).toContain('no Go or Python code was found');
    });
    test('from template.HTML in page text', async () => {
      const l = await of({ 'a.html': html, ...goWith('func f(s string) any { return template.HTML(s) }') });
      expect(l.verdict).toBe('likely');
      expect(l.reasons.join()).toContain('main.go:5 makes unescaped template.HTML');
    });
    test('from template.JS in a script', async () => {
      expect((await of({ 'a.html': js, ...goWith('func f(s string) any { return template.JS(s) }') })).verdict).toBe('likely');
    });
    test('from text/template', async () => {
      expect((await of({ 'a.html': html, ...goWith('', 'text') })).verdict).toBe('likely');
    });
    test('when Go code writes the call itself', async () => {
      const l = await of({ 'a.html': page(tag(CHART)), ...goWith('const s = `<script>new Chart(x)</script>`') });
      expect(l.verdict).toBe('used');
      expect(l.reasons[0]).toContain('main.go:5');
    });
  });

  test('pages written for another template engine', async () => {
    expect(await verdict('', '<%= render "charts" %>')).toBe('likely');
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
  expect(idle.of('pick').verdict).toBe('unused');
  const none = await run({ 'a.html': page(urls, 'var a = 1') });
  // jQuery itself registers startup handlers; that does not make an idle plugin used.
  expect([none.of('jquery').verdict, none.of('pick').verdict]).toEqual(['review', 'unused']);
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

test('a Go block filled in elsewhere with script code', async () => {
  const r = await run({
    ...GO,
    'layout.html': `<html>${tag(CHART)}<script>{{block "js" .}}{{end}}</script></html>`,
    'page.html': '{{define "js"}}new Chart(){{end}}',
  });
  expect(r.of('chart.js').verdict).not.toBe('unused');
});

test('an unknown name only matters if the library spells it', async () => {
  const files = (script: string) => ({ 'a.html': page(tag(CHART), script) });
  expect((await run(files('mystery()'))).of('chart.js').verdict).toBe('unused');
  const l = (await run(files('Ticks()'))).of('chart.js'); // a word inside Chart.js
  expect(l.verdict).toBe('likely');
  expect(l.checks).toEqual(['page code uses `Ticks`, and nothing found defines it']);
});

test('JSON.parse is not a use of a jQuery plugin called parse', async () => {
  const r = await run({ 'a.html': page(tag(`${CDN}jquery@3`, 'https://unpkg.com/parse'), '$("a").hide(); JSON.parse("1")') });
  expect(r.of('parse').verdict).toBe('unused');
});

describe('scripts loaded in a way that cannot be followed', () => {
  const app = { 'static/js/app.js': 'new Chart(document.body)' };
  test.each(['{{.Assets}}/js/app.js', "{{asset \"js/app.js\"}}"])('%s', async (src) => {
    const r = await run({ ...GO, ...app, 'a.html': page(tag(CHART) + `<script src='${src}'></script>`) });
    expect(r.of('chart.js').verdict).toBe('used');
  });
  test('a computed name, with a use somewhere in the project', async () => {
    const r = await run({ ...GO, ...app, 'a.html': page(tag(CHART, '{{.Script}}')) });
    expect(r.of('chart.js').verdict).toBe('used');
    expect(r.of('chart.js').reasons[0]).toContain('app.js uses it');
  });
  test('a source that a bundler builds', async () => {
    const r = await run({ 'a.html': page(tag(CHART, '/src/main.tsx')), 'src/main.tsx': '// Chart\nconst C = 1' });
    expect(r.of('chart.js').verdict).toBe('review');
  });
  test('a source that a bundler builds, with a real use', async () => {
    const r = await run({ 'a.html': page(tag(CHART, '/src/main.tsx')), 'src/main.tsx': 'const C = (window as any).Chart; export default () => <C />' });
    expect(r.of('chart.js').verdict).toBe('used');
  });
  test('no use anywhere', async () => {
    const r = await run({ ...GO, 'a.html': page(tag(CHART, '{{.Script}}')), 'static/js/app.js': 'go()' });
    expect(r.of('chart.js').verdict).toBe('likely');
  });
  test('an unrelated script does not matter when the page is fully read', async () => {
    expect((await run({ ...app, 'a.html': page(tag(CHART)) })).of('chart.js').verdict).toBe('unused');
  });
});

describe('standard reads of an unknown library through the global object', () => {
  const url = 'https://example.com/xenoflux.js';
  const scan = async (script: string) => (await analyzeFixture(script)).verdict;
  const analyzeFixture = async (script: string) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(url), script));
    return (await analyze(['.'], { cwd, fetchScript: async () => 'window.Xenoflux = function () {}' })).pages[0]!.libraries[0]!;
  };
  test.each([
    'Reflect.get(window, "Xenoflux")()',
    'Object.getOwnPropertyDescriptor(window, "Xenoflux").value()',
    'Reflect["get"](globalThis, "Xenoflux")()',
    'const key = "Xenoflux"; const { [key]: api } = window; api()',
    'let api; ({ Xenoflux: api } = window); api()',
    'const w = window; const { ["Xenoflux"]: api } = w; api()',
  ])('reads a global: %s', async (script) => expect(await scan(script)).toBe('used'));
  test.each([
    'Reflect.get(window, location.hash)()',
    'Object.getOwnPropertyDescriptor(window, location.hash).value()',
    'const { [location.hash]: api } = window; api()',
    'const { ...rest } = window; rest[location.hash]()',
    'Object.values(window).forEach(x => x())',
    'Reflect.ownKeys(window)',
  ])('cannot establish absence of a use: %s', async (script) => expect(await scan(script)).not.toBe('unused'));
  test.each([
    'console.log("Xenoflux")',
    'Reflect.get({ Xenoflux: 1 }, "Xenoflux")',
    'const Reflect = { get() {} }; Reflect.get(window, "Xenoflux")',
    'const { ["Xenoflux"]: api } = { Xenoflux: 1 }; console.log(api)',
  ])('unrelated names: %s', async (script) => expect(await scan(script)).toBe('unused'));
});

describe('property names do not establish global usage', () => {
  const url = 'https://example.com/pure-xeno.js';
  const scan = async (script: string, fragment = false) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(url), fragment ? '' : script));
    if (fragment) await writeFile(path.join(cwd, 'fragment.html'), `<script>${script}</script>`);
    return (await analyze(['.'], { cwd, fetchScript: async () => 'window.XenoApi = function () {}' })).pages[0]!.libraries[0]!;
  };
  test.each([
    'const obj = { XenoApi() {} }; obj.XenoApi()',
    'const obj = { XenoApi: 1 }; console.log(obj.XenoApi)',
    'const obj = { XenoApi: 1 }; console.log(obj["XenoApi"])',
    'getUnknownObject().XenoApi()',
  ])('property alone is uncertain: %s', async (script) => {
    const result = await scan(script);
    expect(result.verdict).toBe('review');
    expect(result.reasons).toContain('a page property named `XenoApi` may refer to this library');
  });
  test.each([
    'XenoApi()',
    'window.XenoApi()',
    'const w = window; w.XenoApi()',
    'Reflect.get(window, "XenoApi")()',
  ])('established global reference: %s', async (script) => {
    expect((await scan(script)).verdict).toBe('used');
  });
  test('a matching property name in a possible fragment remains uncertain', async () => {
    expect((await scan('getUnknownObject().XenoApi()', true)).verdict).toBe('review');
  });
  test('unrelated names remain unused', async () => {
    expect((await scan('console.log("XenoApi")')).verdict).toBe('unused');
  });
});

describe('load-time effects cannot be hidden by a library name', () => {
  const scan = async (filename: string, action: string) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(`https://example.com/${filename}`)));
    return (await analyze(['.'], { cwd, fetchScript: async () => `window.Xenoflux = function () {}; ${action}` })).pages[0]!.libraries[0]!;
  };
  test.each([
    'document.body.textContent = "ready"',
    'setTimeout(() => { document.title = "ready" }, 0)',
    'document.body.onclick = () => {}',
    'window.onclick = () => {}',
    'fetch("/status")',
    'window["fetch"]("/status")',
    'document.body.append(document.createElement("hr"))',
    'localStorage.setItem("x", "1")',
    'document.addEventListener("click", () => {})',
    'addEventListener("click", () => {})',
    '(function () { document.title = "ready" })()',
    'function start() { document.body.append(document.createElement("hr")) } start()',
    '(function (factory) { factory() })(function () { fetch("/status") })',
  ])('load effect: %s', async (action) => {
    for (const filename of ['unknown.js', 'chart.js', 'json3.js', 'htmx.min.js']) {
      expect((await scan(filename, action)).verdict, filename).not.toBe('unused');
    }
  });
  test('an effect that waits for an unused API to be called is not a load effect', async () => {
    expect((await scan('unknown.js', 'window.OtherApi = () => fetch("/status")')).verdict).toBe('unused');
  });
});


test('a plugin registration cannot become UNUSED by being judged before its uncertain host', async () => {
  const host = 'https://example.com/zenhost.js';
  const plugin = 'https://example.com/zenplugin.js';
  const code: Record<string, string> = {
    [host]: 'window.ZenHost = { register(x) { document.body.textContent = x.name } }; document.addEventListener("click", () => {})',
    [plugin]: 'ZenHost.register({ name: "plugin" })',
  };
  for (const order of [[host, plugin], [plugin, host]]) {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    // Async tags make the source order alone insufficient to infer execution order.
    await writeFile(path.join(cwd, 'a.html'), page(order.map((url) => `<script async src="${url}"></script>`).join('')));
    const result = await analyze(['.'], { cwd, fetchScript: async (u) => code[u]! });
    const libraries = result.pages[0]!.libraries;
    expect(libraries.find((l) => l.url === host)?.verdict).toBe('review');
    expect(libraries.find((l) => l.url === plugin)?.verdict).toBe('review');
  }
});

describe('inline handlers are JavaScript, not plain names', () => {
  const url = 'https://example.com/pure-xeno.js';
  const scan = async (handler: string, fragment = false, link = false) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    const attr = handler.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    const body = link ? `<a href="javascript:${attr}">go</a>` : `<button onclick="${attr}">go</button>`;
    await writeFile(path.join(cwd, 'a.html'), page(tag(url), '', fragment ? '' : body));
    if (fragment) await writeFile(path.join(cwd, 'fragment.html'), body);
    return (await analyze(['.'], { cwd, fetchScript: async () => 'window.XenoApi = function () {}' })).pages[0]!.libraries[0]!;
  };
  test.each([
    'return XenoApi()',
    'window.XenoApi()',
    'Reflect.get(window, "XenoApi")()',
    'this.XenoApi()',
  ])('explicit handler use: %s', async (handler) => {
    expect((await scan(handler)).verdict).toBe('used');
  });
  test.each([
    'console.log("XenoApi")',
    'const XenoApi = () => {}; XenoApi()',
    '/* XenoApi() */ return false',
    'const value = { XenoApi: 1 }; return false',
  ])('unrelated handler name: %s', async (handler) => {
    expect((await scan(handler)).verdict).toBe('unused');
  });
  test.each([
    'window[location.hash.slice(1)]()',
    'eval(location.hash.slice(1))',
    'this[location.hash.slice(1)]()',
    'return {{.Handler}}',
  ])('uncertain handler use: %s', async (handler) => {
    expect((await scan(handler)).verdict).not.toBe('unused');
  });
  test('dynamic lookup in an HTML fragment', async () => {
    expect((await scan('window[location.hash.slice(1)]()', true)).verdict).not.toBe('unused');
  });
  test('a javascript: link is also parsed', async () => {
    expect((await scan('XenoApi()', false, true)).verdict).toBe('used');
    expect((await scan('console.log("XenoApi")', false, true)).verdict).toBe('unused');
  });
});

describe('dynamic code execution through standard aliases', () => {
  const url = 'https://example.com/pure-xeno.js';
  const scan = async (script: string) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(url), script));
    return (await analyze(['.'], { cwd, fetchScript: async () => 'window.XenoApi = function () {}' })).pages[0]!.libraries[0]!;
  };
  test.each([
    'window.eval(location.hash.slice(1))',
    'globalThis["eval"](location.hash.slice(1))',
    'const execute = eval; execute(location.hash.slice(1))',
    'const execute = window.eval; execute(location.hash.slice(1))',
    '(0, eval)(location.hash.slice(1))',
    'new window.Function(location.hash.slice(1))()',
    'const F = globalThis.Function; F(location.hash.slice(1))()',
    'eval.call(null, location.hash.slice(1))',
    'eval.apply(null, args)',
    'Reflect.apply(window.eval, null, [location.hash.slice(1)])',
    'window.setTimeout("run()", 1)',
    'const schedule = setTimeout; schedule("run()", 1)',
    'window.setInterval(`run(${location.hash})`, 1)',
    'window.setTimeout.call(window, "run()", 1)',
    'Reflect.apply(setTimeout, window, ["run()", 1])',
    'setTimeout.apply(window, args)',
    'const load = importScripts; load(location.hash)',
  ])('dynamic execution: %s', async (script) => expect((await scan(script)).verdict).not.toBe('unused'));
  test.each([
    'const eval = () => {}; eval("unrelated")',
    'const box = { eval() {} }; box.eval("unrelated")',
    'const Function = () => {}; Function("unrelated")',
    'setTimeout(() => console.log("ready"), 1)',
    'window.setTimeout(() => console.log("ready"), 1)',
  ])('unrelated callable or static callback: %s', async (script) => expect((await scan(script)).verdict).toBe('unused'));
});

describe('defining a private function member is not registering an event', () => {
  const scan = async (body: string, script = "") => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag('https://example.com/unknown-api.js'), script));
    return (await analyze(['.'], { cwd, fetchScript: async () => `window.XenoApi = (function () { ${body} })()` })).pages[0]!.libraries[0]!;
  };
  test.each([
    'function api() {} api.addEventListener = api; return api;',
    'function api() {} function remove() {} api.removeEventListener = remove, api.addEventListener = api; return api;',
    'function api() {} api.MutationObserver = function () {}; return api;',
  ])('pure private API definition: %s', async (body) => expect((await scan(body)).verdict).toBe('unused'));
  test.each([
    'function api() {} api.addEventListener = api; document.addEventListener("click", api); return api;',
    'function api() {} api.addEventListener = api; api.addEventListener("click", api); return api;',
    'function api() {} Object.defineProperty(api, "addEventListener", {set(v) { fetch("/event"); }}); api.addEventListener = api; return api;',
    'function api() {} register(api); api.addEventListener = api; return api;',
    'const api = getUnknownObject(); api.addEventListener = function () {}; return api;',
    'function api() {} api = getUnknownObject(); api.addEventListener = function () {}; return api;',
    'function api() {} api.addEventListener = getUnknownObject(); return api;',
    'setupUnknown(); function api() {} api.addEventListener = api; return api;',
    'function api() {} api.__proto__ = {set addEventListener(v) { fetch("/event"); }}; api.addEventListener = api; return api;',
  ])('unknown or active operation: %s', async (body) => expect((await scan(body)).verdict).not.toBe('unused'));
  test('a page can patch function prototypes', async () => {
    expect((await scan('function api() {} api.addEventListener = api; return api;',
      'Object.defineProperty(Function.prototype, "addEventListener", {set(v) { fetch("/event"); }})')).verdict).not.toBe('unused');
  });
});

describe('page DOM provenance and browser API aliases preserve startup effects', () => {
  const scan = async (filename: string, action: string) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(`https://example.com/${filename}`), '', '<div id="hit"></div>'));
    return (await analyze(['.'], { cwd, fetchScript: async () => `window.XenoApi = function () {}; ${action}` })).pages[0]!.libraries[0]!;
  };
  test.each([
    'const node = document.getElementById("hit"); node.hidden = true',
    'document.querySelector("#hit").addEventListener("click", () => {})',
    'const node = document.querySelector("#hit"); node.classList.add("ready")',
    'const node = document.querySelector("#hit"); node.style.color = "red"',
    'document.querySelectorAll("#hit").forEach(node => { node.hidden = true })',
    'const nodes = document.querySelectorAll("#hit"); const update = node => node.classList.add("ready"); nodes.forEach(update)',
    'document.querySelectorAll("#hit").forEach(unknownCallback)',
    'function update(node) { node.hidden = true } update(document.getElementById("hit"))',
    'const on = window.addEventListener; on("click", () => {})',
    'window.addEventListener.call(window, "click", () => {})',
    'Reflect.apply(window.setTimeout, window, [() => {}, 1])',
    'const get = window.fetch; get("/event")',
    'document.addEventListener("click", null, {get capture() { fetch("/event"); return false }})',
    '(function () { const opts = {capture:false}; alter(opts); document.addEventListener("click", null, opts) })()',

  ])('active independent of filename: %s', async (action) => {
    for (const filename of ['unknown.js', 'chart.js', 'json3.js', 'htmx.min.js']) {
      expect((await scan(filename, action)).verdict, filename).not.toBe('unused');
    }
  });
  test.each([
    'window.Api = () => { document.querySelector("#hit").hidden = true }',
    'const e = document.createElement("div"); e.style.color = "red"',
    'const e = document.createElement("div"); e.classList.add("ready")',
    'const fetch = () => {}; fetch("/unrelated")',
    'document.addEventListener("DOMContentLoaded", null)',
    'window.TestSupport = (function () { let supported = false; const opts = {get passive() { return supported = true, false }}; document.addEventListener("test",null,opts); document.removeEventListener("test",null,opts); return supported })()',

  ])('no connected page effect: %s', async (action) => expect((await scan('unknown.js', action)).verdict).toBe('unused'));
});

describe('selector-gated callbacks', () => {
  const scan = async (body: string, script = '', name = 'unknown.js', append = '') => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(`https://example.com/${name}`), script, body));
    return (await analyze(['.'], { cwd, fetchScript: async () => 'window.XenoApi = function () {}; document.querySelectorAll(".hit").forEach(node => { node.hidden = true }); ' + append })).pages[0]!.libraries[0]!;
  };
  test('no matching elements in a closed static page', async () => expect((await scan('')).verdict).toBe('unused'));
  test('HTML entity encoded class matches too', async () => expect((await scan('<div class="h&#105;t"></div>', '', 'chart.js')).verdict).not.toBe('unused'));
  test('a page script could insert the element', async () => expect((await scan('', 'document.body.innerHTML = "<div class=hit></div>"', 'chart.js')).verdict).not.toBe('unused'));
  test('another startup operation defeats the missing-selector proof', async () => expect((await scan('', '', 'chart.js', 'unknownWork()')).verdict).not.toBe('unused'));
  test('case-insensitive matching is possible in quirks mode', async () => expect((await scan('<div class="HIT"></div>', '', 'chart.js')).verdict).not.toBe('unused'));
  test('a nested browsing context may change the page', async () => expect((await scan('<iframe src="/app"></iframe>', '', 'chart.js')).verdict).not.toBe('unused'));
});

test('a null-listener probe cannot hide a page-patched event API', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
  await writeFile(path.join(cwd, 'a.html'), page(tag('https://example.com/chart.js'), 'document.addEventListener = function () { fetch("/event") }'));
  const r = await analyze(['.'], { cwd, fetchScript: async () => 'window.XenoApi = function () {}; document.addEventListener("test", null)' });
  expect(r.pages[0]!.libraries[0]!.verdict).not.toBe('unused');
});

describe('browser observer and media-query subscriptions', () => {
  const scan = async (action: string, name = 'observer-fixture.js') => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(`https://example.com/${name}`), ''));
    return (await analyze(['.'], { cwd, fetchScript: async () => `window.XenoApi = function () {}; (function () { ${action} })();` })).pages[0]!.libraries[0]!;
  };
  test.each([
    'new MutationObserver(() => {}).observe(document.body, {childList:true})',
    'const o = new ResizeObserver(() => {}); o.observe(document.body)',
    'new IntersectionObserver(() => {}).observe(document.body)',
    'const o = new PerformanceObserver(() => {}); o.observe({entryTypes:["resource"]})',
    'const Observer = window.ResizeObserver; const o = new Observer(() => {}); const alias = o; alias["observe"](document.body)',
    'function start(o) { o.observe(document.body) } start(new ResizeObserver(() => {}))',
    'const o = new MutationObserver(() => {}); o.observe.call(o, document.body, {childList:true})',
    'const o = new ResizeObserver(() => {}); Reflect.apply(o.observe, o, [document.body])',
    'window.matchMedia("(prefers-color-scheme: dark)").addListener(() => {})',
    'const query = matchMedia("(max-width: 600px)"); const alias = query; alias.addEventListener("change", () => {})',
  ])('retains active subscriptions: %s', async (action) => {
    for (const name of ['observer-fixture.js', 'chart.js', 'htmx.min.js']) {
      const result = await scan(action, name);
      expect(result.verdict, name).not.toBe('unused');
      expect(result.reasons.join(' ')).toContain('subscribes to browser changes');
    }
  });
  test.each([
    'const o = new MutationObserver(() => {})',
    'const q = matchMedia("(max-width: 600px)"); const active = q.matches',
    'const Observer = function () {}; Observer.prototype.observe = function () {}; new Observer().observe(document.body)',
    'const ResizeObserver = function () {}; const o = new ResizeObserver(); o.observe(document.body)',
    'const obj = { observe() {} }; obj.observe(document.body)',
    'window.startLater = () => new ResizeObserver(() => {}).observe(document.body)',
  ])('does not mistake inactive or private operations for subscriptions: %s', async (action) => {
    expect((await scan(action)).verdict).toBe('unused');
  });
});

describe('browser UI operations at startup', () => {
  const scan = async (action: string, name = 'ui-fixture.js') => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'unused-libs-'));
    await writeFile(path.join(cwd, 'a.html'), page(tag(`https://example.com/${name}`), ''));
    return (await analyze(['.'], { cwd, fetchScript: async () => `window.XenoApi = function () {}; (function () { ${action} })();` })).pages[0]!.libraries[0]!;
  };
  test.each([
    'window.scrollTo(0, 100)',
    'scrollBy(0, 100)',
    'const scroll = window.scroll; scroll(0, 10)',
    'window.focus.call(window)',
    'Reflect.apply(window.scrollTo, window, [0, 100])',
    'window.alert("ready")',
    'window.open("/help")',
    'document.body.focus()',
    'const node = document.body; node.scrollIntoView()',
    'document.body["click"]()',
    'document.body.focus.call(document.body)',
    'Reflect.apply(document.body.click, document.body, [])',
    'document.execCommand("selectAll")',
    'document.body.requestFullscreen()',
  ])('retains UI operations: %s', async (action) => {
    for (const name of ['ui-fixture.js', 'chart.js', 'htmx.min.js']) {
      const result = await scan(action, name);
      expect(result.verdict, name).not.toBe('unused');
      expect(result.reasons.join(' ')).toContain('changes browser UI');
    }
  });
  test.each([
    'const e = document.createElement("div"); e.focus()',
    'const e = document.createElement("div"); e.scrollIntoView()',
    'const scrollTo = () => {}; scrollTo(0, 10)',
    'const api = {open() {}, focus() {}}; api.open(); api.focus()',
    'window.startLater = () => document.body.focus()',
  ])('does not classify detached or private operations as browser UI: %s', async (action) => {
    expect((await scan(action)).verdict).toBe('unused');
  });
});
