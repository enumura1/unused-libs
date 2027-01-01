import { describe, expect, test } from 'vitest';
import { CDN, CHART, custom, GO, page, run, tag } from './helpers.js';

const BOOTSTRAP = `${CDN}bootstrap@5/dist/js/bootstrap.bundle.min.js`;
const JQUERY = `${CDN}jquery@3`;
Object.assign(custom, {
  'https://unpkg.com/htmx.org@1/dist/htmx.min.js': 'var htmx = {}; document.addEventListener("DOMContentLoaded", function () {})',
  'https://unpkg.com/needs': '!function (g, f) { g.Needs = f(g.jQuery) }(window, function ($) { return function () { $("a") } })',
  'https://unpkg.com/optional': 'window.Opt = function () { if (window.jQuery) window.jQuery("a").hide() }',
  'https://unpkg.com/acts': '(function ($) { $.fn.acts = function () {}; $(document).on("click", ".a", f) })(jQuery)',
  'https://unpkg.com/changes': '(function ($) { $.fn.hide.speed = 1; $.fn.changes = function () {} })(jQuery)',
  'https://unpkg.com/computed': '(function ($) { $.each(["a"], function (i, n) { $.fn[n] = f }); $.fn.b = f })(jQuery)',
  'https://unpkg.com/fill': 'if (!window.TextDecoder) window.TextDecoder = function () {}',
});
const of = async (files: Record<string, string>, part: string) => (await run(files)).of(part);

describe('libraries used from HTML attributes', () => {
  test('the attribute in the page is a use, with its place', async () => {
    const l = await of({ 'a.html': page(tag(BOOTSTRAP), '', '\n<button data-bs-toggle="modal">x</button>') }, 'bootstrap');
    expect(l.verdict).toBe('used');
    expect(l.reasons[0]).toMatch(/`data-bs-toggle` at a\.html:2/);
    expect((await of({ 'a.html': page(tag('https://unpkg.com/htmx.org@1/dist/htmx.min.js'), '', '<a hx-get="/x">x</a>') }, 'htmx')).verdict).toBe('used');
  });
  test('without any attribute, startup events still require review', async () => {
    expect((await of({ 'a.html': page(tag(BOOTSTRAP), '', '<div class="modal" data-bs-theme="dark">') }, 'bootstrap')).verdict).toBe('review');
    expect((await of({ 'a.html': page(tag('https://unpkg.com/htmx.org@1/dist/htmx.min.js'), '', '<!-- hx-get="/x" -->') }, 'htmx')).verdict).toBe('review');
  });
  test('a method it adds to jQuery is a use', async () => {
    expect((await of({ 'a.html': page(tag(JQUERY, BOOTSTRAP), '$("#a").modal("show")') }, 'bootstrap')).verdict).toBe('used');
    expect((await of({ 'a.html': page(tag(JQUERY, BOOTSTRAP), 'addEventListener("click", function (e) { e.button })') }, 'bootstrap')).verdict).toBe('review');
  });
  test.each([
    ['an inline script', { 'a.html': page(tag(BOOTSTRAP), 'document.body.innerHTML = \'<a data-bs-toggle="tab">\'') }],
    ['a script of the project', { 'a.html': page(tag(BOOTSTRAP) + tag('/app.js')), 'app.js': 'el.innerHTML = `<a data-bs-toggle="tab">`' }],
    ['a loose fragment', { 'a.html': page(tag(BOOTSTRAP)), 'part.html': '<a data-bs-toggle="tab">x</a>' }],
    ['server code', { ...GO, 'x.go': 'package main\nconst a = `<a data-bs-toggle="tab">`', 'a.html': page(tag(BOOTSTRAP)) }],
  ])('the attribute in %s is not unused', async (_, files) => {
    expect((await of(files as Record<string, string>, 'bootstrap')).verdict).not.toBe('unused');
  });
});

