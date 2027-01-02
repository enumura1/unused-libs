import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import globals from 'globals';
import { findGo } from './gocode.js';
import { parsePage } from './html.js';
import { insertionDoubts, namedScript, staticPath, type Server } from './insertions.js';
import { COMMON_FILL_INS, HOSTS, isPassive, isSelfActivating, isService, SERVICE_GLOBALS, STANDALONE } from './known.js';
import type { FetchScript } from './loader.js';
import { analyzeScript, words, type Fact, type ScriptFacts } from './script.js';
import { findPython } from './pythoncode.js';
import { lineAt } from './server.js';
import { markupFor, withoutComments, withoutUrls, type Markup } from './markup.js';
import { readSelector, tagPattern } from './selectors.js';
import { composition, hasForeignSyntax, isBalanced, scriptVariants, tokenize, type Dialect } from './template.js';

/**
 * `unused`: no use found, and everything on the page could be read.
 * `likely`: no use found, but `checks` lists places that could hide one.
 * `review`: not called, but it may work by itself or through another library.
 */
export type Verdict = 'used' | 'unused' | 'likely' | 'review' | 'service';

export interface LibraryResult {
  url: string;
  file: string;
  line: number;
  verdict: Verdict;
  reasons: string[];
  /** No use was found, and these are all the places to check by hand before removing it. */
  checks?: string[];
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
/** Set on elements all the time, so they say nothing about globals or plugins. */
const DOM_PROPERTIES = new Set(['scrollTop', 'scrollLeft', 'innerHTML', 'outerHTML', 'innerText', 'textContent', 'className', 'style', 'tabIndex', 'nodeValue', 'cookie', 'checked', 'disabled', 'selected', 'href', 'src', 'dataset']);
const PAGE_EXT = /\.(html?|gohtml|tmpl|tpl|djhtml|jinja2?|html\.j2)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git']);
const IGNORED_MEMBERS = new Set(['default', 'defaults', 'options', 'settings', 'init', 'extend', 'version', 'VERSION', 'prototype', 'noConflict', 'constructor']);

async function listFiles(dir: string, want: RegExp): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...(await listFiles(p, want))); }
    else if (e.isFile() && want.test(e.name)) out.push(p);
  }
  return out.sort();
}

const short = (s: string): string => s.replace(/^https?:\/\/[^/]+\/(npm\/|ajax\/libs\/)?/, '');

