"use client";
// Afterglow: the listener's year in music as a full-screen story. Every number comes from the
// listening diary (lib/afterglow), so it's exact. Tap right/left to move, hold to pause.
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence, animate } from "framer-motion";
import { X, SpeakerHigh, SpeakerSlash, ShareNetwork, DownloadSimple, ArrowCounterClockwise, Play, Repeat, FilmStrip } from "@phosphor-icons/react";
import { useAudio } from "@/contexts/AudioContext";
import { useUser } from "@/lib/auth";
import { buildAfterglow, MIN_PLAYS } from "@/lib/afterglow/insights";
import { ledgerYears } from "@/lib/afterglow/ledger";
import { sampleLedger } from "@/lib/afterglow/sample";
import { renderAfterglowCard, saveImage, saveFile } from "@/lib/afterglow/card";
import { renderAfterglowVideo, videoSupported } from "@/lib/afterglow/video";
import { captureScreen, screenRecorder, canRecordScreen, nextPaint } from "@/lib/afterglow/capture";
import { shareImage, appLink } from "@/lib/share";
import { artistImage } from "@/lib/catalog";
import { hiResImage } from "@/lib/musicTracks";
import { isMobileApp } from "@/lib/api";
import { existingYouTubeElement } from "@/lib/youtubeEmbed";
import { toast } from "@/lib/toast";
import styles from "./page.module.css";

const clean = (title = "") => title.split("|")[0].split("(")[0].split("[")[0].trim() || title;
const fmt = (n) => Number(n || 0).toLocaleString("en-US");
// A new name for every save, so a later save never replaces an earlier one
const stamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const EASE = [0.22, 1, 0.36, 1];

const PALETTES = {
  intro: ["#7c3aed", "#db2777", "#0ea5e9"],
  minutes: ["#4f46e5", "#a855f7", "#0891b2"],
  first: ["#be185d", "#7c3aed", "#d97706"],
  days: ["#047857", "#4f46e5", "#0891b2"],
  clock: ["#1e3a8a", "#7c3aed", "#0284c7"],
  artist: ["#db2777", "#9333ea", "#ea580c"],
  artists: ["#9333ea", "#2563eb", "#db2777"],
  song: ["#e11d48", "#a855f7", "#d97706"],
  songs: ["#7c3aed", "#db2777", "#0891b2"],
  repeat: ["#0e7490", "#a855f7", "#16a34a"],
  months: ["#4338ca", "#0284c7", "#c026d3"],
  explorer: ["#0f766e", "#4f46e5", "#c026d3"],
  persona: ["#c026d3", "#4338ca", "#db2777"],
  summary: ["#7c3aed", "#db2777", "#0ea5e9"],
};


// ─── Small building blocks ───

// Sharpest available artwork first, falling back step by step (an HD video frame doesn't exist for
// every song)
const sources = (url, hd) => {
  if (!url) return [];
  if (!hd) return [url];
  if (/i\.ytimg\.com\/vi\//.test(url)) return [url.replace(/\/(hq|mq|sd)?default\.jpg/, "/maxresdefault.jpg"), url.replace(/\/(hq|mq)?default\.jpg/, "/sddefault.jpg"), url];
  const hi = hiResImage(url, 1200);
  return hi !== url ? [hi, url] : [url];
};

function Cover({ track, src, className, round, hd = false }) {
  const list = useMemo(() => [...new Set(sources(src || track?.cover, hd))], [src, track?.cover, hd]);
  const [step, setStep] = useState(0);
  useEffect(() => setStep(0), [list]);
  const initials = (track?.artist || track?.title || "?").trim().slice(0, 1).toUpperCase();
  const style = round ? { borderRadius: "50%" } : undefined;
  if (step >= list.length) return <div className={`${className} ${styles.coverFallback}`} style={style}>{initials}</div>;
  return (
    <img
      src={list[step]}
      alt=""
      className={className}
      style={style}
      decoding="async"
      draggable={false}
      // YouTube serves a tiny grey placeholder (120x90) instead of a 404 for a missing HD frame
      onLoad={(e) => { if (e.currentTarget.naturalWidth <= 120 && step < list.length - 1) setStep(step + 1); }}
      onError={() => setStep(step + 1)}
    />
  );
}

// The artist's own photo when YouTube Music has one, else the cover of their top song
// undefined while looking it up (at most 1.5 s), then the photo or null
function useArtistPhoto(name) {
  const [url, setUrl] = useState(undefined);
  useEffect(() => {
    let live = true;
    setUrl(undefined);
    if (!name) { setUrl(null); return undefined; }
    const timer = setTimeout(() => live && setUrl((u) => (u === undefined ? null : u)), 1500);
    artistImage(name).then((u) => { if (live) setUrl(u || null); }).catch(() => live && setUrl(null));
    return () => { live = false; clearTimeout(timer); };
  }, [name]);
  return url;
}

function ArtistPhoto({ artist, className, hd = false }) {
  const photo = useArtistPhoto(artist?.name);
  if (photo === undefined) return <div className={`${className} ${styles.coverPending}`} />;
  return <Cover track={{ ...(artist?.topTrack || {}), artist: artist?.name }} src={photo || artist?.topTrack?.cover} className={className} round hd={hd} />;
}

function CountUp({ value, delay = 0, duration = 1.8, onDone }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const controls = animate(0, value, {
      duration, delay, ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => setShown(Math.round(v)),
      onComplete: () => onDone?.(),
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return <>{fmt(shown)}</>;
}

const Rise = ({ delay = 0, children, className, y = 24 }) => (
  <motion.div className={className} initial={{ opacity: 0, y }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay, ease: EASE }}>
    {children}
  </motion.div>
);

// Letters that fall into place
function Letters({ text, delay = 0, className, stagger = 0.035 }) {
  // Words stay whole (a long name wraps between words, never mid-word)
  let n = 0;
  return (
    <span className={className} aria-label={text}>
      {text.split(" ").map((word, w) => (
        <span key={w} style={{ display: "inline-block", whiteSpace: "nowrap" }} aria-hidden="true">
          {[...word].map((ch, i) => (
            <motion.span
              key={i}
              style={{ display: "inline-block" }}
              initial={{ opacity: 0, y: 30, rotateX: -80 }}
              animate={{ opacity: 1, y: 0, rotateX: 0 }}
              transition={{ duration: 0.6, delay: delay + (n++) * stagger, ease: EASE }}
            >
              {ch}
            </motion.span>
          ))}
          {w < text.split(" ").length - 1 && <span style={{ display: "inline-block", width: "0.28em" }} />}
        </span>
      ))}
    </span>
  );
}

// Sparks flying out from the centre (when a number lands, a winner is revealed)
function Burst({ delay = 0, count = 18, colors = ["#f0abfc", "#a855f7", "#38bdf8", "#fbbf24"] }) {
  const parts = useMemo(() => Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.2;
    const dist = 110 + (i % 5) * 28;
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, color: colors[i % colors.length], size: 4 + (i % 3) * 3 };
  }), [count]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={styles.burst} aria-hidden="true">
      {parts.map((p, i) => (
        <motion.span
          key={i}
          className={styles.spark}
          style={{ background: p.color, width: p.size, height: p.size }}
          initial={{ x: 0, y: 0, opacity: 0, scale: 0 }}
          animate={{ x: p.x, y: p.y, opacity: [0, 1, 0], scale: [0, 1.2, 0.4] }}
          transition={{ duration: 1.3, delay, ease: "easeOut" }}
        />
      ))}
    </div>
  );
}

