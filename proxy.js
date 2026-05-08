/*
 * Saved Vault — local thumbnail proxy
 *
 * Fetches public Open Graph metadata from Instagram post URLs so the frontend
 * can render thumbnails. Runs locally; nothing is shared with Ravenex or any
 * third party. Cache lives next to the proxy as thumb-cache.json.
 *
 * Project:  https://github.com/Ravenex-Technologies/saved-vault
 * Built by: Ravenex Technologies — https://ravenex.in
 * License:  MIT
 */

import express from 'express';
import cors from 'cors';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- config -----------------------------------------------------------------

const PORT = parseInt(process.env.PORT || '3001', 10);
const CACHE_DIR = process.env.CACHE_DIR || __dirname;
const CACHE_FILE = path.join(CACHE_DIR, 'thumb-cache.json');
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;       // 7 days
const FAIL_TTL_MS = 1000 * 60 * 60;                 // re-try failed lookups after an hour
const CONCURRENCY = parseInt(process.env.CONCURRENCY || '10', 10);
const REQUEST_TIMEOUT_MS = 10_000;

// IG shortcodes are short alphanumeric + underscore + hyphen. Keep this strict
// — it's the input we hand to the URL, so we don't want anything weird in there.
const SHORTCODE_RE = /^[A-Za-z0-9_-]{5,30}$/;

// Realistic UA — IG returns a stripped page to bare requests. This isn't an
// attempt to evade detection, it's just the minimum to get the og: tags back.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

// --- app setup --------------------------------------------------------------

const app = express();

// Only allow same-host browsers to talk to us. The frontend running at :5173
// counts; random external pages do not.
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // allow curl, server-side, no-origin
    try {
      const u = new URL(origin);
      const ok = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
      cb(null, ok);
    } catch {
      cb(null, false);
    }
  },
}));

// Tiny request log so users can see when something's stuck
app.use((req, _res, next) => {
  if (req.path !== '/status') console.log(`${req.method} ${req.path}`);
  next();
});

// --- persistent cache -------------------------------------------------------

const cache = new Map();   // shortcode -> { data, fetchedAt }
let dirty = false;
let saveTimer = null;

async function loadCache() {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const raw = await fs.readFile(CACHE_FILE, 'utf-8');
    for (const [k, v] of Object.entries(JSON.parse(raw))) cache.set(k, v);
    console.log(`cache: loaded ${cache.size} entries from ${CACHE_FILE}`);
  } catch {
    console.log(`cache: starting fresh`);
  }
}

async function saveCache() {
  if (!dirty) return;
  dirty = false;
  try {
    const obj = Object.fromEntries(cache);
    await fs.writeFile(CACHE_FILE, JSON.stringify(obj));
  } catch (e) {
    console.error('cache write failed:', e.message);
  }
}

// Debounce writes — we only flush every 5s instead of on every cache update.
function markDirty() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveCache(); }, 5000);
}

// --- request limiting -------------------------------------------------------

// We use a small semaphore + adaptive backoff. If IG starts returning 429s we
// pause briefly so we don't get our IP blocked entirely.
let inFlight = 0;
const waiters = [];
let consecutive429s = 0;
let backoffUntil = 0;

function acquire() {
  return new Promise((resolve) => {
    const tryAcquire = () => {
      if (inFlight < CONCURRENCY && Date.now() >= backoffUntil) {
        inFlight++;
        resolve();
      } else {
        waiters.push(tryAcquire);
      }
    };
    tryAcquire();
  });
}

function release() {
  inFlight--;
  const next = waiters.shift();
  if (next) setTimeout(next, 50); // small spacing between launches
}

// --- the actual fetcher -----------------------------------------------------

const decodeEntities = (s) => s
  ? s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  : s;

// Pull an og: meta tag value out of HTML. IG always sets these; they're our
// only reliable signal these days.
function readOg(html, prop) {
  const re = new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i');
  const m = html.match(re);
  return m ? decodeEntities(m[1]) : null;
}

async function scrapePost(shortcode, type) {
  const url = `https://www.instagram.com/${type}/${shortcode}/`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) {
    consecutive429s++;
    backoffUntil = Date.now() + Math.min(60_000, 2_000 * consecutive429s);
    throw new Error('rate-limited');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  consecutive429s = 0;

  const html = await res.text();
  const thumbnail = readOg(html, 'og:image');
  if (!thumbnail) throw new Error('no og:image — post likely private or deleted');

  const title = readOg(html, 'og:title');
  const desc = readOg(html, 'og:description');
  const video = readOg(html, 'og:video');
  const author = (title?.match(/@([\w.]+)/) || desc?.match(/@([\w.]+)/) || [])[1] || null;

  // IG marks carousel posts in the og:description with a count, e.g.
  //   "1,234 likes, 56 comments — @user on October 1, 2024: ..."
  // For carousels they sometimes (not always) include "X images" or similar.
  // The structured signal we *can* trust is og:type — "video" vs not.
  // For carousel detection we have to rely on a hint: og:title sometimes says
  //   "@user shared a post on Instagram • Photos by @user"
  // but in practice we can't reliably tell from public data alone. So we just
  // mark whether this is a video post and let the caller surface a
  // "view more on Instagram" link if there might be more to see.
  const isVideo = !!video;

  return { thumbnail, author, isVideo, title, description: desc };
}

