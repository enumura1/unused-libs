# Survey: 186 real projects

Does the tool find unused libraries, and does it ever call a used one unused? Tests written by hand cannot answer that, so this runs it on real projects.

**How the projects were chosen** (1 January 2027, before looking at any result): GitHub repositories in Go and Python with a web topic and at least 20 stars, most stars first. The first 50 of each language that load a library from a public CDN in a page outside docs, examples and tests. None was swapped later. Two more sets were taken the same way, further down the list. `projects.json` has the exact commits.

**What is measured**

1. Each project as it is.
2. One library that nothing uses is added next to an existing one. The right answer is UNUSED, or LIKELY with a list of places to check.
3. Libraries that are used in six different ways are added: a direct call, `onclick`, an event listener, an alias of `window`, a template branch, and the project's own script file. UNUSED would be wrong. The same is done with Bootstrap used from attributes, and with a jQuery plugin.

The pages themselves are only parsed. No code from the projects is run.

```bash
npm run build
node survey/run.mjs /tmp/projects 1/8    # part 1 of 8
node survey/summary.mjs survey-*.json
```

## Results

| Set | Projects | Unused libraries found | Used libraries called UNUSED |
|---|---|---|---|
| First: used while improving the tool | 50 Go, 50 Python | 195 of 206 | 0 of 777 |
| Second: first look at new projects | 21 Go, 25 Python | 108 of 109 | 0 of 383 |
| Third: first look at new projects | 40 Python | 76 of 77 | 0 of 294 |

"Found" means UNUSED or LIKELY. About 4 in 10 are UNUSED. For the others, something on the page cannot be read, and the places to check are listed.

No project stopped with an error. The median time is about a second.

### Libraries that really are unused

These were not added by us. Every one was checked by hand.

| Set | Called UNUSED | Right | Called LIKELY | Right |
|---|---|---|---|---|
| First | 10 | 10 | 4 | 4 |
| Second, first look | 5 | **4** | 4 | **3** |
| Third, first look | 5 | 5 | 2 | 2 |

**The mistake.** In the second set, `docsify-count` was called UNUSED although it was in use: it registers itself in `window.$docsify`, a setting of the page. The added libraries had not covered that case. The LIKELY one was `marked`, which another library uses if it is there. Both are fixed by general rules and covered by tests, and the third set was taken to check the fix on new projects.

In the third set, two of the five are Bootstrap 5 on pages written for Bootstrap 4, so the menu cannot work. The tool now reports that as a version mix-up under REVIEW instead.

16 of the 186 projects have at least one library called UNUSED or LIKELY.

### What is left

267 of 965 libraries get REVIEW. Most work by themselves, come from hosts the tool does not contact, or are named somewhere else in the project.

### What this does not show

The added libraries do not cover everything people write, as the mistake above shows. Libraries called "used" were not checked by hand.
