/**
 * Go template handling. Every action is replaced by a filler of the same
 * length, so offsets into the masked text are offsets into the original.
 */
const ACTION = /\{\{[\s\S]*?\}\}/g;
const FOREIGN = /<%|<\?(?:php|=)|\{%/;

type Kind = 'value' | 'open' | 'else' | 'end' | 'comment' | 'include';

interface Token {
  start: number;
  end: number;
  kind: Kind;
}

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  for (const m of source.matchAll(ACTION)) {
    const body = m[0].slice(2, -2).replace(/^-\s/, '').trim();
    const word = /^[a-z]+\b/.exec(body)?.[0];
    let kind: Kind = 'value';
    if (body.startsWith('/*')) kind = 'comment';
    else if (word && ['if', 'range', 'with', 'define', 'block'].includes(word)) kind = 'open';
    else if (word === 'else') kind = 'else';
    else if (word === 'end') kind = 'end';
    else if (word === 'template') kind = 'include';
    else if (word === 'break' || word === 'continue') kind = 'comment';
    tokens.push({ start: m.index, end: m.index + m[0].length, kind });
  }
  return tokens;
}

/** Offsets of actions that print a value (not control flow or `{{$x := 1}}`). */
export function printedValues(source: string): number[] {
  return tokenize(source)
    .filter((t) => t.kind === 'value' && !/^\{\{-?\s*\$\w+(\s*,\s*\$\w+)?\s*:?=/.test(source.slice(t.start, t.end)))
    .map((t) => t.start);
}

/** Blank out all actions but keep the content of every branch. */
export function maskForHtml(source: string): string {
  return source.replace(ACTION, (t) => t.replace(/[^\n]/g, ' '));
}

/** Template syntax we do not understand (ERB, PHP, Jinja blocks...). */
export function hasForeignSyntax(source: string): boolean {
  return FOREIGN.test(source);
}

export interface Composition {
  defines: string[];
  includes: string[];
}

export function composition(source: string): Composition {
  const defines: string[] = [];
  const includes: string[] = [];
  for (const m of source.matchAll(/\{\{-?\s*(define|block|template)\s+(?:"([^"]+)"|`([^`]+)`)/g)) {
    const name = m[2] ?? m[3] ?? '';
    if (m[1] === 'define') defines.push(name);
    else if (m[1] === 'template') includes.push(name);
    else defines.push(name);
  }
  return { defines, includes };
}

interface Branching {
  id: number;
  branches: number;
}

interface Segment {
  start: number;
  end: number;
  /** Which branch of which conditional this text sits in. */
  path: [id: number, branch: number][];
}

const MAX_VARIANTS = 64;

/**
 * Produce versions of a script in which each conditional has one branch
 * chosen, such that every branch appears in at least one version.
 * Returns null when the template is unbalanced or too complex.
 */
export function scriptVariants(source: string): string[] | null {
  const tokens = tokenize(source);
  if (!tokens.length) return [source];

  const segments: Segment[] = [];
  const stack: { id: number; branch: number }[] = [];
  const all: Branching[] = [];
  let at = 0;
  const push = (end: number) =>
    segments.push({ start: at, end, path: stack.map((s) => [s.id, s.branch]) });

  for (const t of tokens) {
    push(t.start);
    at = t.end;
    if (t.kind === 'open') {
      stack.push({ id: all.length, branch: 0 });
      all.push({ id: all.length, branches: 1 });
    } else if (t.kind === 'else') {
      const top = stack.at(-1);
      if (!top) return null;
      top.branch++;
      all[top.id]!.branches++;
    } else if (t.kind === 'end') {
      if (!stack.pop()) return null;
    } else if (t.kind === 'include') {
      return null; // unknown code is inserted here
    } else if (t.kind === 'value') {
      segments.push({ start: t.start, end: t.end, path: stack.map((s) => [s.id, s.branch]) });
    }
  }
  if (stack.length) return null;
  push(source.length);

  const values = new Set(tokens.filter((t) => t.kind === 'value').map((t) => t.start));
  const covered = new Set<Segment>();
  const variants: string[] = [];
  for (const target of segments) {
    if (covered.has(target)) continue;
    if (variants.length >= MAX_VARIANTS) return null;
    const choice = new Map(target.path);
    const out = new Array<string>(source.length);
    out.fill(' ');
    for (const s of segments) {
      if (!s.path.every(([id, b]) => (choice.get(id) ?? 0) === b)) continue;
      covered.add(s);
      if (values.has(s.start) && s.end > s.start) out[s.start] = '0';
      else for (let i = s.start; i < s.end; i++) out[i] = source[i]!;
    }
    variants.push(out.join(''));
  }
  return variants;
}
