import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import globals from 'globals';
import { findGo, type GoCode, type RawType } from './gocode.js';
import { parsePage, type Place } from './html.js';
import { isPassive, isSelfActivating, isService } from './known.js';
import type { FetchScript } from './loader.js';
import { analyzeScript, words, type Fact, type ScriptFacts } from './script.js';
import { composition, hasForeignSyntax, scriptVariants } from './template.js';

export type Verdict = 'used' | 'unused' | 'review' | 'service';

export interface LibraryResult {
  url: string;
  file: string;
  line: number;
  verdict: Verdict;
  reasons: string[];
  /** Global names the library creates. */
  globals: string[];
  gzipBytes?: number;
  /** SHA-256 of the exact file that was checked. A URL like `chart.js@4` can change. */
  sha256?: string;
}

export interface PageResult {
  /** More than one file when templates include each other. */
  files: string[];
  libraries: LibraryResult[];
  /** Top-level functions nothing seems to call. Informational. */
  deadFunctions: { name: string; file: string; line: number }[];
}

export interface Report {
  pages: PageResult[];
  scannedFiles: number;
}

export interface Options {
  fetchScript: FetchScript;
  /** Extra folders in which to look for local scripts. */
  assets?: string[];
  cwd?: string;
}

const BUILTINS: ReadonlySet<string> = new Set([
  ...Object.keys(globals.builtin), ...Object.keys(globals.browser), ...Object.keys(globals.worker),
  'undefined', 'arguments', 'define', 'require', 'module', 'exports', 'process', 'global',
]);
const PAGE_EXT = /\.(html?|gohtml|tmpl|tpl)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git']);
const IGNORED_MEMBERS = new Set(['default', 'version', 'VERSION', 'prototype', 'noConflict', 'constructor']);

async function listFiles(dir: string, want: RegExp): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...(await listFiles(p, want))); }
    else if (e.isFile() && want.test(e.name)) out.push(p);
  }
  return out.sort();
}

const lineAt = (source: string, offset: number): number => source.slice(0, offset).split('\n').length;
const short = (s: string): string => s.replace(/^https?:\/\/[^/]+\/(npm\/|ajax\/libs\/)?/, '');