describe('libraries that other libraries need', () => {
  test('needed by a used library', async () => {
    const l = await of({ 'a.html': page(tag(JQUERY, 'https://unpkg.com/needs'), 'new Needs()') }, 'jquery');
    expect([l.verdict, l.reasons[0]]).toEqual(['used', 'needs needs it']);
  });
  test('needed by an unused library only', async () => {
    // Isolate dependency propagation from the real jQuery startup handlers.
    const host = 'https://unpkg.com/plain-host';
    custom[host] = 'window.jQuery = function () {}';
    expect((await of({ 'a.html': page(tag(host, 'https://unpkg.com/needs')) }, 'plain-host')).verdict).toBe('unused');
    expect((await of({ 'a.html': page(tag(JQUERY, 'https://unpkg.com/needs')) }, 'jquery')).verdict).toBe('review');
  });
  test('only used if it is there', async () => {
    const l = await of({ 'a.html': page(tag(JQUERY, 'https://unpkg.com/optional'), 'new Opt()') }, 'jquery');
    expect([l.verdict, l.reasons]).toEqual(['used', ['optional uses it if it is there']]);
    // Bootstrap 5 works the same without jQuery.
    const b = await of({ 'a.html': page(tag(JQUERY, BOOTSTRAP), '', '<a data-bs-toggle="tab">x</a>') }, 'jquery');
    expect(b.verdict).toBe('review'); // jQuery has its own load-time operations.
    const host = 'https://unpkg.com/plain-host';
    custom[host] = 'window.jQuery = function () {}';
    const noEffects = await of({ 'a.html': page(tag(host, BOOTSTRAP), '', '<a data-bs-toggle="tab">x</a>') }, 'plain-host');
    expect([noEffects.verdict, noEffects.checks]).toEqual(['likely', [expect.stringContaining('uses it if it is there')]]);
  });
});

describe('plugins', () => {
  const plugin = async (name: string, script = '$("a").hide()') => (await of({ 'a.html': page(tag(JQUERY, `https://unpkg.com/${name}`), script) }, name)).verdict;
  test('one that only adds a method is unused until it is called', async () => {
    expect(await plugin('pick')).toBe('unused');
    expect(await plugin('pick', '$("a").pick()')).toBe('used');
    expect(await plugin('pick', '$("a")["pi" + "ck"](); var n = "pick"')).toBe('review');
  });
  test.each([['acts', 'likely'], ['computed', 'review']])('one that does more is not: %s', async (name, verdict) => expect(await plugin(name)).toBe(verdict));
  test('one that changes the library it extends is in use', async () => expect(await plugin('changes')).toBe('used'));
});

test('a fill-in for old browsers counts only if the page needs the feature', async () => {
  const fill = (script: string) => of({ 'a.html': page(tag('https://unpkg.com/fill'), script) }, 'fill');
  expect((await fill('new TextDecoder()')).verdict).toBe('used');
  expect((await fill('var a = 1')).verdict).toBe('unused');
});

test('a file name is not a use', async () => {
  const l = await of({ ...GO, 'x.go': 'package main\nconst a = "/static/Chart.min.js"', 'a.html': page(tag(CHART)), 'part.html': '<!-- Chart --><img src="/Chart/a.png">' }, 'chart.js');
  expect(l.verdict).toBe('unused');
  const jq = await of({ 'a.html': page(tag(JQUERY)), 'part.html': '<script>$("a").hide()</script>' }, 'jquery');
  expect(jq.verdict).toBe('used');
});

test('a property of elements is not a use of a library', async () => {
  expect((await of({ 'a.html': page(tag(BOOTSTRAP), 'document.body.scrollTop = 0; var a = document.body.scrollTop') }, 'bootstrap')).verdict).toBe('review');
});

test('document.cookie elsewhere in the project is not a use of a cookie plugin', async () => {
  custom['https://unpkg.com/cook'] = '(function ($) { $.cookie = function () {} })(jQuery)';
  const files = (app: string) => ({ 'a.html': page(tag(JQUERY, 'https://unpkg.com/cook', '/gone.js'), '$("a").hide()'), 'app.js': app });
  expect((await of(files('var c = document.cookie.split(";")'), 'cook')).verdict).toBe('likely');
  expect((await of(files('$.cookie("a")'), 'cook')).verdict).toBe('used');
});