// --- endpoints --------------------------------------------------------------

const inflightFetches = new Map(); // de-dupe concurrent requests for the same shortcode

app.get('/thumb/:shortcode', async (req, res) => {
  const { shortcode } = req.params;
  if (!SHORTCODE_RE.test(shortcode)) {
    return res.status(400).json({ error: 'invalid shortcode' });
  }

  // type comes from the frontend and only ever takes 3 values.
  const type = req.query.type === 'reel' ? 'reel' : req.query.type === 'tv' ? 'tv' : 'p';

  // Cache check
  const hit = cache.get(shortcode);
  if (hit) {
    const age = Date.now() - hit.fetchedAt;
    const ttl = hit.data.available ? CACHE_TTL_MS : FAIL_TTL_MS;
    if (age < ttl) return res.json({ ...hit.data, cached: true });
  }

  // Already in flight? Wait for that one.
  if (inflightFetches.has(shortcode)) {
    try {
      return res.json(await inflightFetches.get(shortcode));
    } catch (e) {
      return res.json({ available: false, error: e.message });
    }
  }

  const work = (async () => {
    await acquire();
    try {
      const meta = await scrapePost(shortcode, type);
      const data = { ...meta, available: true };
      cache.set(shortcode, { data, fetchedAt: Date.now() });
      markDirty();
      return data;
    } catch (err) {
      const data = { available: false, error: err.message };
      cache.set(shortcode, { data, fetchedAt: Date.now() });
      markDirty();
      return data;
    } finally {
      release();
      inflightFetches.delete(shortcode);
    }
  })();
  inflightFetches.set(shortcode, work);

  res.json(await work);
});

// Image byte proxy. IG CDN URLs are signed and expire fast (a few hours), so
// the frontend can't put them directly in <img src> on a re-load. Routing
// through here means the URL the browser sees is stable.
//
// We strictly require the upstream URL to be on IG's CDN — without this check,
// this endpoint could be used to fetch arbitrary URLs and proxy them, which
// would be a tasty SSRF target.
app.get('/img', async (req, res) => {
  const { url } = req.query;
  if (typeof url !== 'string' || url.length > 2048) {
    return res.status(400).send('bad url');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return res.status(400).send('bad url');
  }
  // Whitelist by host suffix, not substring. This is the SSRF-relevant check.
  const host = parsed.hostname;
  const okHost = host.endsWith('.cdninstagram.com') || host.endsWith('.fbcdn.net');
  if (!okHost || parsed.protocol !== 'https:') {
    return res.status(400).send('host not allowed');
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const upstream = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: ctrl.signal,
    });
    if (!upstream.ok) return res.status(upstream.status).send('upstream error');
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    // Only allow image content types through, so this can't be repurposed as
    // a generic file proxy.
    if (!ct.startsWith('image/')) return res.status(400).send('not an image');
    res.set('Content-Type', ct);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    res.status(502).send(err.message);
  } finally {
    clearTimeout(timer);
  }
});

app.get('/status', (_req, res) => {
  res.json({
    cached: cache.size,
    inFlight,
    waiting: waiters.length,
    backoffMs: Math.max(0, backoffUntil - Date.now()),
  });
});

app.get('/', (_req, res) => res.json({
  name: 'saved-vault-proxy',
  vendor: 'Ravenex Technologies',
  source: 'https://github.com/Ravenex-Technologies/saved-vault',
}));

// --- lifecycle --------------------------------------------------------------

await loadCache();

async function shutdown() {
  console.log('\nshutting down — flushing cache');
  if (saveTimer) clearTimeout(saveTimer);
  dirty = true;
  await saveCache();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Bind explicitly to localhost. Don't ever serve this proxy on 0.0.0.0 — it
// would let anyone on the LAN scrape Instagram through your IP.
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log('');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Saved Vault is ready');
  console.log('  Open http://localhost:5173 in your browser');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('');
  console.log(`  proxy: port ${PORT} · concurrency ${CONCURRENCY} · cache ${CACHE_FILE}`);
  console.log('');
});