// Falling ribbons for the song of the year
function Confetti({ delay = 0.6 }) {
  const pieces = useMemo(() => Array.from({ length: 34 }, (_, i) => ({
    left: (i * 37) % 100, rot: (i * 53) % 360, dur: 2.4 + (i % 5) * 0.35, d: delay + (i % 7) * 0.12,
    color: ["#f0abfc", "#a855f7", "#f472b6", "#38bdf8", "#fbbf24"][i % 5], w: 6 + (i % 3) * 3,
  })), [delay]);
  return (
    <div className={styles.confetti} aria-hidden="true">
      {pieces.map((p, i) => (
        <motion.span
          key={i}
          style={{ left: `${p.left}%`, background: p.color, width: p.w, height: p.w * 2.2 }}
          initial={{ y: -40, opacity: 0, rotate: p.rot }}
          animate={{ y: "105vh", opacity: [0, 1, 1, 0], rotate: p.rot + 540 }}
          transition={{ duration: p.dur, delay: p.d, ease: "easeIn" }}
        />
      ))}
    </div>
  );
}

// ─── Backdrop: drifting aurora + stars, recoloured per slide ───

function Aurora({ palette }) {
  const stars = useMemo(() => Array.from({ length: 28 }, (_, i) => ({
    left: (i * 61) % 100, top: (i * 37 + 11) % 100, size: 1 + (i % 3), delay: (i % 9) * 0.6,
  })), []);
  return (
    <div className={styles.aurora} aria-hidden="true">
      {palette.map((color, i) => (
        <motion.div key={i} className={`${styles.blob} ${styles[`blob${i}`]}`} animate={{ backgroundColor: color }} transition={{ duration: 1.4, ease: "easeInOut" }} />
      ))}
      {stars.map((s, i) => (
        <span key={i} className={styles.star} style={{ left: `${s.left}%`, top: `${s.top}%`, width: s.size, height: s.size, animationDelay: `${s.delay}s` }} />
      ))}
      <div className={styles.grain} />
    </div>
  );
}

// The quiet brand mark at the foot of every slide
const Mark = () => (
  <div className={styles.mark} aria-hidden="true">
    <img src="/logo-emblem.png" alt="" draggable={false} />
    <span>AuraSynq</span>
  </div>
);

// What's playing under the story. On the website the YouTube player itself sits in the disc
// (YouTube requires its player to stay visible).
function NowPlaying({ track, isPlaying }) {
  const discRef = useRef(null);
  useEffect(() => {
    if (isMobileApp) return undefined;
    const media = existingYouTubeElement();
    media?.showIn(discRef.current);
    return () => media?.showIn(null);
  }, [track?.id]);
  return (
    <motion.div className={styles.nowPlaying} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>
      <span className={`${styles.npDisc} ${isPlaying ? styles.npSpin : ""}`}>
        <img ref={discRef} src={track.cover} alt="" draggable={false} />
      </span>
      <span className={styles.npText}>
        <strong>{clean(track.title)}</strong>
        <small>{track.artist}</small>
      </span>
      <span className={`${styles.eq} ${isPlaying ? "" : styles.eqPaused}`} aria-hidden="true"><i /><i /><i /></span>
    </motion.div>
  );
}

// ─── Slides ───

function IntroSlide({ recap, onBegin, sample }) {
  const covers = recap.topSongs.slice(0, 6);
  return (
    <div className={styles.centered}>
      <div className={styles.orbitWrap}>
        <motion.div className={styles.emblemGlow} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 1.2, ease: EASE }}>
          <img src="/logo-emblem.png" alt="" draggable={false} />
        </motion.div>
        <div className={styles.orbit}>
          {covers.map((s, i) => {
            const angle = (i / covers.length) * 360;
            return (
              <div
                key={s.track.id}
                className={styles.orbitItem}
                style={{ transform: `rotate(${angle}deg) translateX(var(--orbit-r)) rotate(-${angle}deg)` }}
              >
                <motion.div
                  className={styles.counterSpin}
                  initial={{ opacity: 0, scale: 0 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.7, delay: 0.5 + i * 0.12, ease: EASE }}
                >
                  <div className={styles.counterSpinInner}><Cover track={s.track} className={styles.orbitCover} round /></div>
                </motion.div>
              </div>
            );
          })}
        </div>
      </div>
      <Rise delay={0.3} className={styles.kicker}>{sample ? "A preview of" : "Your year in sound"}</Rise>
      <h1 className={styles.introTitle}>
        <Letters text="Afterglow" delay={0.5} className={styles.shimmer} stagger={0.06} />
      </h1>
      <Rise delay={1.2} className={styles.introYear}>{recap.year}</Rise>
      <Rise delay={1.5} className={styles.lede}>
        {recap.since ? `Everything you played since ${recap.since}, replayed.` : "Every song you lived in this year, replayed."}
      </Rise>
      <motion.button
        className={styles.begin}
        onClick={onBegin}
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ delay: 1.9, duration: 0.6, ease: EASE }}
        whileTap={{ scale: 0.94 }}
      >
        Let&apos;s go
      </motion.button>
    </div>
  );
}

