# Survey: 100 real projects

Does the tool find unused libraries, and does it ever call a used one unused? Tests written by hand cannot answer that, so this runs it on real projects.

**How the projects were chosen** (1 January 2027, before looking at any result): GitHub repositories in Go and Python with a web topic and at least 20 stars, most stars first. The first 50 of each language that load a library from a public CDN in a page outside docs, examples and tests. None was swapped later. `projects.json` has the exact commits.

**What is measured**

1. Each project as it is.
2. One library that nothing uses is added next to an existing one. The right answer is UNUSED, or LIKELY with a list of places to check.
3. Libraries that are used in six different ways are added: a direct call, `onclick`, an event listener, an alias of `window`, a template branch, and the project's own script file. UNUSED would be wrong.

The pages themselves are only parsed. No code from the projects is run.

```bash
npm run build
node survey/run.mjs /tmp/projects 1/8    # part 1 of 8
node survey/summary.mjs survey-*.json
```
