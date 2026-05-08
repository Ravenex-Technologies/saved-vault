# FAQ

## General

### What does this do?

It's a personal browser for your Instagram saved posts. Upload your Instagram data export and you get fast search, custom tags, notes, year-based navigation, and a UI that doesn't refresh on you.

### Why not just use Instagram's saved posts feature?

If you've ever tried to find an old saved post by scrolling, you know why. No search, no tags, no notes, no organization tools, and the feed refreshes if you leave the app for thirty seconds.

### Is this safe?

Yes. The tool runs entirely on your machine. It doesn't authenticate to Instagram, doesn't collect data, doesn't send anything to a server. Network requests go only to Instagram's public CDN to fetch thumbnail images for posts you're viewing.

### Will Instagram ban my account?

No. The tool doesn't authenticate with your account in any way. It only reads public Open Graph metadata — the same data Instagram serves to any browser visiting a public post URL.

## Setup

### How long does setup take?

Two minutes if you have Docker. Five minutes if you have Node.js. The slow part is waiting for Instagram to email you the data export — a few hours to two days.

### Do I need a developer account?

No. No accounts of any kind. No API keys.

### Can I run this on a server for my friends?

Don't. The tool is designed to be a personal local tool. Running it as a shared service for multiple users turns it into an Instagram scraping operation, which is what we're trying to avoid. Each user runs their own.

## Using it

### Why is the first scroll slow?

Thumbnails are being fetched live from Instagram. The proxy caches them to disk so subsequent loads are instant.

### How accurate is the search?

It uses BM25, the same ranking algorithm used by Elasticsearch and Lucene. Searches captions, post hashtags, your custom tags, and your notes. Handles word forms reasonably (running matches run) and ranks by relevance.

### Why are some thumbnails missing?

The post was deleted, the account became private, the account was suspended, or Instagram changed their HTML.

### Can I see full carousels inside the app?

Not currently. Instagram's public Open Graph data only reliably exposes a single image per post — the first one — without authentication. For carousels, click "Open on Instagram" to see all images. Photo posts show a "May be a carousel" indicator in the corner as a hint.

### Can I download images or videos?

No. This is deliberate. Saved Vault is for organizing your saves, not extracting other people's content. To keep originals, request your full Instagram data export with media files included — that's the legitimate route, and the export contains your saves' media.

### Does this work with private Instagram accounts (mine)?

Yes for the import — your data export contains all your saves. Thumbnails for posts whose owners have since made their account private won't load.

### Can I export my organized library?

Not in v1.0, but it's planned. Open an Issue if you'd like this feature.

## Technical

### Why does the proxy exist?

Browsers can't fetch Instagram's pages directly because of CORS. The proxy runs locally, fetches public Open Graph metadata server-side (where CORS doesn't apply), and serves it to your browser.

### Why fetch images through the proxy?

Instagram's CDN URLs are signed and expire in hours. If we put them directly in `<img>` tags, they work for a while and break. Routing through the proxy gives the browser stable URLs.

### What's the rate limit?

The proxy makes up to 10 concurrent requests to Instagram. If Instagram returns a 429, the proxy backs off (up to 60 seconds) and retries. A heavy user can typically populate their full thumbnail cache in 5-15 minutes.

### Where is my data stored?

- Library, tags, notes, view history: your browser's IndexedDB
- Thumbnail metadata cache: `cache/thumb-cache.json` (Docker) or `thumb-cache.json` (manual install)
- Nothing else, anywhere.

### How do I back up my data?

Two things to back up:
1. The `cache/` folder (saves re-fetching)
2. Re-import your `saved_posts.json` (you'll lose tags/notes; library rebuilds)

A "backup tags and notes" feature is on the roadmap.

## Privacy

### Does this send any analytics?

No. Zero analytics, telemetry, or error reporting. The code makes exactly two kinds of network requests: to Instagram's public CDN, and to localhost.

### Can someone see my saves?

Only if they have access to your computer. Your data is in your browser and on your disk.

### Does Ravenex have access to my data?

No. Ravenex Technologies publishes the open source code; we don't operate any service that touches your data. You can read every line of the source.

## Legal

### Is it legal to use this tool?

You're accessing your own saved posts on your own machine using software you compiled yourself. Instagram's Terms of Service apply to your use of Instagram (the service). Whether reading your own saved posts via this tool counts as ToS-violating "scraping" is a question only courts could decide; to our knowledge no individual has been sued for personal use of a tool like this.

### Why isn't there a hosted version?

Hosting a service that fetches Instagram content for other users is exactly what Meta sends cease-and-desist letters about. The point of being self-hosted is keeping that risk on the user, not the publisher.

## Other

### Can I get help?

File an Issue on GitHub with what you were doing, what you expected, what happened, your browser, OS, and install method. Response time varies — this is a side project.

### Will there be a paid version?

No plans. This is a free tool from Ravenex Technologies. The best support is sharing it.

### Is there a mobile app?

The web UI is mobile-friendly. A browser extension is on the roadmap.
