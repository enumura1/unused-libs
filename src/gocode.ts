import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * What a project's Go code can insert into its pages.
 *
 * html/template escapes ordinary values, so `{{.Title}}` cannot add a script.
 * It can only happen through text/template, or through the types that switch
 * escaping off (template.HTML and friends). We look for exactly those.
 */
export type RawType = 'HTML' | 'JS' | 'JSStr' | 'HTMLAttr';

export interface GoCode {
  files: number;
  /** Where text/template is imported. */
  textTemplate: string | null;
  /** First place where a value of this type is made from something we cannot prove harmless. */
  raw: Map<RawType, string>;
  /** Every string literal, because Go code may write page code itself. */
  strings: { text: string; at: string }[];
}

/** Blank out comments and string contents, keeping offsets. */
export function splitGo(source: string): { code: string; strings: { text: string; offset: number }[] } {
  const strings: { text: string; offset: number }[] = [];
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/g;
  const code = source.replace(token, (t, offset: number) => {
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    if (t.startsWith('/')) return blank(t);
    if (t[0] !== "'") strings.push({ text: t.slice(1, -1), offset });
    return t[0] + blank(t.slice(1, -1)) + t.at(-1);
  });
  return { code, strings };
}

const lineAt = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;

/** True for `template.JS("")` and for the bytes returned by json.Marshal: data, not code. */
function isData(code: string, arg: string, before: number): boolean {
  const inner = /^(?:string\s*\(\s*)?(\w+)\s*\)?$/.exec(arg.trim())?.[1];
  if (/^(["`])\s*\1$/.test(arg.trim()) && arg.trim().length === 2) return true;
  if (!inner) return false;
  const start = Math.max(0, code.lastIndexOf('\nfunc ', before));
  const body = code.slice(start, before);
  const writes = [...body.matchAll(new RegExp(`(?:^|[\\s;{])${inner}\\b[^\\n=;{]*?:?=(?!=)\\s*([^\\n]*)`, 'g'))];
  return writes.length > 0 && writes.every((w) => /^json\.Marshal(Indent)?\(/.test(w[1]!)) && !new RegExp(`&${inner}\\b`).test(body);
}

export function readGo(files: { name: string; source: string }[]): GoCode {
  const out: GoCode = { files: files.length, textTemplate: null, raw: new Map(), strings: [] };
  for (const { name, source } of files) {
    const { code, strings } = splitGo(source);
    const at = (offset: number) => `${name}:${lineAt(source, offset)}`;
    for (const s of strings) out.strings.push({ text: s.text, at: at(s.offset) });

    let pkg: string | null = null;
    for (const m of source.matchAll(/^[ \t]*(?:import[ \t]+)?(?:([\w.]+)[ \t]+)?"(html|text)\/template"/gm)) {
      if (m[2] === 'text') out.textTemplate ??= at(m.index);
      else pkg = m[1] ?? 'template';
    }
    if (!pkg || pkg === '_') continue;
    const prefix = pkg === '.' ? '(?<![\\w.])' : `(?<![\\w.])${pkg}\\.`;
    for (const m of code.matchAll(new RegExp(`${prefix}(HTMLAttr|HTML|JSStr|JS)\\b(\\s*\\()?`, 'g'))) {
      const type = m[1] as RawType;
      if (out.raw.has(type)) continue;
      const line = code.slice(code.lastIndexOf('\n', m.index) + 1, m.index);
      if (m[2]) {
        const open = m.index + m[0].length;
        let depth = 1;
        let i = open;
        while (i < code.length && depth) { if (code[i] === '(') depth++; else if (code[i] === ')') depth--; i++; }
        if (!isData(code, code.slice(open, i - 1), m.index)) out.raw.set(type, at(m.index));
      } else if (/^\s*type\s+\w+\s*=?\s*$/.test(line)) out.raw.set(type, at(m.index)); // a renamed type hides later conversions
    }
  }
  return out;
}

async function goFiles(dir: string, out: string[] = []): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['node_modules', '.git', 'vendor', 'testdata'].includes(e.name)) await goFiles(p, out); }
    else if (e.isFile() && e.name.endsWith('.go') && !e.name.endsWith('_test.go')) out.push(p);
  }
  return out;
}

/** Find the Go module that a folder belongs to and read its code. */
export async function findGo(from: string, cwd: string): Promise<GoCode | null> {
  const exists = (p: string) => stat(p).then(() => true, () => false);
  let root: string | null = null;
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, 'go.mod'))) { root = dir; break; }
    if (await exists(path.join(dir, '.git')) || path.dirname(dir) === dir) break;
  }
  const files = (await goFiles(root ?? from)).sort();
  if (!files.length) return null;
  return readGo(await Promise.all(files.map(async (f) => ({ name: path.relative(cwd, f) || f, source: await readFile(f, 'utf8') }))));
}
