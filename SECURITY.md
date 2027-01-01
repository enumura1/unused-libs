# Security

Please report security problems privately, through [GitHub's private reporting form](https://github.com/enumura1/unused-libs/security/advisories/new), not in a public issue. If the form is not available, open an issue that only asks for a private contact.

What this tool promises:

- It parses library code and never runs it.
- It downloads only library files that a page loads over `http` or `https` from public addresses. Private, local and link-local addresses are refused, also after a redirect or a DNS lookup. See [`src/loader.ts`](src/loader.ts).
- With `--cdn-only`, it downloads only from a fixed list of CDNs and hosts you pass with `--allow-host`. Use it when you scan pages you do not trust.
- With `--offline`, it downloads nothing.
- It never changes the files it scans.

A way around any of these is a security problem. Only the latest version gets fixes.
