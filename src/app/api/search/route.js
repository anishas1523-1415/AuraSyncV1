import { NextResponse } from 'next/server';
import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';
import { Innertube } from 'youtubei.js';
import { supabase, isSupabaseActive } from '@/lib/supabase';
import { musicRadio, musicSuggestions, musicArtistImage } from '@/lib/musicTracks';
import { createSearch } from '@/lib/ir/search';
import { languageTrending, trendingNow, setTrendDataLoader } from '@/lib/ir/charts';
import trendDataFile from '../../../../public/trend-data.json';

setTrendDataLoader(() => trendDataFile);

const ytSearch = require('youtube-search-api');

// YouTube Music: song search returns actual songs (official audio), not stage shows, covers or
// reaction videos; its radio ("up next") gives songs in the same mood for autoplay and For You.
const MUSIC_TIMEOUT_MS = 5000;
let musicClientPromise = null;
const getMusicClient = () => {
  if (!musicClientPromise) {
    musicClientPromise = Innertube.create({ retrieve_player: false, generate_session_locally: true })
      .catch((err) => { musicClientPromise = null; throw err; });
  }
  return musicClientPromise;
};
const withMusicTimeout = (promise, ms = MUSIC_TIMEOUT_MS) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('YouTube Music timed out')), ms)),
]);
// Relevance search: query understanding, film soundtracks, artists, BM25 + popularity ranking
const searchEngine = createSearch(getMusicClient);

// (No mood index on the server: building one costs ~96 YouTube Music requests per server instance,
// a rate-limit risk with many instances, for only a small ranking nudge in search. The phone builds
// its own, where moods matter most: radio and the live queue.)

// Search-as-you-type, Discover, categories and Blend all share this budget; cached queries are free
const RATE_LIMIT_PER_MINUTE = 30;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SOURCE_TIMEOUT_MS = 6000;

// Upstash's client retries 5 times with backoff by default (~4s per call). When the database is
// unreachable that added ~13s to every search, so fail fast and skip it for a while instead.
const UPSTASH_TIMEOUT_MS = 1500;
const UPSTASH_COOLDOWN_MS = 5 * 60 * 1000;
const SUPABASE_TIMEOUT_MS = 1500;
let upstashDownUntil = 0;

// Lists should be songs: hour-long mixes and live streams load slowly and aren't what a
// category or a song search wants, unless the query explicitly asks for them.
const MAX_SONG_SECONDS = 15 * 60;
const LONG_FORM_QUERY = /\b(mix|mixes|jukebox|non ?stop|hours?|hrs?|full album|playlist|live|medley|mashup)\b/i;

// "4:13" / "1:01:33" -> seconds (0 when unknown)
const parseDuration = (text) => {
  const parts = String(text || '').split(':').map(Number);
  if (!text || parts.some(Number.isNaN)) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
};

const INVIDIOUS_INSTANCES = [
  "https://vid.puffyan.us",
  "https://invidious.jing.rocks",
  "https://yt.artemislena.eu"
];

// Check if Upstash env variables are provided
const useUpstash = !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);

let redis = null;
let ratelimit = null;

if (useUpstash) {
  try {
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
      retry: false,
      signal: () => AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });

    ratelimit = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(RATE_LIMIT_PER_MINUTE, '60 s'),
      analytics: true,
      prefix: '@upstash/ratelimit/aurasynq',
    });
  } catch (err) {
    console.error('Failed to initialize Upstash Redis/Ratelimit:', err);
  }
}

// Simple in-memory cache and rate limiter (fallback for local development/single-instance deployments)
const searchCache = new Map();
const rateLimitMap = new Map();

// Clear in-memory cache entries older than 24 hours every hour
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of searchCache.entries()) {
    if (now - value.timestamp > CACHE_TTL_MS) searchCache.delete(key);
  }
  for (const [ip, data] of rateLimitMap.entries()) {
    if (now - data.timestamp > 60 * 1000) rateLimitMap.delete(ip);
  }
}, 60 * 60 * 1000);

const upstashAvailable = () => useUpstash && !!redis && Date.now() > upstashDownUntil;

function markUpstashDown(operation, err) {
  upstashDownUntil = Date.now() + UPSTASH_COOLDOWN_MS;
  console.warn(`Upstash ${operation} failed (${err.message}); using in-memory cache and rate limits for 5 min`);
}

// x-forwarded-for is "client, proxy1, proxy2"; only the first entry identifies the user
const getClientIp = (request) =>
  request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';

function isRateLimitedInMemory(ip, now) {
  if (ip === 'unknown') return false;
  const userLimit = rateLimitMap.get(ip) || { count: 0, timestamp: now };
  if (now - userLimit.timestamp > 60 * 1000) {
    userLimit.count = 1;
    userLimit.timestamp = now;
  } else {
    userLimit.count++;
  }
  rateLimitMap.set(ip, userLimit);
  return userLimit.count > RATE_LIMIT_PER_MINUTE;
}