function MinutesSlide({ recap }) {
  const [landed, setLanded] = useState(false);
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>{recap.since ? `Since ${recap.since} you listened for` : "This year you listened for"}</Rise>
      <div className={styles.ringWrap}>
        <svg viewBox="0 0 200 200" className={styles.ring}>
          <defs>
            <linearGradient id="ag-ring" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#a855f7" /><stop offset="100%" stopColor="#ec4899" />
            </linearGradient>
          </defs>
          <circle cx="100" cy="100" r="88" className={styles.ringTrack} />
          <motion.circle cx="100" cy="100" r="88" className={styles.ringFill} stroke="url(#ag-ring)"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 2.2, ease: [0.16, 1, 0.3, 1], delay: 0.3 }} />
        </svg>
        <div className={styles.ringCenter}>
          <div className={styles.giant}><CountUp value={recap.totalMinutes} delay={0.3} duration={2.2} onDone={() => setLanded(true)} /></div>
          <div className={styles.unit}>minutes</div>
        </div>
        {landed && <Burst />}
      </div>
      <Rise delay={2.4} className={styles.fact}>That&apos;s <b>{recap.totalHours} hours</b> of music</Rise>
      <Rise delay={2.8} className={styles.factSub}>across {fmt(recap.plays)} plays on {fmt(recap.daysListened)} days</Rise>
    </div>
  );
}

function FirstSlide({ recap }) {
  const { track, date } = recap.firstSong;
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>It all started on {date} with</Rise>
      <div className={styles.recordStage}>
        <motion.div className={styles.sleeve} initial={{ x: -30, opacity: 0 }} animate={{ x: -50, opacity: 1 }} transition={{ duration: 0.8, ease: EASE }}>
          <Cover track={track} className={styles.sleeveCover} hd />
        </motion.div>
        <motion.div className={styles.vinyl} initial={{ x: -60, opacity: 0 }} animate={{ x: 50, opacity: 1 }} transition={{ duration: 1.2, delay: 0.5, ease: EASE }}>
          <div className={styles.vinylSpin}>
            <Cover track={track} className={styles.vinylLabel} round />
          </div>
        </motion.div>
      </div>
      <Rise delay={1.2} className={styles.songTitle}>{clean(track.title)}</Rise>
      <Rise delay={1.4} className={styles.songArtist}>{track.artist}</Rise>
      <Rise delay={1.9} className={styles.factSub}>{recap.since ? "The first song in your Afterglow." : `Your first song of ${recap.year}.`}</Rise>
    </div>
  );
}