describe('libraries that meet the page through a shared global', () => {
  custom['https://unpkg.com/register'] = 'function plugin() {} window.$site.plugins = [].concat(plugin, window.$site.plugins)';
  custom['https://unpkg.com/config'] = 'var Conf = {}; var o = window.confOptions || {}';
  test('a plugin that adds itself to settings in the page', async () => {
    const l = await of({ 'a.html': page('<script>window.$site = { name: "x" }</script>' + tag('https://unpkg.com/register')) }, 'register');
    expect(l.verdict).toBe('used');
    expect(l.reasons[0]).toContain('the page sets `$site`');
  });
  test('also when the settings are somewhere we cannot see', async () => {
    expect((await of({ 'a.html': page(tag('https://unpkg.com/register')) }, 'register')).verdict).toBe('review');
  });
  test('a library that the page configures', async () => {
    expect((await of({ 'a.html': page('<script>var confOptions = { a: 1 }</script>' + tag('https://unpkg.com/config')) }, 'config')).verdict).toBe('used');
    expect((await of({ 'a.html': page(tag('https://unpkg.com/config')) }, 'config')).verdict).toBe('unused');
  });
});

test('the reason names the unused function that calls a plugin', async () => {
  const l = await of({ 'a.html': page(tag(JQUERY, 'https://unpkg.com/pick'), 'function old() { $("a").pick() } $("b").hide()') }, 'pick');
  expect(l.reasons[0]).toMatch(/only used in old\(\)/);
});

test('attributes of another Bootstrap version are pointed out', async () => {
  const l = await of({ 'a.html': page(tag(BOOTSTRAP), '', '<button data-toggle="collapse">x</button>') }, 'bootstrap');
  expect(l.verdict).toBe('review');
  expect(l.reasons[0]).toContain('`data-toggle` at a.html:1, which this version ignores');
});

describe('evidence from the page', () => {
  Object.assign(custom, {
    'https://unpkg.com/tag': 'class V extends HTMLElement {} customElements.define("model-view", V)',
    'https://unpkg.com/bundle': '!function (e, t) { var n = t(); for (var r in n) e[r] = n[r] }(window, function () { var o = {}; o.Terminal = function () {}; return o })',
    'https://unpkg.com/widgets': '(function ($) { $.widget("ui.sortable", {}); $.widget("ui.dialog", {}) })(jQuery)',
    'https://unpkg.com/ie': 'window.html5 = {}',
  });
  const v = async (name: string, script = '', body = '') => (await of({ 'a.html': page(tag(JQUERY, `https://unpkg.com/${name}`), `$("a").hide(); ${script}`, body) }, name)).verdict;
  test('a custom element is used by its tag', async () => {
    expect(await v('tag', '', '<model-view src="a"></model-view>')).toBe('used');
    expect(await v('tag')).toBe('unused');
  });
  test('globals with computed names', async () => {
    expect(await v('bundle', 'new Terminal()')).toBe('used');
    expect(await v('bundle')).toBe('review');
  });
  test('widgets registered under a name', async () => expect(await v('widgets', '$("a").sortable()')).toBe('used'));
  test('fixes for old Internet Explorer', async () => {
    expect((await of({ 'a.html': page(tag('https://unpkg.com/html5shiv@3/dist/html5shiv.min.js')) }, 'html5shiv')).verdict).toBe('unused');
  });
  custom['https://unpkg.com/html5shiv@3/dist/html5shiv.min.js'] = 'window.html5 = {}';
});

describe('things that are not evidence', () => {
  Object.assign(custom, {
    'https://unpkg.com/forms': 'window.Forms = function () {}; document.querySelector("option[value=\\"\\"]"); document.querySelector(".zz-wrap img")',
    'https://unpkg.com/reader': 'window.Reader = function () {}; window.jQuery.fn.x = 1',
  });
  test('common tags that a library looks up', async () => {
    const body = '<select><option value="">x</option></select><img src="a.png">';
    expect((await of({ 'a.html': page(tag('https://unpkg.com/forms'), '', body) }, 'forms')).verdict).not.toBe('used');
    expect((await of({ 'a.html': page(tag('https://unpkg.com/forms'), '', body + '<div class="zz-wrap">') }, 'forms')).verdict).toBe('used');
  });
  test('an idle plugin next to a used library that also reads jQuery', async () => {
    const l = await of({ 'a.html': page(tag(JQUERY, BOOTSTRAP, 'https://unpkg.com/pick'), '$("a").hide()', '<a data-bs-toggle="tab">x</a>') }, 'pick');
    expect(l.verdict).toBe('unused');
  });
  test('unrelated selectors do not turn a library with startup operations into used', async () => {
    expect((await of({ 'a.html': page(tag(JQUERY), '', '<input name="d">') }, 'jquery')).verdict).toBe('review');
    expect((await of({ 'a.html': page(tag(BOOTSTRAP), '', '<div class="carousel-item"><img></div>') }, 'bootstrap')).verdict).toBe('review');
  });
});

