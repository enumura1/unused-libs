import type { GoCode, RawType } from './gocode.js';
import type { Page, Place } from './html.js';
import type { PythonCode } from './pythoncode.js';
import { lineAt } from './server.js';
import { tokenize, type Dialect } from './template.js';

export interface Server { go: GoCode | null; python: PythonCode | null }

interface File { name: string; source: string; dialect: Dialect; page: Page; server: Server }

/** Could something printed by the template bring in code that we cannot see? */
export function insertionDoubts(f: File): string[] {
  return f.dialect === 'go' ? goDoubts(f) : pythonDoubts(f);
}

const GO_TYPES: Record<Place, RawType[]> = { text: ['HTML'], tag: ['HTMLAttr', 'JS', 'JSStr'], script: ['JS', 'JSStr'] };

function goDoubts({ name, source, page, server: { go } }: File): string[] {
  const out = new Set<string>();
  const seen = new Set<Place>();
  for (const t of tokenize(source, 'go')) {
    const place = t.kind === 'value' ? page.placeAt(t.start) : null;
    if (!place || seen.has(place)) continue;
    seen.add(place);
    const at = `${name}:${lineAt(source, t.start)}`;
    if (!go) return [`no Go or Python code was found to check what the template prints at ${at}`];
    if (go.textTemplate) return [`${go.textTemplate} uses text/template, which does not escape what is printed at ${at}`];
    for (const type of GO_TYPES[place]) {
      for (const made of go.raw.get(type) ?? []) out.add(`${made} makes unescaped template.${type}`);
    }
  }
  return [...out];
}

/** Built-in tags of Django and Jinja whose output cannot hold a script. */
const PLAIN_TAGS = new Set([
  'csrf_token', 'url', 'static', 'get_static_prefix', 'get_media_prefix', 'trans', 'translate', 'now', 'cycle', 'firstof',
  'widthratio', 'templatetag', 'lorem', 'querystring',
]);
const KNOWN_BLOCKS = new Set([
  'if', 'for', 'with', 'block', 'macro', 'call', 'filter', 'autoescape', 'set', 'trans', 'translate', 'blocktrans', 'blocktranslate',
  'spaceless', 'cache', 'compress', 'ifchanged', 'ifequal', 'ifnotequal', 'localize', 'localtime', 'timezone', 'language',
]);
/** Django form media, Flask-Moment and similar helpers that print <script> tags. */
const PRINTS_SCRIPTS = /\.media\b|\b(include_\w+|render_js|load_js|\w*scripts?)\s*\(/;

function pythonDoubts({ name, source, page, server: { python } }: File): string[] {
  const out = new Set<string>();
  let printed: string | null = null;
  for (const t of tokenize(source, 'python')) {
    const at = `${name}:${lineAt(source, t.start)}`;
    if (t.kind === 'open') {
      if (/^autoescape\s+(off|false)\b/i.test(t.body) || /^filter\b.*\bsafe\b/.test(t.body)) out.add(`escaping is turned off at ${at}`);
      else if (!KNOWN_BLOCKS.has(t.tag) && !python?.functions.has(t.tag)) out.add(`the output of the tag {% ${t.tag} %} at ${at} cannot be checked`);
    }
    const place = t.kind === 'value' ? page.placeAt(t.start) : null;
    if (!place) continue;
    if (t.tag) {
      if (PLAIN_TAGS.has(t.tag)) continue;
      if (!python?.functions.has(t.tag)) out.add(`the output of the tag {% ${t.tag} %} at ${at} cannot be checked`);
      printed ??= at;
      continue;
    }
    if (/\|\s*tojson\b(\([^)]*\))?\s*(\|\s*safe)?\s*$/.test(t.body) || /\|\s*(json_script|escapejs|urlencode)\b[^|]*$/.test(t.body)) continue;
    if (/\|\s*safe(seq)?\b/.test(t.body)) {
      const variable = /^(\w+)\s*\|\s*safe$/.exec(t.body)?.[1];
      if (!(place === 'script' && variable && python?.json.has(variable))) out.add(`{{ ${t.body} }} at ${at} prints unescaped content`);
    } else if (PRINTS_SCRIPTS.test(t.body)) out.add(`{{ ${t.body} }} at ${at} may print script tags`);
    printed ??= at;
  }
  if (printed) {
    if (!python) out.add(`no Python code was found to check what the template prints at ${printed}`);
    for (const r of python?.raw ?? []) out.add(`${r.at} makes unescaped output with ${r.what}`);
    if (python && /\.(jinja2?|j2)$/i.test(name) && !python.escapesAll) out.add(`files such as ${name} are not escaped by default, and a value is printed at ${printed}`);
  }
  return [...out];
}

/**
 * The file name in a URL that is otherwise built by the template, such as
 * `{{ .Assets }}/js/app.js` or `{{ asset('js/app.js') }}`.
 */
export function namedScript(src: string): string | null {
  const fixed = /\}\}\/?([\w./-]+\.m?js)(?:\?.*)?$/s.exec(src)?.[1];
  const quoted = [...src.matchAll(/["'`]([\w./-]+\.m?js)["'`]/g)];
  return fixed ?? (quoted.length === 1 ? quoted[0]![1]! : null);
}

/** `{% static 'js/app.js' %}` and url_for('static', filename='js/app.js') name a local file. */
export function staticPath(src: string): string {
  const m = /^\{%-?\s*static\s+(?:"([^"]+)"|'([^']+)')\s*-?%\}(.*)$/s.exec(src)
    ?? /^\{\{-?\s*static\(\s*(?:"([^"]+)"|'([^']+)')\s*\)\s*-?\}\}(.*)$/s.exec(src)
    // url_for('static', filename='js/app.js'), admin_static.url(filename='js/app.js', v=1)
    ?? /^\{\{-?\s*[\w.]+\([^{}]*?\b(?:filename|path)\s*=\s*(?:"([^"]+\.m?js)"|'([^']+\.m?js)')[^{}]*\)\s*-?\}\}(.*)$/s.exec(src)
    ?? /^\{\{-?\s*STATIC_URL\s*-?\}\}()()(.+)$/s.exec(src);
  return m ? `/${m[1] || m[2] || ''}${m[3] ?? ''}`.replace(/^\/+/, '/') : src;
}
