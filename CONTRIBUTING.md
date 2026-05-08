# Contributing

Thanks for considering a contribution. A few things to know:

## Before you start

This project is a personal tool maintained on the side. Response times to issues and PRs vary. That's the nature of free OSS, kindly be patient.

## Scope

Saved Vault deliberately stays small. Features that fit:
- Better search, filtering, sorting
- Better organization (folders, tag hierarchies, bulk actions)
- Better post detail experience
- Performance improvements
- Bug fixes
- Documentation improvements

Features that **don't fit**:
- Anything that authenticates to Instagram (this puts users' accounts at risk)
- Anything that turns this into a multi-user hosted service
- Anything that automates posting/commenting/liking on Instagram
- Importing from Instagram's live API (we use the data export only — that's deliberate)

If you're not sure whether your idea fits, open an Issue first.

## How to contribute

### Reporting bugs

Open an Issue with:
- What you were doing
- What you expected
- What happened
- Your environment (OS, browser, Docker or manual install)
- Console errors if any

### Proposing features

Open an Issue describing:
- The problem you're solving (not the solution you've designed)
- Who would use it
- How it interacts with existing features

I'll respond with thoughts before you start building. This saves you from writing code I won't merge.

### Writing code

```bash
# Fork the repo, then:
git clone https://github.com/YOUR_FORK/saved-vault.git
cd saved-vault
npm install
npm start
```

Make your changes, test them, then open a PR.

### Style notes

- Match the surrounding code style. The project uses no formal linter setup; just be consistent with what's there.
- Comments are encouraged where the architecture is non-obvious. They're discouraged for code that's self-explanatory.
- Keep PRs focused. One feature or one fix per PR. Easier to review and merge.
- If you change behavior, update the README and FAQ.

## Architecture

See the README for the high-level architecture. The codebase is intentionally simple:

```
proxy.js              — the thumbnail fetcher
src/SavedVault.jsx    — the entire frontend in one file
src/main.jsx          — entry point
```

Yes, the frontend is one big file. That's deliberate for now — it's small enough that one file is easier to navigate than a folder of small files. If it grows past ~2000 lines, we'll split it.

## Code of conduct

Be kind. Assume good intent. We're all here trying to make a useful thing.

## License

By contributing, you agree your contributions will be licensed under the MIT License.
