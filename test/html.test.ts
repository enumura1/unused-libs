import { expect, test } from 'vitest';
import { parsePage } from '../src/html.js';

test('collects external, inline and handler code', () => {
  const p = parsePage(`<html lang="{{.Lang}}"><script src="https://unpkg.com/a@1"></script>
<script>let x = {{.X}};</script><button onclick="go()" data-lib="Foo">x</button><a href="javascript:run()">y</a></html>`);
  expect(p.scripts.map((s) => s.src ?? s.code)).toEqual(['https://unpkg.com/a@1', 'let x = {{.X}};']);
  expect(p.handlers).toEqual(['go()', 'run()']);
  expect(p.attributes).toEqual(['Foo']);
});

test('keeps template actions in a src so they can be recognised', () => {
  expect(parsePage('<script src="{{.CDN}}/a.js"></script>').scripts[0]!.src).toBe('{{.CDN}}/a.js');
});

test('ignores data blocks and commented-out scripts', () => {
  expect(parsePage('<script type="application/json">{}</script><!-- <script src="a.js"></script> -->').scripts).toEqual([]);
});
