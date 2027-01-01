<h1 align="center">unused-libs</h1>

<p align="center">
  <b>Find the libraries your HTML loads with <code>&lt;script src&gt;</code> but never uses.</b><br>
  For sites without a <code>package.json</code>: plain HTML, Go, Django and Jinja templates.
</p>

<p align="center">
  <a href="https://github.com/enumura1/unused-libs/actions/workflows/test.yml"><img alt="Test" src="https://github.com/enumura1/unused-libs/actions/workflows/test.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center"><a href="README.ja.md">日本語</a></p>

<p align="center"><img alt="unused-libs reports four unused libraries in the example page, with the reason for each and the bytes saved" src="docs/demo.svg" width="860"></p>

## Quick start

Run it in your project, with the folder that holds your HTML or templates:

```bash
npx github:enumura1/unused-libs path/to/templates
```

Nothing to install or configure, and your project is not changed. You need Node 20.19+ or 22.12+ and Git.

> **Not released yet.** This runs the current code from GitHub. After the first npm release, the command will be `npx unused-libs`.

## Why

Old pages collect `<script>` tags. Someone replaces the chart library but leaves the tag, and every visitor keeps downloading it. Nothing complains: the server's tests do not look at the page's JavaScript, and tools that compare imports with `package.json` have no `package.json` to read.

`unused-libs` reads the pages themselves, and gives you a **reason and a line number** you can put in a pull request.

## Evidence, not a guess

Asking an AI "is this library used?" can give a good answer, but not one a reviewer can check. `unused-libs` uses no AI. It parses the code and applies fixed rules:

- **Repeatable.** The same files give the same result, every time.
- **Checkable.** Each result has a reason and a line number, and records the SHA-256 of the library file it read.
- **Fixable.** A wrong result comes from a rule that can be found, corrected and covered by a test.

What UNUSED claims is exact: *in the files that were read, no path from code that can run reaches this library.* It is not a proof about code the tool cannot see, so [the limits](#limits) matter.

## What the results mean

| Result | Meaning | What to do |
|---|---|---|
| **UNUSED** | No use found, and nothing on the page made the check unreliable | Test the page, then remove the tag |
| **LIKELY** | No use found, but some places could not be read. They are listed | Check those places by hand, then remove the tag |
| **REVIEW** | Your code does not call it, but it may work by itself or serve another library | Read the reason before you decide |
| **used** | Your code uses it | Keep it |

A wrong UNUSED can break a site, so any doubt becomes LIKELY or REVIEW: a plugin of a library you use, a library that works without being called, `window[name]`, a script that could not be read, and so on. Most of [the tests](test/analyze.test.ts) check exactly this.

## Use it in a pull request or CI

```bash
# a table to paste into a pull request
npx github:enumura1/unused-libs path/to/templates --markdown

# exit code 1 if something is unused
npx github:enumura1/unused-libs path/to/templates --fail
```

| Option | |
|---|---|
| `--assets <folder>` | Also look here for local scripts (repeatable) |
| `--cdn-only` | Download only from well-known CDNs |
| `--allow-host <host>` | With `--cdn-only`, also download from this host (repeatable) |
| `--offline` | Use only cached downloads |
| `--fail` | Exit with code 1 if an unused library is found |
| `--json` | Print JSON, for scripts and coding agents |
| `--markdown` | Print Markdown, for pull requests and job summaries |

Exit codes: `0` done, `1` unused library found (with `--fail`), `2` error.

## What it reads

| Pages | Server code that is checked |
|---|---|
| Plain HTML | |
| Go `html/template` | `template.HTML`, `template.JS`, `text/template` |
| Django, Jinja (Flask, FastAPI) | `mark_safe`, `Markup`, `format_html`, `autoescape`, and `\|safe` in templates |
| ERB, PHP and others | Not supported yet: never UNUSED |

The server's language does not matter for the rules. Only the template tags differ.

Large Django sites often print HTML from a database with `mark_safe`. No tool can tell from the code what that HTML contains, so expect LIKELY with a list to check.

## How it works

1. **Reads each page.** In templates, every `if` / `else` branch is checked, and layouts are read together with the pages that use them. Your Go or Python code is read too, to see whether it can insert scripts.
2. **Finds the globals each library creates**, such as `Chart` or `$`. Library code is parsed and **never run**. It downloads the same public addresses that the page does, and refuses private ones. `--cdn-only` limits it to well-known CDNs.
3. **Follows your code** from what runs on load, through function calls and `onclick` attributes, to see whether it reaches those globals. A library used only by a function nobody calls is still unused.

## Does it work?

It rarely calls a used library unused. It still misses many unused ones, above all less common libraries.

| Test | Result |
|---|---|
| Used libraries called UNUSED, on [775 real projects](survey/README.md) | 0 of 5,623 |
| Used libraries called UNUSED or LIKELY, 241 drawn at random | 0 |
| UNUSED or LIKELY results in 140 new projects, checked by hand | 47 of 48 right |
| **Unused libraries found, 558 drawn at random from cdnjs** | **314 (56%)** |
| Unused libraries found, five popular ones on the 775 projects | 93% |

The last two rows differ because popular libraries such as Chart.js and Bootstrap have rules of their own. For others, the tool often says REVIEW: it sees that the library does something when it loads, and cannot tell whether that matters. [The survey](survey/README.md) has the details and every mistake. Test the page before you remove a tag.

## Which tool should I use?

| Your project | Tool |
|---|---|
| `<script src>` tags, no bundler | **unused-libs** |
| `package.json` and `import` | [Knip](https://knip.dev) |
| You want to know how much of a *used* library runs | Coverage panel in Chrome DevTools |

## Limits

- HTML made inside Go or Python packages you install is not seen, apart from common helpers such as `form.media`.
- Stylesheets are not checked.

## Contributing

The most useful thing you can send is a **wrong result**: a library marked UNUSED that your page needs. Please [open an issue](https://github.com/enumura1/unused-libs/issues/new/choose).

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, branches and releases.

## License

[MIT](LICENSE)
