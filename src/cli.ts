#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { analyze } from './analyze.js';
import { createFetcher } from './loader.js';
import { formatMarkdown, formatReport } from './report.js';
import { VERSION } from './version.js';

const HELP = `Usage: unused-libs [options] <file or folder>...

Finds libraries loaded with <script src> that your pages never use.
Reads plain HTML, Go html/template, Django and Jinja templates.

Options:
  --assets <folder>      also look here for local scripts (repeatable)
  --cdn-only             download only from well-known CDNs
  --allow-host <host>    with --cdn-only, also download from this host (repeatable)
  --offline              use only cached downloads
  --fail                 exit with code 1 if an unused library is found
  --json                 print JSON
  --markdown             print Markdown for a pull request or job summary
  -v, --version
  -h, --help

Exit codes: 0 done, 1 unused library found (with --fail), 2 error`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string', multiple: true },
      'allow-host': { type: 'string', multiple: true },
      'cdn-only': { type: 'boolean' },
      offline: { type: 'boolean' },
      fail: { type: 'boolean' },
      json: { type: 'boolean' },
      markdown: { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.version) {
    console.log(VERSION);
  } else if (values.help || !positionals.length) {
    console.log(HELP);
    if (!values.help) process.exitCode = 2;
  } else {
    const report = await analyze(positionals, {
      fetchScript: createFetcher({ offline: values.offline ?? false, cdnOnly: values['cdn-only'] ?? false, allowHosts: values['allow-host'] ?? [] }),
      assets: values.assets ?? [],
    });
    const color = !process.env.NO_COLOR && (process.stdout.isTTY || Boolean(process.env.FORCE_COLOR));
    console.log(values.json ? JSON.stringify({ version: VERSION, ...report }, null, 2)
      : values.markdown ? formatMarkdown(report)
      : formatReport(report, { color }));
    if (values.fail && report.pages.some((p) => p.libraries.some((l) => l.verdict === 'unused'))) process.exitCode = 1;
  }
} catch (e) {
  console.error(`unused-libs: ${(e as Error).message}`);
  process.exitCode = 2;
}
