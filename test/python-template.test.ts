import { expect, test } from 'vitest';
import { composition, isBalanced, scriptVariants, tokenize } from '../src/template.js';

const py = (src: string) => scriptVariants(src, 'python')?.map((s) => s.replace(/\s+/g, ' ').trim());

test('branches, loops and values', () => {
  expect(py('x = {% if a %}1{% elif b %}2{% else %}3{% endif %};')).toEqual(['x = 1 ;', 'x = 2 ;', 'x = 3 ;']);
  expect(py('[{% for x in xs %}{{ x }},{% empty %}9{% endfor %}]')).toEqual(['[ 0 , ]', '[ 9 ]']);
  expect(py(`u = '{% url "home" %}'; {% load static %}`)).toEqual(["u = '0 ';"]);
});

test('set can be a block or a statement', () => {
  expect(py('{% set a = 1 %}f();')).toEqual(['f();']);
  expect(py('{% set a %}f();{% endset %}')).toEqual(['f();']);
});

test('comments disappear, raw text stays', () => {
  expect(py('a();{# b(); #}{% comment %}c();{% endcomment %}')).toEqual(['a();']);
  expect(py("{% raw %}t = '{{ x }}';{% endraw %}")).toEqual(["t = '{{ x }}';"]);
  expect(py("{% verbatim %}t = '{% x %}';{% endverbatim %}")).toEqual(["t = '{% x %}';"]);
});

test('tags that do not pair up are noticed', () => {
  const ok = (s: string) => isBalanced(tokenize(s, 'python'), 'python');
  expect(ok('{% block a %}{% if b %}{% endif %}{% endblock a %}')).toBe(true);
  expect(ok('{% if a %}{% for b in c %}{% endif %}{% endfor %}')).toBe(false);
  expect(ok('{% if a %}x{% end %}')).toBe(false); // Tornado
});

test('finds the templates a template needs', () => {
  const c = (s: string) => composition(s, 'python');
  expect(c(`{% extends "base.html" %}{% include 'a.html' with b="c.html" %}{% from "m.html" import x %}`))
    .toMatchObject({ includes: ['base.html', 'a.html', 'm.html'], computed: null });
  expect(c('{% include ["a.html", "b.html"] ignore missing %}')).toMatchObject({ includes: ['a.html', 'b.html'], computed: null });
  expect(c('{% extends layout %}').computed).toBe('extends layout');
  expect(c('{% include "x/" ~ name %}').computed).not.toBeNull();
  expect(c('{% block js %}go(){% endblock %}').blocks).toEqual([{ name: 'js', start: 14, end: 18 }]);
});
