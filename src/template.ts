/**
 * Template syntax. Every tag is replaced by a filler of the same length, so
 * offsets into the masked text are offsets into the original.
 *
 * `go` is html/template. `python` is Django and Jinja, whose tags look alike.
 */
export type Dialect = 'go' | 'python';

type Kind =
  | 'value' // prints something
  | 'open' | 'else' | 'end' // branches and blocks
  | 'silent' // prints nothing
  | 'include'; // another template goes here

export interface Token {
  start: number;
  end: number;
  kind: Kind;
  /** The tag without its delimiters. */
  body: string;
  /** First word of a tag, empty for `{{ value }}`. */
  tag: string;
}

const GO = /\{\{[\s\S]*?\}\}/g;
const PYTHON = /\{#[\s\S]*?#\}|\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g;
const FOREIGN = /<%|<\?(?:php|=)/;

function tokenizeGo(source: string): Token[] {
  const tokens: Token[] = [];
  for (const m of source.matchAll(GO)) {
    const body = m[0].slice(2, -2).replace(/^-\s/, '').replace(/\s-$/, '').trim();
    const word = /^[a-z]+\b/.exec(body)?.[0] ?? '';
    let kind: Kind = 'value';
    if (body.startsWith('/*') || /^\$\w+(\s*,\s*\$\w+)?\s*:?=/.test(body)) kind = 'silent';
    else if (['if', 'range', 'with', 'define', 'block'].includes(word)) kind = 'open';
    else if (word === 'else') kind = 'else';
    else if (word === 'end') kind = 'end';
    else if (word === 'template') kind = 'include';
    else if (word === 'break' || word === 'continue') kind = 'silent';
    tokens.push({ start: m.index, end: m.index + m[0].length, kind, body, tag: kind === 'value' ? '' : word });
  }
  return tokens;
}

const PY_ELSE = new Set(['elif', 'else', 'empty', 'plural', 'pluralize']);
const PY_SILENT = new Set([
  'load', 'extends', 'import', 'from', 'do', 'regroup', 'resetcycle', 'break', 'continue', 'debug',
  'get_current_language', 'get_available_languages', 'get_current_language_bidi', 'get_language_info', 'get_language_info_list',
]);

function tokenizePython(source: string): Token[] {
  const tokens: Token[] = [];
  const raw = [...source.matchAll(PYTHON)].map((m) => {
    const isTag = m[0].startsWith('{%');
    const body = m[0].slice(2, -2).replace(/^[-+]/, '').replace(/[-+]$/, '').trim();
    return { start: m.index, end: m.index + m[0].length, text: m[0], isTag, body, tag: isTag ? /^\w+/.exec(body)?.[0] ?? '' : '' };
  });
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i]!;
    const push = (kind: Kind, end = t.end) => tokens.push({ start: t.start, end, kind, body: t.body, tag: t.tag });
    const closes = (tag: string) => raw.findIndex((x, j) => j > i && x.tag === `end${tag}`);
    if (t.text.startsWith('{#')) push('silent');
    else if (!t.isTag) push('value');
    else if ((t.tag === 'raw' || t.tag === 'verbatim') && closes(t.tag) > 0) {
      // The text in between is not template code.
      const j = closes(t.tag);
      push('silent');
      tokens.push({ ...raw[j]!, kind: 'silent' });
      i = j;
    } else if (t.tag === 'comment' && closes('comment') > 0) {
      const j = closes('comment');
      push('silent', raw[j]!.end);
      i = j;
    } else if (t.tag.startsWith('end')) push('end');
    else if (PY_ELSE.has(t.tag)) push('else');
    else if (t.tag === 'include') push('include');
    else if (t.tag === 'set' && /^set\b[^=]*[^=!<>]=(?!=)/.test(t.body)) push('silent');
    else if (PY_SILENT.has(t.tag)) push('silent');
    else if (closes(t.tag) > 0) push('open');
    else push('value');
  }
  return tokens;
}

export function tokenize(source: string, dialect: Dialect = 'go'): Token[] {
  return dialect === 'go' ? tokenizeGo(source) : tokenizePython(source);
}

/** Blank out all tags but keep the content of every branch. */
export function maskForHtml(source: string, dialect: Dialect = 'go'): string {
  const parts: string[] = [];
  let at = 0;
  for (const t of tokenize(source, dialect)) {
    parts.push(source.slice(at, t.start), source.slice(t.start, t.end).replace(/[^\n]/g, ' '));
    at = t.end;
  }
  return parts.join('') + source.slice(at);
}

/** Template syntax we do not understand (ERB, PHP...). */
export function hasForeignSyntax(source: string): boolean {
  return FOREIGN.test(source);
}

