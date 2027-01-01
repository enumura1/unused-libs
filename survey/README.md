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

## Results

Three of the 100 projects had no place to add a library, so those measures use 97.

| | Go | Python | Total |
|---|---|---|---|
| Unused library added: UNUSED | 20 | 17 | 37 of 97 |
| Unused library added: LIKELY | 27 | 32 | 59 of 97 |
| Unused library added: missed (REVIEW) | 1 | 0 | 1 of 97 |
| Used library called UNUSED | 0 of 288 | 0 of 294 | **0 of 582** |

No project stopped with an error. The median time was under a second and the slowest took 10 seconds.

**As they are**, the projects load 479 libraries from CDNs in these pages. Three were called UNUSED, in three projects. All three were checked by hand and are right:

- `go-eagle/eagle`: Popper in `internal/templates/layouts/footer.html`
- `tsawler/bookings-app`: notie in `working-html/reservation.html`
- `dongweiming/web_develop`: jQuery in `chapter12/section2/Untitled.html`

**What this does not show.** 244 libraries got REVIEW, mostly Bootstrap and htmx, which work without being called. They were not checked by hand, so the real number of unused ones may be higher. The added libraries are ordinary ones, and the six ways of using them do not cover everything people write.

## What the survey changed

The first run found 65 of 98 added libraries. The survey led to these fixes: endless recursion on functions that call themselves, a rule that distrusted every library that looks up elements, `JSON.parse` being taken for a jQuery plugin, and LIKELY results for libraries that were in use from scripts with computed URLs.