function DaysSlide({ recap }) {
  // One row per month (from the first to the last month with listening), one dot per day
  const rows = useMemo(() => {
    const keys = Object.keys(recap.calendar).filter((k) => recap.calendar[k] > 0).sort();
    if (!keys.length) return null;
    const max = Math.max(...keys.map((k) => recap.calendar[k]));
    const firstMonth = Number(keys[0].slice(0, 2)) - 1;
    const lastMonth = Number(keys[keys.length - 1].slice(0, 2)) - 1;
    const out = [];
    for (let m = firstMonth; m <= lastMonth; m++) {
      const days = new Date(Number(recap.year), m + 1, 0).getDate();
      const cells = [];
      for (let d = 1; d <= 31; d++) {
        const key = `${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const mins = d <= days ? recap.calendar[key] || 0 : 0;
        cells.push({ key, mins, real: d <= days, level: mins ? Math.max(1, Math.ceil((mins / max) * 4)) : 0 });
      }
      out.push({ month: recap.months[m].short, cells });
    }
    return out;
  }, [recap]);
  const biggestKey = useMemo(() => Object.entries(recap.calendar).sort((a, b) => b[1] - a[1])[0]?.[0], [recap]);
  const cell = rows ? Math.max(5, Math.min(9, Math.floor(260 / (rows.length > 1 ? 31 : 16)) - 2)) : 8;
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>You showed up for music on</Rise>
      <div className={styles.bigLine}><span className={styles.giantSm}><CountUp value={recap.daysListened} duration={1.4} /></span> days</div>
      {rows && (
        <div className={styles.heat} style={{ "--cell": `${cell}px` }}>
          {rows.map((row, r) => (
            <div key={row.month} className={styles.heatRow}>
              <span className={styles.heatMonth}>{row.month}</span>
              {row.cells.map((d, c) => (
                <span
                  key={d.key}
                  className={`${styles.heatCell} ${styles[`lv${d.level}`]} ${d.key === biggestKey && d.mins ? styles.heatPeak : ""}`}
                  style={{ animationDelay: `${0.5 + r * 0.08 + c * 0.012}s`, visibility: d.real ? "visible" : "hidden" }}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      <div className={styles.factRow}>
        {recap.streak && (
          <Rise delay={1.6} className={styles.factChip}>
            <span><b>{recap.streak.length}-day</b> streak</span>
            <small>{recap.streak.start === recap.streak.end ? recap.streak.start : `${recap.streak.start} – ${recap.streak.end}`}</small>
          </Rise>
        )}
        {recap.biggestDay && (
          <Rise delay={1.9} className={styles.factChip}>
            <span><b>{fmt(recap.biggestDay.minutes)} min</b> biggest day</span>
            <small>{recap.biggestDay.date}</small>
          </Rise>
        )}
      </div>
    </div>
  );
}

function ClockSlide({ recap }) {
  const max = Math.max(...recap.hours, 1);
  const peakAngle = recap.peakHour.hour * 15;
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>Your music clock</Rise>
      <div className={styles.clockWrap}>
        <svg viewBox="-120 -120 240 240" className={styles.clock}>
          <circle r="34" className={styles.clockCore} />
          {recap.hours.map((m, h) => {
            const len = 8 + (m / max) * 70;
            const angle = h * 15 - 90;
            const rad = (angle * Math.PI) / 180;
            const x1 = Math.cos(rad) * 40;
            const y1 = Math.sin(rad) * 40;
            const x2 = Math.cos(rad) * (40 + len);
            const y2 = Math.sin(rad) * (40 + len);
            const peak = h === recap.peakHour.hour;
            return (
              <motion.line key={h} x1={x1} y1={y1} x2={x2} y2={y2}
                className={peak ? styles.clockPeak : styles.clockBar}
                initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: m ? 1 : 0.25 }}
                transition={{ delay: 0.4 + h * 0.05, duration: 0.6, ease: EASE }} />
            );
          })}
          {[["12 AM", 0, -112], ["6 AM", 112, 4], ["12 PM", 0, 118], ["6 PM", -112, 4]].map(([t, x, y]) => (
            <text key={t} x={x} y={y} className={styles.clockLabel}>{t}</text>
          ))}
          <motion.g initial={{ rotate: 0 }} animate={{ rotate: peakAngle }} transition={{ delay: 1.6, duration: 1.4, ease: EASE }}>
            <line x1="0" y1="0" x2="0" y2="-30" className={styles.clockHand} />
          </motion.g>
          <circle r="4" fill="#fff" />
        </svg>
      </div>
      <Rise delay={2.2} className={styles.fact}>You listened most around <b>{recap.peakHour.label}</b></Rise>
      <Rise delay={2.7} className={styles.personaInline}>
        <span>You&apos;re a</span>
        <strong className={styles.shimmer}>{recap.daypart.name}</strong>
      </Rise>
      <Rise delay={3.1} className={styles.factSub}>{recap.daypart.share}% of your listening · most on {recap.peakWeekday}s</Rise>
    </div>
  );
}

function ArtistSlide({ recap }) {
  const a = recap.topArtists[0];
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>Your top artist</Rise>
      <div className={styles.artistStage}>
        {[0, 1, 2].map((i) => <span key={i} className={styles.ripple} style={{ animationDelay: `${i * 0.8}s` }} />)}
        <div className={styles.conic} />
        <motion.div initial={{ scale: 0.3, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 1.2, ease: EASE, delay: 0.3 }}>
          <ArtistPhoto artist={a} className={styles.artistCover} hd />
        </motion.div>
      </div>
      <h2 className={styles.artistName}><Letters text={a.name} delay={1.1} /></h2>
      <Rise delay={1.9} className={styles.fact}><b><CountUp value={a.minutes} delay={1.9} duration={1.4} /></b> minutes together</Rise>
      <Rise delay={2.3} className={styles.factSub}>{fmt(a.plays)} plays · {a.songs} of their songs</Rise>
    </div>
  );
}

function RankList({ title, rows }) {
  const top = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className={styles.listSlide}>
      <Rise className={styles.listTitle}>{title}</Rise>
      <div className={styles.rankList}>
        {rows.map((row, i) => (
          <motion.div
            key={row.key}
            className={`${styles.rankRow} ${i === 0 ? styles.rankFirst : ""}`}
            initial={{ opacity: 0, x: i % 2 ? 80 : -80, rotateY: i % 2 ? -25 : 25 }}
            animate={{ opacity: 1, x: 0, rotateY: 0 }}
            transition={{ delay: 0.4 + i * 0.22, duration: 0.8, ease: EASE }}
          >
            <span className={styles.rankNum}>{i + 1}</span>
            {row.artist ? <ArtistPhoto artist={row.artist} className={styles.rankCover} /> : <Cover track={row.track} className={styles.rankCover} round={row.round} />}
            <div className={styles.rankText}>
              <strong>{row.name}</strong>
              <small>{row.detail}</small>
              <motion.span className={styles.rankBar} initial={{ scaleX: 0 }} animate={{ scaleX: row.value / top }} transition={{ delay: 0.9 + i * 0.22, duration: 1, ease: EASE }} />
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

function SongSlide({ recap, onPlay }) {
  const s = recap.topSongs[0];
  return (
    <div className={styles.centered}>
      <Confetti />
      <Rise className={styles.kicker}>Your song of the year</Rise>
      <motion.div className={styles.bigVinyl} initial={{ scale: 0.4, rotate: -90, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ duration: 1.3, ease: EASE, delay: 0.2 }}>
        <div className={styles.vinylSpin}><Cover track={s.track} className={styles.bigVinylLabel} round hd /></div>
      </motion.div>
      <Rise delay={1} className={styles.songTitle}>{clean(s.track.title)}</Rise>
      <Rise delay={1.2} className={styles.songArtist}>{s.track.artist}</Rise>
      <Rise delay={1.7} className={styles.fact}>Played <b><CountUp value={s.plays} delay={1.7} duration={1.2} /> times</b> · {fmt(s.minutes)} min</Rise>
      {s.firstPlayed && <Rise delay={2.1} className={styles.factSub}>First played {s.firstPlayed}</Rise>}
      {onPlay && (
        <motion.button className={styles.playChip} onClick={() => onPlay(s.track)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 2.4 }} whileTap={{ scale: 0.94 }}>
          <Play size={14} weight="fill" /> Play it
        </motion.button>
      )}
    </div>
  );
}

function RepeatSlide({ recap }) {
  const { track, times } = recap.repeatSong;
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>On repeat</Rise>
      <div className={styles.repeatStage}>
        {[0, 1, 2, 3].map((i) => <span key={i} className={styles.ripple} style={{ animationDelay: `${i * 0.5}s` }} />)}
        <div className={styles.loopRing}><Repeat size={28} weight="bold" /></div>
        <Cover track={track} className={styles.repeatCover} round hd />
        <motion.div className={styles.times} initial={{ scale: 0, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={{ delay: 1, type: "spring", stiffness: 260, damping: 12 }}>
          ×<CountUp value={times} delay={1} duration={1} />
        </motion.div>
      </div>
      <Rise delay={1.4} className={styles.fact}>You played <b>{clean(track.title)}</b></Rise>
      <Rise delay={1.7} className={styles.fact}><b>{times} times in a row.</b></Rise>
      <Rise delay={2.1} className={styles.factSub}>Some songs you just can&apos;t leave.</Rise>
    </div>
  );
}

function MonthsSlide({ recap }) {
  const firstActive = recap.months.findIndex((m) => m.minutes > 0 || m.plays > 0);
  const months = recap.months.slice(Math.max(0, Math.min(firstActive, 12 - 6)));
  const max = Math.max(...months.map((m) => m.minutes), 1);
  const peak = recap.peakMonth;
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>Your year, month by month</Rise>
      <div className={styles.bars}>
        {months.map((m, i) => (
          <div key={m.name} className={styles.barCol}>
            <motion.div
              className={`${styles.bar} ${m.name === peak?.name ? styles.barPeak : ""}`}
              initial={{ scaleY: 0 }}
              animate={{ scaleY: Math.max(0.03, m.minutes / max) }}
              transition={{ delay: 0.4 + i * 0.09, type: "spring", stiffness: 120, damping: 14 }}
            />
            <span className={styles.barLabel}>{m.short[0]}</span>
          </div>
        ))}
      </div>
      {peak && (
        <>
          <Rise delay={1.8} className={styles.fact}><b>{peak.name}</b> was your biggest month</Rise>
          <Rise delay={2.1} className={styles.factSub}>{fmt(peak.minutes)} minutes · {fmt(peak.plays)} plays</Rise>
          {peak.song && (
            <Rise delay={2.5} className={styles.miniSong}>
              <Cover track={peak.song} className={styles.miniCover} />
              <div><small>Song of the month</small><strong>{clean(peak.song.title)}</strong></div>
            </Rise>
          )}
        </>
      )}
    </div>
  );
}

function ExplorerSlide({ recap }) {
  const n = Math.min(recap.uniqueArtists, 48);
  const dots = useMemo(() => {
    let seed = 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    return Array.from({ length: n }, () => ({ x: 8 + rnd() * 284, y: 8 + rnd() * 164, r: 1.5 + rnd() * 2.5 }));
  }, [n]);
  const links = useMemo(() => dots.slice(1).map((d, i) => {
    let best = 0, bestD = Infinity;
    for (let j = 0; j <= i; j++) { const dd = (dots[j].x - d.x) ** 2 + (dots[j].y - d.y) ** 2; if (dd < bestD) { bestD = dd; best = j; } }
    return [dots[best], d];
  }), [dots]);
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>Your sound universe</Rise>
      <svg viewBox="0 0 300 180" className={styles.constellation}>
        {links.map(([a, b], i) => (
          <motion.line key={`l${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={styles.link}
            initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 0.5 }} transition={{ delay: 0.6 + i * 0.04, duration: 0.5 }} />
        ))}
        {dots.map((d, i) => (
          <motion.circle key={i} cx={d.x} cy={d.y} r={d.r} className={styles.dot}
            initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.3 + i * 0.04, type: "spring", stiffness: 300, damping: 14 }} />
        ))}
      </svg>
      <div className={styles.statPair}>
        <Rise delay={0.8} className={styles.stat}><span className={styles.giantSm}><CountUp value={recap.uniqueSongs} delay={0.8} /></span><small>different songs</small></Rise>
        <Rise delay={1.1} className={styles.stat}><span className={styles.giantSm}><CountUp value={recap.uniqueArtists} delay={1.1} /></span><small>artists</small></Rise>
      </div>
      {(recap.likedThisYear > 0 || recap.shares > 0) && (
        <Rise delay={2} className={styles.factSub}>
          {[recap.likedThisYear > 0 && `${fmt(recap.likedThisYear)} songs liked`, recap.shares > 0 && `${fmt(recap.shares)} shared`].filter(Boolean).join(" · ")}
        </Rise>
      )}
    </div>
  );
}