/** False when tags do not pair up, so we may be misreading the template. */
export function isBalanced(tokens: Token[], dialect: Dialect): boolean {
  const stack: string[] = [];
  for (const t of tokens) {
    if (t.kind === 'open') stack.push(t.tag);
    else if (t.kind === 'else' && !stack.length) return false;
    else if (t.kind === 'end') {
      const top = stack.pop();
      if (top === undefined || (dialect === 'python' && t.tag !== `end${top}`)) return false;
    }
  }
  return !stack.length;
}

export interface Block {
  name: string;
  /** Content, without the tags. */
  start: number;
  end: number;
}

export interface Composition {
  /** Names other templates can refer to. */
  defines: string[];
  /** Templates this one needs: names for Go, paths for Python. */
  includes: string[];
  /** Parts that one template defines and another one shows. */
  blocks: Block[];
  /** An include whose name is computed. */
  computed: string | null;
}

export function composition(source: string, dialect: Dialect = 'go'): Composition {
  const out: Composition = { defines: [], includes: [], blocks: [], computed: null };
  const stack: { block?: Block }[] = [];
  for (const t of tokenize(source, dialect)) {
    if (t.kind === 'end') {
      const b = stack.pop()?.block;
      if (b) { b.end = t.start; out.blocks.push(b); }
      continue;
    }
    if (dialect === 'go') {
      const name = /^\w+\s+(?:"([^"]+)"|`([^`]+)`)/.exec(t.body);
      const text = name?.[1] ?? name?.[2] ?? '';
      if (t.kind === 'include') out.includes.push(text);
      if (t.kind === 'open') {
        const named = t.tag === 'define' || t.tag === 'block';
        if (named) out.defines.push(text);
        // `{{block "js" .}}` also shows what another file defines as "js".
        if (t.tag === 'block') out.includes.push(text);
        stack.push(named ? { block: { name: text, start: t.end, end: source.length } } : {});
      }
      continue;
    }
    if (t.kind === 'open') {
      const name = t.tag === 'block' ? /^block\s+([\w-]+)/.exec(t.body)?.[1] : undefined;
      stack.push(name ? { block: { name, start: t.end, end: source.length } } : {});
    } else if (['extends', 'include', 'import', 'from'].includes(t.tag)) {
      // `include "a.html" with x="b.html"`: only the first part names templates.
      const target = t.body.slice(t.tag.length).split(/\s(?:with|only|ignore|as|import|without)\s|\s(?:with|only)$/)[0]!;
      const names = [...target.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2]!);
      out.includes.push(...names);
      if (!names.length || /[|+~]|\bif\b|[A-Za-z_]\w*(?![\w./-]*["'])/.test(target.replace(/"[^"]*"|'[^']*'/g, ''))) out.computed ??= t.body;
    }
  }
  return out;
}

interface Segment {
  start: number;
  end: number;
  value: boolean;
  /** Which branch of which conditional this text sits in. */
  path: [id: number, branch: number][];
}

const MAX_VARIANTS = 64;

/**
 * Produce versions of a script in which each conditional has one branch
 * chosen, such that every branch appears in at least one version.
 * Returns null when the template is unbalanced or too complex.
 */
export function scriptVariants(source: string, dialect: Dialect = 'go'): string[] | null {
  const tokens = tokenize(source, dialect);
  if (!tokens.length) return [source];
  if (!isBalanced(tokens, dialect)) return null;

  const segments: Segment[] = [];
  const stack: { id: number; branch: number }[] = [];
  let ids = 0;
  let at = 0;
  const push = (start: number, end: number, value: boolean) =>
    segments.push({ start, end, value, path: stack.map((s) => [s.id, s.branch]) });

  for (const t of tokens) {
    push(at, t.start, false);
    at = t.end;
    if (t.kind === 'open') stack.push({ id: ids++, branch: 0 });
    else if (t.kind === 'else') stack.at(-1)!.branch++;
    else if (t.kind === 'end') stack.pop();
    else if (t.kind === 'include') return null; // unknown code is inserted here
    else if (t.kind === 'value') push(t.start, t.end, true);
  }
  push(at, source.length, false);

  const covered = new Set<Segment>();
  const variants: string[] = [];
  for (const target of segments) {
    if (covered.has(target)) continue;
    if (variants.length >= MAX_VARIANTS) return null;
    const choice = new Map(target.path);
    const out = new Array<string>(source.length).fill(' ');
    for (const s of segments) {
      if (!s.path.every(([id, b]) => (choice.get(id) ?? 0) === b)) continue;
      covered.add(s);
      if (s.value) out[s.start] = '0';
      else for (let i = s.start; i < s.end; i++) out[i] = source[i]!;
    }
    variants.push(out.join(''));
  }
  return variants;
}
