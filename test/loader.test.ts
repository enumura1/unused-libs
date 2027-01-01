import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createFetcher, hostAllowed, isPrivateAddress, request, urlAllowed } from '../src/loader.js';

const cacheDir = () => mkdtemp(path.join(tmpdir(), 'unused-libs-'));

test('which URLs may be requested', () => {
  for (const u of ['https://cdn.jsdelivr.net/npm/a', 'http://static.example.org/a.js']) expect(urlAllowed(u), u).toBe(true);
  for (const u of [
    'http://169.254.169.254/', 'http://[::1]/a.js', 'http://127.1/a.js', 'http://2130706433/a.js', 'http://0x7f.1/a.js', 'http://localhost/x.js', 'http://intranet/a.js',
    'https://db.internal/a.js', 'https://cdn.jsdelivr.net:8443/a', 'https://user:pw@static.example.org/a.js', 'file:///etc/passwd', 'ftp://a.example.org/a', 'nonsense',
  ]) expect(urlAllowed(u), u).toBe(false);
});

test('--cdn-only keeps to known CDNs and hosts that are named', () => {
  expect(urlAllowed('https://static.example.org/a.js', { cdnOnly: true })).toBe(false);
  expect(urlAllowed('https://static.example.org/a.js', { cdnOnly: true, allowHosts: ['static.example.org'] })).toBe(true);
  expect(hostAllowed('https://cdn.jsdelivr.net.evil.test/a')).toBe(false);
});

test('private addresses', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2002:7f00:1::', '64:ff9b::7f00:1'])
    expect(isPrivateAddress(a), a).toBe(true);
  for (const a of ['1.1.1.1', '151.101.1.229', '2606:4700::6810:84e5']) expect(isPrivateAddress(a), a).toBe(false);
});

test('a name that points to this computer is refused when connecting', async () => {
  const hits = vi.fn();
  const server = http.createServer((_, res) => { hits(); res.end('var a'); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    await expect(request(`http://localhost:${(server.address() as AddressInfo).port}/a.js`)).rejects.toThrow('not public');
    expect(hits).not.toHaveBeenCalled();
  } finally { server.close(); }
});

test('every redirect is checked', async () => {
  const send = vi.fn(async () => ({ status: 302, location: 'http://127.0.0.1/x', text: '' }));
  await expect(createFetcher({ cacheDir: await cacheDir(), request: send })('https://unpkg.com/a')).rejects.toThrow('host not allowed');
  expect(send).toHaveBeenCalledTimes(1);
});

test('a web page is not a script', async () => {
  const send = async () => ({ status: 200, text: '<!doctype html>' });
  await expect(createFetcher({ cacheDir: await cacheDir(), request: send })('https://unpkg.com/a')).rejects.toThrow('web page');
});

test('downloads once, then uses the cache, also offline', async () => {
  const send = vi.fn(async () => ({ status: 200, text: 'var a' }));
  const dir = await cacheDir();
  const get = createFetcher({ cacheDir: dir, request: send });
  expect(await get('https://unpkg.com/a')).toBe('var a');
  expect(await get('https://unpkg.com/a')).toBe('var a');
  expect(await createFetcher({ cacheDir: dir, offline: true })('https://unpkg.com/a')).toBe('var a');
  expect(send).toHaveBeenCalledTimes(1);
  await expect(createFetcher({ cacheDir: dir, offline: true })('https://unpkg.com/b')).rejects.toThrow('offline');
});
