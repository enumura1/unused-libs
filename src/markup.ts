/**
 * Libraries that are used from HTML instead of from JavaScript: they react to
 * certain attributes and do nothing on a page that has none of them.
 */
export interface Markup {
  /** Finds such an attribute in a page. The first group is its name. */
  attribute: RegExp;
  /** Methods they add to jQuery under computed names, which we cannot read from the code. */
  methods: string[];
  /** The page's visible text matters too, and a template can print that from anywhere. */
  inText?: boolean;
  /** Attributes of another version, which this one ignores. */
  otherVersion?: RegExp;
}

const fileOf = (url: string): string => url.split(/[?#]/)[0]!.split('/').at(-1)!;

export function markupFor(url: string, code: string): Markup | null {
  if (url) return null;
  const file = fileOf(url);
  const pkg = /(?:\/npm\/|unpkg\.com\/)((?:@[^/@]+\/)?[^/@]+)(?:@[^/]*)?$/.exec(url.split(/[?#]/)[0]!)?.[1];

  if (/^bootstrap(\.bundle)?(\.min)?\.js$/.test(file) || pkg === 'bootstrap') {
    // Every data attribute that this version of Bootstrap knows, read from its code.
    const names = new Set([...code.matchAll(/\bdata-(?:bs-)?(?:toggle|dismiss|slide-to|slide|ride|spy|provide|api)\b/g)].map((m) => m[0]));
    if (![...names].some((n) => /^data-(bs-)?(toggle|dismiss)$/.test(n))) return null;
    const five = [...names].some((n) => n.startsWith('data-bs-'));
    return {
      otherVersion: five ? /\b(data-(?:toggle|dismiss|slide|ride|spy))(?![\w-])/ : /\b(data-bs-(?:toggle|dismiss|slide|ride|spy))(?![\w-])/,
      attribute: new RegExp(`\\b(${[...names].sort((a, b) => b.length - a.length).join('|')})(?![\\w-])`),
      methods: ['modal', 'tooltip', 'popover', 'dropdown', 'collapse', 'carousel', 'scrollspy', 'tab', 'toast', 'alert', 'button', 'affix', 'offcanvas', 'typeahead'],
    };
  }
  if (/^htmx(\.min)?\.js$/.test(file) || pkg === 'htmx.org') return { attribute: /(?<![\w-])((?:data-)?hx-[a-z][a-z:-]*)/, methods: [] };
  const extension = /htmx(?:\.org\/dist\/ext\/|-ext-)([a-z-]+)/.exec(url)?.[1];
  if (extension) return { attribute: new RegExp(`\\b(hx-ext)\\s*=\\s*["'][^"']*\\b${extension}\\b`), methods: [] };
  if (/^alpine(\.min)?\.js$/.test(file) || pkg === 'alpinejs' || /\/alpinejs[@/][^/]*\/(dist\/)?(cdn|alpine-ie11)(\.min)?\.js/.test(url) || /\/alpine@[^/]*\/dist\/alpine/.test(url)) return { attribute: /(?<![\w-])(x-(?:data|init))\b/, methods: [] };
  if (/^_hyperscript(\.min)?\.js$/.test(file) || pkg === 'hyperscript.org') return { attribute: /\s(_|script|data-script)\s*=\s*["']|type=["'](text\/hyperscript)/, methods: [] };
  const addon = /@alpinejs\/([a-z]+)/.exec(url)?.[1];
  if (addon && ALPINE[addon]) return { attribute: ALPINE[addon]!, methods: [] };
  const fire = /\/firebase-([a-z]+)(?:-compat)?(?:\.min)?\.js/.exec(url)?.[1];
  if (fire) return { attribute: fire === 'app' ? /\b(firebase)\s*\./ : new RegExp(`\\bfirebase\\s*\\.\\s*(${fire}|${fire === 'remote' ? 'remoteConfig' : fire}[A-Z]\\w*)\\b|\\.(${fire})\\(\\)`), methods: [] };
  const simple = SIMPLE.find((s) => s.file.test(url.split(/[?#]/)[0]!));
  return simple ? { attribute: simple.sign, methods: simple.methods ?? [], ...(simple.inText ? { inText: true } : {}) } : null;
}

const ALPINE: Record<string, RegExp> = {
  collapse: /(x-collapse)\b/, focus: /(x-trap|\$focus)\b/, trap: /(x-trap)\b/, intersect: /(x-intersect)\b/, mask: /(x-mask)\b/, persist: /(\$persist)\b/, anchor: /(x-anchor)\b/,
  morph: /(x-morph|Alpine\.morph|hx-ext)\b/, sort: /(x-sort)\b/, resize: /(x-resize)\b/, ui: /(x-(?:dialog|disclosure|listbox|menu|popover|radio|switch|tabs|combobox))\b/,
};

/**
 * Libraries that work on certain markup and nothing else. `sign` is what they
 * look for, from their documentation.
 */
const SIMPLE: { file: RegExp; sign: RegExp; methods?: string[]; inText?: boolean }[] = [
  { file: /cdn\.tailwindcss\.com|@tailwindcss\/browser/, sign: /\s(class)\s*=/ },
  { file: /\/mathjax[@/]|\/MathJax\.js$/i, sign: /(\$\$|\\\(|\\\[|<math\b|\\begin\{)/, inText: true },
  // Also code in Markdown that a script turns into HTML.
  { file: /\/prism(js)?[@/][^?]*\.js$/, sign: /(\$docsify|\blang(?:uage)?-(?:[\w#+-]+|\$\{|["'`]\s*\+)|\bmarked\s*[(.]|\bmarkdownit\s*\(|data-markdown)/ },
  { file: /\/babel-standalone[@/]|@babel\/standalone/, sign: /type\s*=\s*["'](text\/(?:babel|jsx))/ },
  { file: /\/require(\.min)?\.js$/, sign: /\b(data-main|require\s*\(|requirejs|define\s*\()/ },
  { file: /buttons\.github\.io\/buttons\.js$/, sign: /\b(github-button)\b/ },
  { file: /(font-?awesome[^?]*|fontawesome[^?]*)\/js\/[\w-]+(\.min)?\.js$/i, sign: /\b(fa[srlbdt]?\s+fa-|fa-(?:solid|regular|brands|light)\b|fa-[a-z])/ },
  { file: /\/docsify(@[^/]*)?$|\/docsify(\.min)?\.js$/, sign: /(\$docsify|\bid\s*=\s*["']?app\b)/ },
  { file: /\/htmx[^?]*\/ext\/[\w-]+(\.min)?\.js$|\/htmx-ext-/, sign: /\b(hx-ext)\b/ },
  { file: /\/masonry(\.pkgd)?(\.min)?\.js$/, sign: /\b(data-masonry)\b/, methods: ['masonry'] },
  { file: /\/adminlte(\.min)?\.js$/, sign: /\b(data-widget|data-lte-toggle|data-card-widget|data-controlsidebar)\b/ },
  { file: /\/angular(\.min)?\.js$/, sign: /(?<![\w-])((?:data-|x-)?ng-app)\b/ },
  { file: /\/paper(-full)?(\.min)?\.js$/, sign: /type\s*=\s*["'](text\/(?:x-)?paperscript)/ },
  { file: /\/(run_)?prettify(\.min)?\.js$/, sign: /\b(prettyprint)\b/ },
  { file: /\/parsley(js)?(\.min)?\.js$/, sign: /\b(data-parsley-[\w-]+)/, methods: ['parsley'] },
  { file: /\/swiffy-slider(\.min)?\.js$/, sign: /\b(swiffy-slider)\b(?!@|\/|[^"']*\.(?:css|js))/ },
  { file: /\/theme-change[@/]/, sign: /\b(data-(?:toggle-theme|set-theme|choose-theme|act-class))\b/ },
  { file: /\/holder(\.min)?\.js$/, sign: /\b(holder\.js)\// },
  { file: /\/parallax(\.min)?\.js$/, sign: /\b(data-parallax|parallax-window|data-depth)\b/, methods: ['parallax'] },
  { file: /\/ionicons(\.esm)?\.js$/, sign: /<(ion-icon)\b/ },
  { file: /\/monaco-editor[@/][^?]*\/loader\.js$/, sign: /\b(require\s*[(.])/ },
  { file: /\/jscolor(\.min)?\.js$/, sign: /\b(jscolor|data-jscolor)\b/ },
  { file: /\/twitter\.com\/widgets\.js$|platform\.twitter\.com/, sign: /\b(twitter-[\w-]+)/ },
  { file: /\/becomePatronButton/, sign: /\b(data-patreon-widget-type)/ },
  { file: /bootstrap\.material-design\/[^?]*\/(ripples|material)(\.min)?\.js$/, sign: /(\.(?:material\.init|ripples)\s*\()/ },
];

/** Drop comments, which browsers ignore, but keep offsets. */
export function withoutComments(source: string): string {
  return source.replace(/<!--(?!\[if)[\s\S]*?-->|\{#[\s\S]*?#\}|\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\}\}|\{%-?\s*comment\b[\s\S]*?endcomment\s*-?%\}/g, (c) => c.replace(/[^\n]/g, ' '));
}

/** Also drop addresses: `bootstrap.min.js` in a URL is not a use of `bootstrap`. */
export function withoutUrls(source: string): string {
  return source.replace(/\b(?:src|href|integrity)\s*=\s*("[^"]*"|'[^']*')/gi, (c) => c.replace(/[^\n]/g, ' '));
}
