import { blank, findSources, lineAt, type Literal, type Source } from './server.js';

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
  /** Places where a value of this type is made from something we cannot prove harmless. */
  raw: Map<RawType, string[]>;
  /** Every string literal, because Go code may write page code itself. */
  strings: Literal[];
}

/** Blank out comments and string contents, keeping offsets. */
export function splitGo(source: string): { code: string; strings: { text: string; offset: number }[] } {
  const strings: { text: string; offset: number }[] = [];
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/g;
  const code = source.replace(token, (t, offset: number) => {
    if (t.startsWith('/')) return blank(t);
    if (t[0] !== "'") strings.push({ text: t.slice(1, -1), offset });
    return t[0] + blank(t.slice(1, -1)) + t.at(-1);
  });
  return { code, strings };
}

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

export function readGo(files: Source[]): GoCode {
  const out: GoCode = { files: files.length, textTemplate: null, raw: new Map(), strings: [] };
  for (const { name, source } of files) {
    const { code, strings } = splitGo(source);
    const at = (offset: number) => `${name}:${lineAt(source, offset)}`;
    for (const s of strings) out.strings.push({ text: s.text, at: () => at(s.offset) });

    let pkg: string | null = null;
    for (const m of source.matchAll(/^[ \t]*(?:import[ \t]+)?(?:([\w.]+)[ \t]+)?"(html|text)\/template"/gm)) {
      if (m[2] === 'text') out.textTemplate ??= at(m.index);
      else pkg = m[1] ?? 'template';
    }
    if (!pkg || pkg === '_') continue;
    const prefix = pkg === '.' ? '(?<![\\w.])' : `(?<![\\w.])${pkg}\\.`;
    for (const m of code.matchAll(new RegExp(`${prefix}(HTMLAttr|HTML|JSStr|JS)\\b(\\s*\\()?`, 'g'))) {
      const type = m[1] as RawType;
      const found = () => out.raw.set(type, [...(out.raw.get(type) ?? []), at(m.index)]);
      const line = code.slice(code.lastIndexOf('\n', m.index) + 1, m.index);
      if (m[2]) {
        const open = m.index + m[0].length;
        let depth = 1;
        let i = open;
        while (i < code.length && depth) { if (code[i] === '(') depth++; else if (code[i] === ')') depth--; i++; }
        if (!isData(code, code.slice(open, i - 1), m.index)) found();
      } else if (/^\s*type\s+\w+\s*=?\s*$/.test(line)) found(); // a renamed type hides later conversions
    }
  }
  return out;
}

/** Find the Go module that a folder belongs to and read its code. */
export async function findGo(from: string, cwd: string): Promise<GoCode | null> {
  const files = await findSources(from, cwd, ['go.mod'], (n) => n.endsWith('.go') && !n.endsWith('_test.go'));
  return files.length ? readGo(files) : null;
}
