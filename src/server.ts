import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** `at` is a function because finding a line is slow, and few literals ever need it. */
export interface Literal { text: string; at: () => string }
export interface Source { name: string; source: string }

export const lineAt = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;
export const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

const SKIP = new Set(['node_modules', '.git', 'vendor', 'testdata', 'venv', '.venv', 'env', 'site-packages', '__pycache__', '.tox']);

async function collect(dir: string, want: (name: string) => boolean, skip: Set<string>, out: string[] = []): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!skip.has(e.name)) await collect(p, want, skip, out); }
    else if (e.isFile() && want(e.name)) out.push(p);
  }
  return out;
}

const exists = (p: string) => stat(p).then(() => true, () => false);

/**
 * Read the server code a page belongs to: go up to the nearest folder with one
 * of `markers`, or to the repository root.
 */
export async function findSources(from: string, cwd: string, markers: string[], want: (name: string) => boolean, skip: string[] = []): Promise<Source[]> {
  let root = from;
  for (let dir = from; ; dir = path.dirname(dir)) {
    if ((await Promise.all(markers.map((m) => exists(path.join(dir, m))))).includes(true)) { root = dir; break; }
    if (await exists(path.join(dir, '.git'))) { root = dir; break; }
    if (path.dirname(dir) === dir) break;
  }
  const files = (await collect(root, want, new Set([...SKIP, ...skip]))).sort();
  return Promise.all(files.map(async (f) => ({ name: path.relative(cwd, f) || f, source: await readFile(f, 'utf8') })));
}
