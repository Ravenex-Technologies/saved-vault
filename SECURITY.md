# Security

## Reporting a vulnerability

If you find a security issue, please email jasmeet@ravenex.in rather than opening a public Issue. Include:
- A description of the issue
- Steps to reproduce
- Affected version(s)

We'll respond within a few days. There's no bounty programme, this is a free tool; but contributors are credited in the release notes for any verified report.

## Threat model

Saved Vault is a single-user tool that runs locally. Some context for what that means:

**In scope:**
- Bugs that allow code execution, data exfiltration, or unauthorized access to the user's local machine
- Bugs that let a malicious local network user use the proxy to attack arbitrary internet hosts (SSRF)
- Bugs in the export parser that can be triggered by a maliciously crafted `saved_posts.json`

**Out of scope:**
- Anyone with shell access to your machine can read your data. That's expected.
- Anyone who can write to your IndexedDB can corrupt your tags and notes. That's expected.
- The tool depends on Instagram's public website being accessible. If they change their HTML, things break — that's not a security issue.

## Defenses in place

- **Proxy binds to 127.0.0.1 by default** outside Docker, so it's not reachable from your LAN.
- **CORS restricted to localhost origins** — random websites can't hit the proxy from your browser.
- **Image proxy whitelist** — the `/img` endpoint only fetches URLs whose hostname ends in `.cdninstagram.com` or `.fbcdn.net`, and only proxies image content types. This blocks SSRF.
- **Shortcode validation** — only alphanumeric/`-`/`_` accepted, preventing path injection into the upstream URL.
- **Request timeouts** — both directions, prevents resource exhaustion.
- **Strict content type filtering** — proxied responses must declare an image MIME type.

## What we deliberately don't do

- **No persistent server-side state about you.** The cache stores thumbnail URLs and authors that are already public. There's no login, no session, no user identifier.
- **No analytics, telemetry, or error reporting.** You can verify this in the source.
- **No automated requests to Instagram on your behalf.** All proxy fetches happen only when the frontend explicitly asks for a specific shortcode.

## Updating

Pull the latest from the main branch periodically:

```bash
git pull
docker compose build --no-cache
docker compose up
```

Releases are tagged with semver (`v1.0.0`, `v1.1.0`, etc). Subscribe to releases on GitHub to get notified.
