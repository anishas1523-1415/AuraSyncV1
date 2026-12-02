"use client";
// Languages & artists: what the listener loves, asked once. New accounts see it right after
// signing in; people who had the app before see it the first time they open this version. Their
// library is untouched: the choices are added to their settings (synced with the account) and
// steer recommendations alongside everything AuraSynq already learned. Replay it from Profile.
import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Check } from "@phosphor-icons/react";
import { useAudio } from "@/contexts/AudioContext";
import { useAccount } from "@/lib/auth";
import { LANGUAGES, languageById } from "@/lib/musicWorld";
import { regionalLanguages } from "@/lib/ir/signals";
import { getProfile, favouriteTracks } from "@/lib/ir/profile";
import ArtistAvatar, { useArtistImage } from "./ArtistAvatar";
import styles from "./TasteOnboarding.module.css";

export const OPEN_TASTE_EVENT = "aurasynq:taste-onboarding";
const EASE = [0.22, 1, 0.36, 1];
const sameName = (a = "", b = "") => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");

// A language tile: the language's face in the aura tint, with its name in its own script
export function LanguageTile({ lang, order, selected, onClick, compact }) {
  const photo = useArtistImage(lang.face);
  return (
    <button
      className={`${styles.langTile} ${selected ? styles.langSelected : ""} ${compact ? styles.langCompact : ""}`}
      style={{ "--t1": lang.tint[0], "--t2": lang.tint[1] }}
      onClick={onClick}
      type="button"
    >
      {photo && <img src={photo} alt="" className={styles.langFace} draggable={false} loading="lazy" />}
      {lang.native !== lang.name && <span className={styles.langNative}>{lang.native}</span>}
      <span className={styles.langName}>{lang.name}</span>
      {order > 0 && <span className={styles.langOrder}>{order}</span>}
    </button>
  );
}