/** `Chart(`, `Chart.x` or `Chart[`, but not the word "Chart" in a sentence. */
function usesName(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1))
    if (!/[\w$]/.test(text[i - 1] ?? ' ') && /^\s*[.([]\s*[\w$'"`)({[]/.test(text.slice(i + name.length))) return true;
  return false;
}

interface SourceFile {
  name: string;
  path: string;
  source: string;
  page: ReturnType<typeof parsePage>;
  comp: ReturnType<typeof composition>;
  complete: boolean;
}

interface Fn { name: string; file: string; line: number; facts: Fact[] }

interface Lib {
  url: string;
  file: string;
  line: number;
  facts?: ScriptFacts;
  exports: Set<string>;
  size?: number;
  sha256?: string;
  problem?: string;
  service?: boolean;
}

export async function analyze(targets: string[], options: Options): Promise<Report> {
  const cwd = options.cwd ?? process.cwd();
  const pagePaths = new Set<string>();
  const roots = new Set<string>((options.assets ?? []).map((a) => path.resolve(cwd, a)));
  for (const t of targets) {
    const p = path.resolve(cwd, t);
    if ((await stat(p)).isDirectory()) {
      roots.add(p);
      for (const f of await listFiles(p, PAGE_EXT)) pagePaths.add(f);
    } else {
      roots.add(path.dirname(p));
      pagePaths.add(p);
    }
  }

  const files: SourceFile[] = [];
  for (const p of pagePaths) {
    const source = await readFile(p, 'utf8');
    files.push({
      name: path.relative(cwd, p) || p, path: p, source,
      page: parsePage(source), comp: composition(source),
      complete: /<html[\s>]|<!doctype/i.test(source),
    });
  }

  const localScripts = new Set<string>();
  for (const r of roots) for (const f of await listFiles(r, /\.m?js$/i)) localScripts.add(f);

  // Pages that pull in, or are, template fragments are judged together:
  // a library loaded by a layout may be used in any of them.
  const composed = files.filter((f) => !f.complete || f.comp.defines.length || f.comp.includes.length);
  const single = files.filter((f) => !composed.includes(f));
  const groups = single.map((f) => [f]);
  if (composed.length) groups.push(composed);

  const goOf = new Map<string, Promise<GoCode | null>>();
  const go = (file: string) => {
    const dir = path.dirname(file);
    let g = goOf.get(dir);
    // Fall back to the scanned folders when no go.mod is found above the page.
    if (!g) goOf.set(dir, (g = findGo(dir, cwd).then(async (own) => {
      for (const r of own ? [] : [...roots]) if ((own = await findGo(r, cwd))) break;
      return own;
    })));
    return g;
  };

  const ctx: Context = { go, files, localScripts, fetchScript: options.fetchScript, cache: new Map(), cwd };
  const pages: PageResult[] = [];
  for (const g of groups) {
    const r = await analyzeGroup(g, ctx);
    if (r) pages.push(r);
  }
  return { pages, scannedFiles: files.length };
}

interface Context {
  go: (file: string) => Promise<GoCode | null>;
  files: SourceFile[];
  localScripts: Set<string>;
  fetchScript: FetchScript;
  cache: Map<string, Promise<{ code: string; facts: ScriptFacts | null }>>;
  cwd: string;
}

/** Match a URL path to a file on disk by its longest common tail. */
export function resolveLocal(src: string, from: string, scripts: Iterable<string>): string | null {
  const clean = src.split(/[?#]/)[0]!;
  const all = [...scripts];
  if (!clean.startsWith('/')) {
    const direct = path.resolve(path.dirname(from), clean);
    if (all.includes(direct)) return direct;
  }
  const want = clean.split('/').filter((s) => s && s !== '.' && s !== '..').reverse();
  let best: string[] = [];
  let score = 0;
  for (const f of all) {
    const have = f.split(/[\\/]/).reverse();
    let n = 0;
    while (n < want.length && have[n] === want[n]) n++;
    if (n > score) { score = n; best = [f]; } else if (n && n === score) best.push(f);
  }
  return best.length === 1 ? best[0]! : null;
}

/** Vendored third-party files are judged; the project's own scripts are read as page code. */
const looksVendored = (file: string, code: string): boolean =>
  /\.min\.m?js$/i.test(file) || /[\\/](vendor|vendors|third[-_]party|libs?|plugins)[\\/]/i.test(file) ||
  /@preserve|@license|^\s*\/\*!/.test(code.slice(0, 1000));

const PLACES: Record<Place, RawType[]> = { text: ['HTML'], tag: ['HTMLAttr', 'JS', 'JSStr'], script: ['JS', 'JSStr'] };

/** Could a value printed by the template bring in code that we cannot see? */
function insertionDoubts(f: SourceFile, go: GoCode | null): string[] {
  const out: string[] = [];
  for (const [place, offset] of f.page.values) {
    const at = `${f.name}:${lineAt(f.source, offset)}`;
    if (!go) return [`no Go code was found to check what the template prints at ${at}`];
    if (go.textTemplate) return [`${go.textTemplate} uses text/template, which does not escape what is printed at ${at}`];
    for (const type of PLACES[place]) {
      const made = go.raw.get(type);
      if (made) out.push(`${made} makes unescaped template.${type}, which may be printed at ${at}`);
    }
  }
  return out;
}

async function analyzeGroup(group: SourceFile[], ctx: Context): Promise<PageResult | null> {
  const libs: Lib[] = [];
  const live: Fact[] = [];
  const allFacts: Fact[] = [];
  const fns: Fn[] = [];
  /** Reasons why nothing on this page can be called unused. */
  const doubts = new Set<string>();

  const addPageCode = (code: string, file: string, lineOf: (o: number) => number, module: boolean, where: string) => {
    // Raw first: `{{` can be ordinary JavaScript text.
    const variants = analyzeScript(code, { module, builtins: BUILTINS }) ? [code] : scriptVariants(code);
    const parsed = variants?.map((v) => analyzeScript(v, { module, builtins: BUILTINS }));
    if (!parsed || parsed.some((p) => !p)) {
      doubts.add(`could not parse the script at ${where}`);
      for (const w of words(code)) live.push({ kind: 'text', name: w, offset: 0 });
      return;
    }
    for (const p of parsed as ScriptFacts[]) {
      if (p.incomplete) doubts.add(`the script at ${where} is too complex to follow completely`);
      const own = p.functions.map((f) => ({ ...f, facts: [] as Fact[] }));
      for (const fact of p.facts) {
        allFacts.push(fact);
        const holder = fact.kind === 'write' ? undefined : own.find((f) => fact.offset >= f.start && fact.offset < f.end);
        (holder ? holder.facts : live).push(fact);
      }
      for (const f of own) fns.push({ name: f.name, file, line: lineOf(f.start), facts: f.facts });
    }
  };

  const load = (key: string, get: () => Promise<string>) => {
    let p = ctx.cache.get(key);
    if (!p) ctx.cache.set(key, (p = get().then((code) => ({ code, facts: analyzeScript(code, { builtins: BUILTINS }) }))));
    return p;
  };

  /** Go code that belongs to these pages. */
  const goCode = new Set<GoCode>();

  for (const f of group) {
    const go = await ctx.go(f.path);
    if (go) goCode.add(go);
    if (!hasForeignSyntax(f.source)) for (const d of insertionDoubts(f, go)) doubts.add(d);
    if (hasForeignSyntax(f.source)) doubts.add(`${f.name} uses template syntax other than Go's`);
    const known = new Set(ctx.files.flatMap((x) => [...x.comp.defines, path.basename(x.path)]));
    for (const inc of f.comp.includes) if (!known.has(inc)) doubts.add(`template "${inc}" is not in the scanned files`);

    for (const s of f.page.scripts) {
      const line = lineAt(f.source, s.offset);
      if (s.code !== undefined) {
        addPageCode(s.code, f.name, (o) => lineAt(f.source, s.offset + o), s.module, `${f.name}:${line}`);
        continue;
      }
      const src = s.src!;
      const url = src.startsWith('//') ? `https:${src}` : src;
      const lib: Lib = { url, file: f.name, line, exports: new Set() };
      // ?callback=initMap calls into the page.
      for (const w of words(src.split('?')[1] ?? '')) live.push({ kind: 'text', name: w, offset: 0 });
      if (!url || url.includes('{{')) {
        lib.problem = 'the URL is built by the template';
      } else if (isService(url)) {
        lib.service = true;
      } else {
        try {
          let got;
          if (/^https?:/i.test(url)) got = await load(url, () => ctx.fetchScript(url));
          else {
            const p = resolveLocal(url, f.path, ctx.localScripts);
            if (!p) throw new Error('file not found (try --assets <folder>)');
            got = await load(p, () => readFile(p, 'utf8'));
            if (!looksVendored(p, got.code)) {
              const code = got.code;
              addPageCode(code, path.relative(ctx.cwd, p), (o) => lineAt(code, o), s.module, path.relative(ctx.cwd, p));
              continue;
            }
          }
          lib.size = gzipSync(got.code).length;
          lib.sha256 = createHash('sha256').update(got.code).digest('hex');
          if (got.facts) lib.facts = got.facts;
          else lib.problem = 'its code could not be parsed';
        } catch (e) {
          lib.problem = `could not be read: ${(e as Error).message}`;
        }
      }
      if (lib.problem) doubts.add(`${short(url)} ${lib.problem}`);
      for (const x of lib.facts?.facts ?? []) if (x.kind === 'write' && !BUILTINS.has(x.name)) lib.exports.add(x.name);
      libs.push(lib);
    }
    for (const h of f.page.handlers) for (const w of words(h)) live.push({ kind: 'prop', name: w, offset: 0 });
    for (const a of f.page.attributes) for (const w of words(a)) live.push({ kind: 'text', name: w, offset: 0 });
  }
  if (!libs.length) return null;

  for (const x of allFacts) {
    if (x.kind === 'dynamic-read') doubts.add('page code looks up globals by computed name (window[...], eval)');
    if (x.kind === 'loads-script') doubts.add(`page code loads more scripts (${x.name})`);
  }

  // Which top-level functions can run? Any mention of the name counts.
  // Declaring a function is not a use of it, so writes do not count.
  const mentions = (list: Fact[]) => list.filter((x) => x.kind !== 'write').map((x) => x.name);
  const names = new Set(mentions(live));
  const running = new Set<Fn>();
  for (let more = true; more;) {
    more = false;
    for (const fn of fns) if (!running.has(fn) && names.has(fn.name)) {
      running.add(fn);
      live.push(...fn.facts);
      for (const n of mentions(fn.facts)) names.add(n);
      more = true;
    }
  }
  const dead = fns.filter((f) => !running.has(f));

  // A global nobody defines may come from an export we failed to see.
  const defined = new Set([
    ...allFacts.filter((x) => x.kind === 'write').map((x) => x.name),
    ...libs.flatMap((l) => [...l.exports]),
  ]);
  for (const x of allFacts) if (x.kind === 'read' && x.name && !BUILTINS.has(x.name) && !defined.has(x.name))
    doubts.add(`page code uses \`${x.name}\`, and nothing found defines it`);

  const calls = new Set(live.filter((x) => x.kind === 'read' || x.kind === 'prop').map((x) => x.name));
  const text = new Set(live.filter((x) => x.kind === 'text').map((x) => x.name));
  const reads = (a: Lib, b: Lib): boolean =>
    a !== b && !!a.facts?.facts.some((x) => (x.kind === 'read' || x.kind === 'extend') && b.exports.has(x.kind === 'extend' ? x.target! : x.name));

  const verdicts = new Map<Lib, { verdict: Verdict; reasons: string[] }>();
  const members = (l: Lib): Set<string> => new Set((l.facts?.facts ?? [])
    .filter((x) => x.kind === 'extend' && x.direct && !IGNORED_MEMBERS.has(x.name) && libs.some((o) => o !== l && o.exports.has(x.target!)))
    .map((x) => x.name));

  for (const l of libs) {
    if (l.service) { verdicts.set(l, { verdict: 'service', reasons: ['hosted service, not checked'] }); continue; }
    if (l.problem) { verdicts.set(l, { verdict: 'review', reasons: [l.problem] }); continue; }
    const hit = [...l.exports].find((n) => calls.has(n)) ?? [...members(l)].find((n) => calls.has(n));
    if (hit) verdicts.set(l, { verdict: 'used', reasons: [`page code uses \`${hit}\``] });
  }
  for (const l of libs) {
    if (verdicts.has(l)) continue;
    const why: string[] = [];
    const facts = l.facts!.facts;
    if (!l.exports.size && !members(l).size) why.push('found no global name that it creates');
    const mention = [...l.exports].find((n) => n.length > 2 && text.has(n));
    if (mention) why.push(`\`${mention}\` appears inside a string or attribute`);
    if (isSelfActivating(l.url)) why.push('this library works without being called');
    const patched = facts.find((x) => x.kind === 'patch' || (x.kind === 'write' && BUILTINS.has(x.name) && x.offset > 0));
    if (patched) why.push(`changes the built-in \`${patched.name}\``);
    if (!isPassive(l.url)) {
      if (facts.some((x) => x.kind === 'dynamic-write')) why.push('creates globals under computed names');
      if (facts.some((x) => x.kind === 'text' && (x.name === 'DOMContentLoaded' || x.name === 'customElements')) || facts.some((x) => x.kind === 'read' && x.name === 'customElements'))
        why.push('may run by itself when the page loads');
      if (facts.some((x) => x.kind === 'prop' && /^(querySelector(All)?|getElementsBy\w+|MutationObserver)$/.test(x.name)))
        why.push('searches the page for elements, so it may act by itself');
      if (facts.some((x) => x.kind === 'loads-script')) why.push('loads more scripts');
    }
    if (l.facts!.incomplete) why.push('its code is too complex to follow completely');
    for (const g of goCode) {
      const inGo = g.strings.find((s) => [...l.exports].some((n) => usesName(s.text, n)));
      if (inGo) { why.push(`Go code may use it, in a string at ${inGo.at}`); break; }
    }
    const elsewhere = ctx.files.find((f) => !f.complete && !group.includes(f) &&
      [...l.exports].some((n) => n.length > 1 && words(f.source).includes(n)));
    if (elsewhere) why.push(`mentioned in the fragment ${elsewhere.name}`);
    if (why.length) verdicts.set(l, { verdict: 'review', reasons: why });
  }
  // Anything a kept library reads must be kept; plugins of a used library may act on it.
  for (let more = true; more;) {
    more = false;
    for (const l of libs) {
      if (verdicts.has(l)) continue;
      const user = libs.find((o) => verdicts.has(o) && reads(o, l));
      const host = libs.find((o) => verdicts.has(o) && reads(l, o));
      const reason = user ? `${short(user.url)} refers to it` : host ? `never called, but it extends ${short(host.url)}` : null;
      if (reason) { verdicts.set(l, { verdict: 'review', reasons: [reason] }); more = true; }
    }
  }
  for (const l of libs) {
    if (verdicts.has(l)) continue;
    if (doubts.size) { verdicts.set(l, { verdict: 'review', reasons: ['no use found, but ' + [...doubts].slice(0, 3).join('; ')] }); continue; }
    const holder = dead.find((f) => f.facts.some((x) => l.exports.has(x.name) && (x.kind === 'read' || x.kind === 'prop')));
    const list = [...l.exports].slice(0, 3).map((n) => `\`${n}\``).join(', ');
    verdicts.set(l, {
      verdict: 'unused',
      reasons: [holder ? `${list} is only used in ${holder.name}() (${holder.file}:${holder.line}), which nothing calls` : `nothing uses ${list}`],
    });
  }

  return {
    files: group.map((f) => f.name),
    libraries: libs.map((l) => ({
      url: l.url, file: l.file, line: l.line, ...verdicts.get(l)!, globals: [...l.exports],
      ...(l.size === undefined ? {} : { gzipBytes: l.size }),
      ...(l.sha256 === undefined ? {} : { sha256: l.sha256 }),
    })),
    deadFunctions: [...new Map(dead.map((f) => [`${f.file}:${f.line}`, { name: f.name, file: f.file, line: f.line }])).values()],
  };
}
