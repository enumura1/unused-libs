// Runs the tool on 100 real projects, with libraries added whose answer is known.
// Usage: node survey/run.mjs <folder with clones> [part/of]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { analyze, createFetcher } from '../dist/index.js';

const [root, part = '1/1'] = process.argv.slice(2);
const [k, of] = part.split('/').map(Number);
const fetchScript = process.env.SURVEY_FETCH ? (await import(process.env.SURVEY_FETCH)).fetchScript : createFetcher();
const projects = JSON.parse(fs.readFileSync(new URL('projects.json', import.meta.url), 'utf8')).filter((_, i) => i % of === k - 1);

// Seven libraries and the global each one creates.
const LIBS = [
  ['Hammer', 'https://cdn.jsdelivr.net/npm/hammerjs@2.0.8/hammer.min.js'],
  ['Sortable', 'https://cdn.jsdelivr.net/npm/sortablejs@1.15.2/Sortable.min.js'],
  ['Papa', 'https://cdn.jsdelivr.net/npm/papaparse@5.4.1/papaparse.min.js'],
  ['Fuse', 'https://cdn.jsdelivr.net/npm/fuse.js@6.6.2/dist/fuse.min.js'],
  ['Mustache', 'https://cdn.jsdelivr.net/npm/mustache@4.2.0/mustache.min.js'],
  ['Cleave', 'https://cdn.jsdelivr.net/npm/cleave.js@1.6.0/dist/cleave.min.js'],
  ['Choices', 'https://cdn.jsdelivr.net/npm/choices.js@10.2.0/public/assets/scripts/choices.min.js'],
  ['Chart', 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js'],
];
// Six ways in which pages really use a library.
const USES = {
  'direct call': (g) => `<script>new ${g}(document.body);</script>`,
  'onclick': (g) => `<script>function zzOpen() { zzRun(); } function zzRun() { ${g}.go(); }</script><button onclick="zzOpen()">x</button>`,
  'event listener': (g) => `<script>document.addEventListener('DOMContentLoaded', () => { const zzA = () => new ${g}(); zzA(); });</script>`,
  'window alias': (g) => `<script>(function (w) { var Lib = w['${g}']; if (Lib) { Lib.go(); } })(window);</script>`,
  'template branch': (g, lang) => (lang === 'Go' ? `<script>{{if .ZZ}}var zzB = 1;{{else}}${g}.go();{{end}}</script>` : `<script>{% if zz %}var zzB = 1;{% else %}${g}.go();{% endif %}</script>`),
  'own script file': () => '<script src="/zz-survey-app.js"></script>',
};

// Libraries that are used in less direct ways. Skipped where the project already has something similar.
const BOOTSTRAP = 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/js/bootstrap.bundle.min.js';
const JQUERY = 'https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js';
const COOKIE = 'https://cdn.jsdelivr.net/npm/jquery.cookie@1.4.1/jquery.cookie.js';
const EXTRA = [
  { way: 'not used: Bootstrap', avoid: /data-(bs-|toggle|dismiss)|bootstrap/i, look: BOOTSTRAP, html: () => script(BOOTSTRAP) },
  { way: 'used: Bootstrap by attribute', avoid: /data-(bs-|toggle|dismiss)|bootstrap/i, look: BOOTSTRAP, html: () => `${script(BOOTSTRAP)}<button data-bs-toggle="collapse" data-bs-target="#zz">x</button>` },
  { way: 'not used: jQuery plugin', avoid: /\bcookie\s*\(|removeCookie|jquery\.cookie/, look: COOKIE, html: () => script(JQUERY) + script(COOKIE) },
  { way: 'used: jQuery plugin', avoid: /\bcookie\s*\(|removeCookie|jquery\.cookie/, look: COOKIE, html: () => `${script(JQUERY)}${script(COOKIE)}<script>jQuery(function ($) { $.cookie('zz', '1'); });</script>` },
  { way: 'used: jQuery through a plugin', avoid: /\bcookie\s*\(|removeCookie|jquery\.cookie/, look: JQUERY, html: () => `${script(JQUERY)}${script(COOKIE)}<script>const zzC = window['jQuery']; zzC.cookie('zz');</script>` },
];

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0' } }).toString();
const script = (u) => `<script src="${u}"></script>`;
const rows = [];

for (const p of projects) {
  const dir = path.join(root, p.repo.replace('/', '__'));
  const row = { repo: p.repo, set: p.set, language: p.language, commit: p.commit };
  rows.push(row);
  try {
    if (!fs.existsSync(path.join(dir, '.git'))) {
      fs.mkdirSync(dir, { recursive: true });
      git(dir, 'init', '-q');
      git(dir, 'fetch', '-q', '--depth', '1', `https://github.com/${p.repo}`, p.commit);
      git(dir, 'checkout', '-q', 'FETCH_HEAD');
    }
    const scan = async () => {
      const t = performance.now();
      const r = await analyze([dir], { fetchScript, cwd: dir });
      return { libs: r.pages.flatMap((x) => x.libraries), ms: Math.round(performance.now() - t), files: r.scannedFiles };
    };

    // 1. As it is.
    const real = await scan();
    row.ms = real.ms;
    row.files = real.files;
    row.real = real.libs.filter((l) => /^https?:/.test(l.url) && p.pages.includes(l.file.split(path.sep).join('/')))
      .map(({ url, file, line, verdict, reasons, checks }) => ({ url, file, line, verdict, reasons: reasons.slice(0, 4), checkList: checks?.slice(0, 12), checks: checks?.length }));

    // 2. With known answers. Add them next to a library the page already loads.
    const target = path.join(dir, p.pages[0]);
    const before = fs.readFileSync(target, 'utf8');
    const visible = before.replace(/<!--[\s\S]*?-->|\{#[\s\S]*?#\}|\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\}\}/g, (c) => ' '.repeat(c.length));
    const spot = /<script\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\/[^>]*>[\s\S]*?<\/script\s*>/i.exec(visible);
    const words = new Set();
    let text = '';
    for (const f of git(dir, 'ls-files').split('\n').filter((f) => /\.(html?|js|go|py|tmpl|tpl|gohtml|jinja2?|j2|ts|vue)$/.test(f))) {
      try { for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\b[A-Z][A-Za-z]+\b/g)) words.add(m[0]);
        if (!/\.min\.|\.(go|py|ts)$/.test(f) || /\.(go|py)$/.test(f)) text += fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 2_000_000); } catch { /* broken link */ }
    }
    const free = LIBS.filter(([g]) => !words.has(g));
    row.added = {};
    const put = async (html, name) => {
      const end = spot.index + spot[0].length;
      fs.writeFileSync(target, before.slice(0, end) + html + before.slice(end));
      try { return (await scan()).libs.find((l) => l.url === name); } finally { fs.writeFileSync(target, before); }
    };
    if (spot && free.length) {
      const [g, url] = free.at(-1);
      const l = await put(script(url), url);
      row.added.unused = { lib: g, verdict: l?.verdict ?? 'missing', reasons: (l?.checks ?? l?.reasons ?? []).slice(0, 6), checks: l?.checks?.length };
      const own = path.join(path.dirname(target), 'zz-survey-app.js');
      for (const [i, [way, make]] of Object.entries(USES).entries()) {
        if (way === 'template branch' && p.language === 'HTML') continue; // no templates there
        const [g2, u2] = free[i % free.length];
        if (way === 'own script file') fs.writeFileSync(own, `setTimeout(function () { ${g2}.go(); }, 0);`);
        const hit = await put(script(u2) + make(g2, p.language), u2);
        fs.rmSync(own, { force: true });
        row.added[way] = { lib: g2, verdict: hit?.verdict ?? 'missing', reasons: hit?.reasons.slice(0, 3) };
      }
      for (const x of EXTRA) {
        if (x.avoid.test(text)) continue;
        const hit = await put(x.html(), x.look);
        row.added[x.way] = { verdict: hit?.verdict ?? 'missing', reasons: (hit?.checks ?? hit?.reasons ?? []).slice(0, 4) };
      }
    } else row.skipped = spot ? 'every test library is already used' : 'no script tag found';
  } catch (e) {
    row.error = String(e.stack ?? e).slice(0, 600);
  }
  console.error(`${p.repo}: ${row.error ? 'ERROR' : `${row.ms} ms, added unused -> ${row.added?.unused?.verdict}`}`);
}
fs.writeFileSync(`survey-${k}.json`, JSON.stringify(rows));