describe('functions of the page that are called from elsewhere', () => {
  const html = page(tag(CHART), 'function draw() { new Chart() }');
  test.each([
    ['a fragment with onclick', { 'part.html': '<a onclick="draw()">x</a>' }],
    ['a fragment with hyperscript', { 'part.html': '<a _="on click call draw(#a.value)">x</a>' }],
    ['a fragment with a script', { 'part.html': '<script>draw()</script>' }],
    ['HTML in server code', { ...GO, 'x.go': 'package main\nconst a = `<a onclick="draw()">`' }],
  ])('%s', async (_, files) => expect((await of({ 'a.html': html, ...files } as Record<string, string>, 'chart.js')).verdict).toBe('used'));
  test('hyperscript in the page itself', async () => {
    expect((await of({ 'a.html': page(tag(CHART), 'function draw() { new Chart() }', '<a _="on click call draw()">x</a>') }, 'chart.js')).verdict).toBe('used');
  });
});

test('a call in a script that cannot be parsed is still a use', async () => {
  expect((await of({ 'a.html': page(tag(CHART), 'var a = ; var c = new Chart(x)') }, 'chart.js')).verdict).toBe('used');
});

test('a plugin that the host library looks for', async () => {
  custom['https://unpkg.com/host'] = 'window.$docs = window.$docs || {}; (window.$docs.plugins || []).forEach(function (p) { p() }); window.Docs = {}';
  custom['https://unpkg.com/count'] = 'window.$docs.plugins = [].concat(function () {}, window.$docs.plugins)';
  const l = await of({ 'a.html': page('<script>window.$docs = { name: "x" }</script>' + tag('https://unpkg.com/host', 'https://unpkg.com/count')) }, 'count');
  expect(l.verdict).toBe('used');
});

test('a fill-in for a browser method asks for a check if the page calls it', async () => {
  custom['https://unpkg.com/blob'] = 'if (!HTMLCanvasElement.prototype.toBlob) HTMLCanvasElement.prototype.toBlob = function () {}; window.toBlobNow = 1';
  const l = await of({ 'a.html': page(tag('https://unpkg.com/blob'), 'c.toBlob(f)') }, 'blob');
  expect([l.verdict, l.checks]).toEqual(['likely', ['it adds `toBlob` to browsers that lack it, and the page calls that']]);
  expect((await of({ 'a.html': page(tag('https://unpkg.com/blob'), 'f()') }, 'blob')).verdict).toBe('unused');
});

test('a library next to a missing script that the page relies on', async () => {
  const l = await of({ 'a.html': page(tag(CHART, '/js/gone.js'), 'new LDAvis("#a")') }, 'chart.js');
  expect([l.verdict, l.reasons[0]]).toEqual(['review', 'the page uses `LDAvis`, probably from /js/gone.js, which could not be read and may need it']);
});

