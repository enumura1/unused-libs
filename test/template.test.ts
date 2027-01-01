import { expect, test } from 'vitest';
import { composition, maskForHtml, scriptVariants } from '../src/template.js';

const squash = (v: string[] | null) => v?.map((s) => s.replace(/\s+/g, ' ').trim());

test('values become a placeholder of the same length', () => {
  const src = 'var a = {{ .X }};';
  expect(scriptVariants(src)![0]).toHaveLength(src.length);
  expect(squash(scriptVariants(src))).toEqual(['var a = 0 ;']);
});

test('every branch of if/else appears in some variant', () => {
  expect(squash(scriptVariants('x = {{if .A}}1{{else if .B}}2{{else}}3{{end}};'))).toEqual(['x = 1 ;', 'x = 2 ;', 'x = 3 ;']);
});

test('nested branches are covered', () => {
  const all = scriptVariants('{{if .A}}a{{else}}{{if .B}}b{{else}}c{{end}}{{end}}')!.join('');
  for (const ch of 'abc') expect(all).toContain(ch);
});

test('unbalanced templates and included code are not guessed at', () => {
  expect(scriptVariants('{{if .A}}1')).toBeNull();
  expect(scriptVariants('{{end}}')).toBeNull();
  expect(scriptVariants('{{template "x"}}')).toBeNull();
});

test('masking keeps length and line numbers', () => {
  const src = 'a{{/* x\ny */}}b';
  expect(maskForHtml(src)).toBe(`a${' '.repeat(6)}\n${' '.repeat(6)}b`);
});

test('finds template names', () => {
  expect(composition('{{define "a"}}{{end}}{{template "b" .}}{{- block "c" .}}{{end}}')).toMatchObject({ defines: ['a', 'c'], includes: ['b', 'c'] });
});