function PersonaSlide({ recap }) {
  return (
    <div className={styles.centered}>
      <Rise className={styles.kicker}>Your listening personality</Rise>
      <div className={styles.flipScene}>
        <motion.div className={styles.flipCard} initial={{ rotateY: 180 }} animate={{ rotateY: 0 }} transition={{ delay: 1, duration: 1.2, ease: EASE }}>
          <div className={styles.flipBack}><img src="/logo-emblem.png" alt="" draggable={false} /></div>
          <div className={styles.flipFront}>
            <span className={styles.personaTag}>{recap.year}</span>
            <h2 className={styles.shimmer}>{recap.persona.name}</h2>
            <p>{recap.persona.line}</p>
          </div>
        </motion.div>
        <Burst delay={1.8} count={22} />
      </div>
      <Rise delay={2.4} className={styles.factSub}>Why: {recap.persona.reason}</Rise>
    </div>
  );
}

function SummarySlide({ recap, onShare, onDownload, onVideo, onAll, onReplay, busy }) {
  return (
    <div className={styles.summary}>
      <motion.div className={styles.summaryCard} initial={{ y: 40, opacity: 0, scale: 0.94 }} animate={{ y: 0, opacity: 1, scale: 1 }} transition={{ duration: 0.9, ease: EASE }}>
        <div className={styles.summaryTag}>AFTERGLOW {recap.year}</div>
        <div className={styles.summaryHead}>
          {recap.topArtists[0] ? <ArtistPhoto artist={recap.topArtists[0]} className={styles.summaryCover} hd /> : <Cover track={recap.topSongs[0]?.track} className={styles.summaryCover} round />}
        </div>
        <div className={styles.summaryCols}>
          <div>
            <h4>Top Artists</h4>
            {recap.topArtists.map((a, i) => (
              <motion.p key={a.name} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.5 + i * 0.08 }}>
                <span>{i + 1}</span>{a.name}
              </motion.p>
            ))}
          </div>
          <div>
            <h4>Top Songs</h4>
            {recap.topSongs.map((s, i) => (
              <motion.p key={s.track.id} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.6 + i * 0.08 }}>
                <span>{i + 1}</span>{clean(s.track.title)}
              </motion.p>
            ))}
          </div>
        </div>
        <div className={styles.summaryTiles}>
          <div><small>Minutes listened</small><strong>{fmt(recap.totalMinutes)}</strong></div>
          <div><small>Personality</small><strong className={styles.tileSm}>{recap.persona.name}</strong></div>
        </div>
        <div className={styles.summaryMark}><img src="/logo-emblem.png" alt="" draggable={false} /><span>AuraSynq</span></div>
      </motion.div>
      <motion.div className={styles.summaryActions} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1 }}>
        <button className={styles.actionIcon} onClick={onReplay} aria-label="Replay"><ArrowCounterClockwise size={18} weight="bold" /></button>
        <button className={styles.actionGhost} onClick={onDownload} disabled={busy}><DownloadSimple size={18} weight="bold" /> Image</button>
        {onVideo && <button className={styles.actionGhost} onClick={onVideo} disabled={busy}><FilmStrip size={18} weight="bold" /> Video</button>}
        <button className={styles.actionMain} onClick={onShare} disabled={busy}><ShareNetwork size={18} weight="bold" /> Share</button>
      </motion.div>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.3 }}>
        <button className={styles.allLink} onClick={onAll} disabled={busy}>Save every screen as an image</button>
      </motion.div>
    </div>
  );
}

// ─── Not enough listening yet ───

function Forming({ recap, onPreview, onClose }) {
  const progress = Math.min(1, recap.plays / MIN_PLAYS);
  return (
    <div className={styles.centered}>
      <div className={styles.formingOrb}>
        <svg viewBox="0 0 200 200" className={styles.ring}>
          <circle cx="100" cy="100" r="88" className={styles.ringTrack} />
          <motion.circle cx="100" cy="100" r="88" className={styles.ringFill} stroke="#c084fc" initial={{ pathLength: 0 }} animate={{ pathLength: progress }} transition={{ duration: 1.4, ease: EASE }} />
        </svg>
        <img src="/logo-emblem.png" alt="" draggable={false} />
      </div>
      <Rise className={styles.kicker}>Your year in sound</Rise>
      <Rise delay={0.2} className={styles.formingTitle}>Your afterglow is still forming</Rise>
      <Rise delay={0.4} className={styles.lede}>
        Play {recap.needed} more {recap.needed === 1 ? "song" : "songs"} for at least 30 seconds each and your year in music unlocks. Every number in it comes from what you actually listen to.
      </Rise>
      <Rise delay={0.6} className={styles.formingActions}>
        <button className={styles.actionMain} onClick={onClose}>Start listening</button>
        <button className={styles.actionGhost} onClick={onPreview}>See a sample</button>
      </Rise>
    </div>
  );
}

// ─── The story ───

