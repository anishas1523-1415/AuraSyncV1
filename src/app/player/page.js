"use client";
import { useState, useEffect, useRef, forwardRef } from "react";
import { useAudio, useAudioProgress } from "@/contexts/AudioContext";
import styles from "./page.module.css";
import { motion, AnimatePresence, useMotionValue, useTransform, animate, Reorder, useDragControls } from "framer-motion";
import { Play, Pause, SkipBack, SkipForward, CaretDown, Shuffle, ListBullets, Heart, Share, ListPlus, Repeat, RepeatOnce, DotsSixVertical } from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import { shareSong } from "@/lib/share";
import { isMobileApp } from "@/lib/api";
import { existingYouTubeElement } from "@/lib/youtubeEmbed";
import { useCloseOnBack } from "@/lib/backButton";
import SyncButton from "@/components/SyncButton";
import AddToPlaylistModal from "@/components/AddToPlaylistModal";
import { recordFeedback } from "@/lib/ir/profile";
import { transliterateWords, scriptOf } from "@/lib/transliterate";
import { readStored, writeStored } from "@/lib/storage";

export default function Player() {
  const router = useRouter();
  const { 
    currentTrack, isPlaying, isBuffering, togglePlay, seekTo, playNext, playPrevious, queue, removeFromQueue, playTrack, isShuffle, toggleShuffle,
    toggleLikeTrack, isTrackLiked, syncUpNext, loopMode, cycleLoop, reorderQueue
  } = useAudio();
  const { progress, duration } = useAudioProgress();
  const [showLyrics, setShowLyrics] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [swipeDirection, setSwipeDirection] = useState("next");
  const [playlistTrack, setPlaylistTrack] = useState(null); // song being added to a playlist
  const coverRef = useRef(null);

  // Website: the song plays in YouTube's player, shown over the cover (YouTube needs it visible)
  useEffect(() => {
    if (isMobileApp) return;
    const media = existingYouTubeElement();
    media?.showIn(showLyrics || showQueue ? null : coverRef.current);
    return () => media?.showIn(null);
  }, [currentTrack?.id, showLyrics, showQueue]);
  // Opening the lyrics is a sign of engagement with the song (counted once per song)
  const lyricsJudgedRef = useRef(null);
  useEffect(() => {
    if (!showLyrics || !currentTrack?.id || lyricsJudgedRef.current === currentTrack.id) return;
    lyricsJudgedRef.current = currentTrack.id;
    recordFeedback(currentTrack, "lyrics");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLyrics, currentTrack?.id]);
  useCloseOnBack(showLyrics, () => setShowLyrics(false));
  useCloseOnBack(showQueue, () => setShowQueue(false));

  const isLiked = currentTrack ? isTrackLiked(currentTrack.id) : false;

  const handleLikeClick = (e) => {
    e.stopPropagation();
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(12);
    toggleLikeTrack(currentTrack);
  };

  const handleShareClick = async (e) => {
    e.stopPropagation();
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
    await shareSong(currentTrack);
  };

  const lastClickTime = useRef(0);
  const clickTimeout = useRef(null);
  const activeLineRef = useRef(null);

  // Find the active lyric line based on progress
  const activeLyricIndex = currentTrack?.lyrics ? currentTrack.lyrics.findIndex((l, i, arr) => {
    const nextLine = arr[i + 1];
    return progress >= l.time && (!nextLine || progress < nextLine.time);
  }) : -1;

  useEffect(() => {
    if (currentTrack) {
      document.documentElement.style.setProperty('--aura-hue', currentTrack.hue);
    }
  }, [currentTrack]);

  // The line being sung glides to the upper third of the screen
  const lyricsViewRef = useRef(null);
  useEffect(() => {
    const view = lyricsViewRef.current;
    const line = activeLineRef.current;
    if (!showLyrics || !view || !line) return;
    view.scrollTo({ top: Math.max(0, line.offsetTop - view.clientHeight * 0.3), behavior: "smooth" });
  }, [activeLyricIndex, showLyrics]);

  // Tamil / Hindi lyrics: the Latin reading under each word (the listener can turn it off)
  const [showReading, setShowReading] = useState(true);
  useEffect(() => { setShowReading(readStored("aurasynq_lyrics_reading", true) !== false); }, []);
  const toggleReading = (e) => {
    e.stopPropagation();
    setShowReading((on) => { writeStored("aurasynq_lyrics_reading", !on); return !on; });
  };
  const lyricsHaveScript = !!currentTrack?.lyrics?.some((l) => scriptOf(l.text));

  if (!currentTrack) {
    return <div className={styles.container}><h1 className={styles.empty}>Select a track from the Bubbles to begin</h1></div>;
  }

  const formatTime = (seconds) => {
    if (isNaN(seconds) || seconds === null) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  const handleTap = (e) => {
    const now = Date.now();
    const timeDiff = now - lastClickTime.current;
    
    if (timeDiff < 300) {
      clearTimeout(clickTimeout.current);
      if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(12);
      setShowLyrics(prev => !prev);
      setShowQueue(false);
    } else {
      clickTimeout.current = setTimeout(() => {
        if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
        togglePlay();
      }, 300);
    }
    lastClickTime.current = now;
  };

  // framer-motion's tap listens on the card element itself, so the buttons' React
  // stopPropagation runs too late: taps on Like, Share or the seek bar also toggled playback.
  const handleCardTap = (event) => {
    if (event?.target?.closest?.("button, input, a")) return;
    handleTap(event);
  };

  // The outgoing card flies off from wherever it is (its exit animation) while the new one
  // slides in; the song changes right away instead of after an animation
  const goTo = (direction) => {
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(12);
    setSwipeDirection(direction);
    if (direction === "next") playNext(true);
    else playPrevious(true);
  };

  const handleBtnPrev = (e) => {
    e.stopPropagation();
    goTo("prev");
  };

  const handleBtnNext = (e) => {
    e.stopPropagation();
    goTo("next");
  };

  const handlePlayFromQueue = (track) => {
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(12);
    playTrack(track, queue);
  };

  const handleRemoveFromQueue = (trackId, e) => {
    e.stopPropagation();
    if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(8);
    removeFromQueue(trackId);
  };

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const percent = hasDuration ? Math.min(100, (progress / duration) * 100) : 0;

  return (
    <div className={styles.container}>
      <div className={`${styles.background} ${isPlaying ? styles.pulse : ''}`}></div>
      
      <button className={styles.collapseBtn} onClick={() => router.back()} title="Collapse Player">
        <CaretDown size={24} weight="bold" />
      </button>

      <button 
        className={`${styles.queueBtn} ${showQueue ? styles.activeQueueBtn : ""}`} 
        onClick={() => {
          if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
          setShowQueue(prev => !prev);
          setShowLyrics(false);
        }} 
        title="View Queue"
      >
        <ListBullets size={24} weight="bold" />
      </button>
      
      {!showLyrics && !showQueue ? (
        <div className={styles.cardWrapper}>
          <AnimatePresence initial={false} custom={swipeDirection} mode="popLayout">
            <SwipeCard
              key={currentTrack.id}
              direction={swipeDirection}
              onSwipe={goTo}
              onTap={handleCardTap}
            >
              {/* Share (Top Left) and Like (Top Right) absolute buttons inside card */}
              <button 
                className={`${styles.cardActionBtn} ${styles.cardShareBtn}`} 
                onClick={handleShareClick}
                onPointerDown={(e) => e.stopPropagation()}
                title="Share Song"
              >
                <Share size={22} />
              </button>

              <button 
                className={`${styles.cardActionBtn} ${styles.cardLikeBtn} ${isLiked ? styles.liked : ""}`}
                onClick={handleLikeClick}
                onPointerDown={(e) => e.stopPropagation()}
                title={isLiked ? "Unlike Song" : "Like Song"}
              >
                <Heart size={24} weight={isLiked ? "fill" : "regular"} />
              </button>

              <button 
                className={`${styles.cardActionBtn} ${styles.cardPlaylistBtn}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
                  setPlaylistTrack(currentTrack);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                title="Add to Playlist"
              >
                <ListPlus size={22} />
              </button>

              <div className={styles.coverContainer} onClick={(e) => e.stopPropagation()}>
                <img 
                  ref={(el) => { if (el) coverRef.current = el; }}
                  src={currentTrack.cover} 
                  alt="Cover" 
                  className={`${styles.cover} ${isBuffering ? styles.loadingCover : ''}`} 
                  onError={(e) => {
                    // Fallback to visual placeholder if offline/blocked
                    e.target.src = "/icon-192x192.png";
                  }}
                />
                {isBuffering && (
                  <div className={styles.loaderOverlay}>
                    <div className={styles.spinner}></div>
                    <span>Streaming...</span>
                  </div>
                )}
              </div>
              
              <div className={styles.info} onClick={(e) => e.stopPropagation()}>
                <h1>{currentTrack.title?.split("|")[0].split("(")[0].trim()}</h1>
                <p>{currentTrack.artist}</p>
              </div>

              {/* Seek Slider */}
              <div 
                className={styles.sliderContainer} 
                onClick={(e) => e.stopPropagation()} 
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <span className={styles.timeText}>{formatTime(progress)}</span>
                <input 
                  type="range"
                  min="0"
                  max={hasDuration ? duration : 100}
                  value={progress}
                  onChange={(e) => seekTo(parseFloat(e.target.value))}
                  className={styles.seekBar}
                  style={{
                    background: `linear-gradient(to right, var(--primary-color, #a855f7) ${percent}%, rgba(255, 255, 255, 0.2) ${percent}%)`
                  }}
                />
                <span className={styles.timeText}>{formatTime(hasDuration ? duration : 0)}</span>
              </div>

              <p className={styles.hint}>Swipe left/right to change • Double tap for lyrics</p>
            </SwipeCard>
          </AnimatePresence>

          {/* Centered Media Controls */}
          <div className={styles.tinderActions}>
            <button 
              className={styles.actionBtnPrev} 
              onClick={handleBtnPrev}
              title="Previous Song"
            >
              <SkipBack size={22} weight="fill" />
            </button>
            
            <button 
              className={styles.actionBtnPlay} 
              onClick={(e) => { e.stopPropagation(); if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10); togglePlay(); }}
              title={isPlaying ? "Pause" : "Play"}
            >
              {isPlaying ? <Pause size={26} weight="fill" /> : <Play size={26} weight="fill" />}
            </button>
            
            <button 
              className={styles.actionBtnNext} 
              onClick={handleBtnNext}
              title="Next Song"
            >
              <SkipForward size={22} weight="fill" />
            </button>
          </div>
        </div>
      ) : showQueue ? (
        <div className={styles.queueView}>
          <div className={styles.queueHeader}>
            <h2>Up Next</h2>
            <div className={styles.queueHeaderRight}>
              <button
                className={`${styles.queueShuffleBtn} ${isShuffle ? styles.activeShuffle : ""}`}
                onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
                  toggleShuffle();
                }}
                title={isShuffle ? "Shuffle on" : "Shuffle off"}
              >
                <Shuffle size={13} weight="bold" />
              </button>
              <button
                className={`${styles.queueShuffleBtn} ${styles.loopBtn} ${loopMode ? styles.activeShuffle : ""}`}
                onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
                  cycleLoop();
                }}
                title={["Loop off", "Play this song once more", "Play this song twice more", "On repeat"][loopMode]}
                aria-label={["Loop off", "Loop once", "Loop twice", "Loop forever"][loopMode]}
              >
                {loopMode === 3 ? <Repeat size={13} weight="bold" /> : <RepeatOnce size={13} weight="bold" />}
                {loopMode > 0 && <span className={styles.loopCount}>{loopMode === 3 ? "∞" : `${loopMode}×`}</span>}
              </button>
              <SyncButton size="sm" onSync={syncUpNext} />
              <span className={styles.queueCount}>{queue.length} songs</span>
            </div>
          </div>
          <Reorder.Group axis="y" values={queue} onReorder={reorderQueue} className={styles.queueList} as="div">
            {queue.map((track) => (
              <QueueRow
                key={track.id}
                track={track}
                isActive={currentTrack.id === track.id}
                canRemove={queue.length > 1}
                onPlay={() => handlePlayFromQueue(track)}
                onRemove={(e) => handleRemoveFromQueue(track.id, e)}
              />
            ))}
          </Reorder.Group>
          
          <button 
            className={styles.closeQueueBtn} 
            onClick={() => setShowQueue(false)}
          >
            Back to Player
          </button>
        </div>
      ) : (
        <div className={styles.lyricsView} onClick={handleTap} ref={lyricsViewRef}>
          {lyricsHaveScript && (
            <button className={`${styles.readingToggle} ${showReading ? styles.readingOn : ""}`} onClick={toggleReading} title="Show how to read the lyrics">
              <span>அ</span><span>Aa</span>
            </button>
          )}
          <div className={styles.waterfall}>
            {currentTrack.lyrics?.map((line, i, all) => {
              const isActive = i === activeLyricIndex;
              const isPast = i < activeLyricIndex;
              const distance = activeLyricIndex < 0 ? 3 : Math.min(4, Math.abs(i - activeLyricIndex));
              const next = all[i + 1];
              const words = line.text.split(/\s+/).filter(Boolean);
              const readings = showReading ? transliterateWords(line.text) : null;
              // How the line is sung over time: words light up in turn, weighted by their length
              const span = Math.max(1.2, Math.min((next ? next.time : line.time + 6) - line.time - 0.25, words.length * 0.75 + 1.2));
              const sung = isActive ? Math.min(1, Math.max(0, (progress - line.time) / span)) : isPast ? 1 : 0;
              const lengths = words.map((w) => Math.max(1, [...w].length));
              const total = lengths.reduce((a, b) => a + b, 0);
              let before = 0;
              // An instrumental gap after this line: breathing dots until the next line
              const gapStart = line.time + span + 1;
              const inGap = isActive && next && next.time - gapStart > 4 && progress > gapStart;
              return (
                <div key={i} className={styles.lyricBlock}>
                  <div
                    ref={isActive ? activeLineRef : null}
                    className={`${styles.lyricLine} ${isActive ? styles.lyricActive : ""} ${isPast ? styles.lyricPast : ""}`}
                    data-distance={distance}
                    onClick={(e) => {
                      e.stopPropagation();
                      seekTo(line.time);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                    }}
                  >
                    {words.map((word, w) => {
                      const start = before / total;
                      before += lengths[w];
                      const end = before / total;
                      const fill = Math.min(1, Math.max(0, (sung - start) / (end - start)));
                      return (
                        <span key={w} className={styles.lyricWord}>
                          <span className={styles.wordText} style={isActive ? { "--fill": `${Math.round(fill * 100)}%` } : undefined}>{word}</span>
                          {readings && readings[w] && readings[w] !== word && <span className={styles.wordReading}>{readings[w]}</span>}
                        </span>
                      );
                    })}
                  </div>
                  {inGap && (
                    <div className={styles.interlude} style={{ "--gap": Math.min(1, (progress - gapStart) / (next.time - gapStart)) }}>
                      <i /><i /><i />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Rendered at the page level so the sheet covers the whole screen */}
      {playlistTrack && (
        <AddToPlaylistModal track={playlistTrack} onClose={() => setPlaylistTrack(null)} />
      )}
    </div>
  );
}

const cardVariants = {
  enter: (dir) => ({
    x: dir === "prev" ? -300 : 300,
    rotateZ: dir === "prev" ? -15 : 15,
    opacity: 0,
    scale: 0.92
  }),
  center: {
    x: 0,
    rotateZ: 0,
    opacity: 1,
    scale: 1,
    transition: {
      x: { type: "spring", stiffness: 300, damping: 28 },
      rotateZ: { type: "spring", stiffness: 300, damping: 28 },
      opacity: { duration: 0.2 },
      scale: { duration: 0.2 }
    }
  },
  exit: (dir) => ({
    x: dir === "prev" ? 500 : -500,
    rotateZ: dir === "prev" ? 25 : -25,
    opacity: 0,
    scale: 0.92,
    transition: {
      x: { duration: 0.28, ease: "easeOut" },
      rotateZ: { duration: 0.28, ease: "easeOut" },
      opacity: { duration: 0.22 },
      scale: { duration: 0.22 }
    }
  })
};

// One Up Next row: tap to play, drag the handle to move it, ✕ to remove
function QueueRow({ track, isActive, canRemove, onPlay, onRemove }) {
  const controls = useDragControls();
  return (
    <Reorder.Item
      value={track}
      as="div"
      dragListener={false}
      dragControls={controls}
      className={`${styles.queueItem} ${isActive ? styles.activeQueueItem : ""}`}
      onClick={onPlay}
      whileDrag={{ scale: 1.03, boxShadow: "0 12px 30px rgba(0,0,0,0.45)", zIndex: 5 }}
    >
      <img src={track.cover} alt="" className={styles.queueThumb} draggable={false} />
      <div className={styles.queueInfo}>
        <h4>{track.title?.split("|")[0].split("(")[0].trim()}</h4>
        <p>{track.artist}</p>
      </div>
      <div className={styles.queueActions}>
        {canRemove && (
          <button className={styles.removeQueueBtn} onClick={onRemove} title="Remove from queue">✕</button>
        )}
        <span
          className={styles.dragHandle}
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); controls.start(e); }}
          onClick={(e) => e.stopPropagation()}
          aria-label="Drag to move"
          role="button"
        >
          <DotsSixVertical size={20} weight="bold" />
        </span>
      </div>
    </Reorder.Item>
  );
}

const SWIPE_DISTANCE = 80;
const SWIPE_VELOCITY = 400;
const SNAP_BACK = { type: "spring", stiffness: 300, damping: 22 };

// One song card. Each card owns its drag position, so the card leaving keeps flying from where
// the finger let go (a shared position used to snap it back to the middle first: the glitch).
// Forwards its ref: AnimatePresence's popLayout mode measures the card through it.
const SwipeCard = forwardRef(function SwipeCard({ direction, onSwipe, onTap, children }, ref) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-200, 200], [-15, 15]);
  const skipOpacity = useTransform(x, [-120, -20], [1, 0]);
  const prevOpacity = useTransform(x, [20, 120], [0, 1]);

  const handleDragEnd = (event, info) => {
    const distance = info.offset.x;
    const velocity = info.velocity.x;
    if (distance < -SWIPE_DISTANCE || velocity < -SWIPE_VELOCITY) onSwipe("next");
    else if (distance > SWIPE_DISTANCE || velocity > SWIPE_VELOCITY) onSwipe("prev");
    // Back to the middle; if the song changed, this card's exit animation takes over instead
    animate(x, 0, SNAP_BACK);
  };

  return (
    <motion.div
      ref={ref}
      custom={direction}
      variants={cardVariants}
      initial="enter"
      animate="center"
      exit="exit"
      className={styles.minimalPlayer}
      drag="x"
      dragConstraints={{ left: -400, right: 400 }}
      onDragEnd={handleDragEnd}
      style={{ x, rotate }}
      onTap={onTap}
    >
      {children}

      {/* Tinder-style SKIP and PREV visual stamp overlays */}
      <motion.div className={styles.skipBadge} style={{ opacity: skipOpacity }}>
        <span>SKIP</span>
      </motion.div>
      <motion.div className={styles.prevBadge} style={{ opacity: prevOpacity }}>
        <span>PREV</span>
      </motion.div>
    </motion.div>
  );
});
