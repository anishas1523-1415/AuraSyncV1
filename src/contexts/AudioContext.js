"use client";
import { createContext, useContext, useState, useRef, useEffect, useCallback } from "react";
import { useUser } from "@/lib/auth";
import { useLibrary } from "@/contexts/useLibrary";
import { readStored, writeStored, lightTrack } from "@/lib/storage";
import { tasteFromTotals } from "@/lib/activity";
import { toast } from "@/lib/toast";
import { apiUrl, isMobileApp } from "@/lib/api";
import { relatedSongs, warmCatalog, trendingIds } from "@/lib/catalog";
import { recordFeedback, lastJudged, setPreferences } from "@/lib/ir/profile";
import { rankRadio, radioAnchor, mergeRadio, rerankUpcoming } from "@/lib/ir/recommend";
import { getYouTubeElement } from "@/lib/youtubeEmbed";

// Capacitor MediaSession plugin: drives the Android notification / lock screen controls.
// On the web it wraps navigator.mediaSession, so one adapter covers both.
// The plugin is a Proxy that answers every property (even `then`), so it must be wrapped in an
// object: resolving a promise with it directly calls a non-existent native `then()` method.
const mediaSessionPluginPromise = typeof window !== "undefined"
  ? import("@capgo/capacitor-media-session").then((m) => ({ plugin: m.MediaSession })).catch(() => ({ plugin: null }))
  : Promise.resolve({ plugin: null });

const webMediaSession = {
  setMetadata: async (options) => { navigator.mediaSession.metadata = new MediaMetadata(options); },
  setPlaybackState: async ({ playbackState }) => { navigator.mediaSession.playbackState = playbackState; },
  setActionHandler: async ({ action }, handler) => { navigator.mediaSession.setActionHandler(action, handler); },
  setPositionState: async (options) => { navigator.mediaSession.setPositionState(options); }
};

const withMediaSession = (fn) => {
  mediaSessionPluginPromise
    .then(({ plugin }) => {
      if (plugin) return fn(plugin);
      if ("mediaSession" in navigator) return fn(webMediaSession);
    })
    .catch(() => {}); // Unsupported action or platform: ignore
};

const AudioContext = createContext();
export const audioProgressEmitter = typeof window !== "undefined" ? new EventTarget() : null;
// Last emitted values, so components mounting mid-song start with the right time
const lastEmitted = { progress: 0, duration: 0 };

const DOWNLOADS_KEY = "aurasynq_downloaded_metadata";
const AUTO_CACHE_KEY = "aurasynq_auto_cached_ids";
const AUDIO_CACHE = "aurasynq_offline_audio";
const AUTO_CACHE_LIMIT = 25;          // recently played songs kept for offline replay
const AUTO_CACHE_AFTER_SECONDS = 30;  // only cache songs that were actually listened to
const RADIO_BATCH = 10;
const WARM_AHEAD = 2;                 // upcoming queue songs resolved ahead of time
const WARM_LIST_TOP = 3;              // top songs of a freshly opened list
const FIRST_BUFFER_TIMEOUT_MS = 30000; // a cold song can take a while to resolve
const STALL_TIMEOUT_MS = 15000;       // mid-song stall before reconnecting
const MAX_STREAM_RECOVERIES = 2;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const DIRECT_AUDIO = /\.(mp3|m4a|wav|ogg|aac)($|\?)/i;
const LONG_FORM = /(full album|greatest hits|jukebox|non ?stop|playlist|\bmix\b|mashup|compilation|\d+\s*hours?)/i;

const extractId = (t) => {
  if (!t) return null;
  if (t.id && YOUTUBE_ID.test(t.id)) return t.id;
  if (t.url) {
    const m1 = t.url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
    if (m1 && m1[1]) return m1[1];
    const m2 = t.url.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
    if (m2 && m2[1]) return m2[1];
  }
  return t.id || null;
};

const streamKey = (id) => apiUrl(`/api/stream?id=${id}`);

// Downloads a whole song for the Cache API. `Range: bytes=0-` takes the fast chunked path
// (plain GETs crawl on invidious-companion), and the result is re-wrapped as a 200 because
// cache.put() rejects partial (206) responses.
const fetchAudioForCache = async (url) => {
  const res = await fetch(url, { headers: { Range: "bytes=0-" } });
  if (res.status !== 200 && res.status !== 206) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const total = Number(res.headers.get("content-range")?.split("/")[1]);
  if (total && blob.size < total) throw new Error("Incomplete download");
  return new Response(blob, {
    status: 200,
    headers: { "content-type": res.headers.get("content-type") || blob.type || "audio/mp4" }
  });
};
const shortTitle = (title = "") => title.split("|")[0].split("(")[0].trim();

// The website plays songs in YouTube's embedded player (browsers can't fetch YouTube audio and
// the server is blocked by YouTube); the Android app streams on the phone instead
const USE_YOUTUBE_EMBED = !isMobileApp;

// The Android app streams straight from YouTube on the phone (src/lib/ondevice), loaded on demand
let onDevicePromise = null;
const loadOnDevice = () => {
  if (!isMobileApp || typeof window === "undefined") return Promise.resolve(null);
  if (!onDevicePromise) {
    onDevicePromise = import("@/lib/ondevice/stream")
      .then((mod) => (mod.isOnDeviceSupported() ? mod : null))
      .catch((err) => {
        console.warn("AuraSynq: on-device streaming unavailable", err);
        return null;
      });
  }
  return onDevicePromise;
};

const shuffleAround = (list, first) => {
  const rest = list.filter(t => t.id !== first?.id);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return first && list.some(t => t.id === first.id) ? [first, ...rest] : rest;
};

const isSameQueue = (a, b) =>
  a === b || (a.length === b.length && a.every((t, i) => t.id === b[i]?.id));

const generateMockLyrics = (title, artist) => {
  const cleanTitle = title.split('|')[0].split('(')[0].split('-')[0].trim();
  return [
    { time: 0, text: `🎵 ${cleanTitle}` },
    { time: 3, text: `👤 ${artist}` },
    { time: 6, text: `(Searching for synced lyrics...)` },
    { time: 10, text: `(If no lyrics appear, they are unavailable for this track)` }
  ];
};

const noLyricsFound = (title, artist) => {
  const cleanTitle = title.split('|')[0].split('(')[0].split('-')[0].trim();
  return [
    { time: 0, text: `🎵 ${cleanTitle}` },
    { time: 3, text: `👤 ${artist}` },
    { time: 6, text: `(No synced lyrics found for this track)` }
  ];
};

const parseLRC = (lrcText) => {
  if (!lrcText) return null;
  const lines = lrcText.split("\n");
  const lyrics = [];
  const timeRegex = /\[(\d+):(\d+)(?:\.(\d+))?\]/;

  for (const line of lines) {
    const match = timeRegex.exec(line);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const milliseconds = match[3] ? parseInt(match[3].padEnd(3, "0").substring(0, 3), 10) : 0;

      const timeInSeconds = minutes * 60 + seconds + milliseconds / 1000;
      const text = line.replace(timeRegex, "").trim();

      if (text) {
        lyrics.push({ time: timeInSeconds, text });
      }
    }
  }
  return lyrics.length > 0 ? lyrics : null;
};

const parsePlainLyrics = (plainText, songDuration) => {
  if (!plainText) return null;
  const lines = plainText.split("\n").map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const duration = songDuration || 240;
  const interval = duration / (lines.length + 2);

  return lines.map((text, index) => ({
    time: Math.floor((index + 1) * interval),
    text
  }));
};