async function getCachedTracks(cacheKey, queryClean, now) {
  if (upstashAvailable()) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) return typeof cached === 'string' ? JSON.parse(cached) : cached;
      return null;
    } catch (err) {
      markUpstashDown('cache get', err);
    }
  }
  const cachedData = searchCache.get(queryClean);
  if (cachedData && now - cachedData.timestamp < CACHE_TTL_MS) return cachedData.tracks;
  return null;
}

async function searchYouTube(query) {
  const fallbackResults = await ytSearch.GetListByKeyword(query, false, 15, [{ type: 'video' }]);
  const items = (fallbackResults?.items || []).filter(item => item.id && item.type !== 'channel');
  if (!items.length) throw new Error('youtube-search-api: no results');
  return items.map(item => ({
    videoId: item.id,
    title: item.title,
    author: item.channelTitle || 'Unknown Artist',
    videoThumbnails: [{ url: item.thumbnail?.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg` }],
    durationSeconds: parseDuration(item.length?.simpleText),
    isLive: !!item.isLive
  }));
}

async function searchInvidious(instance, query) {
  const response = await fetch(`${instance}/api/v1/search?q=${encodeURIComponent(query)}&type=video`, {
    signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`${instance}: HTTP ${response.status}`);
  const results = await response.json();
  if (!Array.isArray(results) || !results.length) throw new Error(`${instance}: no results`);
  return results.map(item => ({ ...item, durationSeconds: item.lengthSeconds || 0, isLive: !!item.liveNow }));
}

// Race every source: the first non-empty answer wins, so dead mirrors no longer add their timeouts
async function searchAllSources(query) {
  const withTimeout = (promise) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), SOURCE_TIMEOUT_MS))
  ]);
  try {
    return await Promise.any([
      withTimeout(searchYouTube(query)),
      ...INVIDIOUS_INSTANCES.map(instance => searchInvidious(instance, query))
    ]);
  } catch (err) {
    console.warn('All search sources failed:', err.errors?.map(e => e.message).join(' | ') || err.message);
    return [];
  }
}

const MIN_SONG_RESULTS = 5;
const MAX_FALLBACK_SECONDS = 60 * 60;

// No duration almost always means a live stream (24/7 "lofi beats" channels), which the search
// library doesn't always flag as live; those can't be played as songs.
const isSong = (item) => !item.isLive && item.durationSeconds > 0 && item.durationSeconds <= MAX_SONG_SECONDS;
const isPlayableLong = (item) => !item.isLive && item.durationSeconds > 0 && item.durationSeconds <= MAX_FALLBACK_SECONDS;

// Prefer individual songs. Mood searches ("lofi", "sleep") mostly return streams and hour-long
// compilations, so when too few songs remain, search again for songs, then allow up to an hour.
async function selectSongs(query, allResults) {
  if (LONG_FORM_QUERY.test(query)) return allResults;

  let songs = allResults.filter(isSong);
  const addNew = (items, keep) => {
    const seen = new Set(songs.map(song => song.videoId));
    songs = songs.concat(items.filter(item => keep(item) && !seen.has(item.videoId)));
  };

  if (songs.length < MIN_SONG_RESULTS && !/\bsongs?\b/i.test(query)) {
    addNew(await searchAllSources(`${query} songs`), isSong);
  }
  if (songs.length < MIN_SONG_RESULTS) {
    addNew(allResults, isPlayableLong);
  }
  return songs;
}

// Older sources (plain YouTube search) for when YouTube Music is unreachable or finds too little
async function searchVideos(query) {
  const results = await selectSongs(query, await searchAllSources(query));
  return results.slice(0, 15).map(item => ({
    id: item.videoId,
    title: item.title,
    artist: item.author || 'Unknown Artist',
    cover: item.videoThumbnails?.[0]?.url || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
    url: `https://www.youtube.com/watch?v=${item.videoId}`,
    duration: item.durationSeconds || 0,
    mood: "energetic",
    hue: Math.floor(Math.random() * 360)
  }));
}

async function findTracks(query, relatedTo) {
  if (relatedTo) {
    return withMusicTimeout(getMusicClient().then(yt => musicRadio(yt, relatedTo))).then(t => t.slice(0, 30));
  }
  try {
    const songs = await withMusicTimeout(searchEngine.search(query), 9000);
    if (songs.length >= MIN_SONG_RESULTS) return songs.slice(0, 30);
  } catch (err) {
    console.warn('YouTube Music search failed, using YouTube search:', err.message);
  }
  return searchVideos(query);
}

export async function GET(request) {
  const ip = getClientIp(request);
  const now = Date.now();

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const relatedTo = searchParams.get('related');
  const chart = searchParams.get('chart');

  // Autocomplete for the search box
  if (searchParams.has('suggest')) {
    const text = (searchParams.get('suggest') || '').trim().slice(0, 100);
    if (!text) return NextResponse.json({ suggestions: [] });
    try {
      const suggestions = await withMusicTimeout(getMusicClient().then(yt => musicSuggestions(yt, text)), 4000);
      return NextResponse.json({ suggestions }, { headers: { 'Cache-Control': 'public, s-maxage=3600' } });
    } catch (err) {
      return NextResponse.json({ suggestions: [] });
    }
  }

  // An artist's photo (Afterglow, artist pages)
  if (searchParams.has('artist')) {
    const name = (searchParams.get('artist') || '').trim().slice(0, 120);
    if (!name) return NextResponse.json({ image: null });
    try {
      const image = await withMusicTimeout(getMusicClient().then(yt => musicArtistImage(yt, name)), 6000);
      return NextResponse.json({ image }, { headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800' } });
    } catch (err) {
      return NextResponse.json({ image: null });
    }
  }

  // Official charts (trending now / a language's weekly chart); cached briefly by the browser
  if (chart) {
    if (!/^[a-z]{2,12}$/.test(chart)) {
      return NextResponse.json({ error: 'Invalid "chart"' }, { status: 400 });
    }
    const country = /^[A-Z]{2}$/.test(searchParams.get('country') || '') ? searchParams.get('country') : 'IN';
    const languages = (searchParams.get('langs') || '').split(',').filter((l) => /^[a-z]{2,12}$/.test(l)).slice(0, 3);
    try {
      const yt = await getMusicClient();
      const tracks = await withMusicTimeout(chart === 'now'
        ? trendingNow(yt, { country, languages, count: 40 })
        : languageTrending(yt, chart, { country, count: 40 }), 12000);
      return NextResponse.json({ tracks }, { headers: { 'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=3600' } });
    } catch (err) {
      console.warn('Chart lookup failed:', err.message);
      return NextResponse.json({ tracks: [] });
    }
  }

  if (relatedTo && !/^[A-Za-z0-9_-]{11}$/.test(relatedTo)) {
    return NextResponse.json({ error: 'Invalid "related" video id' }, { status: 400 });
  }
  if (!query && !relatedTo) {
    return NextResponse.json({ error: 'Query parameter "q" or "related" is required' }, { status: 400 });
  }

  const queryClean = relatedTo ? `related:${relatedTo}` : query.toLowerCase().trim().slice(0, 200);
  const cacheKey = `search:${queryClean}`;

  // 1. Cache hits are served before rate limiting; they cost nothing upstream
  const cachedTracks = await getCachedTracks(cacheKey, queryClean, now);
  if (cachedTracks) {
    return NextResponse.json({ tracks: cachedTracks });
  }

  // 2. Rate Limiting
  if (upstashAvailable() && ratelimit) {
    try {
      const { success, limit, reset, remaining } = await ratelimit.limit(ip);
      if (!success) {
        return NextResponse.json(
          { error: 'Too many requests' },
          {
            status: 429,
            headers: {
              'X-RateLimit-Limit': limit.toString(),
              'X-RateLimit-Remaining': remaining.toString(),
              'X-RateLimit-Reset': reset.toString(),
            },
          }
        );
      }
    } catch (err) {
      markUpstashDown('rate limit', err);
      if (isRateLimitedInMemory(ip, now)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
      }
    }
  } else if (isRateLimitedInMemory(ip, now)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  try {
    const candidateTracks = await findTracks(query, relatedTo);

    if (candidateTracks.length === 0) {
      return NextResponse.json({ tracks: [] });
    }

    // Cache metadata into Supabase song_cache for each track found
    if (isSupabaseActive) {
      const upsertData = candidateTracks.map(t => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        cover: t.cover,
        url: t.url,
      }));
      const { error } = await supabase
        .from('song_cache')
        .upsert(upsertData, { onConflict: 'id' })
        .abortSignal(AbortSignal.timeout(SUPABASE_TIMEOUT_MS));
      if (error) console.warn("Supabase song_cache upsert failed:", error.message);
    }

    // 3. Save to Query Cache
    if (upstashAvailable()) {
      try {
        // Cache for 24 hours (86400 seconds)
        await redis.set(cacheKey, candidateTracks, { ex: 24 * 60 * 60 });
      } catch (err) {
        markUpstashDown('cache set', err);
        searchCache.set(queryClean, { tracks: candidateTracks, timestamp: now });
      }
    } else {
      searchCache.set(queryClean, { tracks: candidateTracks, timestamp: now });
    }

    return NextResponse.json({ tracks: candidateTracks });
  } catch (error) {
    console.error('Search Error:', error);
    return NextResponse.json({ error: 'Failed to fetch tracks' }, { status: 500 });
  }
}