describe('what the fourth set showed', () => {
  Object.assign(custom, {
    'https://cdn.jsdelivr.net/npm/docsify@4': 'window.$docsify = window.$docsify || {}; window.emojify && window.emojify(); document.querySelector("#app")',
    'https://unpkg.com/emoji': 'window.emojify = function () {}',
    'https://unpkg.com/prismjs/components/prism-bash.min.js': 'Prism.languages.bash = {}',
    'https://unpkg.com/chartjs-plugin-fade': '(function (C) { C.register({ id: "x" }) })(window.Chart)',
    'https://cdn.jsdelivr.net/npm/vlib': 'window.Vlib = function () {}',
  });
  test('docsify and what it picks up by itself', async () => {
    const files = { 'a.html': page('<script>window.$docsify = {}</script>' + tag('https://cdn.jsdelivr.net/npm/docsify@4', 'https://unpkg.com/emoji', 'https://unpkg.com/prismjs/components/prism-bash.min.js'), '', '<div id="app"></div>') };
    for (const l of ['docsify', 'emoji', 'prism-bash']) expect((await of(files, l)).verdict, l).toBe('used');
  });
  test('a plugin that registers itself', async () => {
    const files = (options: string) => ({ 'a.html': page(tag(CHART, 'https://unpkg.com/chartjs-plugin-fade'), `new Chart(x, { ${options} })`) });
    expect((await of(files('plugins: { fade: {} }'), 'fade')).verdict).toBe('used');
    const idle = await of(files('type: "bar"'), 'fade');
    expect([idle.verdict, idle.checks?.[0]]).toEqual(['likely', expect.stringContaining('it registers itself with')]);
  });
  test('a version chosen by the template', async () => {
    const files = (script: string) => ({ ...GO, 'a.html': page(tag('https://cdn.jsdelivr.net/npm/vlib@{{.V}}'), script) });
    expect((await of(files('new Vlib()'), 'vlib')).verdict).toBe('used');
    expect((await of(files('go()'), 'vlib')).verdict).toBe('review');
  });
  test('a jQuery plugin when jQuery itself is not visible', async () => {
    expect((await of({ 'a.html': page(tag('https://unpkg.com/pick'), '$("a").pick()') }, 'pick')).verdict).toBe('used');
  });
});

describe('what checking by hand showed', () => {
  Object.assign(custom, {
    'https://unpkg.com/hl': 'window.hljs = { highlightAll: function () {}, registerLanguage: function () {} }',
    'https://unpkg.com/hl-go': 'hljs.registerLanguage("go", function () {})',
    'https://unpkg.com/holder.js': 'window.Holder = {}',
  });
  test('a language for a highlighter in use', async () => {
    expect((await of({ 'a.html': page(tag('https://unpkg.com/hl', 'https://unpkg.com/hl-go'), 'hljs.highlightAll()') }, 'hl-go')).verdict).toBe('used');
  });
  test('a page whose script is added by a build tool', async () => {
    const html = page(tag('https://unpkg.com/holder.js'), '', '<div id="root"></div>');
    expect((await of({ 'public/index.html': html, 'src/A.tsx': 'export const A = () => <img data-src={"holder.js/20x20"} />' }, 'holder')).verdict).toBe('used');
    expect((await of({ 'public/index.html': html, 'src/A.tsx': 'export const A = 1' }, 'holder')).verdict).toBe('likely');
  });
});

describe('what the fifth set showed', () => {
  Object.assign(custom, {
    'https://unpkg.com/vue@2/dist/vue.js': 'window.Vue = function () {}; Vue.component = function () {}; Vue.use = function () {}',
    'https://unpkg.com/three@1/three.js': 'window.THREE = {}',
    'https://unpkg.com/three@1/Composer.js': '(function () { class Composer { constructor() { this.copy = new THREE.CopyPass() } } THREE.Composer = Composer })()',
    'https://unpkg.com/three@1/CopyPass.js': '(function () { class CopyPass {} THREE.CopyPass = CopyPass })()',
    'https://unpkg.com/vbuttons': '(function (V) { var all = { VBtn: {}, x: { name: "trend" } }; for (var k in all) V.component(k, all[k]) })(window.Vue)',
    'https://cdnjs.cloudflare.com/ajax/libs/pickone/4.0/js/pickone.min.js': 'window.Pickone = function () {}',
    'https://cdnjs.cloudflare.com/ajax/libs/pickone/4.0/js/i18n/ja.js': 'if (window.Pickone) window.Pickone.ja = { a: "b" }',
  });
  test('a part that another part needs', async () => {
    const scripts = tag('https://unpkg.com/three@1/three.js', 'https://unpkg.com/three@1/Composer.js', 'https://unpkg.com/three@1/CopyPass.js');
    expect((await of({ 'a.html': page(scripts, 'new THREE.Composer()') }, 'CopyPass')).reasons[0]).toContain('needs its `CopyPass`');
    expect((await of({ 'a.html': page(scripts, 'new THREE.Scene()') }, 'CopyPass')).verdict).toBe('unused');
  });
  test.each(['<v-btn>a</v-btn>', '<trend></trend>'])('a Vue component: %s', async (html) => {
    const files = (body: string) => ({ 'a.html': page(tag('https://unpkg.com/vue@2/dist/vue.js', 'https://unpkg.com/vbuttons'), 'new Vue({})', body) });
    expect((await of(files(html), 'vbuttons')).verdict).toBe('used');
    expect((await of(files('<button></button>'), 'vbuttons')).verdict).not.toBe('used');
  });
  test('a translation', async () => {
    const files = (script: string) => ({ 'a.html': page(tag('https://cdnjs.cloudflare.com/ajax/libs/pickone/4.0/js/pickone.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pickone/4.0/js/i18n/ja.js'), script) });
    expect((await of(files('new Pickone()'), 'ja.js')).verdict).toBe('used');
    expect((await of(files('go()'), 'ja.js')).verdict).not.toBe('used');
  });
  test('a page with a very large script', async () => {
    const big = 'function go() {' + 'a.b(c);'.repeat(70_000) + '} go(); new Chart()';
    expect((await of({ 'a.html': page(tag(CHART), big) }, 'chart.js')).verdict).toBe('used');
  }, 30_000);
});

