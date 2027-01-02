# Survey: 775 real projects

Does the tool find unused libraries, and does it ever call a used one unused? Tests written by hand cannot answer that, so this runs it on real projects.

**How the projects were chosen** (1 January 2027, before looking at any result): GitHub repositories in Go, Python and HTML with a web topic that load a library from a public CDN in a page outside docs, examples and tests. None was swapped later. The first three sets have at least 20 stars, most stars first. Later ones also include smaller projects, and the seventh comes from new searches in random order. `projects.json` has the exact commits.

**What is measured**

1. Each project as it is. Libraries that were already there and were called unused were checked by hand with a text search that did not use this tool. This is a review of findings, not an exhaustive ground truth for all libraries; a text search cannot establish absence of indirect use or startup effects.
2. Libraries that nothing uses are added: a plain one, Bootstrap and a jQuery plugin. The right answer is UNUSED, or LIKELY with a list of places to check.
3. Libraries that are used in several ways are added: a direct call, `onclick`, an event listener, an alias of `window`, a template branch, the project's own script, attributes and a plugin. UNUSED would be wrong.

The pages themselves are only parsed. No code from the projects is run.

```bash
npm run build
node survey/run.mjs /tmp/projects 1/16    # part 1 of 16
node survey/summary.mjs survey-*.json
```

## How much depends on rules for single libraries?

A lot, and the table below hides it. The added unused libraries are almost always the same five: Chart.js, Choices, Cleave, Bootstrap and a jQuery plugin. The pages vary, the libraries do not, and `src/known.ts` and `src/markup.ts` name three of them. Two tests show what is left without that help.

**1. The same projects with every rule for a named library switched off** (726 of the 775 projects)

| | With the rules | Without |
|---|---|---|
| Added plain library found (Chart.js, Choices or Cleave) | 679 of 713 | 21 of 713 |
| Added jQuery plugin found | 630 of 667 | 624 of 667 |
| Libraries already there and decided, not REVIEW | 93% | 75% |
| Used libraries called UNUSED | 0 | 0 |

**2. Libraries drawn at random.** `survey/libraries.json` holds 700 entries drawn from the 2,573 cdnjs libraries that come from npm (699 unique entries; angular-morris appears twice). The historical denominator retained duplicates. 558 have a file for a plain script tag. Each was put on a page of its own.

| | Result |
|---|---|
| Unused, and called UNUSED or LIKELY | 314 of 558 (56%) |
| The same without rules for named libraries | 276 of 558 (49%) |
| Used in three ways, and called used | 241 of 241, each way |

The last row only has libraries for which a candidate global was found from a declaration or a wrapper heuristic, independently of this analyzer. This does not guarantee that every generated invocation is a valid API call. Plugins were tested without the library they belong to, which makes some of the 558 harder than on a real page.

The most common reasons for REVIEW there: no global name was found (69), the library listens to events when it loads (49), or it searches the page for elements when it loads (42).

The historical 56% is the share classified UNUSED or LIKELY on pages with no explicit reference, **not measured recall of scripts known safe to remove**. Startup effects, plugin requirements, and unverified candidate globals mean the ground truth is incomplete. Zero observed errors in selected reference patterns is not proof of general safety. Without a rule for a name, the analyzer often cannot tell a library that works by itself from one that only prepares itself.

```bash
node survey/libraries.mjs    # downloads about 3 GB, runs no library code
# Optional exact sample file (entries can include npm package version):
node survey/libraries.mjs /tmp/libraries result.json sample.json
```

New runs report UNUSED, LIKELY, REVIEW, used, service, and error separately. Each analyzed row records the resolved npm version, selected artifact path, and SHA-256. The original sample lists package names, not immutable versions; pin versions in a new sample and retain its output hashes if comparing analyzer revisions. Keep the old cached downloads when comparing to an existing run. Each new run also writes a sibling `<result.json>.audit.json` with the exact sample SHA-256, requested and analyzed counts, excluded entries and reasons, and exact duplicate entries. Each analyzed row has its original sample index, so the two outputs account for every requested entry. Duplicate entries are disclosed rather than silently changing historical denominators; deduplicate before freezing a new evaluation sample.

### Evaluation protocol for future changes

- Use the existing projects, library sample, and known failure examples as development/regression data. They have already influenced the rules.
- Freeze a separate, version-pinned sample of package families before inspecting analyzer results. Keep related plugins, editions and versions on the same side of the split. Record the selection method, excluded packages, file paths and hashes.
- Label removal safety manually from source and page context, independently of the analyzer. Include used APIs, reachable startup effects, unused pure APIs, and unresolved cases; do not label "no explicit call" as safe by default. Have a second reviewer resolve disagreements where practical.
- On the frozen sample report strict UNUSED precision and recall on independently labeled cases, false UNUSED counts on used cases, and the distribution of LIKELY/REVIEW separately. Report unlabelable cases and errors, not just the successfully parsed sample.
- Once a holdout failure is used to change the implementation, that case becomes regression data; evaluate the next revision on a fresh held-out set. No library execution is required by this protocol.


## Results today, with the same few added libraries

| Set | Projects | Added unused ones found | Added used ones called UNUSED | Already there and decided, not REVIEW |
|---|---|---|---|---|
| First | 100 | 193 of 206 | 0 of 777 | 277 of 293 |
| Second | 46 | 107 of 109 | 0 of 383 | 129 of 148 |
| Third | 40 | 70 of 77 | 0 of 294 | 143 of 157 |
| Fourth | 140 | 303 of 320 | 0 of 1,079 | 421 of 441 |
| Fifth | 175 | 382 of 405 | 0 of 1,364 | 567 of 599 |
| Sixth | 134 | 288 of 316 | 0 of 1,025 | 458 of 544 |
| **Seventh** | **140** | **294 of 315 (93%)** | **0 of 1,088** | **364 of 385 (95%)** |

"Found" means UNUSED or LIKELY. "Decided" counts a library once per project and leaves out hosted services. The first six sets informed the rules. The first pass on the seventh set (reported below) was an unseen-project evaluation, but its final results are not an untouched holdout: a Popper-specific rule was added after inspecting that set. It turns answers into REVIEW.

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

The mistakes informed subsequent rules and tests; some rules are library-specific. Later sets were used to check new projects. The inspected data should now be treated as regression data.

### What this does not show

- The sixth set shows that one unusual project can hold many mistakes at once. Another new kind of page can do the same.
- 48 findings are not many. The true share of right ones may be some points lower than 47 of 48.
- Libraries called "used" were only checked in a sample of 45, by reading the reason. None looked wrong.
- The sites are public GitHub projects. Pages of companies may look different.
