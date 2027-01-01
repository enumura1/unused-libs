import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Downloads the text of a remote script. Injected in tests. */
export type FetchScript = (url: string) => Promise<string>;

/** Public library CDNs. Other hosts are not contacted unless allowed. */
export const CDN_HOSTS = [
  'cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'ajax.googleapis.com',
  'code.jquery.com', 'ajax.aspnetcdn.com', 'stackpath.bootstrapcdn.com', 'maxcdn.bootstrapcdn.com',
  'netdna.bootstrapcdn.com', 'cdn.datatables.net', 'd3js.org', 'cdn.plot.ly', 'cdn.bootcdn.net', 'lib.baomitu.com', 'cdn.bootcss.com', 'cdn.staticfile.org', 'cdn.mathjax.org', 'cdn.socket.io', 'cdn.tailwindcss.com',
];

const MAX_BYTES = 10 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

export function hostAllowed(url: string, extra: readonly string[] = []): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.port && [...CDN_HOSTS, ...extra].includes(u.hostname);
  } catch {
    return false;
  }
}

export function createFetcher(opts: { offline?: boolean; allowHosts?: string[]; cacheDir?: string } = {}): FetchScript {
  const cacheDir = opts.cacheDir ?? path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'unused-libs');
  return async (url) => {
    const file = path.join(cacheDir, `${createHash('sha256').update(url).digest('hex')}.js`);
    try {
      const age = Date.now() - (await stat(file)).mtimeMs;
      if (opts.offline || age < DAY) return await readFile(file, 'utf8');
    } catch { /* not cached */ }
    if (opts.offline) throw new Error('not in the cache (offline mode)');

    // Follow redirects by hand so every hop is checked against the host list.
    let target = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!hostAllowed(target, opts.allowHosts)) throw new Error(`host not allowed: ${new URL(target).hostname}`);
      const res = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        target = new URL(location, target).href;
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('file too large');
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error('file too large');
      try {
        await mkdir(cacheDir, { recursive: true });
        await writeFile(file, text);
      } catch { /* a read-only cache is fine */ }
      return text;
    }
    throw new Error('too many redirects');
  };
}
