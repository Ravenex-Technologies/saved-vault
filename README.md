# Saved Vault

> A self-hosted browser for your Instagram saved posts. Search, tag, and organize your saves locally.

<p align="center">
  <img src="docs/screenshot.png" alt="Saved Vault screenshot" width="80%">
</p>

## Why this exists

Instagram's saved posts feature is great until you actually try to use it. Scroll deep into your saves to find that recipe from two years ago, get a notification, app refreshes, you're back at the top. Want to search? You can't. Want to organize with tags or notes? You can't. Want to know what you've already viewed? You can't.

Saved Vault is a personal tool that fixes this. Import your Instagram data export and you get a fast, searchable, organizable home for everything you've ever saved.

## Features

- **Persistent state** — scroll position, view history, tags, and notes all survive refreshes
- **Smart search** — BM25-ranked across captions, hashtags, and your own notes
- **Real thumbnails** — local proxy fetches preview images so you can browse visually
- **Year navigation** — jump to any point in your save history
- **Hashtag browser** — every hashtag you've saved, sorted by frequency
- **Multi-filter** — combine type, year, hashtag, "has notes", and "has tags"
- **Custom tags and notes** — your own organization layer
- **Mobile-friendly** — responsive UI works on phones
- **Runs locally** — your data never leaves your machine

## Quick start (Docker)

```bash
git clone https://github.com/Ravenex-Technologies/saved-vault.git
cd saved-vault
docker compose up
```

Open http://localhost:5173.

## Quick start (without Docker)

```bash
git clone https://github.com/Ravenex-Technologies/saved-vault.git
cd saved-vault
npm install
npm start
```

Open http://localhost:5173. Requires Node.js 18+.

## Getting your Instagram data

1. Open Instagram
2. **Settings and activity** → **Accounts Center** → **Your information and permissions** → **Export your information**
3. **Download or transfer information** → pick your account
4. **Some of your information** → select **Saved**
5. **Download to device**, **All time**, format **JSON**

Instagram emails the download link within a few hours (sometimes up to 48). The link expires after 4 days. Inside the zip, the file you need is at `your_instagram_activity/saved/saved_posts.json`.

## How it works

Saved Vault has two parts:

**Frontend** — runs in your browser, parses the JSON, builds a local search index, stores tags and notes in IndexedDB.

**Proxy** — a small local server that fetches public Open Graph metadata from Instagram so the frontend can render thumbnails. Fetches are cached to disk so subsequent loads are instant.

Both run on your machine. Nothing is sent to Ravenex or any third party.

## Important notes

**This is a personal tool.** It does not collect, transmit, or store your data anywhere outside your computer. There is no hosted version of this service.

**It depends on Instagram's public website remaining accessible.** Instagram occasionally changes their HTML, which may temporarily break thumbnail fetching. The core functionality (browsing, searching, tagging) keeps working without thumbnails.

**Use is at your discretion.** Instagram's Terms of Service apply to your use of Instagram. This tool reads public Open Graph data from URLs you've already saved — no authentication, no posting, no actions on your account.

## What's intentionally not included

- **No download button.** Saved Vault is for organizing your saves, not for extracting other people's content. To keep originals, use Instagram's full data export — it includes the media files you have rights to.
- **No syncing actions back to Instagram.** No like, unsave, or comment. Automated actions on your account would risk getting it flagged.
- **No multi-user mode.** This is a tool you run for yourself.
- **No video or audio playback.** Click a video and it opens on Instagram, where playback respects creators' analytics and Meta's music licensing.

## Tech stack

- React 18 + Vite for the frontend
- Express for the local proxy
- Tailwind CSS for styling
- IndexedDB for local persistence
- BM25 search built in plain JS
- Virtualized scrolling for tens of thousands of posts

## Development

```bash
npm install
node proxy.js     # terminal 1
npm run dev       # terminal 2
```

Or `npm start` to run both at once.

The proxy writes to `thumb-cache.json` in the project root (or `cache/` in Docker). Delete it to force a fresh fetch.

## FAQ

**Why is the first scroll slow?** Thumbnails are being fetched live from Instagram. The proxy caches them to disk; subsequent loads are instant.

**Why are some thumbnails missing?** The post was deleted, the account was made private, the account was suspended, or Instagram changed something on their end.

**Can I see full carousels inside the app?** Not currently — Instagram only reliably exposes a single thumbnail per post in their public Open Graph data. Click "Open on Instagram" to see all images. There's a "May be a carousel" indicator on photo posts as a hint.

**Can I share my library with others?** No. The whole point is that it's personal and local.

**Will Instagram ban my account?** This tool doesn't authenticate to Instagram or do anything tied to your account. There's no realistic risk.

See [docs/FAQ.md](docs/FAQ.md) for more.

## Contributing

Issues and pull requests welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). This is a side project — response times vary.

## License

MIT — see [LICENSE](LICENSE).

## Built by

Built and maintained by [Ravenex Technologies](https://ravenex.in).

A free tool from our [tools page](https://ravenex.in/tools).

---

If you find this useful, the best thing you can do is share it with someone else who'd benefit.
