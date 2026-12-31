# Security

Please report security problems privately, through [GitHub's private reporting form](https://github.com/enumura1/unused-libs/security/advisories/new), not in a public issue. If the form is not available, open an issue that only asks for a private contact.

What this tool promises:

- It parses library code and never runs it.
- It downloads only from a [fixed list of public CDNs](src/loader.ts) and hosts you pass with `--allow-host`. Redirects are held to the same list.
- It never changes the files it scans.

A way around any of these is a security problem. Only the latest version gets fixes.
