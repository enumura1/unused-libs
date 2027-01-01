import { blank, findSources, lineAt, type Literal, type Source } from './server.js';

/**
 * What a project's Python code can insert into its pages.
 *
 * Django, Flask and Starlette escape printed values. Code gets around that
 * with mark_safe / Markup, or by turning escaping off.
 */
export interface PythonCode {
  files: number;
  /** Places that make unescaped output from something we cannot prove harmless. */
  raw: { what: string; at: string }[];
  /** Escapes files of every type, not only .html. */
  escapesAll: boolean;
  /** Names of functions, to recognise the project's own template tags. */
  functions: Set<string>;
  /** Template variables whose every value is json.dumps(...). */
  json: Set<string>;
  strings: Literal[];
}

/** Blank out comments and string contents, keeping offsets. */
export function splitPython(source: string): { code: string; strings: { text: string; offset: number }[] } {
  const strings: { text: string; offset: number }[] = [];
  const token = /#[^\n]*|([A-Za-z]{0,2})("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')/g;
  const code = source.replace(token, (t: string, prefix: string | undefined, body: string | undefined, offset: number) => {
    if (body === undefined) return blank(t);
    const q = /^("""|'''|"|')/.exec(body)![0].length;
    strings.push({ text: body.slice(q, -q), offset });
    return prefix + body.slice(0, q) + blank(body.slice(q, -q)) + body.slice(-q);
  });
  return { code, strings };
}

/** The arguments of the call whose `(` is at `open - 1`. */
function args(code: string, open: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = open;
  for (let i = open; i < code.length; i++) {
    const ch = code[i]!;
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (!depth) { out.push(code.slice(from, i)); break; }
      depth--;
    } else if (ch === ',' && !depth) { out.push(code.slice(from, i)); from = i + 1; }
  }
  return out.map((a) => a.trim()).filter(Boolean);
}

/** One or more plain strings and nothing else. An f-string can hold anything. */
const isLiteral = (arg: string | undefined): boolean =>
  !!arg && /^(?:[rRuUbB]{0,2}("""|'''|"|')\s*\1\s*)+$/.test(arg);

/**
 * Is this argument fixed text? Also follows gettext, and a name that is only
 * ever given fixed text in its function, or once at the top of the file.
 */
function isFixed(code: string, arg: string | undefined, at: number): boolean {
  if (!arg) return false;
  const inner = /^(?:_|gettext|gettext_lazy|ugettext|ugettext_lazy)\(([\s\S]*)\)$/.exec(arg)?.[1];
  const text = (inner ?? arg).trim().replace(/,$/, '').trim();
  if (isLiteral(text)) return true;
  if (!/^\w+$/.test(text)) return false;

  /** How often the name is set to fixed text, or -1 if it can be anything else. */
  const timesSet = (body: string): number => {
    let n = 0;
    for (const m of body.matchAll(new RegExp(`(?<![\\w.])${text}\\b`, 'g'))) {
      const line = body.slice(body.lastIndexOf('\n', m.index) + 1, m.index);
      const rest = body.slice(m.index + text.length);
      if (/\b(for|as|global|nonlocal|import)\s[^:]*$|\bdef\s+\w+\([^)]*$/.test(line) || /^\s*:=/.test(rest)) return -1;
      const op = /^\s*(?::\s*\w+\s*)?\+?=(?!=)[ \t]*/.exec(rest);
      if (!op) {
        if (/^\s*([-*/%|&^]|\/\/|\*\*|>>|<<)=/.test(rest) || /^\s*,[^\n=()]*=(?!=)/.test(rest) || /^[^\n=(]*,\s*$/.test(line) && /^\s*=(?!=)/.test(rest)) return -1;
        continue;
      }
      if (/[(,]\s*$/.test(line)) continue; // f(name=...) sets nothing here
      const value = rest.slice(op[0].length);
      if (!/^(?:[rRuUbB]{0,2}("""|'''|"|')\s*\1[ \t]*)+(?=\n|$)/.test(value) &&
          !/^\(\s*(?:[rRuUbB]{0,2}("""|'''|"|')\s*\1\s*)+\)[ \t]*(?=\n|$)/.test(value)) return -1;
      n++;
    }
    return n;
  };

  const start = [...code.slice(0, at).matchAll(/^[ \t]*(?:async[ \t]+)?def\s/gm)].at(-1)?.index;
  if (start !== undefined) {
    const indent = /^[ \t]*/.exec(code.slice(start))![0].length;
    const next = [...code.slice(start + 1).matchAll(/^([ \t]*)\S/gm)].find((m) => m.index > 0 && m[1]!.length <= indent && !/^[ \t]*[)\]}]/.test(m[0]));
    const here = timesSet(code.slice(start, next ? start + 1 + next.index : code.length));
    if (here) return here > 0;
  }
  return timesSet(code) === 1 && new RegExp(`^${text}\\s*=`, 'm').test(code);
}

export function readPython(files: Source[]): PythonCode {
  const out: PythonCode = { files: files.length, raw: [], escapesAll: false, functions: new Set(), json: new Set(), strings: [] };
  const notJson = new Set<string>();
  for (const { name, source } of files) {
    const { code, strings } = splitPython(source);
    const at = (offset: number) => `${name}:${lineAt(source, offset)}`;
    const raw = (what: string, offset: number) => { out.raw.push({ what, at: at(offset) }); };
    for (const s of strings) out.strings.push({ text: s.text, at: () => at(s.offset) });
    for (const m of code.matchAll(/\bdef\s+(\w+)/g)) out.functions.add(m[1]!);
    // @register.simple_tag(name="chart")
    for (const m of source.matchAll(/\b(?:tag|filter)\(\s*(?:name\s*=\s*)?["'](\w+)["']/g)) out.functions.add(m[1]!);

    for (const m of code.matchAll(/\b(mark_safe|Markup|SafeString|SafeText)\b(\s*\()?/g)) {
      const line = code.slice(code.lastIndexOf('\n', m.index) + 1, m.index);
      const rest = code.slice(m.index + m[0].length);
      if (m[2]) {
        if (!isFixed(code, args(code, m.index + m[0].length)[0], m.index)) raw(m[1]!, m.index);
      } else if (/^\s*as\s+\w/.test(rest)) raw(`${m[1]} (renamed)`, m.index);
      else if (m[1] === 'mark_safe' && !/^\s*(from|import)\b/.test(line) && !/^[\s\w,()]*$/.test(line + rest.split('\n')[0]!)) raw(m[1]!, m.index);
      else if (/@\s*$/.test(line)) raw(`@${m[1]}`, m.index);
    }
    for (const m of code.matchAll(/\bformat_html(_join)?\s*\(/g)) {
      const a = args(code, m.index + m[0].length);
      if (!isFixed(code, a[0], m.index) || (m[1] && !isFixed(code, a[1], m.index))) raw(`format_html${m[1] ?? ''} with a computed format`, m.index);
    }
    for (const m of code.matchAll(/\bdef\s+__html__\b/g)) raw('__html__', m.index);
    for (const m of source.matchAll(/\bautoescape\b["']?\s*[=:]\s*(\w+)/g)) {
      if (m[1] === 'True') out.escapesAll = true;
      else if (m[1] !== 'select_autoescape' && m[1] !== 'jinja2') raw('autoescape turned off', m.index);
    }
    if (/^[ \t]*(?:from\s+jinja2\b|import\s+jinja2\b)/m.test(code)) {
      for (const m of code.matchAll(/(?<![\w])(?:jinja2\.)?(Environment|Template)\s*\(/g))
        if (m[1] === 'Template' || !args(code, m.index + m[0].length).some((a) => /^autoescape\s*=/.test(a)))
          raw(`jinja2.${m[1]} without autoescape`, m.index);
    }
    const here = new Set<string>();
    const passed = new Set<string>();
    // {"rows": json.dumps(x)}, rows=json.dumps(x), context["rows"] = json.dumps(x)
    for (const m of source.matchAll(/(?:["'](\w+)["']\s*\]?\s*[:=]|\b(\w+)\s*=)(?!=)\s*([^\n]*)/g)) {
      const key = m[1] ?? m[2]!;
      if (/^json\.dumps\(/.test(m[3]!)) { out.json.add(key); here.add(key); }
      // `rows=rows` only passes the value on, if this file made it.
      else if (new RegExp(`^${key}\\s*([,)}\\]]|$)`).test(m[3]!)) passed.add(key);
      else notJson.add(key);
    }
    for (const k of passed) if (!here.has(k)) notJson.add(k);
  }
  for (const n of notJson) out.json.delete(n);
  return out;
}

const MARKERS = ['manage.py', 'pyproject.toml', 'setup.py', 'requirements.txt', 'Pipfile'];

export async function findPython(from: string, cwd: string): Promise<PythonCode | null> {
  const files = await findSources(from, cwd, MARKERS, (n) => n.endsWith('.py') && !/^(test_.*|.*_test|conftest)\.py$/.test(n), ['tests', 'migrations']);
  return files.length ? readPython(files) : null;
}