export function AudioProvider({ children }) {
  const { user } = useUser();
  const [currentTrack, setCurrentTrack] = useState(null);
  const [queue, setQueueState] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);

  const progressRef = useRef(0);
  const durationRef = useRef(0);

  const setProgress = (val) => {
    progressRef.current = val;
    lastEmitted.progress = val;
    if (audioProgressEmitter) {
      audioProgressEmitter.dispatchEvent(new CustomEvent('progress', { detail: val }));
    }
  };

  const setDuration = (val) => {
    if (durationRef.current === val) return;
    durationRef.current = val;
    lastEmitted.duration = val;
    if (audioProgressEmitter) {
      audioProgressEmitter.dispatchEvent(new CustomEvent('duration', { detail: val }));
    }
  };

  const [mounted, setMounted] = useState(false);
  // The library (liked songs, playlists, history, lifetime activity, settings) and its saving to the
  // listener's account live in useLibrary. It starts empty and loads after mount, so server and
  // client renders match. Changing account stops the music and empties the queue.
  const accountChangeRef = useRef(() => {});
  const {
    likedTracks, likedRef, toggleLike,
    customPlaylists, playlistsRef, createPlaylist, deletePlaylist, renamePlaylist,
    addTrackToPlaylist: addToPlaylist, removeTrackFromPlaylist, toggleCollaborative,
    playHistory, historyRef, recordPlay, clearHistory: clearHistoryData,
    lifetime, addListenSeconds, afterglowRef, recordStream, recordSkip, recordEvent, importAfterglowHistory,
    settings, settingsRef, updateSettings, libraryReady,
    syncState, pendingCount, lastSyncedAt, syncNow, prepareSignOut, deleteCloudData,
  } = useLibrary(user, { onAccountChange: () => accountChangeRef.current() });
  const playHistoryRef = historyRef;
  const listenStats = { totalSeconds: lifetime.seconds, trackPlays: lifetime.plays };
  const [isShuffle, setIsShuffle] = useState(false);
  // Loop: 0 off, 1 = play this song once more, 2 = twice more, 3 = on repeat (until changed)
  const [loopMode, setLoopMode] = useState(0);
  const loopModeRef = useRef(0);
  const loopLeftRef = useRef(0); // repeats still to come for the current song
  const [contextPlaylist, setContextPlaylist] = useState(null);
  const [sharedTrackInfo, setSharedTrackInfo] = useState(null);
  const audioRef = useRef(null);

  // Refs mirror state so media-session handlers, timers and async continuations never read stale values
  const currentTrackRef = useRef(null);
  const queueRef = useRef([]);
  const originalQueueRef = useRef([]);
  const isShuffleRef = useRef(false);

  const blobUrlRef = useRef(null);
  const onDeviceBlobRef = useRef({ id: null, blob: null }); // song downloaded on the phone
  const onDeviceDownloadRef = useRef({ id: null, promise: null, active: false }); // its download
  const mediaSourceUrlRef = useRef(null); // object URL of a progressive MediaSource
  const unlockedRef = useRef(false);        // audio element has played after a user gesture (iOS)
  const consecutiveErrorsRef = useRef(0);
  const recoveryRef = useRef({ trackId: null, attempts: 0, resumeAt: 0 });
  const stallTimerRef = useRef(null);
  const cachedIdsRef = useRef(new Set());   // songs available offline (downloads + auto-cache)
  const warmedIdsRef = useRef(new Set());
  const radioPendingRef = useRef(null);
  const waitingForNetworkRef = useRef(null); // song that failed because the phone went offline
  const mediaHandlersRef = useRef({});

  const pendingListenRef = useRef(0);
  const trackListenRef = useRef(0);
  const secondsHeardRef = useRef(0);      // real listening time of the current song (for feedback)
  // Afterglow: this listen of the current song (counted as a play at 30 s, or a skip if left before)
  const streamRef = useRef({ heard: 0, counted: false, skipped: false });
  const lastStreamRef = useRef({ id: null, run: 0 }); // same song streamed back to back
  // While Afterglow plays its soundtrack nothing is recorded (history, stats, diary, taste), so the
  // recap can't change the numbers it is showing
  const recapModeRef = useRef(false);
  const judgedRef = useRef(null);         // song already judged (ended), so it isn't counted twice
  const reorderPendingRef = useRef(false); // a skip happened: re-rank Up Next once the next song plays
  const lastTickRef = useRef(null);

  useEffect(() => { isShuffleRef.current = isShuffle; }, [isShuffle]);

  const commitQueue = (nextQueue) => {
    queueRef.current = nextQueue;
    setQueueState(nextQueue);
  };

  const setQueue = (valueOrUpdater) => {
    const next = typeof valueOrUpdater === "function" ? valueOrUpdater(queueRef.current) : valueOrUpdater;
    originalQueueRef.current = next;
    commitQueue(next);
  };

  const setCurrent = (track) => {
    currentTrackRef.current = track;
    setCurrentTrack(track);
  };

  // ─── Library loading & persistence ───────────────────────

  useEffect(() => {
    setMounted(true);
    cachedIdsRef.current = new Set([
      ...readStored(DOWNLOADS_KEY).map(t => extractId(t)),
      ...readStored(AUTO_CACHE_KEY)
    ]);
    if (USE_YOUTUBE_EMBED) {
      const media = getYouTubeElement();
      audioRef.current = media;
      const events = {
        play: "onPlay", playing: "onPlaying", pause: "onPause", ended: "onEnded",
        durationchange: "onDurationChange", loadedmetadata: "onLoadedMetadata", seeked: "onSeeked",
        timeupdate: "onTimeUpdate", waiting: "onWaiting", error: "onError",
      };
      Object.entries(events).forEach(([type, handler]) =>
        media.addEventListener(type, (event) => mediaHandlersRef.current[handler]?.(event)));
    }
    // Start the phone's YouTube session (BotGuard) and music lookups early so the first tap is faster
    loadOnDevice().then((ondevice) => ondevice?.warmUp());
    warmCatalog();
    // Hum search: index songs already on the device (downloads, recently played), in the background
    import("@/lib/melody/index").then((m) => m.backfillMelodyIndex()).catch(() => {});
  }, []);

  // Back online: retry the song that stopped because the connection dropped
  useEffect(() => {
    const retry = () => {
      const track = waitingForNetworkRef.current;
      waitingForNetworkRef.current = null;
      if (!track || currentTrackRef.current?.id !== track.id) return;
      consecutiveErrorsRef.current = 0;
      currentTrackRef.current = null; // force a fresh load instead of "replay from 0:00"
      actionsRef.current.playTrack(track, null, true); // latest version, not this first render's
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, []);

  // ─── Settings ────────────────────────────────────────────

  // Chosen languages and artists feed the taste profile (lib/ir/profile)
  useEffect(() => {
    setPreferences({ languages: settings.languages || [], artists: settings.artists || [] });
  }, [settings.languages, settings.artists]);

  // Haptics off: every tap's vibration becomes a no-op (the calls are spread across the UI)
  useEffect(() => {
    if (settings.haptics || typeof navigator === "undefined" || !navigator.vibrate) return;
    navigator.vibrate = () => false;
    return () => { delete navigator.vibrate; };
  }, [settings.haptics]);

  const clearHistory = () => {
    clearHistoryData();
    toast("Listening history cleared");
  };

  // ─── Listening stats ─────────────────────────────────────
  // Real listening time is counted in batches into this device's slot of the lifetime activity

  // A play counts once the song has been heard for 30 seconds (or nearly all of a shorter song)
  const countStream = (mediaDuration) => {
    const track = currentTrackRef.current;
    const stream = streamRef.current;
    if (!track || stream.counted || recapModeRef.current) return;
    const duration = Number.isFinite(mediaDuration) && mediaDuration > 0 ? mediaDuration : track.duration || 0;
    if (stream.heard < (duration > 0 ? Math.min(30, duration * 0.9) : 30)) return;
    stream.counted = true;
    const last = lastStreamRef.current;
    const run = last.id === track.id ? last.run + 1 : 1;
    lastStreamRef.current = { id: track.id, run };
    recordStream(track, run);
  };

  // Shares come from all over the UI (lib/share.js announces them)
  useEffect(() => {
    const onShare = () => recordEvent("share");
    window.addEventListener("aurasynq:shared", onShare);
    return () => window.removeEventListener("aurasynq:shared", onShare);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setRecapMode = (on) => {
    if (on === recapModeRef.current) return;
    if (on) flushListenStats(); // what was heard before the recap still counts
    recapModeRef.current = on;
    if (!on) {
      // the song the recap left playing isn't judged or counted for the part heard during the recap
      pendingListenRef.current = 0;
      streamRef.current = { heard: 0, counted: true, skipped: true };
      if (currentTrackRef.current) judgedRef.current = currentTrackRef.current.id;
    }
  };

  const flushListenStats = () => {
    if (pendingListenRef.current <= 0) return;
    if (recapModeRef.current) { pendingListenRef.current = 0; return; }
    addListenSeconds(pendingListenRef.current, currentTrackRef.current);
    pendingListenRef.current = 0;
  };

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") flushListenStats(); };
    window.addEventListener("pagehide", flushListenStats);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flushListenStats);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  // ─── Queue ───────────────────────────────────────────────

  const removeFromQueue = (trackId) => {
    commitQueue(queueRef.current.filter(t => t.id !== trackId));
    originalQueueRef.current = originalQueueRef.current.filter(t => t.id !== trackId);
  };

  const addToQueue = (track) => {
    if (!track || queueRef.current.some(t => t.id === track.id)) return;
    commitQueue([...queueRef.current, track]);
    originalQueueRef.current = [...originalQueueRef.current, track];
  };
  // "Add to queue" from a menu: the listener chose this song for later
  const queueByListener = (track) => {
    if (!track || queueRef.current.some(t => t.id === track.id)) return;
    recordFeedback(track, "queue");
    addToQueue(track);
  };

  // Loop button: off -> once -> twice -> forever -> off
  const cycleLoop = () => {
    const nextMode = (loopModeRef.current + 1) % 4;
    loopModeRef.current = nextMode;
    loopLeftRef.current = nextMode === 3 ? Infinity : nextMode;
    setLoopMode(nextMode);
    return nextMode;
  };
  // The song finished: play it again if a loop is set. Once the repeats asked for are used up the
  // loop switches itself off, and the queue carries on.
  const loopAgain = () => {
    if (loopLeftRef.current <= 0) return false;
    if (loopLeftRef.current !== Infinity) loopLeftRef.current -= 1;
    if (loopLeftRef.current === 0) { loopModeRef.current = 0; setLoopMode(0); }
    streamRef.current = { heard: 0, counted: false, skipped: false }; // a new listen
    secondsHeardRef.current = 0;
    judgedRef.current = null;
    seekTo(0);
    safePlay();
    return true;
  };

  // Drag to reorder Up Next (the playing song keeps playing wherever it ends up)
  const reorderQueue = (nextOrder) => {
    if (!Array.isArray(nextOrder) || nextOrder.length !== queueRef.current.length) return;
    commitQueue(nextOrder);
    if (!isShuffleRef.current) originalQueueRef.current = nextOrder;
  };

  const toggleShuffle = () => {
    const nextShuffle = !isShuffleRef.current;
    const current = currentTrackRef.current;
    if (nextShuffle) {
      originalQueueRef.current = queueRef.current;
      commitQueue(shuffleAround(queueRef.current, current));
    } else {
      // Restore the original order, keeping tracks added or removed while shuffled
      const live = new Set(queueRef.current.map(t => t.id));
      const restored = originalQueueRef.current.filter(t => live.has(t.id));
      const restoredIds = new Set(restored.map(t => t.id));
      commitQueue([...restored, ...queueRef.current.filter(t => !restoredIds.has(t.id))]);
    }
    isShuffleRef.current = nextShuffle;
    setIsShuffle(nextShuffle);
  };

  const applyNewQueue = (newQueue, track) => {
    if (isSameQueue(newQueue, queueRef.current)) return;
    originalQueueRef.current = newQueue;
    commitQueue(isShuffleRef.current ? shuffleAround(newQueue, track) : newQueue);
  };

  // ─── Playback ────────────────────────────────────────────

  const safePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const attempt = audio.play();
    if (!attempt?.then) return;
    attempt
      .then(() => { unlockedRef.current = true; })
      .catch(err => {
        if (err.name === 'AbortError') return; // superseded by a newer track load
        setIsBuffering(false);
        setIsPlaying(false);
        if (err.name === 'NotAllowedError') {
          toast("Tap play to start listening");
        } else {
          console.warn('HTML audio play failed:', err);
        }
      });
  };

  const revokeBlobUrl = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  };

  const playFromCache = async (track, trackId, shouldAutoPlay) => {
    if (typeof window === "undefined" || !("caches" in window)) return false;
    try {
      const cache = await caches.open(AUDIO_CACHE);
      const response = (await cache.match(streamKey(trackId))) || (track.url ? await cache.match(track.url) : null);
      if (!response) return false;
      const blob = await response.blob();
      const audio = audioRef.current;
      if (!audio || currentTrackRef.current?.id !== track.id) return true;
      revokeBlobUrl();
      blobUrlRef.current = URL.createObjectURL(blob);
      audio.src = blobUrlRef.current;
      console.log("AuraSynq Debug: Playing cached audio locally", track.title);
      if (shouldAutoPlay) safePlay(); else setIsBuffering(false);
      return true;
    } catch (err) {
      console.warn("Offline cache playback failed:", err);
      return false;
    }
  };

  const fetchLyricsFromApi = useRef(null);
  const lyricsAbortRef = useRef(null);
  // A music video (no audio version found) usually opens with scenes or dialogue before the song,
  // and lyrics are timed to the song as released. When the lyrics are for a recording shorter than
  // the video by 4-60 s, their lines are moved later by the difference (the intro).
  const introOffset = (track, lyricsDuration) => {
    if (track?.media !== "video" || !lyricsDuration || !track.duration) return 0;
    const extra = track.duration - lyricsDuration;
    return extra >= 4 && extra <= 60 ? extra : 0;
  };
  fetchLyricsFromApi.current = async (title, artist, trackId, hadOwnLyrics) => {
    const track = currentTrackRef.current?.id === trackId ? currentTrackRef.current : null;
    const duration = Math.round(track?.duration || 0);
    if (lyricsAbortRef.current) lyricsAbortRef.current.abort();
    lyricsAbortRef.current = new AbortController();
    const signal = lyricsAbortRef.current.signal;

    let lyricsLines = null;
    try {
      const url = apiUrl(`/api/lyrics?id=${encodeURIComponent(trackId)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}${duration ? `&duration=${duration}` : ""}`);
      const res = await fetch(url, { signal });
      if (res.ok) {
        const data = await res.json();
        lyricsLines = data.syncedLyrics
          ? parseLRC(data.syncedLyrics)
          : parsePlainLyrics(data.plainLyrics, data.duration);
        const shift = data.syncedLyrics ? introOffset(track, data.duration) : 0;
        if (shift && lyricsLines) lyricsLines = lyricsLines.map((l) => ({ ...l, time: l.time + shift }));
      }
    } catch (err) {
      if (err.name === 'AbortError') return null;
    }

    if (lyricsLines?.length) {
      setCurrentTrack(prev => (prev && prev.id === trackId ? { ...prev, lyrics: lyricsLines } : prev));
      return lyricsLines;
    }
    // Replace the "Searching..." placeholder with a definitive answer
    if (!hadOwnLyrics) {
      setCurrentTrack(prev => (prev && prev.id === trackId ? { ...prev, lyrics: noLyricsFound(title, artist) } : prev));
    }
    return null;
  };

  const stopAudio = () => {
    clearStallTimer();
    mediaSourceUrlRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      // removeAttribute + load() empties the element without firing an error event
      audio.removeAttribute('src');
      audio.load();
    }
    revokeBlobUrl();
    flushListenStats();
    setCurrent(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setProgress(0);
    setDuration(0);
    commitQueue([]);
    originalQueueRef.current = [];
  };
  accountChangeRef.current = stopAudio; // signing out or switching account: nothing keeps playing

  // Implicit relevance feedback for the song being left: played through, played a while, or
  // skipped early. Feeds the listener's taste profile (ir/profile).
  const judgeListen = (ended = false) => {
    const track = currentTrackRef.current;
    if (!track || judgedRef.current === track.id || recapModeRef.current) return;
    const heard = secondsHeardRef.current;
    const duration = durationRef.current || track.duration || 0;
    const stream = streamRef.current;
    if (!ended && !stream.counted && !stream.skipped && stream.heard > 0) {
      stream.skipped = true;
      recordSkip();
      lastStreamRef.current = { id: null, run: 0 }; // a skip in between breaks "in a row"
    }
    if (ended || (duration && heard >= duration * 0.7)) recordFeedback(track, "complete");
    // Listened a while without finishing: the longer, the stronger (up to 2x at 3 minutes)
    else if (heard >= 30) recordFeedback(track, "play", { scale: Math.min(2, heard / 90) });
    else if (heard < Math.min(30, (duration || 120) * 0.4)) {
      recordFeedback(track, heard < 10 ? "quick_skip" : "skip");
      reorderPendingRef.current = true; // what's still queued adapts to the skip
    }
    judgedRef.current = ended ? track.id : null;
  };

  // After a skip: songs like the skipped one sink in Up Next, ones matching the updated mood rise.
  // The song that is next stays put (it may already be preloading). Shuffle order is left alone.
  const reorderUpNext = () => {
    reorderPendingRef.current = false;
    const current = currentTrackRef.current;
    const q = queueRef.current;
    if (!current || isShuffleRef.current) return;
    const index = q.findIndex((t) => t.id === current.id);
    if (index === -1 || q.length - index - 1 < 3) return;
    const next = [...q.slice(0, index + 1), ...rerankUpcoming(q.slice(index + 1), { current })];
    if (isSameQueue(next, q)) return;
    originalQueueRef.current = next;
    commitQueue(next);
    warmNextTrack();
  };

  const addToHistory = (track) => {
    if (recapModeRef.current) return;
    recordPlay(track, { keepHistory: !settingsRef.current.pauseHistory });
  };

  const playTrack = (track, newQueue = null, shouldAutoPlay = true) => {
    if (!track) return;

    if (newQueue) {
      applyNewQueue(newQueue, track);
    } else if (!queueRef.current.some(t => t.id === track.id)) {
      addToQueue(track);
    }

    const audio = audioRef.current;

    if (currentTrackRef.current?.id === track.id) {
      if (newQueue || progressRef.current > 20) recordFeedback(track, "replay");
      streamRef.current = { heard: 0, counted: false, skipped: false }; // a fresh listen
      seekTo(0);
      if (shouldAutoPlay) safePlay();
      return;
    }

    judgeListen();
    if (loopModeRef.current !== 3 && loopLeftRef.current > 0) { loopLeftRef.current = 0; loopModeRef.current = 0; setLoopMode(0); }
    // Picked from a list (not autoplay) and heard within the last day: they came back to it
    if (newQueue) {
      const last = lastJudged(track.id);
      if (last && last.positive && Date.now() - last.at < 24 * 60 * 60 * 1000) recordFeedback(track, "replay");
    }
    flushListenStats();
    clearStallTimer();
    recoveryRef.current = { trackId: null, attempts: 0, resumeAt: 0 };
    trackListenRef.current = 0;
    secondsHeardRef.current = 0;
    streamRef.current = { heard: 0, counted: false, skipped: false };
    lastTickRef.current = null;

    const hadOwnLyrics = !!track.lyrics;
    setCurrent({ ...track, lyrics: track.lyrics || generateMockLyrics(track.title, track.artist) });
    setIsBuffering(shouldAutoPlay);
    setProgress(0);
    setDuration(0);
    addToHistory(track);
    fetchLyricsFromApi.current(track.title, track.artist, track.id, hadOwnLyrics);

    if (!audio) return;
    revokeBlobUrl();
    // The previous song's progressive stream is over: a downloaded next song must start at 0:00,
    // not "take over" at the old song's position
    mediaSourceUrlRef.current = null;

    const trackId = extractId(track);
    const isYouTube = !!trackId && YOUTUBE_ID.test(trackId);
    const online = typeof navigator === "undefined" || navigator.onLine !== false;
    const isCached = !USE_YOUTUBE_EMBED && cachedIdsRef.current.has(trackId);

    const startNetwork = (src) => {
      audio.src = src;
      audio.currentTime = 0;
      if (shouldAutoPlay) {
        safePlay();
        startStallWatch();
      } else {
        setIsBuffering(false);
      }
    };

    // Android app: the phone fetches the song from YouTube itself (no server involved)
    const isCurrent = () => currentTrackRef.current?.id === track.id;

    const playDownloadedFile = (blob) => {
      if (!isCurrent()) return;
      // Taking over from a progressive stream that failed: carry on from the same spot
      const resumeAt = mediaSourceUrlRef.current ? audio.currentTime || 0 : 0;
      onDeviceBlobRef.current = { id: trackId, blob };
      mediaSourceUrlRef.current = null;
      revokeBlobUrl();
      blobUrlRef.current = URL.createObjectURL(blob);
      if (resumeAt > 1) {
        audio.addEventListener('loadedmetadata', () => {
          try { audio.currentTime = resumeAt; } catch (e) {}
        }, { once: true });
      }
      startNetwork(blobUrlRef.current);
    };

    // Remember the song's download; while it runs, the stall watchdog leaves it alone (it has its
    // own timeouts and retries, and a slow phone connection is not a dead one)
    const trackDownload = (download) => {
      const entry = { id: trackId, promise: download, active: true };
      onDeviceDownloadRef.current = entry;
      download.then(() => { entry.active = false; }, () => { entry.active = false; });
      return download;
    };

    // Problems in the player's buffer (not the download), so the downloaded file is still usable
    const mediaSourceError = (message) => Object.assign(new Error(message), { fromMediaSource: true });

    // Feed the song to the player chunk by chunk, so it starts after the first ~256 KB
    // instead of after the whole download
    const streamProgressively = (ondevice) => new Promise((resolve, reject) => {
      const mediaSource = new MediaSource();
      const pending = [];
      let sourceBuffer = null;
      let info = null;
      let downloaded = false;

      const pump = () => {
        if (!sourceBuffer || sourceBuffer.updating || mediaSource.readyState !== "open") return;
        if (pending.length) {
          try {
            sourceBuffer.appendBuffer(pending[0]);
            pending.shift();
          } catch (err) {
            if (err.name !== "QuotaExceededError") {
              reject(mediaSourceError(err.message));
              return;
            }
            // Buffer full (a long song): drop what was already played, else wait for playback
            const playedUpTo = audio.currentTime - 10;
            const buffered = sourceBuffer.buffered;
            if (playedUpTo > 0 && buffered.length && buffered.start(0) < playedUpTo) {
              sourceBuffer.remove(0, playedUpTo);
            } else {
              audio.addEventListener("timeupdate", pump, { once: true });
            }
          }
        } else if (downloaded) {
          try { mediaSource.endOfStream(); } catch (e) {}
        }
      };
      const attach = () => {
        if (sourceBuffer || !info || mediaSource.readyState !== "open") return;
        if (!MediaSource.isTypeSupported(info.codecType)) {
          reject(mediaSourceError(`MediaSource can't play ${info.codecType}`));
          return;
        }
        sourceBuffer = mediaSource.addSourceBuffer(info.codecType);
        if (info.durationSec) {
          try { mediaSource.duration = info.durationSec; } catch (e) {}
        }
        sourceBuffer.addEventListener("updateend", pump);
        sourceBuffer.addEventListener("error", () => reject(mediaSourceError("MediaSource buffer error")));
        pump();
      };
      mediaSource.addEventListener("sourceopen", attach, { once: true });

      revokeBlobUrl();
      blobUrlRef.current = URL.createObjectURL(mediaSource);
      mediaSourceUrlRef.current = blobUrlRef.current;
      audio.src = blobUrlRef.current;
      if (shouldAutoPlay) {
        safePlay();
        startStallWatch();
      } else {
        setIsBuffering(false);
      }

      const download = ondevice.streamTrack(trackId, {
        onReady: (resolved) => { info = resolved; attach(); },
        onChunk: (bytes) => {
          if (!isCurrent()) return;
          pending.push(bytes);
          pump();
        },
      });
      trackDownload(download);
      download.then((blob) => {
        downloaded = true;
        if (isCurrent()) onDeviceBlobRef.current = { id: trackId, blob };
        pump();
        resolve();
      }, reject);
    });

    const startOnDevice = () => {
      setIsBuffering(shouldAutoPlay);
      onDeviceBlobRef.current = { id: null, blob: null };
      loadOnDevice()
        .then((ondevice) => {
          if (!ondevice) throw new Error("on-device streaming unsupported");
          // Prefetched or played before: start the (finished or nearly finished) file directly
          const known = ondevice.peekTrack(trackId);
          if (known || typeof MediaSource === "undefined") {
            const download = trackDownload(known || ondevice.getTrackBlob(trackId));
            return download.then(playDownloadedFile);
          }
          return streamProgressively(ondevice).catch((err) => {
            if (!isCurrent()) return;
            console.warn("AuraSynq: progressive stream failed, falling back to the whole file", err);
            // A buffer problem: the download is fine, so play it once finished.
            // A failed download: one clean retry with a fresh URL and token before giving up.
            let download = onDeviceDownloadRef.current.promise;
            if (!err?.fromMediaSource || onDeviceDownloadRef.current.id !== trackId || !download) {
              ondevice.forgetTrack(trackId);
              download = trackDownload(ondevice.getTrackBlob(trackId));
            }
            return download.then(playDownloadedFile);
          });
        })
        .catch((err) => {
          if (!isCurrent()) return;
          console.warn("AuraSynq: on-device stream failed", err);
          handleStreamFailure();
        });
    };

    // Cached songs play from the device once the element is unlocked (saves data, works offline).
    // Otherwise start synchronously to keep the user-gesture context mobile browsers require.
    if (online && !(isCached && unlockedRef.current)) {
      if (isYouTube) return isMobileApp ? startOnDevice() : startNetwork(streamKey(trackId));
      if (track.url && DIRECT_AUDIO.test(track.url)) return startNetwork(track.url);
    }

    playFromCache(track, trackId, shouldAutoPlay).then((played) => {
      if (played || currentTrackRef.current?.id !== track.id) return;
      if (online && isYouTube) return isMobileApp ? startOnDevice() : startNetwork(streamKey(trackId));
      if (online && track.url && DIRECT_AUDIO.test(track.url)) return startNetwork(track.url);
      setIsBuffering(false);
      setIsPlaying(false);
      toast(online ? "This song can't be played right now." : "You're offline — this song isn't downloaded.", { variant: "error" });
    });
  };

  // Songs in the same mood as `seed` (YouTube Music's radio for it) that haven't played lately
  // Songs in the same mood as `seed`: YouTube Music's radio for it, re-ranked by similarity to the
  // song playing and to the listener's taste, minus songs they keep skipping (see ir/recommend)
  const radioFor = async (seed, exclude) => {
    const known = new Set([...exclude, ...playHistoryRef.current.slice(0, 30)].map(t => t.id));
    const anchor = radioAnchor(seed);
    const [related, anchorRelated] = await Promise.all([
      relatedSongs(seed),
      anchor ? relatedSongs(anchor).catch(() => []) : [],
    ]);
    const candidates = mergeRadio(related, anchorRelated).filter(t => !LONG_FORM.test(t.title || ""));
    return rankRadio(candidates, { current: seed, exclude: known, count: RADIO_BATCH, trending: trendingIds() });
  };

  // Keep the vibe going: when the queue runs out, append similar tracks instead of looping
  const extendQueueWithRadio = (seed) => {
    if (radioPendingRef.current) return radioPendingRef.current;
    const run = (async () => {
      try {
        const fresh = await radioFor(seed, queueRef.current);
        if (fresh.length) {
          commitQueue([...queueRef.current, ...fresh]);
          originalQueueRef.current = [...originalQueueRef.current, ...fresh];
          if (settingsRef.current.radioAlerts && !recapModeRef.current) toast(`📻 Aura Radio queued ${fresh.length} songs like "${shortTitle(seed.title).slice(0, 28)}"`);
        }
        return fresh;
      } catch (e) {
        return [];
      } finally {
        radioPendingRef.current = null;
      }
    })();
    radioPendingRef.current = run;
    return run;
  };

  // Queue "Sync": replace what's coming up with fresh songs that match the current one
  const syncUpNext = async () => {
    const current = currentTrackRef.current;
    if (!current) return false;
    const index = queueRef.current.findIndex(t => t.id === current.id);
    const played = index === -1 ? [current] : queueRef.current.slice(0, index + 1);
    const fresh = await radioFor(current, played);
    if (!fresh.length) {
      toast("No new songs found right now — try again in a moment", { variant: "error" });
      return false;
    }
    const nextQueue = [...played, ...fresh];
    originalQueueRef.current = nextQueue;
    commitQueue(nextQueue);
    warmNextTrack();
    return true;
  };

  const playNext = (shouldAutoPlay = !audioRef.current?.paused) => {
    const currentQ = queueRef.current;
    const currentT = currentTrackRef.current;
    if (!currentT) return;

    const currentIndex = currentQ.findIndex(t => t.id === currentT.id);
    if (currentIndex === -1) {
      if (currentQ.length) playTrack(currentQ[0], null, shouldAutoPlay);
      return;
    }
    if (currentIndex < currentQ.length - 1) {
      playTrack(currentQ[currentIndex + 1], null, shouldAutoPlay);
      return;
    }

    // Autoplay off: the queue ends here (back to its first song, paused)
    if (!settingsRef.current.autoplay) {
      if (currentQ.length > 1) playTrack(currentQ[0], null, false);
      else { seekTo(0); pause(); }
      return;
    }

    extendQueueWithRadio(currentT).then((added) => {
      if (currentTrackRef.current?.id !== currentT.id) return; // user already moved on
      if (added.length) playTrack(added[0], null, shouldAutoPlay);
      else if (currentQ.length > 1) playTrack(currentQ[0], null, shouldAutoPlay);
      else seekTo(0);
    });
  };

  const playPrevious = (shouldAutoPlay = !audioRef.current?.paused) => {
    const currentQ = queueRef.current;
    const currentT = currentTrackRef.current;
    if (!currentT) return;

    // If progress is > 3 seconds, or it's the only track, restart the track
    if (progressRef.current > 3 || currentQ.length <= 1) {
      if (progressRef.current > 20) recordFeedback(currentT, "replay");
      seekTo(0);
      return;
    }

    const currentIndex = currentQ.findIndex(t => t.id === currentT.id);
    if (currentIndex !== -1) {
      const prevIndex = (currentIndex - 1 + currentQ.length) % currentQ.length;
      playTrack(currentQ[prevIndex], null, shouldAutoPlay);
    }
  };

  const resume = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) return;
    // Retry a failed stream instead of calling play() on a dead source
    if (audio.error) audio.load();
    safePlay();
  };

  const pause = () => audioRef.current?.pause();

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) return;
    if (audio.paused) resume();
    else {
      pause();
      if (!recapModeRef.current) recordEvent("pause"); // the listener paused (not a stall or the end)
    }
  };

  const syncPositionState = () => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    withMediaSession(ms => ms.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(audio.currentTime || 0, audio.duration)
    }));
  };

  const seekTo = (seconds) => {
    const audio = audioRef.current;
    if (!currentTrackRef.current || !audio) return;
    try {
      const max = Number.isFinite(audio.duration) ? audio.duration : seconds;
      const target = Math.max(0, Math.min(seconds, max));
      audio.currentTime = target;
      lastTickRef.current = null;
      setProgress(target);
      syncPositionState();
    } catch (err) {
      console.warn('HTML audio seek failed:', err);
    }
  };

  // Latest handlers for lock screen / notification callbacks registered once
  const actionsRef = useRef({});
  actionsRef.current = { resume, pause, playNext, playPrevious, seekTo, playTrack };

  useEffect(() => {
    const handlers = {
      play: () => actionsRef.current.resume(),
      pause: () => actionsRef.current.pause(),
      stop: () => actionsRef.current.pause(),
      nexttrack: () => actionsRef.current.playNext(true),
      previoustrack: () => actionsRef.current.playPrevious(true),
      seekto: (details) => {
        if (details?.seekTime != null) actionsRef.current.seekTo(details.seekTime);
      },
      seekforward: (details) => actionsRef.current.seekTo(progressRef.current + (details?.seekOffset || 10)),
      seekbackward: (details) => actionsRef.current.seekTo(progressRef.current - (details?.seekOffset || 10))
    };
    withMediaSession((ms) => Promise.all(Object.entries(handlers).map(([action, handler]) =>
      Promise.resolve().then(() => ms.setActionHandler({ action }, handler)).catch(() => {})
    )));
  }, []);

  // Lock screen / notification metadata
  useEffect(() => {
    if (!currentTrack) return;
    const cover = currentTrack.cover || "/icon-512x512.png";
    withMediaSession(ms => ms.setMetadata({
      title: shortTitle(currentTrack.title) || currentTrack.title,
      artist: currentTrack.artist,
      album: "AuraSynq",
      artwork: [
        { src: cover, sizes: "192x192" },
        { src: cover, sizes: "512x512" }
      ]
    }));
  }, [currentTrack?.id]);

  useEffect(() => {
    if (!currentTrack) return;
    withMediaSession(ms => ms.setPlaybackState({ playbackState: isPlaying ? "playing" : "paused" }));
  }, [isPlaying, currentTrack?.id]);

  // ─── Prefetch & offline cache ────────────────────────────

  const warmTrack = (track) => {
    const id = extractId(track);
    if (!id || !YOUTUBE_ID.test(id) || warmedIdsRef.current.has(id)) return;
    warmedIdsRef.current.add(id);
    if (isMobileApp) {
      // Download the upcoming song on the phone so the skip is instant (data saver: look it up only)
      loadOnDevice().then((ondevice) => (settingsRef.current.dataSaver ? ondevice?.preResolve([id]) : ondevice?.prefetchTrack(id)));
      return;
    }
    if (USE_YOUTUBE_EMBED) return;
    fetch(`${streamKey(id)}&warm=1`).catch(() => warmedIdsRef.current.delete(id));
  };

  // Resolve upcoming songs ahead of time so skipping feels instant. On the phone the very next
  // song is downloaded and the one after only looked up (a few KB), to spare mobile data.
  const warmNextTrack = () => {
    const currentQ = queueRef.current;
    const index = currentQ.findIndex(t => t.id === currentTrackRef.current?.id);
    if (index === -1) return;
    const upcoming = currentQ.slice(index + 1, index + 1 + WARM_AHEAD);
    if (!isMobileApp) {
      upcoming.forEach(warmTrack);
      return;
    }
    if (upcoming[0]) warmTrack(upcoming[0]);
    const ids = upcoming.slice(1).map(extractId).filter(id => id && YOUTUBE_ID.test(id));
    if (ids.length) loadOnDevice().then((ondevice) => ondevice?.preResolve(ids));
  };

  // Lists (categories, Discover, Trends) pre-resolve the songs most likely to be tapped first
  const prefetchTracks = (tracks, count = WARM_LIST_TOP) => {
    // Phone: only look the top songs up (no audio download), so a tap starts streaming at once
    if (isMobileApp) {
      const ids = (tracks || []).slice(0, count).map(extractId).filter(id => id && YOUTUBE_ID.test(id));
      loadOnDevice().then((ondevice) => {
        ondevice?.warmUp();
        if (ids.length) ondevice?.preResolve(ids);
      });
      return;
    }
    (tracks || []).slice(0, count).forEach(warmTrack);
  };

  const autoCacheTrack = async (track, downloadedBlob = null) => {
    const trackId = extractId(track);
    if (!trackId || !YOUTUBE_ID.test(trackId) || cachedIdsRef.current.has(trackId)) return;
    if (!("caches" in window) || navigator.onLine === false || navigator.connection?.saveData) return;
    if (settingsRef.current.dataSaver) return;
    cachedIdsRef.current.add(trackId);
    try {
      const cache = await caches.open(AUDIO_CACHE);
      await cache.put(streamKey(trackId), downloadedBlob
        ? new Response(downloadedBlob, { status: 200, headers: { "content-type": downloadedBlob.type || "audio/mp4" } })
        : await fetchAudioForCache(streamKey(trackId)));

      // Keep only the most recent auto-cached songs; explicit downloads are never evicted
      const downloaded = new Set(readStored(DOWNLOADS_KEY).map(t => extractId(t)));
      const list = [trackId, ...readStored(AUTO_CACHE_KEY).filter(id => id !== trackId)];
      while (list.length > AUTO_CACHE_LIMIT) {
        const evicted = list.pop();
        if (!downloaded.has(evicted)) {
          await cache.delete(streamKey(evicted));
          cachedIdsRef.current.delete(evicted);
        }
      }
      writeStored(AUTO_CACHE_KEY, list);
      // Hum search: this song's melody is indexed on the device from the copy just cached
      import("@/lib/melody/index").then((m) => m.indexMelodyLater(track, downloadedBlob)).catch(() => {});
    } catch (e) {
      cachedIdsRef.current.delete(trackId);
      console.warn("Background caching failed", e);
    }
  };

  // ─── Library ─────────────────────────────────────────────

  const toggleLikeTrack = (track) => {
    if (!track) return;
    recordFeedback(track, likedRef.current.some((t) => t.id === track.id) ? "unlike" : "like");
    if (currentTrackRef.current?.id === track.id) reorderPendingRef.current = true;
    toggleLike(track);
  };

  const isTrackLiked = (trackId) => {
    return likedTracks.some(t => t.id === trackId);
  };

  const addTrackToPlaylist = (playlistId, track) => {
    if (!track) return;
    recordFeedback(track, "playlist");
    addToPlaylist(playlistId, track);
  };

  // Offline downloads: YouTube songs via the same-origin stream proxy, direct audio by URL
  const downloadTrack = async (track) => {
    if (typeof window === "undefined" || !("caches" in window) || !track) return false;
    const trackId = extractId(track);
    const key = trackId && YOUTUBE_ID.test(trackId)
      ? streamKey(trackId)
      : (track.url && DIRECT_AUDIO.test(track.url) ? track.url : null);
    if (!key) return false;

    try {
      const cache = await caches.open(AUDIO_CACHE);
      if (!(await cache.match(key))) {
        await cache.put(key, await fetchAudioForCache(key));
      }
      if (track.cover) {
        const imgRes = await fetch(track.cover, { mode: "no-cors" }).catch(() => null);
        if (imgRes) await cache.put(track.cover, imgRes).catch(() => {});
      }

      const list = readStored(DOWNLOADS_KEY);
      if (!list.some(t => t.id === track.id)) {
        writeStored(DOWNLOADS_KEY, [...list, lightTrack(track)]);
      }
      cachedIdsRef.current.add(trackId);
      return true;
    } catch (err) {
      console.warn("Global download track failed", err);
      return false;
    }
  };

  const deleteDownloadedTrack = async (trackId) => {
    if (typeof window === "undefined" || !("caches" in window)) return false;
    try {
      const list = readStored(DOWNLOADS_KEY);
      const track = list.find(t => t.id === trackId);
      if (track) {
        const cache = await caches.open(AUDIO_CACHE);
        const id = extractId(track);
        await cache.delete(streamKey(id));
        if (track.url) await cache.delete(track.url);
        if (track.cover) await cache.delete(track.cover);
        cachedIdsRef.current.delete(id);
      }
      writeStored(DOWNLOADS_KEY, list.filter(t => t.id !== trackId));
      return true;
    } catch (err) {
      console.warn("Global delete downloaded track failed", err);
      return false;
    }
  };

  // ─── Shared links ────────────────────────────────────────

  // Shows the shared-song banner; playback starts when the user taps it (autoplay needs a gesture)
  const openSharedTrack = async ({ id, title, artist }) => {
    if (!id || !YOUTUBE_ID.test(id)) return;
    setSharedTrackInfo({
      id,
      title: title || "Shared Song",
      artist: artist || "Someone shared a vibe with you",
      cover: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      url: `https://www.youtube.com/watch?v=${id}`,
      hue: Math.floor(Math.random() * 360)
    });
    if (title) return;

    // Older links carry only the id: look the metadata up
    try {
      const res = await fetch(apiUrl(`/api/search?q=${encodeURIComponent(id)}`));
      const data = await res.json();
      const match = data.tracks?.find(t => t.id === id);
      if (match) setSharedTrackInfo(prev => (prev?.id === id ? { ...prev, ...match } : prev));
    } catch (err) {
      console.warn("Failed to load shared track", err);
    }
  };

  const playSharedTrack = () => {
    const shared = sharedTrackInfo;
    if (!shared) return;
    playTrack(shared, [shared], true);
    setSharedTrackInfo(null);
  };

  const clearSharedTrack = () => setSharedTrackInfo(null);

  // The "Sound Aura" summary, from the whole lifetime of listening (every device), not just the
  // last 50 plays
  const getUserTasteProfile = useCallback(() => tasteFromTotals(lifetime), [lifetime]);

  // ─── Audio element events ────────────────────────────────

  const clearStallTimer = () => {
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  };

  // Re-open a dropped stream and continue from where it stopped, instead of skipping the song
  const recoverStream = () => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    const src = audio?.getAttribute('src');
    if (!audio || !track || !src) return false;
    const previous = recoveryRef.current.trackId === track.id ? recoveryRef.current.attempts : 0;
    if (previous >= MAX_STREAM_RECOVERIES) return false;
    const resumeAt = audio.currentTime || 0;
    recoveryRef.current = { trackId: track.id, attempts: previous + 1, resumeAt };

    // A MediaSource can't be attached twice: continue from the downloaded file instead
    if (mediaSourceUrlRef.current && src === mediaSourceUrlRef.current) {
      const download = onDeviceDownloadRef.current;
      if (!download.promise || download.id !== extractId(track)) return false;
      setIsBuffering(true);
      // Failures are handled where the download started (it retries once, then skips)
      download.promise.then((blob) => {
        // Already switched over (by that retry, or an earlier recovery)
        if (currentTrackRef.current?.id !== track.id || mediaSourceUrlRef.current !== src) return;
        mediaSourceUrlRef.current = null;
        onDeviceBlobRef.current = { id: download.id, blob };
        revokeBlobUrl();
        blobUrlRef.current = URL.createObjectURL(blob);
        audio.addEventListener('loadedmetadata', () => {
          if (resumeAt > 1) {
            try { audio.currentTime = resumeAt; } catch (e) {}
          }
        }, { once: true });
        audio.src = blobUrlRef.current;
        safePlay();
      }).catch(() => {});
      return true;
    }

    audio.addEventListener('loadedmetadata', () => {
      if (resumeAt > 1) {
        try { audio.currentTime = resumeAt; } catch (e) {}
      }
    }, { once: true });
    audio.src = src;
    setIsBuffering(true);
    safePlay();
    return true;
  };

  // A "Streaming..." that never ends: the connection stalled without an error event
  const startStallWatch = () => {
    const audio = audioRef.current;
    if (!audio || stallTimerRef.current) return;
    const limit = (audio.currentTime || 0) < 1 ? FIRST_BUFFER_TIMEOUT_MS : STALL_TIMEOUT_MS;
    stallTimerRef.current = setTimeout(() => {
      stallTimerRef.current = null;
      const a = audioRef.current;
      if (!a || a.paused || !currentTrackRef.current || a.readyState >= 3) return;
      // The phone is still fetching this song: its data will arrive (or the download fails and
      // retries on its own), so don't skip a song just because the connection is slow
      const download = onDeviceDownloadRef.current;
      if (download.active && download.id === extractId(currentTrackRef.current)) {
        startStallWatch();
        return;
      }
      if (recoverStream()) {
        toast("Weak connection — reconnecting…");
        startStallWatch();
      } else {
        handleStreamFailure();
      }
    }, limit);
  };

  const handleAudioError = () => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    // Ignore errors from an intentionally emptied element
    if (!audio || !track || !audio.getAttribute('src')) return;
    console.warn("Audio element error:", audio.error);
    clearStallTimer();

    // YouTube won't play this one in an embedded player (removed, private or embedding disabled)
    if (audio.error?.youtubeCode && audio.error.youtubeCode !== 5) {
      handleStreamFailure();
      return;
    }

    // Streaming failed but the song is saved on this device: play that copy instead
    const trackId = extractId(track);
    if (!USE_YOUTUBE_EMBED && !audio.src.startsWith('blob:') && cachedIdsRef.current.has(trackId)) {
      playFromCache(track, trackId, true);
      return;
    }

    // A dropped connection: reconnect and resume before giving up on the song
    if (recoverStream()) {
      startStallWatch();
      return;
    }
    handleStreamFailure();
  };

  const handleStreamFailure = () => {
    const track = currentTrackRef.current;
    if (!track) return;
    setIsBuffering(false);
    setIsPlaying(false);

    // No connection: don't burn through the queue; play this song once the phone is back online
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      waitingForNetworkRef.current = track;
      toast("You're offline — this song will play when you're back online", { variant: "error" });
      return;
    }

    // Prevent infinite skip loops during global YouTube outages
    consecutiveErrorsRef.current += 1;
    if (consecutiveErrorsRef.current > 3) {
      consecutiveErrorsRef.current = 0;
      console.error("Multiple stream failures detected. YouTube streaming is likely blocked.");
      toast(
        navigator.onLine !== false
          ? "YouTube streaming is currently disrupted. Playback paused."
          : "You're offline. Downloaded songs still play from your Profile.",
        { variant: "error", duration: 4500 }
      );
      return;
    }
    toast(`Couldn't stream "${shortTitle(track.title).slice(0, 30)}" — skipping`, { variant: "error" });
    playNext(true);
  };


  // Media events, shared by the app's <audio> element and the website's embedded YouTube player
  const mediaHandlers = {
    onPlay: () => {
      setIsPlaying(true);
      syncPositionState();
    },
    onPlaying: () => {
      clearStallTimer();
      setIsBuffering(false);
      consecutiveErrorsRef.current = 0;
      // Last song in the queue (e.g. one picked from Search): line up related songs now, so Up
      // Next shows what follows and the next song can preload
      const current = currentTrackRef.current;
      const q = queueRef.current;
      if (reorderPendingRef.current) reorderUpNext();
      // Top up early: with two songs or fewer left, line up related ones now, so Up Next never
      // runs dry and the next song can preload
      const position = current ? q.findIndex((t) => t.id === current.id) : -1;
      if (current && settingsRef.current.autoplay && position !== -1 && q.length - position - 1 <= 2) {
        extendQueueWithRadio(current).then(() => warmNextTrack());
      }
      warmNextTrack();
    },
    onPause: () => {
      clearStallTimer();
      setIsPlaying(false);
      flushListenStats();
      syncPositionState();
    },
    onEnded: () => {
      judgeListen(true);
      clearStallTimer();
      setProgress(0);
      if (loopAgain()) return;
      setIsPlaying(false);
      playNext(true);
    },
    onDurationChange: (e) => {
      if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
    },
    onLoadedMetadata: (e) => {
      setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0);
      syncPositionState();
    },
    onSeeked: syncPositionState,
    onTimeUpdate: (e) => {
      const a = e.currentTarget;
      const t = a.currentTime || 0;
      setProgress(t);
      if (Number.isFinite(a.duration)) setDuration(a.duration);

      // Count real listening time (seeks and stalls are excluded)
      if (!a.paused && lastTickRef.current !== null) {
        const delta = t - lastTickRef.current;
        if (delta > 0 && delta < 1.5) {
          pendingListenRef.current += delta;
          trackListenRef.current += delta;
          secondsHeardRef.current += delta;
          streamRef.current.heard += delta;
        }
      }
      countStream(a.duration);
      lastTickRef.current = t;
      if (pendingListenRef.current >= 10) flushListenStats();
      // Playing smoothly again after a reconnect: allow future recoveries
      if (recoveryRef.current.attempts && t > recoveryRef.current.resumeAt + 10) {
        recoveryRef.current.attempts = 0;
      }

      const track = currentTrackRef.current;
      // Songs downloaded on the phone are cached from that copy; other blobs came from the cache
      const deviceBlob = track && onDeviceBlobRef.current.id === extractId(track) ? onDeviceBlobRef.current.blob : null;
      if (!USE_YOUTUBE_EMBED && track && trackListenRef.current >= AUTO_CACHE_AFTER_SECONDS && (deviceBlob || !a.src.startsWith('blob:'))) {
        trackListenRef.current = -Infinity; // once per play
        autoCacheTrack(track, deviceBlob);
      }
    },
    onWaiting: () => {
      setIsBuffering(true);
      startStallWatch();
    },
    onError: handleAudioError,
  };
  mediaHandlersRef.current = mediaHandlers;

  return (
    <AudioContext.Provider value={{
      currentTrack, isPlaying, isBuffering, playTrack, togglePlay, seekTo, playNext, playPrevious, stopAudio, playHistory, queue, setQueue, removeFromQueue, addToQueue: queueByListener, isShuffle, toggleShuffle, syncUpNext, loopMode, cycleLoop, reorderQueue,
      likedTracks, toggleLikeTrack, isTrackLiked,
      customPlaylists, createPlaylist, deletePlaylist, renamePlaylist, addTrackToPlaylist, removeTrackFromPlaylist, toggleCollaborative,
      contextPlaylist, setContextPlaylist,
      downloadTrack, deleteDownloadedTrack,
      sharedTrackInfo, setSharedTrackInfo, clearSharedTrack, openSharedTrack, playSharedTrack,
      getUserTasteProfile, listenStats, prefetchTracks, afterglowRef, setRecapMode, importAfterglowHistory,
      settings, updateSettings, clearHistory, libraryReady,
      lifetime, syncNow, isSyncing: syncState === "syncing", syncState, pendingCount, lastSyncedAt,
      isCloudSynced: syncState === "synced", prepareSignOut, deleteCloudData
    }}>
      {children}
      {/* Always mounted: the very first tap must find an element to load and play synchronously.
          The website uses YouTube's embedded player instead (wired up on mount). */}
      {mounted && !USE_YOUTUBE_EMBED && (
        <audio
          ref={audioRef}
          preload="auto"
          style={{ display: "none" }}
          {...mediaHandlers}
        />
      )}
    </AudioContext.Provider>
  );
}

export const useAudio = () => useContext(AudioContext);

export const useAudioProgress = () => {
  const [progress, setProgressState] = useState(0);
  const [duration, setDurationState] = useState(0);

  useEffect(() => {
    if (!audioProgressEmitter) return;
    setProgressState(lastEmitted.progress);
    setDurationState(lastEmitted.duration);

    const onProgress = (e) => setProgressState(e.detail);
    const onDuration = (e) => setDurationState(e.detail);

    audioProgressEmitter.addEventListener('progress', onProgress);
    audioProgressEmitter.addEventListener('duration', onDuration);

    return () => {
      audioProgressEmitter.removeEventListener('progress', onProgress);
      audioProgressEmitter.removeEventListener('duration', onDuration);
    };
  }, []);

  return { progress, duration };
};
