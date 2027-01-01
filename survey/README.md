# Survey: 775 real projects

Does the tool find unused libraries, and does it ever call a used one unused? Tests written by hand cannot answer that, so this runs it on real projects.

**How the projects were chosen** (1 January 2027, before looking at any result): GitHub repositories in Go, Python and HTML with a web topic that load a library from a public CDN in a page outside docs, examples and tests. None was swapped later. The first three sets have at least 20 stars, most stars first. Later ones also include smaller projects, and the seventh comes from new searches in random order. `projects.json` has the exact commits.

**What is measured**

1. Each project as it is. Every library that was already there and is called unused is checked by hand, with a text search that does not use this tool.
2. Libraries that nothing uses are added: a plain one, Bootstrap and a jQuery plugin. The right answer is UNUSED, or LIKELY with a list of places to check.
3. Libraries that are used in several ways are added: a direct call, `onclick`, an event listener, an alias of `window`, a template branch, the project's own script, attributes and a plugin. UNUSED would be wrong.

The pages themselves are only parsed. No code from the projects is run.

```bash
npm run build
node survey/run.mjs /tmp/projects 1/16    # part 1 of 16
node survey/summary.mjs survey-*.json
```

## Results today

| Set | Projects | Added unused ones found | Added used ones called UNUSED | Already there and decided, not REVIEW |
|---|---|---|---|---|
| First | 100 | 193 of 206 | 0 of 777 | 277 of 293 |
| Second | 46 | 107 of 109 | 0 of 383 | 129 of 148 |
| Third | 40 | 70 of 77 | 0 of 294 | 143 of 157 |
| Fourth | 140 | 303 of 320 | 0 of 1,079 | 421 of 441 |
| Fifth | 175 | 382 of 405 | 0 of 1,364 | 567 of 599 |
| Sixth | 134 | 288 of 316 | 0 of 1,025 | 458 of 544 |
| **Seventh** | **140** | **294 of 315 (93%)** | **0 of 1,088** | **364 of 385 (95%)** |

"Found" means UNUSED or LIKELY. "Decided" counts a library once per project and leaves out hosted services. The rules were improved with the first six sets, so only the seventh shows how the tool does on projects it has never seen. One rule was added after looking at the seventh set (Popper, below). It only turns answers into REVIEW.

No project stopped with an error. The median time is half a second, and 95 % finish in 8 seconds.

145 of the 775 projects have at least one library called UNUSED or LIKELY that was already there.

## Mistakes on new projects

These numbers are from the first look at each set, before anything was fixed.

| Set | Libraries called unused that were already there | Right | What went wrong |
|---|---|---|---|
| Second | 9 | 7 | A docsify plugin that adds itself to a setting of the page. `marked`, which another library uses if it is there |
| Third | 7 | 7 | |
| Fifth | 66 | 59 | Parts of three.js that only other parts use. Vue components used as tags. A GSAP plugin used from an option. A translation |
| Sixth, 100 of 134 projects | 62 | 43 | 15 of the 19 are in one project, whose program is loaded from a CDN as a module and imports more files. Prism languages in a class name built by a script. A Vue directive |
| **Seventh** | **48** | **47** | Popper, which a Bootstrap that could not be read needs. It was LIKELY. All 33 UNUSED were right |

The fourth set was first used while the rules were still changing, so it has no clean first look.

Each mistake led to a general rule and a test, and the next set was taken to check the result on new projects.

### What this does not show

- The sixth set shows that one unusual project can hold many mistakes at once. Another new kind of page can do the same.
- 48 findings are not many. The true share of right ones may be some points lower than 47 of 48.
- Libraries called "used" were only checked in a sample of 45, by reading the reason. None looked wrong.
- The sites are public GitHub projects. Pages of companies may look different.