export default function TasteOnboarding() {
  const pathname = usePathname();
  const { settings, updateSettings, libraryReady, lastSyncedAt } = useAudio();
  const { isSignedIn } = useAccount();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [languages, setLanguages] = useState([]);
  const [artists, setArtists] = useState([]);

  // Once per account: after the library (and, when signed in, the account's settings) has loaded,
  // so someone who already answered on another device isn't asked again
  useEffect(() => {
    if (open || !libraryReady || settings.onboardedAt) return;
    if (isSignedIn && !lastSyncedAt) return;
    if (pathname?.startsWith("/player") || pathname?.startsWith("/afterglow")) return;
    const timer = setTimeout(() => begin(), 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryReady, settings.onboardedAt, isSignedIn, lastSyncedAt, pathname]);

  // Profile → "Languages & artists" opens it again
  useEffect(() => {
    const reopen = () => begin();
    window.addEventListener(OPEN_TASTE_EVENT, reopen);
    return () => window.removeEventListener(OPEN_TASTE_EVENT, reopen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.languages, settings.artists]);

  // The Aura Tour waits while this is open
  useEffect(() => {
    window.__auraOnboarding = open;
    return () => { window.__auraOnboarding = false; };
  }, [open]);

  // Start from what's known: earlier choices, else what the listening already says
  const begin = () => {
    const known = settings.languages?.length ? settings.languages : regionalLanguages(getProfile()).filter((l) => languageById(l));
    const fav = favouriteTracks(40).map((t) => t.artist || "");
    const loved = settings.artists?.length ? settings.artists
      : LANGUAGES.flatMap((l) => l.artists).filter((name, i, all) => all.indexOf(name) === i && fav.some((f) => f.split(/,|&/).some((part) => sameName(part.trim(), name))));
    setLanguages(known);
    setArtists(loved);
    setStep(0);
    setOpen(true);
  };

  const steps = useMemo(() => ["languages", ...languages.map((id) => `artists:${id}`), "done"], [languages]);
  const current = steps[Math.min(step, steps.length - 1)];

  const toggleLanguage = (id) => setLanguages((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const toggleArtist = (name) => setArtists((list) => (list.some((x) => sameName(x, name)) ? list.filter((x) => !sameName(x, name)) : [...list, name]));

  const finish = (save = true) => {
    if (save) updateSettings({ languages, artists, onboardedAt: Date.now() });
    else updateSettings({ onboardedAt: Date.now() });
    setOpen(false);
  };

  if (!open) return null;
  const lang = current.startsWith("artists:") ? languageById(current.slice(8)) : null;
  const picked = lang ? lang.artists.filter((a) => artists.some((x) => sameName(x, a))).length : 0;

  return (
    <div className={styles.overlay} role="dialog" aria-label="Languages and artists">
      <div className={styles.aura} aria-hidden="true" />
      <header className={styles.top}>
        <div className={styles.planets} aria-label={`Step ${step + 1} of ${steps.length}`}>
          {steps.map((s, i) => <span key={s} className={`${styles.planet} ${i === step ? styles.planetNow : i < step ? styles.planetDone : ""}`} />)}
        </div>
        {current !== "done" && (
          <button className={styles.skip} onClick={() => finish(false)} type="button">Skip</button>
        )}
      </header>

      <AnimatePresence mode="wait">
        <motion.main
          key={current}
          className={styles.body}
          initial={{ opacity: 0, x: 40 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -40 }}
          transition={{ duration: 0.35, ease: EASE }}
        >
          {current === "languages" && (
            <>
              <h1 className={styles.title}>What do you listen to?</h1>
              <p className={styles.sub}>Pick your languages. The first one you pick counts the most.</p>
              <div className={styles.langGrid}>
                {LANGUAGES.map((l) => (
                  <LanguageTile key={l.id} lang={l} order={languages.indexOf(l.id) + 1} selected={languages.includes(l.id)} onClick={() => toggleLanguage(l.id)} />
                ))}
              </div>
            </>
          )}

          {lang && (
            <>
              <h1 className={styles.title}>{lang.name} artists you love</h1>
              <p className={styles.sub}>{picked ? `${picked} picked` : "Pick as many as you like"}</p>
              <div className={styles.artistGrid}>
                {lang.artists.map((name, i) => {
                  const on = artists.some((x) => sameName(x, name));
                  return (
                    <motion.button
                      key={name}
                      type="button"
                      className={`${styles.artist} ${on ? styles.artistOn : ""}`}
                      onClick={() => toggleArtist(name)}
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ delay: i * 0.03, duration: 0.35, ease: EASE }}
                      whileTap={{ scale: 0.92 }}
                    >
                      <span className={styles.ring}>
                        <ArtistAvatar name={name} className={styles.avatar} />
                        {on && <span className={styles.check}><Check size={14} weight="bold" /></span>}
                      </span>
                      <span className={styles.artistName}>{name}</span>
                    </motion.button>
                  );
                })}
              </div>
            </>
          )}

          {current === "done" && (
            <div className={styles.done}>
              <div className={styles.cluster}>
                {artists.slice(0, 7).map((name, i) => (
                  <motion.div
                    key={name}
                    className={styles.clusterItem}
                    style={{ "--a": `${(i / Math.max(1, Math.min(7, artists.length))) * 360}deg` }}
                    initial={{ opacity: 0, scale: 0 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ delay: 0.15 + i * 0.08, duration: 0.5, ease: EASE }}
                  >
                    <ArtistAvatar name={name} className={styles.clusterAvatar} />
                  </motion.div>
                ))}
                <img src="/logo-emblem.png" alt="" className={styles.clusterLogo} />
              </div>
              <h1 className={styles.title}>Your aura is tuned</h1>
              <p className={styles.sub}>
                {languages.map((id) => languageById(id)?.name).filter(Boolean).join(" · ") || "All languages"}
                {artists.length ? ` · ${artists.length} artists` : ""}. Mixes, search and radio start from here and keep learning as you listen.
              </p>
            </div>
          )}
        </motion.main>
      </AnimatePresence>

      <footer className={styles.footer}>
        {step > 0 && <button className={styles.back} onClick={() => setStep((s) => s - 1)} type="button">Back</button>}
        <button
          className={styles.next}
          type="button"
          disabled={current === "languages" && !languages.length}
          onClick={() => (current === "done" ? finish(true) : setStep((s) => s + 1))}
        >
          {current === "done" ? "Start listening" : current === "languages" ? "Continue" : "Next"}
        </button>
      </footer>
    </div>
  );
}

