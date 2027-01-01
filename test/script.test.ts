import { readFileSync } from 'node:fs';
import globals from 'globals';
import { describe, expect, test } from 'vitest';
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
