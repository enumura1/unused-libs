# Contributing

Issues and pull requests are welcome, in English or Japanese.

## Report a wrong result

This helps the most, above all when a library your page needs is marked UNUSED. Please include the `<script>` tag and the smallest piece of code that uses the library.

## Set up

```bash
npm ci
npm test
npm run typecheck
npm run build && node dist/cli.js examples
```

| File | Role |
|---|---|
| `src/template.ts` | Go, Django and Jinja template syntax |
| `src/html.ts` | Finds scripts in a page |
| `src/script.ts` | Reads a script without running it |
| `src/gocode.ts`, `src/pythoncode.ts` | What server code can insert into a page |
| `src/insertions.ts` | Which printed values cannot be checked |
| `src/markup.ts` | Libraries that are used from attributes, such as Bootstrap and htmx |
| `src/selectors.ts` | Whether a page has what a selector looks for |
| `src/known.ts` | Libraries that need special treatment |
| `src/analyze.ts` | Decides used, UNUSED, LIKELY or REVIEW |

Three rules guide every change:

1. **When in doubt, do not say UNUSED.** Missing an unused library is fine. Calling a needed one UNUSED is a bug.
2. **Never run library code.**
3. **Same input, same result.** No AI, no randomness, no guessing. Every result needs a reason that a person can check.

A change to results needs a test in `test/analyze.test.ts`.

## Branches

There is one long-lived branch, `main`, and it should always be ready to release.

1. Branch from `main`: `feat/...`, `fix/...`, `docs/...`, `ci/...` or `chore/...`.
2. Keep commits small, one idea each, with the same prefixes: `fix: read globals from destructuring`.
3. Open a pull request into `main`. Keep it to one topic.
4. When `ci-ok` passes, merge it with a **merge commit**, so the small commits stay readable. Then delete the branch.

## Releases (maintainers)

Versions follow [semantic versioning](https://semver.org). Before 1.0, a minor version may change results or options.

1. In a pull request, run `npm version <patch|minor> --no-git-tag-version`, and merge it.
2. Tag the merge commit on `main`:

   ```bash
   git switch main && git pull
   git tag "v$(node -p 'require("./package.json").version')"
   git push origin --tags
   ```

The Release workflow tests the tag, publishes to npm and writes the GitHub release.

**First release only.** npm needs the package to exist before it accepts trusted publishing:

1. Run `npm login` and `npm publish --access public` on your computer, from the commit you will tag.
2. On npmjs.com, open the package settings and add a GitHub Actions trusted publisher: repository `enumura1/unused-libs`, workflow `release.yml`, environment `npm`. Allow publishing.
3. Push the tag. The workflow sees that the version exists, and only creates the GitHub release.
