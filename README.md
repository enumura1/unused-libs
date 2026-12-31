# unused-libs

Find JavaScript libraries that your HTML loads with `<script src>` but never uses.

Made for projects **without a `package.json`**: plain HTML and Go templates. If you use npm and a bundler, use [Knip](https://knip.dev) instead.

> Early version, not on npm yet.

## Try it

```bash
git clone https://github.com/enumura1/unused-libs && cd unused-libs
npm ci && npm run build
node dist/cli.js path/to/templates
```

```
map.html
  used    /static/leaflet.js  41.6 KB
  REVIEW  https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js  8.5 KB
          map.html:2738  never called, but it extends /static/leaflet.js
  UNUSED  https://cdn.jsdelivr.net/npm/chart.js@4  74.9 KB
          map.html:2741  `Chart` is only used in renderSpectrumChart() (map.html:6459), which nothing calls
  -> Removing 1 unused library saves 1 request and about 74.9 KB (gzip).
```

Options: `--assets <folder>`, `--allow-host <host>`, `--offline`, `--fail`, `--json`. See `--help`.

## How it works

1. Reads each page and its scripts. For Go templates, every `if`/`else` branch is checked.
2. Downloads each library from a known public CDN and works out which globals it creates. **Library code is parsed, never run.**
3. Follows calls from code that runs, and checks whether it ever reaches those globals.

## What the results mean

- **UNUSED**: no use found, and nothing on the page made the check unreliable.
- **REVIEW**: probably unused or needed only indirectly. The reason is printed. For example, it is a plugin of a library you use, it works without being called, or a script could not be parsed.
- **used**: your code uses it.

When in doubt, the answer is REVIEW. Still, test the page before removing anything.

## Limits

- It cannot see HTML or scripts that your server code builds as strings.
- Stylesheets are not checked.
- ERB, PHP, Jinja and similar pages are only ever reported as REVIEW.

## License

MIT