export default function AfterglowPage() {
  const router = useRouter();
  const { afterglowRef, likedTracks, playHistory, playTrack, isPlaying, togglePlay, currentTrack, listenStats, setRecapMode, importAfterglowHistory, lastSyncedAt } = useAudio();
  const { user } = useUser();
  const [imported, setImported] = useState(0);
  // Listening from before the diary existed comes in once, as soon as the account's data is merged
  useEffect(() => {
    if (importAfterglowHistory?.(user?.createdAt || null)) setImported((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenStats.totalSeconds, playHistory, lastSyncedAt, user?.createdAt]);
  const [muted, setMuted] = useState(false);
  const currentIdRef = useRef(null);
  currentIdRef.current = currentTrack?.id || null;
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const [sample, setSample] = useState(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState(0);
  // Long jobs show a card: { title, sub, progress (0..1 or null) }
  const [job, setJob] = useState(null);
  // "record": the story is being recorded as a video; shot: a screenshot is being taken right now
  const [mode, setMode] = useState(null);
  const [shot, setShot] = useState(false);
  const recorderRef = useRef(null);
  const shellRef = useRef(null);
  const slideStartRef = useRef(Date.now());
  const holdRef = useRef({ timer: null, held: false });

  const year = useMemo(() => {
    const now = String(new Date().getFullYear());
    if (typeof window !== "undefined") {
      const asked = new URLSearchParams(window.location.search).get("year");
      if (asked && /^\d{4}$/.test(asked)) return asked;
    }
    return now;
  }, []);

  // Built from the diary once the library has loaded (playHistory/listenStats change then); kept
  // fixed once the story is running so it doesn't shift under the listener
  const [recap, setRecap] = useState(null);
  useEffect(() => {
    if (index > 0 || mode) return;
    if (sample) {
      const own = [...(playHistory || []), ...(likedTracks || [])].filter((t, i, all) => t?.id && all.findIndex((x) => x.id === t.id) === i);
      setRecap({ ...buildAfterglow(sampleLedger(own, Number(year)), year), sample: true });
      return;
    }
    let built = buildAfterglow(afterglowRef?.current, year, { liked: likedTracks });
    // Early January with nothing yet: last year's story is the one worth showing
    if (!built.ready) {
      const previous = ledgerYears(afterglowRef?.current).find((y) => y < year);
      if (previous) { const old = buildAfterglow(afterglowRef.current, previous, { liked: likedTracks }); if (old.ready) built = old; }
    }
    setRecap(built);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, playHistory, likedTracks, listenStats.totalSeconds, year, imported]);

  useEffect(() => {
    if (!recap?.ready) return;
    const urls = [
      ...recap.topSongs.map((s) => s.track.cover),
      ...recap.topArtists.map((a) => a.topTrack?.cover),
      recap.firstSong?.track.cover, recap.repeatSong?.track.cover, recap.peakMonth?.song?.cover,
    ].filter(Boolean);
    const warm = (url) => { const img = new Image(); img.decoding = "async"; img.src = url; };
    [...new Set(urls)].forEach(warm);
    // artist photos: looked up and downloaded during the intro, so they're ready when shown
    recap.topArtists.forEach((a, i) => artistImage(a.name).then((url) => url && warm(i === 0 || recap.topArtists.length === 1 ? hiResImage(url, 1200) : url)).catch(() => {}));
  }, [recap]);

  const slides = useMemo(() => {
    if (!recap?.ready) return [];
    const activeMonths = recap.months.filter((m) => m.minutes > 0).length;
    return [
      { id: "intro", dur: null },
      { id: "minutes", dur: 7500 },
      recap.firstSong && { id: "first", dur: 6500 },
      { id: "days", dur: 8000 },
      { id: "clock", dur: 8500 },
      recap.topArtists[0] && { id: "artist", dur: 7500 },
      recap.topArtists.length > 1 && { id: "artists", dur: 8000 },
      recap.topSongs[0] && { id: "song", dur: 8500 },
      recap.topSongs.length > 1 && { id: "songs", dur: 8000 },
      recap.repeatSong && recap.repeatSong.times >= 3 && { id: "repeat", dur: 6500 },
      activeMonths >= 2 && { id: "months", dur: 8000 },
      { id: "explorer", dur: 7000 },
      { id: "persona", dur: 8000 },
      { id: "summary", dur: null },
    ].filter(Boolean);
  }, [recap]);

  const slide = slides[index];
  useEffect(() => { slideStartRef.current = Date.now(); }, [index, runId]);

  // While recording, every slide gets the time its animations need (about 5 s): the whole story
  // in about a minute, the length of a story post
  const durationOf = (s) => {
    if (mode !== "record") return s.dur;
    if (s.id === "intro") return null;
    return s.id === "summary" ? 5500 : 4800;
  };

  const close = useCallback(() => {
    setRecapMode?.(false);
    if (window.history.length > 1) router.back(); else router.replace("/");
  }, [router]); // eslint-disable-line react-hooks/exhaustive-deps
  const next = useCallback(() => setIndex((i) => Math.min(i + 1, slides.length - 1)), [slides.length]);
  const prev = useCallback(() => setIndex((i) => Math.max(i - 1, 0)), []);

  // ─── Soundtrack: each moment plays its own song (the recap's songs never count as listening) ───
  const playable = (t) => !!t && /^[\w-]{11}$/.test(t.id);
  const soundtrackFor = useCallback((id) => {
    if (!recap?.ready) return null;
    const top = recap.topSongs[0]?.track;
    switch (id) {
      case "first": return recap.firstSong?.track || top;
      case "artist": case "artists": return recap.topArtists[0]?.topTrack || top;
      case "repeat": return recap.repeatSong?.track || top;
      case "months": return recap.peakMonth?.song || top;
      default: return top;
    }
  }, [recap]);
  const recapQueue = useMemo(() => {
    if (!recap?.ready) return [];
    const all = [...recap.topSongs.map((s) => s.track), recap.firstSong?.track, recap.repeatSong?.track, ...recap.topArtists.map((a) => a.topTrack), recap.peakMonth?.song];
    return all.filter((t, i) => playable(t) && all.findIndex((x) => x?.id === t.id) === i);
  }, [recap]); // eslint-disable-line react-hooks/exhaustive-deps

  // A short settle time, so tapping quickly through slides doesn't start a load for each one.
  // A recording keeps one song (the song of the year) all the way through, with no gaps.
  useEffect(() => {
    if (index === 0 || muted || !slide) return;
    const track = mode === "record" ? recap.topSongs[0]?.track : soundtrackFor(slide.id);
    if (!playable(track)) return;
    const timer = setTimeout(() => {
      if (currentIdRef.current === track.id) { if (!isPlayingRef.current) togglePlay(); return; }
      playTrack(track, recapQueue);
    }, index === 1 ? 0 : 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, muted, slide?.id, mode]);

  const toggleSound = () => {
    if (!muted) { setMuted(true); if (isPlaying) togglePlay(); }
    else setMuted(false); // the effect above plays this slide's song
  };

  const begin = () => {
    setRecapMode?.(true);
    setIndex(1);
  };

  // ─── Video: the story itself, recorded as it plays ───

  const captureClass = (on) => document.documentElement.classList.toggle("ag-capture", on);

  const finishRecording = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setMode(null);
    captureClass(false);
    setPaused(true);
    setJob({ title: "Saving your Afterglow video", sub: "Almost there", progress: null });
    try {
      const result = await rec.stop(`AuraSynq-Afterglow-${recap?.year}-${stamp()}`);
      toast(result === "saved" ? "Video saved · Movies/AuraSynq" : result === "failed" ? "Couldn't save the video" : "Ready to save");
    } catch (e) {
      toast("Couldn't save the video");
    } finally {
      setJob(null);
      setPaused(false);
    }
  }, [recap?.year]);

  // Devices that can't record their screen get the drawn-card video
  const saveDrawnVideo = async () => {
    setBusy(true);
    setPaused(true);
    setJob({ title: "Creating your Afterglow video", sub: "Keep the app open · about 20 seconds", progress: 0 });
    try {
      const leadImage = recap.topArtists[0] ? await Promise.race([artistImage(recap.topArtists[0].name), new Promise((r) => setTimeout(() => r(null), 2500))]) : null;
      const { blob, extension } = await renderAfterglowVideo({ ...recap, leadImage }, { onProgress: (p) => setJob((j) => j && { ...j, progress: p }) });
      const result = await saveFile(blob, `AuraSynq-Afterglow-${recap.year}-${stamp()}.${extension}`, "Movies/AuraSynq");
      toast(result === "saved" ? "Video saved · Movies/AuraSynq" : result === "failed" ? "Couldn't save the video" : "Ready to save");
    } catch (e) {
      toast("Couldn't create the video on this device");
    } finally {
      setJob(null);
      setBusy(false);
      setPaused(false);
    }
  };

  const recordVideo = async () => {
    if (busy) return;
    if (!canRecordScreen()) { saveDrawnVideo(); return; }
    setBusy(true);
    setPaused(true);
    setRecapMode?.(true);
    setMuted(false);
    // the soundtrack is already playing when the recording starts
    const top = recap.topSongs[0]?.track;
    if (playable(top) && currentIdRef.current !== top.id) playTrack(top, recapQueue);
    else if (playable(top) && !isPlayingRef.current) togglePlay();
    const rec = screenRecorder();
    try {
      await rec.start();
    } catch (e) {
      setBusy(false);
      setPaused(false);
      if (!/cancel/i.test(e?.message || "")) toast("Couldn't start the recording");
      return;
    }
    recorderRef.current = rec;
    captureClass(true);
    setMode("record");
    setRunId((r) => r + 1);
    setIndex(0);
    setPaused(false);
    setBusy(false);
  };

  // The intro is shown for a moment, then the story starts by itself
  useEffect(() => {
    if (mode !== "record" || index !== 0) return undefined;
    const timer = setTimeout(() => setIndex(1), 2600);
    return () => clearTimeout(timer);
  }, [mode, index]);

  // Leaving the screen ends (and keeps) a recording
  useEffect(() => () => {
    setRecapMode?.(false);
    if (recorderRef.current) {
      recorderRef.current.stop(`AuraSynq-Afterglow-${stamp()}`).catch(() => {});
      recorderRef.current = null;
      document.documentElement.classList.remove("ag-capture");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Images: exactly what's on screen, without the buttons ───

  const SETTLE_MS = 4000; // every slide's entrance animation has finished by then
  const settle = async () => {
    const wait = SETTLE_MS - (Date.now() - slideStartRef.current);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  };
  const shoot = async (id) => {
    setShot(true);
    captureClass(true);
    await nextPaint();
    try {
      return await captureScreen(shellRef.current, `AuraSynq-Afterglow-${recap.year}-${id}-${stamp()}.png`);
    } finally {
      setShot(false);
      captureClass(false);
    }
  };
  const saveThisScreen = async () => {
    if (busy || !slide) return;
    setBusy(true);
    setPaused(true);
    await settle();
    const result = await shoot(slide.id);
    toast(result === "saved" ? "Saved to your gallery · Pictures/AuraSynq" : "Couldn't save the image");
    setPaused(false);
    setBusy(false);
  };
  const saveAllScreens = async () => {
    if (busy) return;
    setBusy(true);
    setPaused(true);
    const order = slides.map((_, i) => i).filter((i) => i > 0);
    let saved = 0;
    for (let n = 0; n < order.length; n++) {
      setJob({ title: "Saving every screen", sub: `Screen ${n + 1} of ${order.length}`, progress: n / order.length });
      setIndex(order[n]);
      await new Promise((r) => setTimeout(r, SETTLE_MS + 150));
      if ((await shoot(slides[order[n]].id)) === "saved") saved += 1;
    }
    setJob(null);
    setPaused(false);
    setBusy(false);
    toast(saved === order.length ? `All ${saved} screens saved · Pictures/AuraSynq` : `${saved} of ${order.length} screens saved`);
  };

  // Pause when the app goes to the background; arrow keys on the web
  useEffect(() => {
    const onVis = () => {
      const hidden = document.visibilityState === "hidden";
      if (hidden && recorderRef.current) finishRecording(); // never record other apps
      setPaused(hidden);
    };
    const onKey = (e) => {
      if (mode === "record") return;
      if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); if (index > 0) next(); }
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "Escape") close();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("keydown", onKey); };
  }, [index, next, prev, close, mode, finishRecording]);

  // Tap right = next, tap left = back, hold = pause (buttons inside slides work as normal).
  // During a recording, a tap ends it early.
  const onPointerDown = (e) => {
    if (e.target.closest("button") || job || mode) return;
    holdRef.current.held = false;
    clearTimeout(holdRef.current.timer);
    holdRef.current.timer = setTimeout(() => { holdRef.current.held = true; setPaused(true); }, 220);
  };
  const onPointerUp = (e) => {
    if (mode === "record") { finishRecording(); return; }
    if (e.target.closest("button") || job || busy) return;
    clearTimeout(holdRef.current.timer);
    if (holdRef.current.held) { holdRef.current.held = false; setPaused(false); return; }
    if (!slide || slide.id === "intro") return;
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) prev(); else if (slide.id !== "summary") next();
  };

  const makeCard = async (kind) => {
    try {
      // the #1 artist's photo leads the image (falls back to their top song's cover)
      const leadImage = recap.topArtists[0] ? await Promise.race([artistImage(recap.topArtists[0].name), new Promise((r) => setTimeout(() => r(null), 2500))]) : null;
      return await renderAfterglowCard({ ...recap, leadImage }, kind);
    } catch (e) {
      return null;
    }
  };

  const share = async () => {
    if (busy) return;
    setBusy(true);
    setPaused(true);
    const card = await makeCard("summary");
    const text = `My ${recap.year} Afterglow on AuraSynq: ${fmt(recap.totalMinutes)} minutes, top artist ${recap.topArtists[0]?.name || ""}. ✨`;
    const done = await shareImage({ card, filename: `AuraSynq-Afterglow-${recap.year}.png`, title: `My ${recap.year} Afterglow`, text, url: appLink("/afterglow"), dialogTitle: "Share your Afterglow" });
    if (!done && card) {
      const result = await saveImage(card, `AuraSynq-Afterglow-${recap.year}-summary-${stamp()}.png`);
      toast(result === "saved" ? "Saved to your gallery · Pictures/AuraSynq" : "Couldn't share");
    }
    setPaused(false);
    setBusy(false);
  };

  if (!recap) return <div className={styles.shell}><Aurora palette={PALETTES.intro} /></div>;

  const palette = PALETTES[slide?.id] || PALETTES.intro;
  const shellClass = [styles.shell, mode === "record" && styles.recording, shot && styles.shot].filter(Boolean).join(" ");

  return (
    <div ref={shellRef} className={shellClass} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { clearTimeout(holdRef.current.timer); setPaused(false); }} onContextMenu={(e) => e.preventDefault()}>
      <Aurora palette={palette} />

      <header className={styles.header}>
        {recap.ready && (
          <div className={styles.segments}>
            {slides.map((s, i) => {
              const dur = durationOf(s);
              return (
                <div key={s.id} className={styles.segment}>
                  {i < index && <div className={styles.fillDone} />}
                  {i === index && dur && (
                    <div
                      key={`${index}-${runId}-${mode}`}
                      className={styles.fillActive}
                      style={{ animationDuration: `${dur}ms`, animationPlayState: paused ? "paused" : "running" }}
                      onAnimationEnd={s.id === "summary" ? finishRecording : next}
                    />
                  )}
                  {i === index && !dur && i > 0 && <div className={styles.fillDone} />}
                </div>
              );
            })}
          </div>
        )}
        <div className={styles.headerRow}>
          <div className={styles.brandTag}>
            <img src="/logo-emblem.png" alt="" draggable={false} />
            <span>Afterglow <em>{recap.year}</em></span>
            {recap.sample && <b className={styles.sampleBadge}>Sample</b>}
          </div>
          <div className={styles.headerBtns}>
            {recap.ready && index > 0 && slide?.id !== "summary" && (
              <button aria-label="Save this screen as an image" onClick={saveThisScreen} disabled={busy}><DownloadSimple size={20} weight="bold" /></button>
            )}
            {index > 0 && recapQueue.length > 0 && (
              <button aria-label={muted ? "Play the soundtrack" : "Mute"} onClick={toggleSound}>
                {muted ? <SpeakerSlash size={20} weight="bold" /> : <SpeakerHigh size={20} weight="bold" />}
              </button>
            )}
            <button aria-label="Close" onClick={close}><X size={22} weight="bold" /></button>
          </div>
        </div>
      </header>

      <main className={styles.stage}>
        <AnimatePresence initial={false}>
          <motion.section
            key={recap.ready ? `${slide?.id}-${runId}` : "forming"}
            className={styles.slide}
            initial={{ opacity: 0, scale: 1.03 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.25 } }}
            transition={{ duration: 0.4, ease: EASE }}
          >
            {!recap.ready && <Forming recap={recap} onPreview={() => { setSample(true); setIndex(0); }} onClose={() => router.replace("/")} />}
            {slide?.id === "intro" && <IntroSlide recap={recap} onBegin={begin} sample={recap.sample} />}
            {slide?.id === "minutes" && <MinutesSlide recap={recap} />}
            {slide?.id === "first" && <FirstSlide recap={recap} />}
            {slide?.id === "days" && <DaysSlide recap={recap} />}
            {slide?.id === "clock" && <ClockSlide recap={recap} />}
            {slide?.id === "artist" && <ArtistSlide recap={recap} />}
            {slide?.id === "artists" && (
              <RankList title="Your top artists" rows={recap.topArtists.map((a) => ({ key: a.name, name: a.name, detail: `${fmt(a.minutes)} min · ${fmt(a.plays)} plays`, value: a.minutes, track: a.topTrack, artist: a, round: true }))} />
            )}
            {slide?.id === "song" && <SongSlide recap={recap} onPlay={null} />}
            {slide?.id === "songs" && (
              <RankList title="Your top songs" rows={recap.topSongs.map((s) => ({ key: s.track.id, name: clean(s.track.title), detail: `${fmt(s.plays)} plays · ${s.track.artist}`, value: s.plays, track: s.track }))} />
            )}
            {slide?.id === "repeat" && <RepeatSlide recap={recap} />}
            {slide?.id === "months" && <MonthsSlide recap={recap} />}
            {slide?.id === "explorer" && <ExplorerSlide recap={recap} />}
            {slide?.id === "persona" && <PersonaSlide recap={recap} />}
            {slide?.id === "summary" && (
              <SummarySlide
                recap={recap}
                busy={busy}
                onShare={share}
                onDownload={saveThisScreen}
                onVideo={canRecordScreen() || videoSupported() ? recordVideo : null}
                onAll={saveAllScreens}
                onReplay={() => { setRunId((r) => r + 1); setIndex(1); }}
              />
            )}
          </motion.section>
        </AnimatePresence>
      </main>

      {recap.ready && slide?.id !== "summary" && slide?.id !== "intro" && <Mark />}
      {recap.ready && index > 0 && slide?.id !== "summary" && !muted && currentTrack && <NowPlaying track={currentTrack} isPlaying={isPlaying} />}
      {paused && recap.ready && index > 0 && !job && !busy && <div className={styles.pausedHint}>Paused</div>}
      {job && (
        <div className={styles.videoOverlay}>
          <div className={styles.videoBox}>
            <div className={styles.videoOrb}><img src="/logo-emblem.png" alt="" draggable={false} /></div>
            <strong>{job.title}</strong>
            <small>{job.sub}</small>
            {job.progress !== null && (
              <>
                <div className={styles.videoBar}><span style={{ transform: `scaleX(${job.progress})` }} /></div>
                <em>{Math.round(job.progress * 100)}%</em>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