describe('what the sixth set showed', () => {
  Object.assign(custom, {
    'https://unpkg.com/app/editor.js': 'import { x } from "./x.js"; const Chart = 1; x(Chart)',
    'https://unpkg.com/app/single.js': 'const lib = 1; document.body.append(new window.Chart())',
    'https://unpkg.com/selfstart': '(function () { document.addEventListener("DOMContentLoaded", function () { document.body.className = "x" }) })()',
    'https://unpkg.com/vscroll': '(function (V) { V.use({ install: function (v) { v.directive("scroll-to", {}) } }) })(window.Vue)',
    'https://unpkg.com/prismjs@1/components/prism-sql.min.js': 'Prism.languages.sql = {}',
  });
  const module = (u: string) => `<script type="module" src="${u}"></script>`;
  test('a program that imports files we do not read', async () => {
    const files = { 'a.html': page(tag(CHART) + module('https://unpkg.com/app/editor.js')) };
    expect((await of(files, 'editor.js')).verdict).toBe('used');
    const l = await of(files, 'chart.js');
    expect([l.verdict, l.reasons[0]]).toEqual(['review', expect.stringContaining('imports more files')]);
  });
  test('a program in one file shows what it uses', async () => {
    expect((await of({ 'a.html': page(tag(CHART) + module('https://unpkg.com/app/single.js')) }, 'chart.js')).verdict).toBe('used');
  });
  test('a script that offers nothing to call', async () => {
    const l = await of({ 'a.html': page(tag('https://unpkg.com/selfstart')) }, 'selfstart');
    expect(l.verdict).toBe('used');
    expect(l.reasons[0]).toContain('changes or dispatches browser events');
  });
  test('a Vue directive', async () => {
    const files = (body: string) => ({ 'a.html': page(tag('https://unpkg.com/vue@2/dist/vue.js', 'https://unpkg.com/vscroll'), 'new Vue({})', body) });
    expect((await of(files('<a v-scroll-to="x">a</a>'), 'vscroll')).verdict).toBe('used');
    expect((await of(files('<a v-if="x">a</a>'), 'vscroll')).verdict).not.toBe('used');
  });
  test('a class name that a script puts together', async () => {
    const files = (script: string) => ({ 'a.html': page(tag('https://unpkg.com/prismjs@1/components/prism-sql.min.js'), script) });
    expect((await of(files('x = `<code class="language-${lang}">`'), 'prism-sql')).verdict).toBe('used');
    expect((await of(files('go()'), 'prism-sql')).verdict).not.toBe('used');
  });
});

test('what an unreadable Bootstrap may need is kept', async () => {
  custom['https://unpkg.com/popper.js@1'] = 'window.Popper = function () {}';
  expect((await of({ 'a.html': page(tag('https://unpkg.com/popper.js@1', '/node_modules/bootstrap/dist/js/bootstrap.min.js')) }, 'popper')).verdict).toBe('review');
});

test('long blank parts in Python do not slow it down', async () => {
  const start = performance.now();
  await run({ 'a.html': page(tag(CHART), 'new Chart()'), 'big.py': `x = """\n${'word\n'.repeat(60_000)}"""\n` });
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);
