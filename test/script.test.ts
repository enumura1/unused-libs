import { readFileSync } from 'node:fs';
import globals from 'globals';
import { describe, expect, test } from 'vitest';
import { actsAtLoad } from '../src/analyze.js';
import { analyzeScript } from '../src/script.js';

const builtins = new Set([...Object.keys(globals.browser), ...Object.keys(globals.builtin)]);
const names = (code: string, kind: string) =>
  [...new Set(analyzeScript(code, { builtins })!.facts.filter((f) => f.kind === kind).map((f) => f.name))].sort();
const lib = (p: string) => readFileSync(new URL(`../node_modules/${p}`, import.meta.url), 'utf8');

describe('globals created by real minified libraries, without running them', () => {
  test.each([
    ['chart.js/dist/chart.umd.min.js', ['Chart']],
    ['hammerjs/hammer.min.js', ['Hammer']],
    ['chartjs-plugin-zoom/dist/chartjs-plugin-zoom.min.js', ['ChartZoom']],
    ['jquery/dist/jquery.min.js', ['$', 'jQuery']],
    ['lodash/lodash.min.js', ['_']],
    ['moment/min/moment.min.js', ['moment']],
    ['d3/dist/d3.min.js', ['d3']],
    ['sortablejs/Sortable.min.js', ['Sortable']],
    ['bootstrap/dist/js/bootstrap.bundle.min.js', ['bootstrap']],
    ['leaflet/dist/leaflet.js', ['L', 'leaflet']],
  ])('%s', (file, expected) => {
    expect(names(lib(file), 'write')).toEqual(expect.arrayContaining(expected));
  });
});

test('sees what a plugin adds to another library', () => {
  expect(names(lib('leaflet.markercluster/dist/leaflet.markercluster.js'), 'extend')).toContain('MarkerClusterGroup');
  expect(names('(function($){$.fn.pick=function(){}})(jQuery)', 'extend')).toEqual(['pick']);
});

test.each([
  ['new Foo()'],
  ['window.Foo()'],
  ["self['Foo']"],
  ['const { Foo } = window'],
  ['const w = window; w.Foo'],
  ['function a() { return () => globalThis.Foo }'],
])('reads a global: %s', (code) => expect(names(code, 'read')).toContain('Foo'));

test('a local variable is not a global', () => {
  expect(names('(function (Foo) { Foo() })(1)', 'read')).not.toContain('Foo');
});

test('unreadable lookups are reported', () => {
  for (const c of ['window[x]()', 'const w = window; w["a" + b]', 'eval(s)', 'new Function(s)', 'setTimeout("go()", 1)'])
    expect(analyzeScript(c, { builtins })!.facts.some((f) => f.kind === 'dynamic-read'), c).toBe(true);
});

test('returns null for code that does not parse', () => {
  expect(analyzeScript('var a = ;', { builtins })).toBeNull();
});

test('says so when it stops before the facts settle', () => {
  const code = 'var c = b, b = a, a = window; c.Foo = 1';
  expect(analyzeScript(code, { builtins, maxRounds: 1 })!.incomplete).toBe(true);
  expect(analyzeScript(code, { builtins })!.incomplete).toBe(false);
  expect(names(code, 'write')).toContain('Foo');
});

test('a function that calls itself does not stop the analysis', () => {
  expect(names('const f = (n) => f(n - 1); const g = () => h(), h = () => g(); f(1).x; window.Foo = g()', 'write')).toContain('Foo');
});

describe('what runs while a library loads', () => {
  const acts = (code: string) => actsAtLoad(analyzeScript(code, { builtins })!.facts);

  test.each([
    ['top-level code', 'document.querySelectorAll(".x")'],
    ['an immediately called function', '(function () { document.querySelector("a") })()'],
    ['a factory', '!function (t, e) { t.X = e() }(this, function () { document.querySelector("a") })'],
    ['a function called by name', 'function a() { b() } function b() { document.querySelector("a") } a()'],
    ['a method', 'var x = { init: function () { document.querySelector("a") } }; x.init()'],
    ['a constructor', 'class A { constructor() { this.go() } go() { document.querySelector("a") } } new A()'],
    ['a callback', 'setTimeout(function () { document.querySelector("a") })'],
    ['a bundled module', '(function (m) { function r(i) { m[i].call({}, r) } r(0) })([function () { document.querySelector("a") }])'],
    ['a ready handler', 'document.addEventListener("click", f)'],
  ])('%s', (_, code) => expect(acts(code)).not.toBeNull());

  test('code that waits to be called does not count', () => {
    expect(acts('window.X = function (el) { this.el = document.querySelector(el) }')).toBeNull();
    expect(acts('class X { constructor(el) { this.el = document.querySelector(el); el.addEventListener("click", f) } } window.X = X')).toBeNull();
  });

  test('real libraries', () => {
    expect(acts(lib('bootstrap/dist/js/bootstrap.bundle.min.js'))).not.toBeNull();
    expect(acts(lib('moment/min/moment.min.js'))).toBeNull();
  });
});

describe('what extends another library', () => {
  const adds = (code: string) => analyzeScript(code, { builtins })!.facts.filter((f) => f.kind === 'extend').map((f) => [f.name, f.members]).sort();
  test('copying objects with $.extend adds nothing to jQuery', () => {
    expect(adds('var o = jQuery.extend({}, a, { expires: 1 })')).toEqual([]);
    expect(adds('jQuery.extend(true, {}, { expires: 1 })')).toEqual([]);
  });
  test('the three ways of adding to it', () => {
    expect(adds('jQuery.extend({ a: 1 })')).toEqual([['a', ['a']]]);
    expect(adds('jQuery.extend(jQuery.fn, { a: 1 })')).toEqual([['a', ['a']]]);
    expect(adds('jQuery.fn.extend({ a: 1 })')).toEqual([['a', ['a']]]);
  });
  test('settings of a plugin belong to the plugin, also through a variable', () => {
    expect(adds('(function ($) { var c = $.cookie = function () {}; c.defaults = {} })(jQuery)')).toEqual([['cookie', ['cookie']], ['defaults', ['cookie']]]);
  });
});