/** `Chart(`, `Chart.x` or `Chart[`, but not the word "Chart" in a sentence or in `/chart.min.js`. */
function usesName(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const rest = text.slice(i + name.length, i + name.length + 40);
    if (/[\w$/@-]/.test(text[i - 1] ?? ' ') || /^\.(min|bundle|slim|umd|js|css|org|com|io|net)\b/.test(rest)) continue;
    // `$(` is also shell syntax, so ask for something jQuery-like.
    if (name === '$' ? /^(\.[a-z]|\(\s*(["'`]|document|window|this|function|\())/i.test(rest) : /^\s*[.([]\s*[\w$'"`)({[#@!-]/.test(rest)) return true;
  }
  return false;
}

interface SourceFile {
  name: string;
  path: string;
  source: string;
  dialect: Dialect;
  server: Server;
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
  markup?: Markup | null;
  code?: string;
  size?: number;
  sha256?: string;
  problem?: string;
  service?: boolean;
  /** `facts` come from another version, so they can show a use but not that there is none. */
  standIn?: boolean;
  /** Loaded with `type="module"`. */
  module?: boolean;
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

  const servers = new Map<string, Promise<Server>>();
  const serverOf = (file: string): Promise<Server> => {
    const dir = path.dirname(file);
    let s = servers.get(dir);
    if (!s) servers.set(dir, (s = (async () => {
      const server: Server = { go: null, python: null };
      // Fall back to the scanned folders when nothing is found above the page.
      for (const from of [dir, ...roots]) {
        server.go ??= await findGo(from, cwd);
        server.python ??= await findPython(from, cwd);
        if (server.go || server.python) break;
      }
      return server;
    })()));
    return s;
  };

  const texts = await Promise.all([...pagePaths].map(async (p) => ({ p, source: await readFile(p, 'utf8') })));
  const looksPython = (p: string, source: string) => /\{%[\s\S]*?%\}/.test(source) || /\.(djhtml|jinja2?|j2)$/i.test(p);
  const anyPython = texts.some((t) => looksPython(t.p, t.source));
  const files: SourceFile[] = [];
  for (const { p, source } of texts) {
    const server = await serverOf(p);
    // `{{ x }}` alone fits both, so let the project decide.
    const dialect: Dialect = looksPython(p, source) || (!server.go && (anyPython || server.python)) ? 'python' : 'go';
    files.push({
      name: path.relative(cwd, p) || p, path: p, source, dialect, server,
      page: parsePage(source, dialect), comp: composition(source, dialect),
      complete: /<html[\s>]|<!doctype/i.test(source),
    });
  }

  const localScripts = new Set<string>();
  for (const r of roots) for (const f of await listFiles(r, /\.m?js$/i)) localScripts.add(f);

  const groups = groupFiles(files);
  const sourceFiles = new Set<string>();
  for (const r of roots) for (const f of await listFiles(r, /\.(m?js|jsx|tsx?|vue|svelte)$/i)) sourceFiles.add(f);
  const ctx: Context = { uses: new Map(), sourceFiles: [...sourceFiles], files, localScripts, fetchScript: options.fetchScript, cache: new Map(), cwd };
  const pages: PageResult[] = [];
  for (const g of groups) {
    const r = await analyzeGroup(g, ctx);
    if (r) pages.push(r);
  }
  return { pages, scannedFiles: files.length };
}

/** `.plugins` or `{plugins:` in the code of a library, but not `JSON.parse`. */
function looksAt(code: string, name: string): boolean {
  const n = name.replace(/\$/g, '\\$');
  return new RegExp(`(?<!\\b(?:JSON|Math|Object|Array|Date|Promise|Number|String|document|window|location|navigator))\\.${n}(?![\\w$])|[{,]${n}\\s*:`).test(code);
}

/** Names that pages test for in old browsers, not names of libraries. */
const isPassiveName = (n: string): boolean => n.length < 3 || /^(attachEvent|ActiveXObject|opera|webkit|moz|ms|XDomainRequest)/.test(n);

/** Calls that add something under a name. */
const REGISTERS = /^(module|extend[A-Z]\w*|widget|component|directive|filter|plugin|use|layout|(register|define|add)\w*)$/;

/** Places every page has, such as where to add a style sheet. */
const HARMLESS_QUERY = /^(head|body|html|script|style|link|base|\*|script\[[^\]]*\]|style\[[^\]]*\]|meta\[[^\]]*\])$/i;

/** What a library does by itself as soon as it is loaded, if anything. */
export function actsAtLoad(facts: Fact[]): string | null {
  const mayPatchFunctions = facts.some((x) => x.atLoad &&
    ((x.kind === 'patch' && /^(Function|Object)$/.test(x.name)) || x.kind === 'dynamic-write' ||
      (x.kind === 'dynamic-read' && /^(eval|Function|setTimeout|setInterval|timer\.apply|Reflect\.apply timer)$/.test(x.name))));
  const mightPatchEvents = mayPatchFunctions || facts.some((x) => x.atLoad && x.kind === 'patch');
  for (const x of facts) {
    if (!x.atLoad || (x.localDefinition && !mayPatchFunctions) || (x.inertProbe && !mightPatchEvents)) continue;
    if (x.kind === 'effect') return `${x.name} as soon as it loads`;
    if (x.kind === 'loads-script') return 'loads more scripts by itself';
    if (x.kind === 'text' && x.name === 'DOMContentLoaded') return 'runs by itself when the page loads';
    if ((x.kind === 'query' && !HARMLESS_QUERY.test(x.name)) || (x.kind === 'prop' && x.name === 'MutationObserver')) return 'searches the page for elements as soon as it loads';
    if (x.kind === 'prop' && x.name === 'addEventListener') return 'listens to page events as soon as it loads';
  }
  return null;
}

/** The first script of the project, loaded or not, whose text passes a test. */
async function sourceWith(test: (text: string, name: string) => boolean, ctx: Context): Promise<string | null> {
  ctx.sources ??= Promise.all(ctx.sourceFiles.map(async (p) => {
    if ((await stat(p)).size > 500_000) return null;
    const text = await readFile(p, 'utf8');
    return looksVendored(p, text) ? null : { name: path.relative(ctx.cwd, p), text };
  })).then((all) => all.filter((x) => x !== null));
  return (await ctx.sources).find((s) => test(s.text, s.name))?.name ?? null;
}

/** The first script of the project that uses one of these names, or at least mentions it. */
async function mentionedIn(names: Iterable<string>, members: Iterable<string>, ctx: Context): Promise<{ name: string; call: boolean } | null> {
  const all = [...names];
  const own = [...members];
  const maybe = (t: string) => all.some((n) => (n.length > 1 ? t.includes(n) && words(t).includes(n) : usesName(t, n))) || own.some((n) => memberUse(n).test(t));
  let mention: string | null = null;
  const calls = await sourceWith((text, name) => {
    if (!maybe(text)) return false;
    mention ??= name;
    // Parse it, so that a comment or an import of the same name does not count.
    const code = /\.(vue|svelte)$/.test(name) ? /<script\b[^>]*>([\s\S]*?)<\/script>/.exec(text)?.[1] ?? '' : text;
    const lang = /\.tsx$/.test(name) ? 'tsx' : /\.(ts|vue|svelte)$/.test(name) ? 'ts' : /\.jsx$/.test(name) ? 'jsx' : 'js';
    const facts = (analyzeScript(code, { builtins: BUILTINS, module: true, lang }) ?? analyzeScript(code, { builtins: BUILTINS, lang }))?.facts ?? [];
    return facts.some((x) => (x.kind === 'read' && all.includes(x.name)) || (x.kind === 'prop' && x.call && own.includes(x.name)));
  }, ctx);
  return calls ? { name: calls, call: true } : mention !== null ? { name: mention, call: false } : null;
}
const memberUse = (name: string): RegExp => {
  const n = name.replace(/[^\w]/g, '\\$&');
  return new RegExp(`(?<!document)\\.${n}\\s*[(.]|["'\`]${n}["'\`]`);
};

/** Files that a template name can mean. */
function named(name: string, from: SourceFile, files: SourceFile[]): SourceFile[] {
  const tail = `/${name.replace(/^(\.{0,2}\/)+/, '')}`;
  return files.filter((f) => f.comp.defines.includes(name) || `/${f.path.split(path.sep).join('/')}`.endsWith(tail)).filter((f) => f !== from || f.comp.defines.includes(name));
}

/**
 * Templates that use each other are judged together: a library loaded by a
 * layout may be used in any page built on it. Pieces that nothing refers to
 * could go anywhere, so they stay together too.
 */
function groupFiles(files: SourceFile[]): SourceFile[][] {
  const parent = new Map(files.map((f) => [f, f]));
  const top = (f: SourceFile): SourceFile => { while (parent.get(f) !== f) f = parent.get(f)!; return f; };
  for (const f of files) for (const inc of f.comp.includes) for (const g of named(inc, f, files)) parent.set(top(g), top(f));
  const groups = new Map<SourceFile, SourceFile[]>();
  for (const f of files) groups.set(top(f), [...(groups.get(top(f)) ?? []), f]);
  const whole = [...groups.values()].filter((g) => g.some((f) => f.complete));
  const pieces = [...groups.values()].filter((g) => !g.some((f) => f.complete)).flat();
  return pieces.length ? [...whole, pieces] : whole;
}

/** `bootstrap` for every way in which a page can load Bootstrap. */
export function packageOf(url: string): string {
  const clean = url.split(/[?#]/)[0]!;
  const scoped = /(?:\/npm\/|unpkg\.com\/|\/ajax\/libs\/)((?:@[^/@]+\/)?[^/@]+)/.exec(clean)?.[1];
  const file = clean.split('/').at(-1)!.replace(/@.*$/, '').replace(/[.-]\d[\d.]*(?=[.-]|$)/g, '').replace(/(\.(bundle|slim|umd|iife|global|prod|production|pkgd|min|js|mjs))+$/gi, '');
  return (file || scoped || clean).toLowerCase().replace(/[.-]?js$/, '');
}

/** `https://host/ajax/libs/select2/4.0.12/js/i18n/pt-BR.js` and `.../js/select2.min.js` share `select2`. */
const packageFolder = (url: string): string => /(?:\/npm\/|unpkg\.com\/|\/ajax\/libs\/|\/gh\/[^/]+\/)((?:@[^/@]+\/)?[^/@]+)/.exec(url)?.[1]?.replace(/[.-]?js$/, '') ?? '';

const HTML_TAGS = new Set(('a abbr address area article aside audio b base bdi bdo big blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark marquee menu meta meter nav nobr noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr ' +
  'g path circle ellipse line polygon polyline rect text tspan defs use symbol mask filter image stop pattern marker math animate mi mo mn mrow').split(' '));

interface Context {
  uses: Map<SourceFile, { calls: Set<string>; methods: Set<string>; properties: Set<string>; clear: boolean; dynamic: boolean }>;
  /** Every script source in the project, including ones a bundler would build. */
  sourceFiles: string[];
  sources?: Promise<{ name: string; text: string }[]>;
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

/** Facts depend only on the code, and many pages load the same scripts. */
const factsOf = new Map<string, ScriptFacts | null>();
function scriptFacts(code: string, module = false): ScriptFacts | null {
  const key = `${module ? 'module' : 'script'}:${code}`;
  let facts = factsOf.get(key);
  if (facts === undefined) factsOf.set(key, (facts = analyzeScript(code, { module, builtins: BUILTINS })));
  return facts;
}

// An inline handler is a function body, not a standalone script: return is
// legal and local variables do not declare page globals. Some handlers (e.g.
// body.onload) receive window as this. Include that possibility conservatively.
function handlerFacts(code: string, dialect: Dialect): ScriptFacts | null {
  if (tokenize(code, dialect).length) return null;
  const prefix = '(function(event) {\n';
  const parsed = scriptFacts(prefix + code + '\n}).call(window)');
  return parsed && { ...parsed, facts: parsed.facts.filter((x) => x.offset >= prefix.length && x.offset < prefix.length + code.length) };
}

async function analyzeGroup(group: SourceFile[], ctx: Context): Promise<PageResult | null> {
  const libs: Lib[] = [];
  const live: Fact[] = [];
  const allFacts: Fact[] = [];
  const fns: Fn[] = [];
  /** Reasons why nothing on this page can be called unused. */
  const doubts = new Set<string>();
  const pageCode: { where: string; code: string }[] = [];

  const addPageCode = (code: string, file: string, lineOf: (o: number) => number, module: boolean, where: string, dialect?: Dialect) => {
    pageCode.push({ where: file, code });
    // `{{` can also be ordinary JavaScript, so read the script both ways if both work.
    const plain = scriptFacts(code, module);
    const tagged = dialect && tokenize(code, dialect).length > 0;
    let parsed: (ScriptFacts | null)[] | undefined = plain ? [plain] : undefined;
    if (tagged) {
      const variants = scriptVariants(code, dialect)?.map((v) => analyzeScript(v, { module, builtins: BUILTINS }));
      if (variants?.every((v) => v)) parsed = plain ? [plain, ...variants] : variants;
    }
    if (!parsed || parsed.some((p) => !p)) {
      doubts.add(`could not parse the script at ${where}`);
      // Still, `new Chart(` is a use, whatever surrounds it.
      for (const w of new Set(words(code))) live.push({ kind: usesName(code, w) ? 'read' : 'text', name: w, offset: 0, call: true });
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

  // The top level of a module is private, so a name there is not a global.
  const load = (url: string, get: () => Promise<string>, module = false) => {
    const key = module ? `module ${url}` : url;
    let p = ctx.cache.get(key);
    if (!p) ctx.cache.set(key, (p = get().then((code) => ({ code, facts: (module ? null : scriptFacts(code)) ?? scriptFacts(code, true) }))));
    return p;
  };

  // A block opened inside a script holds script code wherever it is filled in.
  const blockNames = (place: 'script' | 'tag') =>
    new Set(group.flatMap((f) => f.comp.blocks.filter((b) => f.page.placeAt(b.start - 1) === place).map((b) => b.name)));
  const inScript = blockNames('script');
  const inTag = blockNames('tag');

  for (const f of group) {
    if (hasForeignSyntax(f.source)) doubts.add(`${f.name} uses template syntax that is not supported`);
    else if (!isBalanced(tokenize(f.source, f.dialect), f.dialect)) doubts.add(`the template tags in ${f.name} do not pair up`);
    for (const d of insertionDoubts(f)) doubts.add(d);
    // `<div id="root"></div>`: a bundler adds the real script when it builds the page.
    if (/%PUBLIC_URL%|%VITE_|htmlWebpackPlugin|<app-root|\bid\s*=\s*["']?(root|app)\b[^>]*>\s*<\//i.test(f.source)) doubts.add(`a build tool seems to add scripts to ${f.name}`);
    for (const b of f.comp.blocks) if (f.page.placeAt(b.start - 1) === 'text') {
      const code = f.source.slice(b.start, b.end);
      if (inScript.has(b.name)) addPageCode(code, f.name, (o) => lineAt(f.source, b.start + o), false, `${f.name}:${lineAt(f.source, b.start)}`, f.dialect);
      if (inTag.has(b.name)) for (const w of words(code)) live.push({ kind: 'prop', name: w, offset: 0 });
    }
    if (f.comp.computed) doubts.add(`${f.name} picks a template by a computed name ({% ${f.comp.computed} %})`);
    for (const inc of f.comp.includes) if (!named(inc, f, ctx.files).length) doubts.add(`template "${inc}" is not in the scanned files`);

    for (const s of f.page.scripts) {
      const line = lineAt(f.source, s.offset);
      if (s.code !== undefined) {
        addPageCode(s.code, f.name, (o) => lineAt(f.source, s.offset + o), s.module, `${f.name}:${line}`, f.dialect);
        continue;
      }
      const src = staticPath(s.src!);
      const url = src.startsWith('//') ? `https:${src}` : src;
      const lib: Lib = { url, file: f.name, line, exports: new Set() };
      // ?callback=initMap calls into the page.
      for (const w of words(src.split('?')[1] ?? '')) live.push({ kind: 'text', name: w, offset: 0 });
      const local = !/^https?:/i.test(url);
      if (isService(url)) {
        lib.service = true;
      } else if (!url || /\{[{%]/.test(local ? url.split('?')[0]! : url)) {
        // For a local file, `app.js?v={{ version }}` still names the file.
        lib.problem = 'the URL is built by the template';
        // `bootstrap@{{ version }}`: the newest version shows which names to look for.
        const any = /^https?:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/(?:@[\w.-]+\/)?[\w.-]+@?\{[{%][^}]*[}%]\}(?:\/[\w./-]+)?$/.test(url) ? url.replace(/@?\{[{%][^}]*[}%]\}/, '') : null;
        if (any) try {
          const got = await load(any, () => ctx.fetchScript(any));
          if (got.facts) { lib.code = got.code; lib.facts = got.facts; lib.markup = markupFor(any, got.code); lib.standIn = true; }
        } catch { /* stays unread */ }
        // We cannot be sure which file it is, but a likely one may show a use.
        const guess = namedScript(url);
        const p = guess && resolveLocal(guess, f.path, ctx.localScripts);
        const code = p ? await readFile(p, 'utf8') : '';
        if (p && !looksVendored(p, code)) {
          const name = path.relative(ctx.cwd, p);
          addPageCode(code, name, (o) => lineAt(code, o), s.module, name);
        }
      } else {
        try {
          let got;
          if (!local) got = await load(url, () => ctx.fetchScript(url), s.module);
          else {
            const p = resolveLocal(url, f.path, ctx.localScripts);
            if (!p) throw new Error('file not found (try --assets <folder>)');
            got = await load(p, () => readFile(p, 'utf8'), s.module);
            if (!looksVendored(p, got.code)) {
              const code = got.code;
              addPageCode(code, path.relative(ctx.cwd, p), (o) => lineAt(code, o), s.module, path.relative(ctx.cwd, p));
              continue;
            }
          }
          lib.code = got.code;
          lib.module = s.module;
          lib.markup = markupFor(url, got.code);
          lib.size = gzipSync(got.code).length;
          lib.sha256 = createHash('sha256').update(got.code).digest('hex');
          if (got.facts) lib.facts = got.facts;
          else lib.problem = 'its code could not be parsed';
        } catch (e) {
          lib.problem = `could not be read: ${(e as Error).message}`;
        }
      }
      if (lib.problem) doubts.add(`${short(url)} ${lib.problem}`);
      for (const x of lib.facts?.facts ?? []) if (x.kind === 'write' && !BUILTINS.has(x.name) && !DOM_PROPERTIES.has(x.name)) lib.exports.add(x.name);
      libs.push(lib);
    }
    for (const h of f.page.handlers) {
      const parsed = handlerFacts(h, f.dialect);
      if (!parsed) {
        doubts.add(`could not parse an inline handler in ${f.name}`);
        // Retain the old conservative name hints for unsupported syntax.
        for (const w of words(h)) live.push({ kind: 'prop', name: w, offset: 0 });
        continue;
      }
      if (parsed.incomplete) doubts.add(`an inline handler in ${f.name} is too complex to follow completely`);
      for (const x of parsed.facts) { allFacts.push(x); live.push(x); }
    }
    for (const a of f.page.attributes) for (const w of words(a)) live.push({ kind: 'text', name: w, offset: 0, code: true });
  }
  if (!libs.length) return null;

  // A page can install a setter on the prototype of a fresh function object.
  // Keep the old uncertainty if an explicit prototype patch was found.
  const patchesFunctions = (x: Fact) => x.kind === 'patch' && /^(Function|Object)$/.test(x.name);
  const patchesEvents = (x: Fact) => (x.kind === 'patch' && /^(Function|Object|EventTarget|Window|Document|HTMLDocument|Element)$/.test(x.name)) ||
    (x.kind === 'write' && /^(addEventListener|removeEventListener)$/.test(x.name));
  const anyFact = (p: (x: Fact) => boolean) => allFacts.some(p) || libs.some((l) => l.facts?.facts.some(p));
  const functionPatch = anyFact(patchesFunctions);
  const eventPatch = anyFact(patchesEvents);
  if (functionPatch || eventPatch) for (const l of libs) {
    if (!l.facts?.facts.some((x) => (functionPatch && x.localDefinition) || (eventPatch && x.inertProbe))) continue;
    // Do not modify the cached facts shared by other pages.
    l.facts = { ...l.facts, facts: l.facts.facts.map((x) => ({
      ...x, ...(functionPatch && x.localDefinition ? { localDefinition: false } : {}),
      ...(eventPatch && x.inertProbe ? { inertProbe: false } : {}),
    })) };
  }

  for (const x of allFacts) {
    if (x.kind === 'dynamic-read') doubts.add('page code looks up globals by computed name (window[...], eval)');
    if (x.kind === 'loads-script') doubts.add(`page code loads more scripts (${x.name})`);
  }

  // Which top-level functions can run? Any mention of the name counts.
  // Declaring a function is not a use of it, so writes do not count.
  const mentions = (list: Fact[]) => list.filter((x) => x.kind !== 'write').map((x) => x.name);
  const names = new Set(mentions(live));
  // Loose pieces can end up in any page, and any page can receive them. They may call its functions.
  const loose = !group.some((f) => f.complete);
  const others = ctx.files.filter((f) => (loose || !f.complete) && !group.includes(f));
  const strings = [...new Set(group.flatMap((f) => [f.server.go, f.server.python]))].flatMap((c) => c?.strings ?? []);
  for (const fn of fns) if (!names.has(fn.name) &&
    (others.some((f) => usesName(withoutComments(f.source), fn.name)) || strings.some((t) => /[<;]/.test(t.text) && usesName(t.text, fn.name)))) names.add(fn.name);
  const running = new Set<Fn>();
  for (let more = true; more;) {
    more = false;
    for (const fn of fns) if (!running.has(fn) && names.has(fn.name)) {
      running.add(fn);
      // Some pages hold so much code that `push(...facts)` overflows the stack.
      for (const x of fn.facts) live.push(x);
      for (const n of mentions(fn.facts)) names.add(n);
      more = true;
    }
  }
  const dead = fns.filter((f) => !running.has(f));

  // A new callback effect is conditional when a direct simple query supplies
  // its elements. Only discard that evidence in a closed, static page with
  // no other observed startup activity that could create those elements.
  // Keep all the original query facts; they still participate in the normal
  // uncertainty checks. Never assume absence in a template or dynamic page.
  if (libs.length === 1 && group.length === 1 && group[0]!.complete && !others.length && !doubts.size &&
      !pageCode.some((p) => p.code.trim()) && !group[0]!.page.handlers.length && !/<(?:iframe|frame|object|embed|svg)\b/i.test(group[0]!.source) &&
      !tokenize(group[0]!.source, group[0]!.dialect).length) {
    const l = libs[0]!, facts = l.facts?.facts;
    if (facts && !l.facts!.incomplete && !facts.some((x) => x.kind === 'host-call' || (x.atLoad &&
        (['patch', 'dynamic-write', 'dynamic-read', 'loads-script', 'element'].includes(x.kind) ||
          (x.kind === 'effect' && !x.selectors && !x.inertProbe) ||
          (x.kind === 'prop' && x.call && !/^(querySelectorAll|forEach)$/.test(x.name)))))) {
      const page = group[0]!.page;
      const absent = (s: string) => /^[.#][A-Za-z_][\w-]*$/.test(s) &&
        ![...(s.startsWith('#') ? page.ids : page.classes)].some((value) => value.toLowerCase() === s.slice(1).toLowerCase());
      l.facts = { ...l.facts!, facts: facts.filter((x) => !(x.kind === 'effect' && x.selectors?.length && x.selectors.every(absent))) };
    }
  }

  // A global nobody defines may come from an export we failed to see.
  const defined = new Set([
    ...allFacts.filter((x) => x.kind === 'write').map((x) => x.name),
    ...libs.flatMap((l) => [...l.exports]),
  ]);
  const unknown = new Set(allFacts.filter((x) => x.kind === 'read' && x.name && !BUILTINS.has(x.name) && !defined.has(x.name)).map((x) => x.name));

  // A property on an arbitrary receiver is not a read of a global with
  // the same spelling. Keep such matches as uncertainty, not proof of use.
  const calls = new Set(live.filter((x) => x.kind === 'read').map((x) => x.name));
  const propertyNames = new Set(live.filter((x) => x.kind === 'prop').map((x) => x.name));
  const called = new Set(live.filter((x) => x.kind === 'read' || (x.kind === 'prop' && x.direct !== false)).map((x) => x.name));
  // A name in a plain string matters only if something looks names up at run time.
  const looksUp = (l: Lib) => !!l.facts?.facts.some((x) => x.kind === 'dynamic-read');
  const lookups = allFacts.some((x) => x.kind === 'dynamic-read');
  const codeText = new Set(live.filter((x) => x.kind === 'text' && x.code).map((x) => x.name));
  const wholeText = new Set(live.filter((x) => x.kind === 'text' && (x.whole || x.code)).map((x) => x.name));
  const allText = new Set(live.filter((x) => x.kind === 'text').map((x) => x.name));
  const textFor = (l: Lib) => (lookups || libs.some((o) => o !== l && looksUp(o)) ? allText : codeText);
  const spoken = new Set(live.filter((x) => x.kind === 'text' || x.kind === 'key').map((x) => x.name.toLowerCase()));
  const methods = new Set(live.filter((x) => x.kind === 'prop' && x.call && x.direct !== false).map((x) => x.name));

  /** A library that only fills in features which old browsers lack. */
  const fills = (l: Lib): string[] => {
    const facts = l.facts?.facts ?? [];
    if ([...l.exports].some((n) => /^[\w$]+$/.test(n)) || !facts.length || facts.some((x) => x.kind === 'patch' || x.kind === 'dynamic-write' || (x.kind === 'extend' && !BUILTINS.has(x.target!)))) return [];
    const names = [...new Set(facts.filter((x) => x.kind === 'write' && x.offset > 0).map((x) => x.name))];
    return names.some((n) => /^on/.test(n) || n === 'window') ? [] : names;
  };
  const provides = new Map(libs.map((l) => [l, new Set([...l.exports, ...fills(l)])]));
  /** Does library a read a global of library b, and can it do without? */
  const reads = (a: Lib, b: Lib): 'needs' | 'optional' | null => {
    if (a === b) return null;
    const found = (a.facts?.facts ?? []).filter((x) => x.kind === 'read' && provides.get(b)!.has(x.name) && !provides.get(a)!.has(x.name));
    return found.length ? (found.every((x) => x.guarded) ? 'optional' : 'needs') : null;
  };
  const extendsOf = (a: Lib, b: Lib) => (a.facts?.facts ?? []).filter((x) => x.kind === 'extend' && b.exports.has(x.target!) && !a.exports.has(x.target!));

  const verdicts = new Map<Lib, { verdict: Verdict; reasons: string[]; checks?: string[] }>();
  // jQuery may come from a bundle or from another template, so plugins count even without it.
  const hosted = (l: Lib) => (l.facts?.facts ?? []).filter((x) => x.kind === 'extend' && HOSTS.has(x.target!) && !l.exports.has(x.target!));
  const members = (l: Lib): Set<string> => new Set([...libs.flatMap((o) => (o === l ? [] : extendsOf(l, o))), ...hosted(l)]
    .filter((x) => x.direct && !IGNORED_MEMBERS.has(x.name)).map((x) => x.name));
  /** A plugin that only adds named members, so without a use of them it does nothing. */
  const onlyAdds = (l: Lib, host: Lib): boolean => {
    const own = members(l);
    const facts = l.facts!.facts;
    const hostWords = new Set(words(host.code ?? ''));
    // The host looks at what is added, such as a list of plugins.
    if ([...own].some((m) => looksAt(host.code ?? '', m))) return false;
    const harmless = (x: Fact): boolean =>
      // A plain value, such as `new L.LatLng(0, 0)`.
      (x.name === 'new' && !x.strings?.length && !x.keys?.length) ||
      // Methods for its own class, or new ones for a class of the host, which nobody calls.
      (x.name === 'include' && ((x.members!.length > 0 && x.members!.every((m) => own.has(m))) ||
        (x.keys!.length > 0 && x.keys!.every((k) => !hostWords.has(k) && !methods.has(k) && !spoken.has(k.toLowerCase())))));
    return own.size > 0 && !l.facts!.incomplete &&
      !facts.some((x) => x.kind === 'patch' || x.kind === 'dynamic-write' || (x.kind === 'host-call' && host.exports.has(x.target!) && !harmless(x))) &&
      extendsOf(l, host).every((x) => x.members!.length > 0 && x.members!.every((m) => own.has(m))) && !actsAtLoad(facts);
  };

  const setByPage = new Set(allFacts.filter((x) => x.kind === 'write' && !BUILTINS.has(x.name) && !DOM_PROPERTIES.has(x.name) && (x.name.length > 2 || /\W|\$/.test(x.name))).map((x) => x.name));

  /** All it does to the other library at load is to register a plugin object. */
  const onlyRegisters = (l: Lib, host: Lib): boolean => {
    const facts = l.facts!.facts;
    const acts = facts.filter((x) => x.kind === 'host-call' && host.exports.has(x.target!));
    return acts.length > 0 && acts.every((x) => REGISTERS.test(x.name) || x.name === 'override') && !extendsOf(l, host).length && !l.facts!.incomplete && !actsAtLoad(facts) &&
      !facts.some((x) => x.kind === 'patch' || x.kind === 'dynamic-write');
  };
  const markupIn = (m: Markup, source: string): { name: string; offset: number } | null => {
    const hit = m.attribute.exec(source);
    return hit && { name: hit[1] ?? hit[2]!, offset: hit.index };
  };

  for (const l of libs) {
    if (l.service) { verdicts.set(l, { verdict: 'service', reasons: ['hosted service, not checked'] }); continue; }
    if (l.problem && !l.standIn) { verdicts.set(l, { verdict: 'review', reasons: [l.problem] }); continue; }
    const hit = [...l.exports].find((n) => calls.has(n)) ?? [...members(l)].find((n) => methods.has(n) || (called.has(n) && !DOM_PROPERTIES.has(n))) ??
      // Another plugin may offer a method of the same name.
      l.markup?.methods.find((n) => methods.has(n) && !libs.some((o) => o !== l && o.facts && members(o).has(n))) ?? fills(l).find((n) => calls.has(n));
    if (hit) { verdicts.set(l, { verdict: 'used', reasons: [`page code uses \`${hit}\``] }); continue; }
    if (l.markup) for (const f of group) {
      const found = markupIn(l.markup, withoutComments(f.source));
      if (found) { verdicts.set(l, { verdict: 'used', reasons: [`the page uses the attribute \`${found.name}\` at ${f.name}:${lineAt(f.source, found.offset)}`] }); break; }
    }
  }
  const use = (l: Lib, reason: string) => verdicts.set(l, { verdict: 'used', reasons: [reason] });
  const sources = group.map((f) => ({ f, text: withoutComments(f.source) }));
  const inPages = (p: RegExp): string | null => {
    for (const { f, text } of sources) { const m = p.exec(text); if (m) return `${f.name}:${lineAt(f.source, m.index)}`; }
    return null;
  };
  const liveUnknown = new Set(live.filter((x) => x.kind === 'read' && unknown.has(x.name)).map((x) => x.name));

  // Uses that do not go through a global we already know.
  for (const l of libs) {
    if (verdicts.has(l)) continue;
    const facts = l.facts!.facts;
    if (!l.exports.size && !members(l).size && !l.markup && !facts.some((x) => x.kind === 'dynamic-write' || x.kind === 'element' || x.kind === 'extend' || x.kind === 'patch')) {
      // Nothing can call it, so what it does is what it is there for.
      if (l.module) { use(l, 'it is a module that runs by itself'); continue; }
      const act = facts.some((x) => x.kind === 'host-call') ? null : actsAtLoad(facts.filter((x) => x.kind !== 'query' && x.name !== 'MutationObserver'));
      if (act) { use(l, `it ${act}, and offers nothing to call`); continue; }
    }
    // `for (k in x) window[k] = x[k]`: the page asks for a name that this library spells as a property.
    if (!l.exports.size || facts.some((x) => x.kind === 'dynamic-write')) {
      const name = [...liveUnknown].find((n) => n.length > 2 && new RegExp(`["'.]${n.replace(/\$/g, '\\$')}\\b|\\b${n.replace(/\$/g, '\\$')}\\s*:`).test(l.code!));
      if (name) { use(l, `page code uses \`${name}\`, which only this library can define`); continue; }
    }
    for (const x of facts) {
      if (x.kind === 'element') {
        const at = inPages(tagPattern(x.name));
        if (at) { use(l, `it defines \`<${x.name}>\`, which is at ${at}`); break; }
      }
      // Libraries whose own rules we know do not need this guess.
      if (x.kind !== 'query' || l.markup || isPassive(l.url)) continue;
      const selector = readSelector(x.name);
      const at = selector?.telling ? selector.any.map((all) => all.map(inPages)).find((hits) => hits.every((h) => h))?.at(-1) : null;
      if (at) { use(l, `it looks for \`${x.name}\`, which is at ${at}`); break; }
    }
  }

  for (const l of libs) if (l.standIn && !verdicts.has(l)) verdicts.set(l, { verdict: 'review', reasons: [`${l.problem}, and no use was found`] });

  // Uses through other libraries. Each one found can lead to more.
  const keys = new Set(live.filter((x) => x.kind === 'key').map((x) => x.name.toLowerCase()));
  const spoken2 = (n: string) => n.length > 2 && (methods.has(n) || spoken.has(n.toLowerCase()));
  const settle = () => {
    for (let more = true; more;) {
      more = false;
      for (const l of libs) {
        if ((l.problem && !l.standIn) || l.service || ['used', 'unused'].includes(verdicts.get(l)?.verdict ?? '')) continue;
        const reason = throughOthers(l);
        if (reason) { use(l, reason); more = true; }
      }
    }
  };
  const ownTags = new Set(group.flatMap((f) => [...withoutComments(f.source).matchAll(/<([a-z][\w]*(?:-[\w-]+)*)(?=[\s>/])/g)].map((m) => m[1]!)).filter((t) => !HTML_TAGS.has(t)));
  const directives = new Set(group.flatMap((f) => [...withoutComments(f.source).matchAll(/\sv-([a-z][\w-]*)(?=[\s=:.>])/g)].map((m) => m[1]!)).filter((d) => !/^(if|else|else-if|for|show|bind|on|model|slot|text|html|pre|cloak|once|memo)$/.test(d)));
  const tagFor = (l: Lib, inUse: Lib[]): string | undefined => {
    const component = inUse.some((o) => o.exports.has('Vue')) && l.facts!.facts.some((x) => (x.kind === 'host-call' && x.target === 'Vue') || (x.kind === 'read' && x.name === 'Vue') || x.kind === 'write');
    return [...ownTags].find((t) => {
      if (!component && !t.includes('-')) return false;
      const camel = t.replace(/(?:^|-)(\w)/g, (_, c: string) => c.toUpperCase());
      return new RegExp(`["'\`]${t}["'\`]${component ? `|["'\`]${camel}["'\`]|\\b${camel}\\s*:` : ''}`).test(l.code!);
    });
  };
  const throughOthers = (l: Lib): string | null => {
    const facts = l.facts!.facts;
    const own = members(l);
    const inUse = libs.filter((o) => o !== l && verdicts.get(o)?.verdict === 'used' && o.facts);
    for (const o of inUse) {
      const how = reads(o, l);
      if (how === 'needs') return `${short(o.url)} needs it`;
      // Bootstrap 5 works the same without jQuery. Others may lose a feature.
      if (how === 'optional' && !(o.markup && l.exports.has('jQuery'))) return `${short(o.url)} uses it if it is there`;
    }
    // `THREE.EffectComposer` makes a `THREE.ShaderPass`, which is another file.
    for (const o of inUse) {
      const part = [...own].find((n) => n.length > 3 && !l.exports.has(n) && !members(o).has(n) && extendsOf(o, o).length + libs.filter((h) => h !== o && h !== l && extendsOf(o, h).length && extendsOf(l, h).length).length > 0 && /^[A-Z]/.test(n) && looksAt(o.code!, n));
      if (part) return `${short(o.url)} needs its \`${part}\``;
    }
    // `<v-app>` and `<trend>` are Vue components.
    const tag = tagFor(l, inUse);
    if (tag) return `it provides \`<${tag}>\`, which the page uses`;
    const directive = inUse.some((o) => o.exports.has('Vue')) && [...directives].find((d) => new RegExp(`["'\`]${d}["'\`]`).test(l.code!));
    if (directive) return `it provides \`v-${directive}\`, which the page uses`;
    // `select2/js/i18n/pt-BR.js`
    const words_ = /\/(i18n|locales?|langs?|languages?|l10n)\//i.test(l.url) && inUse.find((o) => packageFolder(o.url) !== '' && packageFolder(o.url) === packageFolder(l.url));
    if (words_) return `it is a translation or a language for ${short(words_.url)}`;
    // Settings that the page makes for the library, or a shared list that a plugin adds itself to.
    const config = facts.find((x) => x.kind === 'read' && setByPage.has(x.name) && !libs.some((o) => o !== l && o.exports.has(x.name)));
    if (config) return `the page sets \`${config.name}\` for it`;
    const joined = facts.find((x) => x.kind === 'extend' && !libs.some((o) => o.exports.has(x.target!)) && !BUILTINS.has(x.target!) &&
      (setByPage.has(x.target!) || inUse.some((o) => o.facts!.facts.some((y) => y.kind === 'read' && y.name === x.target))));
    if (joined) return `it adds itself to \`${joined.target}\`, which the page uses`;
    for (const o of inUse) {
      // `Chart._adapters._date.override({...})`
      const tunes = facts.find((x) => x.kind === 'host-call' && o.exports.has(x.target!) && /^(override|set\w*|config\w*|mergeOptions)$/.test(x.name) && x.members?.some((m) => looksAt(o.code!, m)));
      if (tunes) return `it changes \`${tunes.members![0]}\` of a library in use`;
      // `$.widget('ui.sortable')`, `cytoscape('layout', 'dagre')`, `CodeMirror.defineMode('xml')`
      for (const x of facts) if (x.kind === 'host-call' && o.exports.has(x.target!) &&
        (REGISTERS.test(x.name) || ((x.name === '' || x.name === x.target) && (x.strings?.length ?? 0) > 1))) {
        const name = [...(x.strings ?? []).flatMap((t) => t.split(/[^\w$-]+/)), ...(x.keys ?? [])].find(spoken2);
        // Languages are picked by themselves, for example by `hljs.highlightAll()`.
        if (x.name === 'registerLanguage') return `it adds a language to ${short(o.url)}, which the page uses`;
        if (name) return `it registers \`${name}\` with ${short(o.url)}, and the page uses that name`;
        // `chartjs-plugin-zoom` waits for `zoom: {...}`.
        const option = [...packageOf(l.url).split(/[-.]/), packageOf(l.url).replace(/plugin$/, '')].find((w) => w.length > 2 && !/^(plugin|chart|chartjs|adapter|js|jquery|vue|plugins|umd)$/.test(w) && keys.has(w));
        if (option) return `it registers itself with ${short(o.url)}, and the page sets the option \`${option}\``;
      }
      for (const x of extendsOf(l, o)) {
        // Options such as `buttons: [...]` switch on `DataTable.Buttons`.
        if (x.name.length > 3 && !IGNORED_MEMBERS.has(x.name) && (methods.has(x.name) || keys.has(x.name.toLowerCase()))) return `it adds \`${x.name}\` to ${short(o.url)}, and the page uses that name`;
        const first = x.members?.[0];
        const changes = x.direct ? looksAt(o.code!, x.name)
          : first !== undefined && !own.has(first) && inUse.some((h) => (h === o || members(h).has(first)) && words(h.code!).includes(first) && words(h.code!).includes(x.name));
        if (changes) return `it changes \`${x.direct || !first ? x.name : `${first}.${x.name}`}\` of a library in use`;
      }
    }
    return null;
  };
  settle();

  /** Names that the scripts of another page or fragment really use. */
  const usesIn = (f: SourceFile): { calls: Set<string>; methods: Set<string>; properties: Set<string>; clear: boolean; dynamic: boolean } => {
    const known = ctx.uses.get(f);
    if (known) return known;
    const out = { calls: new Set<string>(), methods: new Set<string>(), properties: new Set<string>(), clear: true, dynamic: false };
    const collect = (p: ScriptFacts) => {
      if (p.incomplete) out.dynamic = true;
      for (const x of p.facts) {
        if (x.kind === 'read' || (x.kind === 'text' && x.code)) out.calls.add(x.name);
        if (x.kind === 'prop') out.properties.add(x.name);
        if (x.kind === 'prop' && x.call && x.direct !== false) out.methods.add(x.name);
        if (x.kind === 'dynamic-read' || x.kind === 'loads-script') out.dynamic = true;
      }
    };
    for (const sc of f.page.scripts) {
      if (sc.code === undefined) continue;
      const all = [scriptFacts(sc.code, sc.module), ...(scriptVariants(sc.code, f.dialect) ?? []).map((v) => scriptFacts(v, sc.module))].filter((x) => x !== null);
      if (!all.length) out.clear = false;
      for (const p of all) collect(p);
    }
    for (const h of f.page.handlers) {
      const parsed = handlerFacts(h, f.dialect);
      if (parsed) collect(parsed);
      else {
        out.dynamic = true;
        for (const w of words(h)) out.calls.add(w);
      }
    }
    ctx.uses.set(f, out);
    return out;
  };
  /** That file brings its own copy, so it does not need the one on this page. */
  const bringsOwn = (source: string, l: Lib): boolean => {
    const base = packageOf(l.url);
    return [...source.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].some((m) => packageOf(m[1]!) === base);
  };
  /** A use in a piece that can be shown in this page, in server code, or in a script we could not follow. */
  const elsewhere = async (l: Lib, unclear: boolean): Promise<{ sure: boolean; reason: string } | null> => {
    const own = members(l);
    const provided = provides.get(l)!;
    for (const f of others) {
      const text = withoutComments(f.source);
      if (bringsOwn(text, l)) continue;
      if (l.markup && markupIn(l.markup, text)) return { sure: true, reason: `${f.name} uses its attributes, and can be shown in this page` };
      const u = usesIn(f);
      const name = [...provided].find((n) => u.calls.has(n)) ?? [...own, ...(l.markup?.methods ?? [])].find((n) => u.methods.has(n));
      if (name) return { sure: true, reason: `${f.name} uses \`${name}\`, and can be shown in this page` };
      const property = [...provided].find((n) => u.properties.has(n));
      if (property) return { sure: false, reason: `${f.name} has a property named \`${property}\` that may refer to this library` };
      if (u.dynamic) return { sure: false, reason: `${f.name} may look up globals or load more code dynamically` };
      const loose = text.replace(/<script\b[\s\S]*?<\/script\s*>/gi, ' ');
      if ([...provided].some((n) => usesName(loose, n))) return { sure: false, reason: `also mentioned in ${f.name}, which may share a page with it` };
      if (!u.clear && [...provided].some((n) => n.length > 1 && words(withoutUrls(text)).includes(n))) return { sure: false, reason: `also mentioned in ${f.name}, which may share a page with it` };
    }
    for (const t of strings) {
      if (bringsOwn(t.text, l)) continue;
      if (l.markup && /<\w/.test(t.text) && markupIn(l.markup, t.text)) return { sure: true, reason: `server code writes its attributes at ${t.at()}` };
      if ([...provided].some((n) => usesName(t.text, n))) return { sure: /<\w|[;{}]/.test(t.text), reason: `server code writes a call to it at ${t.at()}` };
    }
    const writer = l.markup && pageCode.find((c) => markupIn(l.markup!, c.code));
    if (writer) return { sure: true, reason: `${writer.where} writes its attributes` };
    if (l.markup && unclear) {
      const script = await sourceWith((t) => markupIn(l.markup!, t) !== null, ctx);
      if (script) return { sure: true, reason: `${script} writes its attributes` };
    }
    if (!unclear) return null;
    const other = await mentionedIn(provided, own, ctx);
    return other && { sure: other.call, reason: `${other.name} ${other.call ? 'uses' : 'mentions'} it, and this page loads scripts that cannot be followed` };
  };
  // A program whose other files we do not read.
  const program = libs.find((l) => l.module && /(?:^|[;}\s])import\s*(?:[\w$*{][^;'"]*from\s*)?["'](?:\.{0,2}\/|https?:)/.test(l.code ?? ''));
  for (const l of libs) {
    if (verdicts.has(l)) continue;
    if (program && l !== program) {
      verdicts.set(l, { verdict: 'review', reasons: [`${short(program.url)} imports more files, which may use it`] });
      continue;
    }
    const bootstrap = (l.exports.has('Popper') || l.exports.has('jQuery')) && libs.find((o) => o.problem && /^bootstrap([.-][\w.]*)?$/.test(packageOf(o.url)));
    if (bootstrap) { verdicts.set(l, { verdict: 'review', reasons: [`${short(bootstrap.url)} could not be read, and some versions need it`] }); continue; }
    const found = await elsewhere(l, doubts.size > 0);
    if (found) verdicts.set(l, { verdict: found.sure ? 'used' : 'review', reasons: [found.reason] });
    // The page relies on a script that we could not read, and that script may rely on this library.
    const lost = libs.find((o) => o.problem && !/^https?:/.test(o.url)) ?? libs.find((o) => o.problem);
    const name = [...liveUnknown].find((n) => !isPassiveName(n) && !SERVICE_GLOBALS.has(n) && !STANDALONE.has(n) &&
      !group.some((f) => new RegExp(`\\|\\s*${n.replace(/\$/g, '\\$')}\\b`).test(f.source)));
    // If the project has the source of it, `elsewhere` has already searched that.
    const inSource = !found && lost && name ? await sourceWith((t) => new RegExp(`(function|class|const|let|var|window\\.|exports\\.)\\s*${name.replace(/\$/g, '\\$')}\\b`).test(t), ctx) : null;
    if (!found && lost && name && !inSource) verdicts.set(l, { verdict: 'review', reasons: [`the page uses \`${name}\`, probably from ${short(lost.url)}, which could not be read and may need it`] });
  }
  settle();

  for (const l of libs) {
    if (verdicts.has(l)) continue;
    const why: string[] = [];
    const facts = l.facts!.facts;
    // This is a property of the code, independent of which host has been judged yet.
    const registers = libs.some((o) => o.exports.size && onlyRegisters(l, o));
    if (!l.exports.size && !members(l).size && !l.markup && !fills(l).length && !registers) why.push('found no global name that it creates');
    const property = [...provides.get(l)!].find((n) => propertyNames.has(n));
    if (property) why.push(`a page property named \`${property}\` may refer to this library`);
    // `$(x)[action]()` can call any method by its name.
    const mention = [...l.exports].find((n) => n.length > 2 && textFor(l).has(n)) ?? (l.markup ? undefined : [...members(l)].find((n) => n.length > 2 && wholeText.has(n)));
    if (mention) why.push(`\`${mention}\` appears inside a string or attribute`);
    const foreign = facts.find((x) => x.kind === 'extend' && !BUILTINS.has(x.target!) && !l.exports.has(x.target!) && !HOSTS.has(x.target!) && !libs.some((o) => o.exports.has(x.target!)) &&
      // If nobody else mentions it, adding to it changes nothing here.
      ((!l.exports.size && !members(l).size) || facts.some((y) => y.kind === 'read' && y.name === x.target && y.atLoad && !y.guarded) || unknown.has(x.target!) || spoken.has(x.target!.toLowerCase()) || libs.some((o) => o !== l && (!o.facts || o.facts.facts.some((y) => y.kind === 'read' && y.name === x.target)))));
    if (foreign) why.push(`adds to \`${foreign.target}\`, which is not its own`);
    for (const f of l.markup?.otherVersion ? group : []) {
      const old = l.markup!.otherVersion!.exec(withoutComments(f.source));
      if (old) { why.push(`the page uses \`${old[1]}\` at ${f.name}:${lineAt(f.source, old.index)}, which this version ignores: a version mix-up?`); break; }
    }
    if (l.markup?.inText && group.some((f) => tokenize(f.source, f.dialect).some((t) => t.kind === 'value'))) why.push('what it looks for may be in text that the template prints');
    // A concrete startup effect is never suppressed by a package name or markup adapter.
    const effect = facts.find((x) => x.kind === 'effect' && x.atLoad && !x.inertProbe);
    if (effect) why.push(`${effect.name} as soon as it loads`);
    if (!l.markup) {
      if (isSelfActivating(l.url)) why.push('this library works without being called');
      const patched = facts.find((x) => x.atLoad && !x.guarded && (x.kind === 'patch' || (x.kind === 'write' && BUILTINS.has(x.name) && !/^onmessage$|^(window|self|global|console|document)$/.test(x.name) && !(l.exports.size && COMMON_FILL_INS.has(x.name)) && x.offset > 0 && !fills(l).includes(x.name))));
      if (patched) why.push(`changes the built-in \`${patched.name}\``);
      if (!isPassive(l.url)) {
        if (!l.exports.size && facts.some((x) => x.kind === 'dynamic-write')) why.push('creates globals under computed names');
        // Selectors that we can read and that match nothing here are not a reason for doubt.
        const silent = !sources.some(({ text }) => /\b(class|id)\s*=\s*("[^"]*|'[^']*)\{[{%]/.test(text)) &&
          facts.every((x) => x.kind !== 'query' || HARMLESS_QUERY.test(x.name) || (readSelector(x.name)?.any.every((all) => all.some((p) => !inPages(p))) && !(x.name.match(/[\w-]+/g) ?? []).some((w) => allText.has(w))));
        const act = actsAtLoad(facts.filter((x) => x.kind !== 'effect' && (!silent || x.kind !== 'query')));
        if (act) why.push(act);
      }
    }
    if (l.facts!.incomplete) why.push('its code is too complex to follow completely');
    if (why.length) verdicts.set(l, { verdict: 'review', reasons: why });
  }
  settle();
  const hooks = new Map<Lib, Lib>();
  // Keep what a library under review may need, and plugins that may act on a library in use.
  for (let more = true; more;) {
    more = false;
    for (const l of libs) {
      if (verdicts.has(l)) continue;
      const user = libs.find((o) => verdicts.has(o) && reads(o, l) === 'needs');
      const host = libs.find((o) => verdicts.has(o) && (reads(l, o) || extendsOf(l, o).length) && !onlyAdds(l, o) && !l.markup && (!onlyRegisters(l, o) || verdicts.get(o)?.verdict === 'review'));
      // Bootstrap 5 only offers jQuery methods if jQuery is there. Others may lose a feature.
      const maybe = libs.find((o) => verdicts.has(o) && reads(o, l) === 'optional' && !(o.markup && l.exports.has('jQuery')));
      if (host && !user && !maybe && members(l).size && !l.facts!.facts.some((x) => x.kind === 'dynamic-write' || (x.kind === 'host-call' && x.name === '[computed]') || (x.kind === 'extend' && (!x.name || (!x.direct && !x.members?.length))))) { hooks.set(l, host); continue; }
      const reason = user ? `${short(user.url)} refers to it` : maybe ? `${short(maybe.url)} uses it if it is there` : host ? `never called, but it extends ${short(host.url)}` : null;
      if (reason) { verdicts.set(l, { verdict: 'review', reasons: [reason] }); more = true; }
    }
  }
  for (const l of libs) {
    if (verdicts.has(l)) continue;
    // To create a global, a library has to spell its name somewhere.
    const spelled = unknown.size ? new Set(words(l.code ?? '')) : new Set<string>();
    const filled = [...new Set(l.facts!.facts.filter((x) => x.kind === 'patch' && x.atLoad && x.guarded).flatMap((x) => x.members ?? []))]
      .filter((n) => methods.has(n) || libs.some((o) => o !== l && o.facts?.facts.some((x) => x.kind === 'prop' && x.call && x.name === n)));
    // `Chart.register(plugin)`: it is active, but most such plugins wait for an option of their name.
    const host = libs.find((o) => verdicts.get(o)?.verdict === 'used' && l.facts!.facts.some((x) => x.kind === 'host-call' && REGISTERS.test(x.name) && o.exports.has(x.target!)));
    const hook = hooks.get(l);
    const checks = [...doubts, ...(hook ? [`it also changes ${short(hook.url)} when it loads`] : []), ...(host ? [`it registers itself with ${short(host.url)}, so look for an option of its name`] : []), ...filled.slice(0, 3).map((n) => `it adds \`${n}\` to browsers that lack it, and the page calls that`), ...[...unknown].filter((n) => spelled.has(n)).map((n) => `page code uses \`${n}\`, and nothing found defines it`),
      ...libs.filter((o) => ['used', 'review'].includes(verdicts.get(o)?.verdict ?? '') && reads(o, l) === 'optional').map((o) => `${short(o.url)} uses it if it is there`)];
    if (checks.length > doubts.size) {
      const other = await mentionedIn(provides.get(l)!, members(l), ctx);
      if (other) { verdicts.set(l, { verdict: other.call ? 'used' : 'review', reasons: [`${other.name} ${other.call ? 'uses' : 'mentions'} it, and this page loads scripts that cannot be followed`] }); continue; }
    }
    if (checks.length) { verdicts.set(l, { verdict: 'likely', checks, reasons: ['no use found, but these could hide one:', ...checks.slice(0, 5), ...(checks.length > 5 ? [`and ${checks.length - 5} more, listed by --json`] : [])] }); continue; }
    const names = provides.get(l)!.size ? provides.get(l)! : members(l);
    const holder = dead.find((f) => f.facts.some((x) => names.has(x.name) && (x.kind === 'read' || (x.kind === 'prop' && (x.call || l.exports.has(x.name))))));
    // What it adds to another library says more than the name it exports.
    const list = [...new Set([...members(l), ...names])].slice(0, 3).map((n) => `\`${n}\``).join(', ');
    verdicts.set(l, {
      verdict: 'unused',
      reasons: [holder ? `${list} is only used in ${holder.name}() (${holder.file}:${holder.line}), which nothing calls`
        : l.markup ? `no page that loads it has any of its attributes, and nothing calls it` : list ? `nothing uses ${list}` : 'it only registers itself with a library that nothing uses'],
    });
  }
  // What a LIKELY library needs is not more certain than that library.
  for (let more = true; more;) {
    more = false;
    for (const l of libs) {
      if (verdicts.get(l)?.verdict !== 'unused') continue;
      const user = libs.find((o) => verdicts.get(o)?.verdict === 'likely' && reads(o, l));
      if (!user) continue;
      const check = `${short(user.url)} refers to it, so remove both or neither`;
      verdicts.set(l, { verdict: 'likely', checks: [check], reasons: ['no use found, but these could hide one:', check] });
      more = true;
    }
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
