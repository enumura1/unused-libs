import { expect, test } from 'vitest';
import { readGo, splitGo } from '../src/gocode.js';

const go = (body: string, imports = '"html/template"') =>
  readGo([{ name: 'main.go', source: `package main\n\nimport (\n\t${imports}\n)\n\n${body}\n` }]);
const raw = (body: string, imports?: string) => [...go(body, imports).raw];

test('comments and strings are not code', () => {
  const { code, strings } = splitGo('a // template.HTML(x)\nb := "template.HTML(x)" /* c */ + `d`');
  expect(code).not.toContain('template');
  expect(strings.map((s) => s.text)).toEqual(['template.HTML(x)', 'd']);
});

test('conversions that switch escaping off are found, with their place', () => {
  expect(raw('func f(s string) any { return template.HTML(s) }')).toEqual([['HTML', ['main.go:7']]]);
  expect(raw('func f(s string) any { return t.JS(s) }', 't "html/template"')).toEqual([['JS', ['main.go:7']]]);
  expect(raw('func f(s string) any { return HTML(s) }', '. "html/template"')).toEqual([['HTML', ['main.go:7']]]);
  expect(raw('type Safe template.HTML')).toEqual([['HTML', ['main.go:7']]]);
});

test('JSON made by json.Marshal is data, not code', () => {
  expect(raw(`func f(v any) (template.JS, error) {
	payload, err := json.Marshal(v)
	if err != nil {
		return template.JS(""), err
	}
	return template.JS(payload), nil
}`)).toEqual([]);
});

test('JSON that is changed afterwards is not trusted', () => {
  expect(raw(`func f(v any) template.JS {
	payload, _ := json.Marshal(v)
	payload = append(payload, extra()...)
	return template.JS(payload)
}`)).toHaveLength(1);
  expect(raw(`func f(v any) template.JS {
	payload, _ := json.Marshal(v)
	change(&payload)
	return template.JS(payload)
}`)).toHaveLength(1);
  expect(raw(`func g(v any) { payload, _ := json.Marshal(v) }
func f(payload []byte) template.JS { return template.JS(payload) }`)).toHaveLength(1);
});

test('text/template is noticed', () => {
  expect(go('', '"text/template"').textTemplate).toBe('main.go:4');
});

test('a large project is read in reasonable time', () => {
  const source = `package x\n\nvar a = []string{\n${'\t"text", // note\n'.repeat(40_000)}}\n`;
  const start = performance.now();
  expect(readGo([{ name: 'a.go', source }]).strings).toHaveLength(40_000);
  expect(performance.now() - start).toBeLessThan(3000); // was minutes when lines were counted for every string
});
