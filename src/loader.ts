import { createHash } from 'node:crypto';
import { lookup, type LookupAddress } from 'node:dns';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { createBrotliDecompress, createGunzip } from 'node:zlib';

/** Downloads the text of a remote script. Injected in tests. */
export type FetchScript = (url: string) => Promise<string>;

/** Well-known library CDNs, the only hosts contacted with --cdn-only. */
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

/** Loopback, private, link-local and other addresses that are not on the public internet. */
export function isPrivateAddress(address: string): boolean {
  return !PUBLIC.check(address, address.includes(':') ? 'ipv6' : 'ipv4');
}
const PUBLIC = (() => {
  const blocked = new BlockList();
  for (const [net, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
    ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
  ] as const) blocked.addSubnet(net, bits, 'ipv4');
  // Only global unicast addresses (2000::/3), without tunnels that can wrap a private IPv4 address.
  const allowed = new BlockList();
  allowed.addSubnet('2000::', 3, 'ipv6');
  for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');
  return {
    check: (ip: string, family: 'ipv4' | 'ipv6') => !blocked.check(ip, family) && (family === 'ipv4' || allowed.check(ip, 'ipv6')),
  };
})();

/** Resolves a name, and refuses it if it points into a private network. Used for the connection itself. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return callback(new Error('address is not public'), '', 4);
    if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    else callback(null, list[0]!.address, list[0]!.family);
  });
};

/** True if this URL may be requested at all. */
export function urlAllowed(url: string, opts: { cdnOnly?: boolean; allowHosts?: readonly string[] } = {}): boolean {
  if (hostAllowed(url, opts.allowHosts)) return true;
  if (opts.cdnOnly) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  // Names only: an address in a URL never belongs to a library CDN.
  return (u.protocol === 'https:' || u.protocol === 'http:') && !u.port && !u.username && !u.password &&
    isIP(u.hostname.replace(/^\[|\]$/g, '')) === 0 && /\.[a-z][a-z0-9-]*$/i.test(u.hostname) && !/\.(local|localhost|internal|intranet|lan|home|corp|test|example|invalid|onion)$/i.test(u.hostname);
}

interface Answer { status: number; location?: string; text: string }

/** GET without cookies or credentials, following nothing by itself. */
export function request(url: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const get = url.startsWith('https:') ? https.get : http.get;
    const req = get(url, { lookup: publicLookup, agent: false, signal: AbortSignal.timeout(20_000), headers: { accept: '*/*', 'accept-encoding': 'gzip, br', 'user-agent': 'unused-libs' } }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400) { res.resume(); resolve({ status, text: '', ...(location ? { location } : {}) }); return; }
      const encoding = res.headers['content-encoding'];
      const body = encoding === 'gzip' ? res.pipe(createGunzip()) : encoding === 'br' ? res.pipe(createBrotliDecompress()) : res;
      const parts: Buffer[] = [];
      let size = 0;
      body.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) req.destroy(new Error('file too large')); else parts.push(c); });
      body.on('end', () => resolve({ status, text: Buffer.concat(parts).toString('utf8') }));
      body.on('error', reject);
    });
    req.on('error', (e: Error & { code?: string }) => reject(new Error(e.message || e.code || 'connection failed')));
  });
}

export function createFetcher(opts: { offline?: boolean; cdnOnly?: boolean; allowHosts?: string[]; cacheDir?: string; request?: typeof request } = {}): FetchScript {
  const cacheDir = opts.cacheDir ?? path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'unused-libs');
  const send = opts.request ?? request;
  return async (url) => {
    const file = path.join(cacheDir, `${createHash('sha256').update(url).digest('hex')}.js`);
    try {
      const age = Date.now() - (await stat(file)).mtimeMs;
      if (opts.offline || age < DAY) return await readFile(file, 'utf8');
    } catch { /* not cached */ }
    if (opts.offline) throw new Error('not in the cache (offline mode)');

    // Follow redirects by hand so every hop is checked.
    let target = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!urlAllowed(target, opts)) throw new Error(`host not allowed: ${new URL(target).hostname}`);
      const res = await send(target);
      if (res.location) { target = new URL(res.location, target).href; continue; }
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      // Dead CDNs often answer with a web page.
      if (/^\s*</.test(res.text)) throw new Error('the answer is a web page, not a script');
      try {
        await mkdir(cacheDir, { recursive: true });
        await writeFile(file, res.text);
      } catch { /* a read-only cache is fine */ }
      return res.text;
    }
    throw new Error('too many redirects');
  };
}
