import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createFetcher, hostAllowed } from '../src/loader.js';

afterEach(() => vi.unstubAllGlobals());
const cacheDir = () => mkdtemp(path.join(tmpdir(), 'unused-libs-'));

test('only known public CDNs are contacted by default', () => {
  expect(hostAllowed('https://cdn.jsdelivr.net/npm/a')).toBe(true);
  for (const u of ['http://169.254.169.254/', 'http://localhost/x.js', 'https://cdn.jsdelivr.net:8443/a', 'https://cdn.jsdelivr.net.evil.test/a', 'file:///etc/passwd'])
    expect(hostAllowed(u), u).toBe(false);
  expect(hostAllowed('https://static.example.com/a.js', ['static.example.com'])).toBe(true);
});

test('a redirect to another host is refused', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/x' } }));
  vi.stubGlobal('fetch', fetch);
  await expect(createFetcher({ cacheDir: await cacheDir() })('https://unpkg.com/a')).rejects.toThrow('host not allowed');
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('downloads once, then uses the cache, also offline', async () => {
  const fetch = vi.fn(async () => new Response('var a'));
  vi.stubGlobal('fetch', fetch);
  const dir = await cacheDir();
  const get = createFetcher({ cacheDir: dir });
  expect(await get('https://unpkg.com/a')).toBe('var a');
  expect(await get('https://unpkg.com/a')).toBe('var a');
  expect(await createFetcher({ cacheDir: dir, offline: true })('https://unpkg.com/a')).toBe('var a');
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(createFetcher({ cacheDir: dir, offline: true })('https://unpkg.com/b')).rejects.toThrow('offline');
});
