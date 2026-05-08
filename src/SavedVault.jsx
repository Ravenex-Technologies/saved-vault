/*
 * Saved Vault — frontend
 *
 * A self-hosted browser for your Instagram saved posts. Parses the JSON from
 * Instagram's data export, renders it with search, tags, and notes. Fetches
 * thumbnails through a small local proxy.
 *
 * Project:  https://github.com/Ravenex-Technologies/saved-vault
 * Built by: Ravenex Technologies — https://ravenex.in
 * License:  MIT
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Upload, Search, Bookmark, ExternalLink, Plus, X, ChevronRight,
  Play, Film, Image as ImageIcon, FileJson, Download, Grid3x3,
  CheckCircle2, AlertCircle, Calendar, Hash, Filter, StickyNote,
  Tag as TagIcon, Menu, Layers, Trash2,
} from 'lucide-react';

// --- config -----------------------------------------------------------------

const PROXY_URL = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_PROXY_URL) || 'http://localhost:3001';
const DB_NAME = 'saved-vault';
const DB_VERSION = 1;

// --- IndexedDB tiny wrapper -------------------------------------------------
// We only need get/put/clear on two object stores. Not worth pulling in `idb`.

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('library')) db.createObjectStore('library');
      if (!db.objectStoreNames.contains('userdata')) db.createObjectStore('userdata');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(store, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store).objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function dbPut(store, key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbClear(store) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- export parser ----------------------------------------------------------

// IG's data export double-encodes UTF-8 as Latin-1 (the captions look like
// "Ã¨" instead of "è"). This unmangles them.
function fixEncoding(str) {
  if (!str) return '';
  try {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return str;
  }
}

function extractShortcode(url) {
  const m = url.match(/\/(?:p|reel|tv)\/([^/?]+)/);
  return m ? m[1] : null;
}

function detectType(url) {
  if (url.includes('/reel/')) return 'reel';
  if (url.includes('/tv/')) return 'tv';
  return 'post';
}

function readField(lvs, name) {
  const lv = lvs.find((x) => x.label === name);
  return lv ? fixEncoding(lv.value || '') : '';
}

function readHashtags(lvs) {
  const tags = [];
  for (const lv of lvs) {
    if (!Array.isArray(lv.dict)) continue;
    for (const item of lv.dict) {
      if (!item.dict) continue;
      const n = item.dict.find((x) => x.label === 'Name');
      if (n?.value) tags.push(n.value.toLowerCase());
    }
  }
  return tags;
}

// Deterministic colour from the shortcode — keeps the placeholder grid varied
// without needing to fetch anything.
function hueFor(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}

function parseExport(raw) {
  const out = [];
  for (const r of raw) {
    const lvs = r.label_values || [];
    const url = readField(lvs, 'URL');
    if (!url) continue;
    const sc = extractShortcode(url);
    if (!sc) continue;
    out.push({
      id: sc,
      shortcode: sc,
      url,
      type: detectType(url),
      caption: readField(lvs, 'Caption'),
      hashtags: readHashtags(lvs),
      savedAt: r.timestamp * 1000,
      hue: hueFor(sc),
    });
  }
  return out;
}

function groupYears(posts) {
  const g = {};
  for (const p of posts) {
    const y = new Date(p.savedAt).getFullYear();
    if (!g[y]) g[y] = { id: `year_${y}`, year: y, count: 0 };
    g[y].count++;
  }
  return Object.values(g).sort((a, b) => b.year - a.year);
}

function indexHashtags(posts) {
  const idx = new Map();
  for (const p of posts) {
    for (const h of p.hashtags) idx.set(h, (idx.get(h) || 0) + 1);
  }
  return [...idx.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

// --- BM25 search ------------------------------------------------------------
// Simple in-memory BM25 over the posts. Plenty fast for ~50K docs.

const STOP = new Set('a an and are as at be but by for from has have he her his i in is it its of on or our she that the their them they this to was we were will with you your'.split(' '));

function tokens(text) {
  if (!text) return [];
  return text.toLowerCase()
    .replace(/[^\p{L}\p{N}\s#@]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

class BM25 {
  constructor() {
    this.docs = [];
    this.df = new Map();
    this.avgLen = 0;
    this.k1 = 1.5;
    this.b = 0.75;
  }
  add(id, text) {
    const t = tokens(text);
    if (t.length === 0) return;
    this.docs.push({ id, tokens: t, length: t.length });
    const seen = new Set();
    for (const w of t) {
      if (seen.has(w)) continue;
      seen.add(w);
      this.df.set(w, (this.df.get(w) || 0) + 1);
    }
  }
  build() {
    if (!this.docs.length) return;
    let total = 0;
    for (const d of this.docs) total += d.length;
    this.avgLen = total / this.docs.length;
  }
  search(query, limit = 500) {
    const q = tokens(query);
    if (!q.length) return [];
    const N = this.docs.length;
    const scores = new Map();
    for (const term of q) {
      const df = this.df.get(term) || 0;
      if (!df) continue;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (const doc of this.docs) {
        let tf = 0;
        for (const w of doc.tokens) if (w === term) tf++;
        if (!tf) continue;
        const norm = tf * (this.k1 + 1) / (tf + this.k1 * (1 - this.b + this.b * (doc.length / this.avgLen)));
        scores.set(doc.id, (scores.get(doc.id) || 0) + idf * norm);
      }
    }
    return [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
  }
}

function buildIndex(posts) {
  const idx = new BM25();
  for (const p of posts) {
    idx.add(p.id, `${p.caption} ${p.hashtags.join(' ')} ${p.shortcode}`);
  }
  idx.build();
  return idx;
}

// --- thumbnail fetch / cache ------------------------------------------------
// Module-level state — shared across all SmartTile instances. A given
// shortcode is fetched at most once per session.

const thumbCache = new Map();      // shortcode -> meta | 'pending'
const thumbSubs = new Map();       // shortcode -> Set<callback>

function notifyThumb(shortcode, data) {
  const subs = thumbSubs.get(shortcode);
  if (subs) for (const cb of subs) cb(data);
}

function subscribeThumb(shortcode, cb) {
  if (!thumbSubs.has(shortcode)) thumbSubs.set(shortcode, new Set());
  thumbSubs.get(shortcode).add(cb);
  return () => thumbSubs.get(shortcode)?.delete(cb);
}

// Browser-side queue. Caps the number of in-flight fetches the frontend will
// hold open at a time. Sits on top of the proxy's own concurrency limit.
let activeFetches = 0;
const pendingFetches = [];
const FRONTEND_CONCURRENCY = 8;

async function doFetch(shortcode, type) {
  const t = type === 'reel' ? 'reel' : type === 'tv' ? 'tv' : 'p';
  try {
    const res = await fetch(`${PROXY_URL}/thumb/${shortcode}?type=${t}`);
    const data = await res.json();
    thumbCache.set(shortcode, data);
    notifyThumb(shortcode, data);
    return data;
  } catch (err) {
    const failed = { available: false, error: err.message };
    thumbCache.set(shortcode, failed);
    notifyThumb(shortcode, failed);
    return failed;
  }
}

function drain() {
  while (activeFetches < FRONTEND_CONCURRENCY && pendingFetches.length) {
    const job = pendingFetches.shift();
    activeFetches++;
    doFetch(job.shortcode, job.type)
      .then(job.resolve)
      .finally(() => { activeFetches--; drain(); });
  }
}

function requestThumb(shortcode, type, priority = false) {
  const c = thumbCache.get(shortcode);
  if (c && c !== 'pending') return Promise.resolve(c);
  if (c === 'pending') return null;
  thumbCache.set(shortcode, 'pending');
  return new Promise((resolve) => {
    const job = { shortcode, type, resolve };
    if (priority) pendingFetches.unshift(job);
    else pendingFetches.push(job);
    drain();
  });
}

// Called when the user changes views — drops queued fetches that may no longer
// be visible. In-flight fetches are left alone (they'll complete normally).
function clearPendingFetches() {
  for (const job of pendingFetches) {
    if (thumbCache.get(job.shortcode) === 'pending') {
      thumbCache.delete(job.shortcode);
    }
    job.resolve({ available: false, cancelled: true });
  }
  pendingFetches.length = 0;
}

const proxiedImg = (url) => `${PROXY_URL}/img?url=${encodeURIComponent(url)}`;

// --- Instagram deep linking -------------------------------------------------

// On mobile, try the IG app first; on desktop, just open in a new tab.
// `instagram://` is undocumented but it accepts the same path structure as
// the web URL, and if the app isn't installed we fall back to the web URL.
function openInstagram(post, e) {
  if (e) e.preventDefault();
  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  if (!isMobile) {
    window.open(post.url, '_blank', 'noopener,noreferrer');
    return;
  }
  const deep = post.url.replace('https://www.instagram.com/', 'instagram://');
  let bailed = false;
  const onVis = () => { if (document.hidden) bailed = true; };
  document.addEventListener('visibilitychange', onVis);
  window.location.href = deep;
  setTimeout(() => {
    document.removeEventListener('visibilitychange', onVis);
    if (!bailed && !document.hidden) window.open(post.url, '_blank', 'noopener,noreferrer');
  }, 1200);
}

// --- SmartTile --------------------------------------------------------------
// The thumbnail in the grid. Starts as a coloured placeholder; upgrades to the
// real image once the proxy returns data. Uses IntersectionObserver so we only
// fetch thumbnails for tiles the user can actually see.

function SmartTile({ post }) {
  const initial = thumbCache.get(post.shortcode);
  const [meta, setMeta] = useState(initial && initial !== 'pending' ? initial : null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
    const cur = thumbCache.get(post.shortcode);
    if (cur && cur !== 'pending') { setMeta(cur); return; }
    setMeta(null);

    let cancelled = false;
    const onUpdate = (data) => { if (!cancelled) setMeta(data); };
    const unsub = subscribeThumb(post.shortcode, onUpdate);

    // Fetch when this tile scrolls into view (with 400px headroom so we have
    // time to load before the user actually reaches it).
    const el = ref.current;
    if (!el) return () => { cancelled = true; unsub(); };

    let triggered = false;
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !triggered) {
        triggered = true;
        requestThumb(post.shortcode, post.type, true);
        obs.disconnect();
      }
    }, { rootMargin: '400px' });
    obs.observe(el);

    return () => { cancelled = true; unsub(); obs.disconnect(); };
  }, [post.shortcode, post.type]);

  const showImg = meta?.thumbnail && !imgError;
  const Icon = post.type === 'reel' || post.type === 'tv' ? Film : ImageIcon;

  return (
    <div
      ref={ref}
      className="relative w-full h-full overflow-hidden"
      style={{
        background: `linear-gradient(135deg, hsl(${post.hue}, 38%, 72%) 0%, hsl(${(post.hue + 40) % 360}, 32%, 58%) 100%)`,
      }}
    >
      {showImg && (
        <img
          src={proxiedImg(meta.thumbnail)}
          alt=""
          loading="lazy"
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgError(true)}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${imgLoaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {!imgLoaded && (
        <>
          <div className="absolute inset-0 flex items-center justify-center">
            <Icon size={26} className="text-white/40" strokeWidth={1.5} />
          </div>
          <div className="absolute bottom-1.5 left-1.5 right-1.5 text-[9px] font-mono text-white/60 truncate">
            {post.shortcode}
          </div>
        </>
      )}
    </div>
  );
}

// --- ImportFlow -------------------------------------------------------------

function ImportFlow({ onImport, onClose, hasExisting }) {
  const [stage, setStage] = useState('intro');
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('reading file');
  const [error, setError] = useState(null);
  const [count, setCount] = useState(0);
  const fileRef = useRef(null);

  async function handleFile(file) {
    if (!file) return;
    setStage('processing');
    setError(null);
    try {
      setProgress(5); setProgressLabel('reading file');
      await new Promise((r) => setTimeout(r, 50));

      const text = await file.text();
      setProgress(35); setProgressLabel('parsing JSON');
      await new Promise((r) => setTimeout(r, 50));

      const raw = JSON.parse(text);
      if (!Array.isArray(raw)) throw new Error('Expected a JSON array of posts');

      setProgress(55); setProgressLabel(`processing ${raw.length.toLocaleString()} posts`);
      await new Promise((r) => setTimeout(r, 50));

      const posts = parseExport(raw);
      setCount(posts.length);

      setProgress(75); setProgressLabel('building search index');
      await new Promise((r) => setTimeout(r, 50));
      const searchIdx = buildIndex(posts);

      setProgress(88); setProgressLabel('indexing hashtags');
      await new Promise((r) => setTimeout(r, 50));
      const years = groupYears(posts);
      const hashtags = indexHashtags(posts);

      setProgress(96); setProgressLabel('saving locally');
      await dbPut('library', 'data', { posts, years, hashtags, importedAt: Date.now() });
      setProgress(100);
      await new Promise((r) => setTimeout(r, 200));

      setStage('done');
      setTimeout(() => onImport({ posts, years, hashtags, searchIdx, importedAt: Date.now() }), 700);
    } catch (e) {
      console.error(e);
      setError(e.message || 'Could not parse file');
      setStage('error');
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/85 backdrop-blur-sm p-4">
      <div className="bg-stone-50 max-w-xl w-full rounded-3xl overflow-hidden border border-stone-200 shadow-2xl">
        <div className="flex justify-between items-center px-8 pt-7">
          <div className="flex items-center gap-2">
            <FileJson size={16} className="text-stone-700" />
            <span className="text-[10px] uppercase tracking-[0.25em] text-stone-500 font-medium">
              {hasExisting ? 'Re-import' : 'Import'}
            </span>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-900 transition-colors">
            <X size={20} />
          </button>
        </div>

        {stage === 'intro' && (
          <div className="px-8 pb-8 pt-5">
            <h2 className="font-serif text-3xl text-stone-900 mb-3 leading-[1.1] tracking-tight">
              {hasExisting ? 'Sync your latest saves.' : 'Bring your saves home.'}
            </h2>
            <p className="text-stone-600 leading-relaxed mb-6 text-[15px]">
              Drop your <span className="font-mono text-stone-800 text-sm">saved_posts.json</span> from
              Instagram's data export. Parsed locally — nothing leaves your browser.
            </p>
            <button
              onClick={() => fileRef.current?.click()}
              className="w-full border-2 border-dashed border-stone-300 hover:border-stone-900 hover:bg-stone-100 transition-all rounded-2xl p-8 group"
            >
              <Upload size={26} className="mx-auto text-stone-400 group-hover:text-stone-900 transition-colors mb-2" strokeWidth={1.5} />
              <div className="text-stone-700 font-medium text-sm">Drop saved_posts.json here</div>
              <div className="text-stone-500 text-xs mt-1">From your Instagram data export</div>
            </button>
            <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            <div className="mt-5 text-xs text-stone-500 leading-relaxed">
              <span className="font-medium text-stone-700">File location:</span>{' '}
              <span className="font-mono">your_instagram_activity/saved/saved_posts.json</span>
            </div>
          </div>
        )}

        {stage === 'processing' && (
          <div className="px-8 pb-10 pt-5">
            <h2 className="font-serif text-3xl text-stone-900 mb-2 tracking-tight">Reading your saves…</h2>
            <p className="text-stone-600 mb-8 text-[15px]">
              {count > 0 ? `${count.toLocaleString()} posts found` : 'Processing your file'}
            </p>
            <div className="h-[3px] bg-stone-200 rounded-full overflow-hidden mb-3">
              <div className="h-full bg-stone-900 transition-all duration-150" style={{ width: `${progress}%` }} />
            </div>
            <div className="flex justify-between text-xs text-stone-500 font-mono">
              <span>{String(progress).padStart(3, '0')}%</span>
              <span>{progressLabel}</span>
            </div>
          </div>
        )}

        {stage === 'done' && (
          <div className="px-8 pb-12 pt-8 text-center">
            <CheckCircle2 size={36} className="mx-auto text-emerald-600 mb-4" strokeWidth={1.5} />
            <h2 className="font-serif text-3xl text-stone-900 mb-2 tracking-tight">Library ready.</h2>
            <p className="text-stone-600 text-[15px]">{count.toLocaleString()} posts imported.</p>
          </div>
        )}

        {stage === 'error' && (
          <div className="px-8 pb-10 pt-5">
            <AlertCircle size={32} className="text-rose-600 mb-3" strokeWidth={1.5} />
            <h2 className="font-serif text-3xl text-stone-900 mb-2 tracking-tight">Couldn't parse that file.</h2>
            <p className="text-stone-600 text-[14px] mb-4">{error}</p>
            <button onClick={() => setStage('intro')} className="text-sm bg-stone-900 text-stone-50 px-4 py-2 rounded-lg hover:bg-stone-700 transition-colors">
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// --- VirtualGrid ------------------------------------------------------------
// Manual windowed rendering — only builds DOM for tiles in (or near) the
// viewport. Critical for libraries with tens of thousands of posts.

function VirtualGrid({ posts, viewedSet, onPostClick, scrollRef }) {
  const [columns, setColumns] = useState(5);
  const [scrollTop, setScrollTop] = useState(0);
  const [vh, setVh] = useState(800);
  const containerRef = useRef(null);
  const GAP = 6;

  // Responsive column count based on container width. The grid breakpoints
  // here are tuned empirically — wider screens get more columns.
  useEffect(() => {
    const measure = () => {
      const el = containerRef.current;
      if (!el) return;
      const w = el.clientWidth;
      let c;
      if (w < 500) c = 2;
      else if (w < 768) c = 3;
      else if (w < 1100) c = 4;
      else if (w < 1500) c = 5;
      else c = 6;
      setColumns(c);
      setVh(window.innerHeight);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // rAF-throttled scroll listener — recomputes which rows to render.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        setScrollTop(el.scrollTop);
        raf = null;
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollRef]);

  const cw = containerRef.current?.clientWidth || 1000;
  const itemSize = (cw - GAP * (columns - 1)) / columns;
  const rowHeight = itemSize + GAP;
  const totalRows = Math.ceil(posts.length / columns);
  const totalHeight = totalRows * rowHeight - GAP;
  const offsetTop = containerRef.current?.offsetTop || 0;
  const adjusted = Math.max(0, scrollTop - offsetTop);
  const startRow = Math.max(0, Math.floor(adjusted / rowHeight) - 3);
  const endRow = Math.min(totalRows, Math.ceil((adjusted + vh) / rowHeight) + 3);

  // Pre-fetch thumbnails for everything currently visible. The
  // IntersectionObserver inside SmartTile does the same thing, but doing it
  // here too makes filter switches feel instant (the new view's tiles get
  // requested before they finish mounting).
  useEffect(() => {
    const start = startRow * columns;
    const end = Math.min(posts.length, endRow * columns);
    for (let i = start; i < end; i++) {
      const p = posts[i];
      if (p && !thumbCache.has(p.shortcode)) {
        requestThumb(p.shortcode, p.type, true);
      }
    }
  }, [startRow, endRow, columns, posts]);

  const items = [];
  for (let row = startRow; row < endRow; row++) {
    for (let col = 0; col < columns; col++) {
      const idx = row * columns + col;
      if (idx >= posts.length) break;
      const post = posts[idx];
      items.push({
        post,
        x: col * (itemSize + GAP),
        y: row * rowHeight,
        size: itemSize,
      });
    }
  }

  return (
    <div ref={containerRef} className="relative w-full" style={{ height: totalHeight }}>
      {items.map(({ post, x, y, size }) => (
        <button
          key={post.id}
          onClick={() => onPostClick(post)}
          className="absolute group"
          style={{ left: x, top: y, width: size, height: size }}
        >
          <div className="relative w-full h-full overflow-hidden bg-stone-200 rounded-sm">
            <SmartTile post={post} />

            {/* Type badges in the top-right corner */}
            <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
              {post.type === 'reel' && (
                <div className="bg-black/55 backdrop-blur-md text-white text-[10px] px-1.5 py-0.5 rounded font-mono flex items-center gap-1">
                  <Film size={10} strokeWidth={2} /> Reel
                </div>
              )}
              {post.type === 'tv' && (
                <div className="bg-black/55 backdrop-blur-md text-white text-[10px] px-1.5 py-0.5 rounded font-mono flex items-center gap-1">
                  <Film size={10} strokeWidth={2} /> IGTV
                </div>
              )}
            </div>

            {/* Viewed indicator */}
            {viewedSet.has(post.id) && (
              <div className="absolute top-1.5 left-1.5 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-stone-50/90" />
            )}

            {/* Hover caption */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/0 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
            <div className="absolute bottom-0 left-0 right-0 p-2 opacity-0 group-hover:opacity-100 transition-all duration-300 translate-y-1 group-hover:translate-y-0">
              <div className="text-white/90 text-[11px] truncate leading-snug">
                {post.caption || '(no caption)'}
              </div>
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

// --- PostDetail -------------------------------------------------------------
// The modal that opens when you click a post. Shows the single best-available
// image (og:image), basic metadata, your tags, and your notes. For carousels
// or videos, a clear "View on Instagram" button does the right thing.

function PostDetail({ post, state, dispatch }) {
  const [tagInput, setTagInput] = useState('');
  const [noteDraft, setNoteDraft] = useState(state.notes[post.id] || '');
  const [tab, setTab] = useState('post');
  const [meta, setMeta] = useState(() => {
    const c = thumbCache.get(post.shortcode);
    return c && c !== 'pending' ? c : null;
  });
  const [imgLoaded, setImgLoaded] = useState(false);

  // Lock body scroll while open
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  useEffect(() => {
    if (!state.viewedPosts.includes(post.id)) {
      dispatch({ viewedPosts: [...state.viewedPosts, post.id] });
    }
    setNoteDraft(state.notes[post.id] || '');
    setImgLoaded(false);

    const cur = thumbCache.get(post.shortcode);
    if (cur && cur !== 'pending') setMeta(cur);
    requestThumb(post.shortcode, post.type, true)?.then((d) => d && setMeta(d));

    const unsub = subscribeThumb(post.shortcode, setMeta);
    return unsub;
  }, [post.id]);

  const tags = state.customTags[post.id] || [];

  function addTag() {
    const t = tagInput.trim();
    if (!t || tags.includes(t)) { setTagInput(''); return; }
    dispatch({ customTags: { ...state.customTags, [post.id]: [...tags, t] } });
    setTagInput('');
  }
  function removeTag(t) {
    dispatch({ customTags: { ...state.customTags, [post.id]: tags.filter((x) => x !== t) } });
  }
  function saveNote() {
    dispatch({ notes: { ...state.notes, [post.id]: noteDraft } });
  }
  function close() {
    dispatch({ openPostId: null });
  }

  const typeLabel = post.type === 'reel' ? 'Reel' : post.type === 'tv' ? 'IGTV' : 'Post';
  const TypeIcon = post.type === 'reel' || post.type === 'tv' ? Film : ImageIcon;
  const hasThumb = meta?.thumbnail;
  const isVideo = meta?.isVideo || post.type === 'reel' || post.type === 'tv';

  return (
    <div className="fixed inset-0 z-40 bg-stone-950/95 backdrop-blur-md overflow-y-auto">
      <div className="min-h-full flex items-start md:items-center justify-center p-0 md:p-6">
        <div className="bg-stone-50 md:rounded-2xl overflow-hidden w-full md:max-w-5xl flex flex-col md:grid md:grid-cols-[1.1fr_1fr] shadow-2xl">
          <div
            className="relative flex items-center justify-center overflow-hidden bg-black"
            style={hasThumb ? { maxHeight: '80vh' } : { aspectRatio: '1 / 1', background: `linear-gradient(135deg, hsl(${post.hue}, 38%, 62%) 0%, hsl(${(post.hue + 40) % 360}, 32%, 48%) 100%)` }}
          >
            {hasThumb ? (
              <>
                <img
                  src={proxiedImg(meta.thumbnail)}
                  alt=""
                  onLoad={() => setImgLoaded(true)}
                  className={`max-w-full max-h-[80vh] w-auto h-auto object-contain transition-opacity duration-300 ${imgLoaded ? 'opacity-100' : 'opacity-0'}`}
                />
                {!imgLoaded && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="w-8 h-8 border-2 border-white/20 border-t-white/60 rounded-full animate-spin" />
                  </div>
                )}

                {isVideo && imgLoaded && (
                  <a
                    href={post.url}
                    onClick={(e) => openInstagram(post, e)}
                    target="_blank"
                    rel="noreferrer"
                    className="absolute inset-0 flex items-center justify-center group/play"
                    aria-label="Play on Instagram"
                  >
                    <div className="w-16 h-16 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center group-hover/play:scale-110 group-hover/play:bg-white/25 transition-all shadow-xl">
                      <Play size={28} className="text-white ml-1" fill="white" />
                    </div>
                  </a>
                )}

                <div className="absolute top-3 left-3 bg-black/60 backdrop-blur-sm text-white text-[10px] uppercase tracking-[0.15em] px-2 py-1 rounded">
                  {typeLabel}
                </div>

                {!isVideo && (
                  <div className="absolute top-3 right-3 bg-black/60 backdrop-blur-sm text-white text-[10px] px-2 py-1 rounded flex items-center gap-1">
                    <Layers size={11} strokeWidth={2} /> May be a carousel
                  </div>
                )}
              </>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="absolute inset-0 opacity-20" style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)', backgroundSize: '20px 20px' }} />
                <div className="relative text-center px-8 py-16 max-w-md">
                  <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-white/15 backdrop-blur-md mb-6">
                    <TypeIcon size={36} className="text-white" strokeWidth={1.5} />
                  </div>
                  <div className="text-white/70 text-[10px] uppercase tracking-[0.25em] font-medium mb-2">{typeLabel}</div>
                  <div className="font-mono text-white/90 text-sm mb-6 break-all">{post.shortcode}</div>
                  <a
                    href={post.url}
                    onClick={(e) => openInstagram(post, e)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 bg-white text-stone-900 px-5 py-2.5 rounded-full text-sm font-medium hover:bg-stone-100 transition-colors shadow-lg"
                  >
                    Open on Instagram <ExternalLink size={14} />
                  </a>
                  <div className="mt-5 text-white/50 text-[11px] leading-relaxed">
                    {meta?.error ? 'Could not load preview — proxy may be offline or post unavailable.' : 'Loading…'}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT: metadata, tags, notes */}
          <div className="flex flex-col md:max-h-[80vh]">
            <div className="px-6 pt-5 pb-4 border-b border-stone-200 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                {meta?.author ? (
                  <>
                    <div className="font-medium text-stone-900 text-sm truncate">@{meta.author}</div>
                    <div className="text-xs text-stone-500 mt-0.5">
                      {typeLabel} · Saved {new Date(post.savedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-xs text-stone-500 uppercase tracking-[0.15em] font-medium">{typeLabel}</div>
                    <div className="text-xs text-stone-500 mt-1">
                      Saved {new Date(post.savedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  </>
                )}
              </div>
              <a
                href={post.url}
                onClick={(e) => openInstagram(post, e)}
                target="_blank"
                rel="noreferrer"
                className="text-stone-500 hover:text-stone-900 transition-colors p-2"
                aria-label="Open on Instagram"
              >
                <ExternalLink size={16} />
              </a>
              <button
  onClick={close}
  className="text-stone-500 hover:text-stone-900 transition-colors p-2"
  aria-label="Close"
>
  <X size={16} />
</button>
            </div>

            <div className="flex border-b border-stone-200">
              {[
                { id: 'post', label: 'Post' },
                { id: 'tags', label: 'Tags' },
                { id: 'notes', label: 'Notes' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`flex-1 px-4 py-3 text-xs uppercase tracking-[0.15em] font-medium transition-colors relative ${tab === t.id ? 'text-stone-900' : 'text-stone-400 hover:text-stone-600'}`}
                >
                  {t.label}
                  {tab === t.id && <div className="absolute bottom-0 left-0 right-0 h-px bg-stone-900" />}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5">
              {tab === 'post' && (
                <div className="space-y-4">
                  <p className="text-stone-800 text-[14px] leading-relaxed whitespace-pre-wrap">
                    {post.caption || <span className="text-stone-400 italic">(no caption)</span>}
                  </p>
                  {post.hashtags.length > 0 && (
                    <div className="pt-3 border-t border-stone-100">
                      <div className="text-[10px] uppercase tracking-[0.2em] text-stone-400 mb-2">Hashtags</div>
                      <div className="flex flex-wrap gap-1.5">
                        {post.hashtags.slice(0, 30).map((t) => (
                          <button
                            key={t}
                            onClick={() => dispatch({ activeHashtag: t, selectedView: 'all' })}
                            className="text-[11px] bg-stone-100 hover:bg-stone-200 text-stone-600 px-2 py-0.5 rounded-full transition-colors"
                          >
                            #{t}
                          </button>
                        ))}
                        {post.hashtags.length > 30 && (
                          <span className="text-[11px] text-stone-400 px-2 py-0.5">+{post.hashtags.length - 30}</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'tags' && (
                <div className="space-y-4">
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.2em] text-stone-400 mb-2">Your tags</div>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {tags.map((t) => (
                        <span key={t} className="text-xs bg-stone-900 text-stone-50 px-2.5 py-1 rounded-full flex items-center gap-1.5">
                          {t}
                          <button onClick={() => removeTag(t)} className="hover:text-rose-300" aria-label={`Remove tag ${t}`}>
                            <X size={10} />
                          </button>
                        </span>
                      ))}
                      {tags.length === 0 && <span className="text-xs text-stone-400 italic">No tags yet</span>}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={tagInput}
                        onChange={(e) => setTagInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && addTag()}
                        placeholder="Add a tag…"
                        className="flex-1 text-sm bg-stone-100 focus:bg-stone-50 px-3 py-2 rounded-lg outline-none"
                      />
                      <button onClick={addTag} className="bg-stone-900 text-stone-50 px-3 rounded-lg hover:bg-stone-700" aria-label="Add tag">
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'notes' && (
                <div className="space-y-3">
                  <div className="text-[10px] uppercase tracking-[0.2em] text-stone-400">Private notes</div>
                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onBlur={saveNote}
                    placeholder="Why did you save this?"
                    rows={10}
                    className="w-full text-sm bg-stone-50 border border-stone-200 focus:border-stone-400 px-4 py-3 rounded-lg outline-none resize-none leading-relaxed"
                  />
                  <div className="text-[11px] text-stone-400">Saved automatically.</div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- HashtagPanel -----------------------------------------------------------

function HashtagPanel({ hashtags, activeHashtag, onPick, onClose }) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    if (!q) return hashtags.slice(0, 200);
    const ql = q.toLowerCase();
    return hashtags.filter((h) => h.tag.includes(ql)).slice(0, 200);
  }, [q, hashtags]);

  return (
    <div className="fixed inset-0 z-40 bg-stone-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-stone-50 w-full max-w-2xl rounded-3xl overflow-hidden shadow-2xl max-h-[85vh] flex flex-col">
        <div className="px-6 pt-6 pb-4 border-b border-stone-200 flex items-start justify-between">
          <div>
            <div className="text-[10px] uppercase tracking-[0.25em] text-stone-500 mb-1.5">Hashtags</div>
            <h2 className="font-serif text-2xl text-stone-900 tracking-tight">{hashtags.length.toLocaleString()} unique tags</h2>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-900 p-1" aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <div className="px-6 py-3 border-b border-stone-100">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter hashtags…"
              className="w-full text-sm bg-stone-100 focus:bg-stone-50 pl-9 pr-3 py-2 rounded-lg outline-none"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          <div className="flex flex-wrap gap-2">
            {filtered.map((h) => (
              <button
                key={h.tag}
                onClick={() => { onPick(h.tag); onClose(); }}
                className={`px-3 py-1.5 rounded-full text-sm transition-colors flex items-center gap-2 ${activeHashtag === h.tag ? 'bg-stone-900 text-stone-50' : 'bg-stone-100 hover:bg-stone-200 text-stone-700'}`}
              >
                #{h.tag}
                <span className={`text-[10px] font-mono ${activeHashtag === h.tag ? 'text-stone-400' : 'text-stone-500'}`}>{h.count}</span>
              </button>
            ))}
            {filtered.length === 0 && <div className="text-stone-400 text-sm py-8 mx-auto">No matching hashtags</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Landing ----------------------------------------------------------------

function Landing({ onStart, loading }) {
  return (
    <div className="min-h-screen bg-stone-50 flex items-center justify-center px-6 py-12 relative overflow-hidden">
      <div className="absolute inset-0 pointer-events-none" style={{ backgroundImage: 'radial-gradient(circle, rgba(28,25,23,0.18) 1.2px, transparent 1.2px)', backgroundSize: '22px 22px' }} />
      <div className="max-w-3xl w-full relative">
        <div className="flex items-center gap-2 mb-8 md:mb-12">
          <div className="w-7 h-7 bg-stone-900 rounded-md flex items-center justify-center">
            <Bookmark size={14} className="text-stone-50" fill="currentColor" />
          </div>
          <span className="font-serif text-xl text-stone-900 tracking-tight">Saved Vault</span>
        </div>
        <h1 className="font-serif text-[2.75rem] sm:text-5xl md:text-7xl text-stone-900 leading-[0.95] tracking-tighter mb-5 md:mb-6">
          Your saves,<br />
          <span className="italic text-stone-600">finally</span> findable.
        </h1>
        <p className="text-stone-600 text-base md:text-lg leading-relaxed mb-8 md:mb-10 max-w-xl">
          A quiet home for everything you've ever saved on Instagram. Smart search, real previews,
          your tags, your notes. Pick up exactly where you left off.
        </p>
        <button
          onClick={onStart}
          disabled={loading}
          className="group bg-stone-900 text-stone-50 px-6 md:px-7 py-3.5 md:py-4 rounded-full hover:bg-stone-700 transition-all flex items-center gap-3 font-medium disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Import your saves'}
          {!loading && <ChevronRight size={18} className="group-hover:translate-x-1 transition-transform" />}
        </button>

        <div className="mt-12 text-xs text-stone-400">
          A free tool from{' '}
          <a href="https://ravenex.in" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-stone-700">
            Ravenex Technologies
          </a>
          {' · '}
          <a href="https://github.com/Ravenex-Technologies/saved-vault" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-stone-700">
            Source on GitHub
          </a>
        </div>
      </div>
    </div>
  );
}

// --- App --------------------------------------------------------------------

const initialState = {
  imported: false,
  data: null,
  searchIdx: null,
  selectedView: 'all',
  searchQuery: '',
  sortBy: 'recent',
  typeFilter: 'all',
  activeHashtag: null,
  hasNotesOnly: false,
  hasTagsOnly: false,
  customTags: {},
  notes: {},
  viewedPosts: [],
  openPostId: null,
  showImport: false,
  showHashtags: false,
  sidebarOpen: false,
};

export default function SavedVault() {
  const [state, setState] = useState(initialState);
  const [bootLoading, setBootLoading] = useState(true);
  const dispatch = useCallback((updates) => setState((p) => ({ ...p, ...updates })), []);
  const scrollRef = useRef(null);

  // Restore from IndexedDB on mount
  useEffect(() => {
    (async () => {
      try {
        const lib = await dbGet('library', 'data');
        const userdata = await dbGet('userdata', 'state');
        if (lib?.posts?.length) {
          const searchIdx = buildIndex(lib.posts);
          setState((p) => ({
            ...p,
            imported: true,
            data: lib,
            searchIdx,
            customTags: userdata?.customTags || {},
            notes: userdata?.notes || {},
            viewedPosts: userdata?.viewedPosts || [],
          }));
        }
      } catch (e) {
        console.warn('Could not restore from IndexedDB:', e);
      }
      setBootLoading(false);
    })();
  }, []);

  useEffect(() => {
    if (!state.imported) return;
    const t = setTimeout(() => {
      dbPut('userdata', 'state', {
        customTags: state.customTags,
        notes: state.notes,
        viewedPosts: state.viewedPosts,
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [state.customTags, state.notes, state.viewedPosts, state.imported]);

  const viewedSet = useMemo(() => new Set(state.viewedPosts), [state.viewedPosts]);

  const filteredPosts = useMemo(() => {
    if (!state.data) return [];
    let posts = state.data.posts;

    if (state.selectedView.startsWith('year_')) {
      const y = parseInt(state.selectedView.slice(5), 10);
      posts = posts.filter((p) => new Date(p.savedAt).getFullYear() === y);
    }

    if (state.typeFilter !== 'all') {
      posts = posts.filter((p) => p.type === state.typeFilter);
    }

    if (state.activeHashtag) {
      posts = posts.filter((p) => p.hashtags.includes(state.activeHashtag));
    }

    if (state.hasNotesOnly) {
      posts = posts.filter((p) => state.notes[p.id]?.trim());
    }
    if (state.hasTagsOnly) {
      posts = posts.filter((p) => state.customTags[p.id]?.length > 0);
    }

    if (state.searchQuery && state.searchIdx) {
      const matches = state.searchIdx.search(state.searchQuery, 2000);
      const matchSet = new Set(matches);
      const inIndex = posts.filter((p) => matchSet.has(p.id));
      const ql = state.searchQuery.toLowerCase();
      const inUserContent = posts.filter((p) => {
        if (matchSet.has(p.id)) return false;
        const tg = state.customTags[p.id] || [];
        const nt = state.notes[p.id] || '';
        return tg.some((t) => t.toLowerCase().includes(ql)) || nt.toLowerCase().includes(ql);
      });
      const rank = new Map(matches.map((id, i) => [id, i]));
      inIndex.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
      posts = [...inIndex, ...inUserContent];
    } else {
      if (state.sortBy === 'recent') posts = [...posts].sort((a, b) => b.savedAt - a.savedAt);
      else if (state.sortBy === 'oldest') posts = [...posts].sort((a, b) => a.savedAt - b.savedAt);
    }

    return posts;
  }, [
    state.data, state.searchIdx, state.selectedView, state.typeFilter,
    state.activeHashtag, state.hasNotesOnly, state.hasTagsOnly,
    state.searchQuery, state.sortBy, state.customTags, state.notes,
  ]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    clearPendingFetches();
  }, [
    state.selectedView, state.searchQuery, state.typeFilter,
    state.activeHashtag, state.hasNotesOnly, state.hasTagsOnly, state.sortBy,
  ]);

  const fontStyles = `@import url('https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;0,9..144,700;1,9..144,400&family=Inter:wght@400;500;600&display=swap');
    body { font-family: 'Inter', sans-serif; background: #fafaf9; margin: 0; }
    .font-serif { font-family: 'Fraunces', serif; font-feature-settings: 'ss01'; }
    ::-webkit-scrollbar { width: 10px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #d6d3d1; border-radius: 4px; }
    ::-webkit-scrollbar-thumb:hover { background: #a8a29e; }`;

  if (bootLoading) {
    return (
      <>
        <style>{fontStyles}</style>
        <div className="min-h-screen bg-stone-50 flex items-center justify-center">
          <div className="text-stone-400 text-sm">Loading library…</div>
        </div>
      </>
    );
  }

  if (!state.imported) {
    return (
      <>
        <style>{fontStyles}</style>
        <Landing onStart={() => dispatch({ showImport: true })} />
        {state.showImport && (
          <ImportFlow
            hasExisting={false}
            onImport={(data) => dispatch({ data, searchIdx: data.searchIdx, imported: true, showImport: false })}
            onClose={() => dispatch({ showImport: false })}
          />
        )}
      </>
    );
  }

  const openPost = state.openPostId ? state.data.posts.find((p) => p.id === state.openPostId) : null;

  let headerLabel = 'All saves';
  if (state.selectedView.startsWith('year_')) headerLabel = state.selectedView.slice(5);

  const totalCount = state.data.posts.length;
  const activeFilterCount = (state.typeFilter !== 'all' ? 1 : 0)
    + (state.activeHashtag ? 1 : 0)
    + (state.hasNotesOnly ? 1 : 0)
    + (state.hasTagsOnly ? 1 : 0);

  return (
    <>
      <style>{fontStyles}</style>
      <div className="h-screen bg-stone-50 flex overflow-hidden">

        {state.sidebarOpen && (
          <div className="md:hidden fixed inset-0 bg-stone-950/60 z-30" onClick={() => dispatch({ sidebarOpen: false })} />
        )}

        <aside
          className={`${state.sidebarOpen ? 'translate-x-0' : '-translate-x-full'} md:translate-x-0 fixed md:static z-40 md:z-auto top-0 left-0 h-full w-72 md:w-64 bg-stone-100 md:bg-stone-100/60 border-r border-stone-200 flex flex-col flex-shrink-0 transition-transform duration-300 ease-out`}
        >
          <div className="px-5 pt-6 pb-5 border-b border-stone-200 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div className="w-6 h-6 bg-stone-900 rounded flex items-center justify-center">
                  <Bookmark size={11} className="text-stone-50" fill="currentColor" />
                </div>
                <span className="font-serif text-lg text-stone-900 tracking-tight">Saved Vault</span>
              </div>
              <div className="text-[11px] text-stone-500 ml-8">{totalCount.toLocaleString()} posts</div>
            </div>
            <button onClick={() => dispatch({ sidebarOpen: false })} className="md:hidden text-stone-400 hover:text-stone-900 p-1" aria-label="Close menu">
              <X size={20} />
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
            <button
              onClick={() => dispatch({ selectedView: 'all', sidebarOpen: false })}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${state.selectedView === 'all' ? 'bg-stone-900 text-stone-50' : 'text-stone-700 hover:bg-stone-200/60'}`}
            >
              <span className="flex items-center gap-2.5"><Grid3x3 size={14} /> All saves</span>
              <span className="text-[11px] font-mono text-stone-400">{totalCount.toLocaleString()}</span>
            </button>

            <button
              onClick={() => dispatch({ showHashtags: true, sidebarOpen: false })}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm text-stone-700 hover:bg-stone-200/60 transition-colors"
            >
              <span className="flex items-center gap-2.5"><Hash size={14} /> Hashtags</span>
              <span className="text-[11px] font-mono text-stone-400">{state.data.hashtags.length.toLocaleString()}</span>
            </button>

            <div className="text-[10px] uppercase tracking-[0.2em] text-stone-400 px-3 pt-5 pb-2 font-medium">By year</div>
            {state.data.years.map((y) => (
              <button
                key={y.id}
                onClick={() => dispatch({ selectedView: y.id, sidebarOpen: false })}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${state.selectedView === y.id ? 'bg-stone-900 text-stone-50' : 'text-stone-700 hover:bg-stone-200/60'}`}
              >
                <span className="flex items-center gap-2.5"><Calendar size={13} /> {y.year}</span>
                <span className="text-[11px] font-mono text-stone-400">{y.count.toLocaleString()}</span>
              </button>
            ))}
          </nav>

          <div className="px-3 py-3 border-t border-stone-200 space-y-1">
  <button
    onClick={() => dispatch({ showImport: true, sidebarOpen: false })}
    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-stone-500 hover:bg-stone-200/60 hover:text-stone-900 transition-colors"
  >
    <Download size={13} /> Re-import
  </button>
  <button
    onClick={async () => {
      const ok = window.confirm(
        'Reset Saved Vault?\n\nThis will clear your library, tags, notes, and view history. The thumbnail cache on the proxy will be kept.\n\nThis cannot be undone.'
      );
      if (!ok) return;
      try {
        await dbClear('library');
        await dbClear('userdata');
      } catch (e) {
        console.error('Reset failed:', e);
      }
      // Hard reload — easiest way to fully reset module-level state
      // (thumbCache, search index, etc.) without writing a bunch of plumbing.
      window.location.reload();
    }}
    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-stone-500 hover:bg-rose-50 hover:text-rose-700 transition-colors"
  >
    <Trash2 size={13} /> Reset everything
  </button>
  <a
    href="https://github.com/Ravenex-Technologies/saved-vault"
    target="_blank"
    rel="noreferrer"
    className="block px-3 py-2 text-[10px] text-stone-400 hover:text-stone-700 mt-2"
  >
    Built by Ravenex Technologies →
  </a>
</div>
        </aside>

        {/* Main */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden">

          <div className="bg-stone-50/95 backdrop-blur-md border-b border-stone-200 flex-shrink-0">

            <div className="px-4 md:px-8 pt-4 md:pt-5 pb-3 flex items-center gap-3">
              <button
                onClick={() => dispatch({ sidebarOpen: true })}
                className="md:hidden text-stone-700 hover:text-stone-900 p-1 -ml-1"
                aria-label="Open menu"
              >
                <Menu size={22} />
              </button>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-3">
                  <h1 className="font-serif text-2xl md:text-3xl text-stone-900 tracking-tight truncate">{headerLabel}</h1>
                  <span className="text-stone-400 text-sm font-mono">{filteredPosts.length.toLocaleString()}</span>
                </div>
              </div>
            </div>

            <div className="px-4 md:px-8 pb-4 flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none" />
                <input
                  value={state.searchQuery}
                  onChange={(e) => dispatch({ searchQuery: e.target.value })}
                  placeholder="Search captions, hashtags, notes…"
                  className="w-full text-sm bg-stone-100 focus:bg-stone-50 pl-9 pr-9 py-2 rounded-lg outline-none transition-colors"
                />
                {state.searchQuery && (
                  <button
                    onClick={() => dispatch({ searchQuery: '' })}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              <select
                value={state.typeFilter}
                onChange={(e) => dispatch({ typeFilter: e.target.value })}
                className="text-sm bg-stone-100 px-3 py-2 rounded-lg outline-none cursor-pointer"
              >
                <option value="all">All types</option>
                <option value="post">Posts</option>
                <option value="reel">Reels</option>
                <option value="tv">IGTV</option>
              </select>

              <select
                value={state.sortBy}
                onChange={(e) => dispatch({ sortBy: e.target.value })}
                className="text-sm bg-stone-100 px-3 py-2 rounded-lg outline-none cursor-pointer"
                disabled={!!state.searchQuery}
              >
                <option value="recent">Recent</option>
                <option value="oldest">Oldest</option>
              </select>
            </div>

            {(state.activeHashtag || state.hasNotesOnly || state.hasTagsOnly || activeFilterCount > 0) && (
              <div className="px-4 md:px-8 pb-4 flex items-center gap-2 flex-wrap">
                <span className="text-[10px] uppercase tracking-[0.15em] text-stone-400 font-medium flex items-center gap-1.5">
                  <Filter size={11} /> Filters
                </span>
                {state.activeHashtag && (
                  <button
                    onClick={() => dispatch({ activeHashtag: null })}
                    className="bg-stone-900 text-stone-50 text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5 hover:bg-stone-700"
                  >
                    #{state.activeHashtag} <X size={10} />
                  </button>
                )}
                <button
                  onClick={() => dispatch({ hasNotesOnly: !state.hasNotesOnly })}
                  className={`text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5 transition-colors ${state.hasNotesOnly ? 'bg-stone-900 text-stone-50' : 'bg-stone-100 text-stone-600 hover:bg-stone-200'}`}
                >
                  <StickyNote size={11} /> Has notes
                </button>
                <button
                  onClick={() => dispatch({ hasTagsOnly: !state.hasTagsOnly })}
                  className={`text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5 transition-colors ${state.hasTagsOnly ? 'bg-stone-900 text-stone-50' : 'bg-stone-100 text-stone-600 hover:bg-stone-200'}`}
                >
                  <TagIcon size={11} /> Has tags
                </button>
                {activeFilterCount > 0 && (
                  <button
                    onClick={() => dispatch({ activeHashtag: null, hasNotesOnly: false, hasTagsOnly: false, typeFilter: 'all' })}
                    className="text-xs text-stone-500 underline underline-offset-4 hover:text-stone-900 ml-1"
                  >
                    Clear all
                  </button>
                )}
              </div>
            )}
          </div>

          <div ref={scrollRef} className="flex-1 overflow-y-auto">
            <div className="px-4 md:px-8 py-6 md:py-8">
              {filteredPosts.length === 0 ? (
                <div className="text-center py-24 max-w-md mx-auto">
                  <Bookmark size={28} className="mx-auto text-stone-300 mb-4" strokeWidth={1.5} />
                  <h3 className="font-serif text-2xl text-stone-900 mb-2 tracking-tight">Nothing here.</h3>
                  <p className="text-stone-500 text-sm leading-relaxed">
                    {state.searchQuery ? 'No matches. Try different words.' : 'No posts in this view.'}
                  </p>
                </div>
              ) : (
                <VirtualGrid
                  posts={filteredPosts}
                  viewedSet={viewedSet}
                  onPostClick={(p) => dispatch({ openPostId: p.id })}
                  scrollRef={scrollRef}
                />
              )}
            </div>
          </div>
        </main>

        {openPost && <PostDetail post={openPost} state={state} dispatch={dispatch} />}

        {state.showHashtags && (
          <HashtagPanel
            hashtags={state.data.hashtags}
            activeHashtag={state.activeHashtag}
            onPick={(t) => dispatch({ activeHashtag: t, selectedView: 'all' })}
            onClose={() => dispatch({ showHashtags: false })}
          />
        )}

        {state.showImport && state.imported && (
          <ImportFlow
            hasExisting={true}
            onImport={async (data) => {
              await dbClear('userdata');
              dispatch({
                data, searchIdx: data.searchIdx, imported: true, showImport: false,
                customTags: {}, notes: {}, viewedPosts: [],
              });
            }}
            onClose={() => dispatch({ showImport: false })}
          />
        )}
      </div>
    </>
  );
}
