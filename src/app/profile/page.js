"use client";
import styles from "./page.module.css";
import { useAccount, authErrorMessage } from "@/lib/auth";
import { useAudio } from "@/contexts/AudioContext";
import { useState, useEffect, useMemo } from "react";
import {
  SignOut, MusicNote, Clock, Heart, Gear, Bell, Shield, CaretRight, CaretDown, Play, DownloadSimple, X,
  Export, Trash, Pause, PencilSimple, Check, Cloud, CloudSlash, UserSwitch, SignIn, UserCircle, Planet, Translate
} from "@phosphor-icons/react";
import { toast } from "@/lib/toast";
import { useCloseOnBack } from "@/lib/backButton";
import SyncButton from "@/components/SyncButton";
import Link from "next/link";
import { tasteSummary, resetTaste } from "@/lib/ir/profile";

const titleCase = (text = "") => text.replace(/\b\w/g, (c) => c.toUpperCase());
import { START_TOUR_EVENT } from "@/components/AuraTour";
import { OPEN_TASTE_EVENT } from "@/components/TasteOnboarding";

const timeAgo = (ms) => {
  if (!ms) return "";
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
};

// A labelled on/off switch in the app's style
function Toggle({ label, sub, checked, onChange }) {
  return (
    <label className={styles.toggleRow}>
      <span className={styles.toggleText}>
        <strong>{label}</strong>
        {sub && <small>{sub}</small>}
      </span>
      <input type="checkbox" className={styles.switchInput} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={styles.switch} aria-hidden="true" />
    </label>
  );
}

export default function Profile() {
  const { user, isLoaded, isSignedIn, isGuest, signOut, updateDisplayName, deleteAccount } = useAccount();
  const {
    playHistory, playTrack, currentTrack, isPlaying, togglePlay, deleteDownloadedTrack, getUserTasteProfile, lifetime,
    settings, updateSettings, clearHistory, syncNow, syncState, pendingCount, lastSyncedAt, prepareSignOut, deleteCloudData
  } = useAudio();
  const [downloadedSongs, setDownloadedSongs] = useState([]);
  const [openPanel, setOpenPanel] = useState(null); // which settings group is expanded
  const [taste, setTaste] = useState(null);
  useEffect(() => { setTaste(tasteSummary()); }, [playHistory]);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [, setClock] = useState(0);

  // Keep "synced 2 min ago" current while the tab is open
  useEffect(() => {
    const timer = setInterval(() => setClock((c) => c + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  // Memoize taste profile to avoid expensive recalculation on every render
  const tasteProfile = useMemo(() => getUserTasteProfile(), [lifetime, getUserTasteProfile]);

  useEffect(() => {
    const loadDownloads = () => {
      try {
        const stored = localStorage.getItem("aurasynq_downloaded_metadata");
        if (stored) {
          setDownloadedSongs(JSON.parse(stored));
        } else {
          setDownloadedSongs([]);
        }
      } catch (e) {
        console.warn(e);
      }
    };
    loadDownloads();
    window.addEventListener("focus", loadDownloads);
    return () => window.removeEventListener("focus", loadDownloads);
  }, []);

  const handleDeleteDownload = async (trackId, e) => {
    e.stopPropagation();
    if (confirm("Remove this downloaded song from your device?")) {
      const success = await deleteDownloadedTrack(trackId);
      if (success) {
        setDownloadedSongs(prev => prev.filter(t => t.id !== trackId));
        if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(15);
        toast("Removed from offline downloads");
      }
    }
  };

  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isIOS, setIsIOS] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  useCloseOnBack(showIosGuide, () => setShowIosGuide(false));

  useEffect(() => {
    // Check if running on iOS
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    setIsIOS(ios);

    // Check if running in standalone mode (already installed)
    const standalone = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
    setIsStandalone(standalone);

    // Grab prompt if available
    if (window.deferredPrompt) {
      setDeferredPrompt(window.deferredPrompt);
    }

    const handlePromptReady = () => {
      setDeferredPrompt(window.deferredPrompt);
    };

    window.addEventListener("pwa-install-prompt-ready", handlePromptReady);
    return () => {
      window.removeEventListener("pwa-install-prompt-ready", handlePromptReady);
    };
  }, []);

  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIosGuide(true);
      return;
    }
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    console.log(`PWA Install Choice Outcome: ${outcome}`);
    window.deferredPrompt = null;
    setDeferredPrompt(null);
  };

  const showInstallButton = !isStandalone && (deferredPrompt || isIOS);

  const displayName = !isLoaded
    ? "Loading..."
    : user
      ? user.fullName || user.email?.split("@")[0] || "Music Lover"
      : "Guest Listener";
  const avatarUrl = isLoaded && user
    ? user.imageUrl
    : null;
  const email = isLoaded && user
    ? user.email
    : "Listening without an account";
  // The month and year the account was created (Firebase's own record, shown in local time)
  const createdDate = isLoaded && user?.createdAt ? new Date(user.createdAt) : null;
  const memberSince = createdDate && !Number.isNaN(createdDate.getTime())
    ? createdDate.toLocaleDateString("en-US", { month: "long", year: "numeric" })
    : "";

  // Real listening time and lifetime plays (history only keeps the latest 50 songs)
  // Lifetime totals across every device the account has been used on (not just the last 50 plays)
  const totalMinutes = Math.round((lifetime?.seconds || 0) / 60);
  const songsPlayed = lifetime?.plays || 0;
  const uniqueArtists = Object.keys(lifetime?.artists || {}).length;

  const handleSignOut = async () => {
    if (isSignedIn && !confirm("Sign out of AuraSynq? Your library stays saved to your account.")) return;
    // Save everything first, so nothing made on this device is left behind
    const saved = isSignedIn ? await prepareSignOut() : { ok: true };
    if (!saved.ok && !confirm("Some recent changes couldn't reach your account yet (no connection?). They stay safely on this device and are added to your account the next time you sign in here. Sign out anyway?")) return;
    await signOut();
  };

  const saveName = async () => {
    const name = nameDraft.trim();
    setEditingName(false);
    if (!name || name === user?.fullName) return;
    try {
      await updateDisplayName(name);
      toast("Name updated", { variant: "success" });
    } catch (err) {
      toast(authErrorMessage(err) || "Couldn't update your name", { variant: "error" });
    }
  };

  const handleDeleteAccount = async () => {
    if (!confirm("Delete your AuraSynq account? Your liked songs, playlists and history will be removed from the cloud. This can't be undone.")) return;
    try {
      await deleteCloudData();
      await deleteAccount();
      toast("Your account was deleted");
    } catch (err) {
      const message = authErrorMessage(err);
      if (message) toast(message, { variant: "error" });
    }
  };

  const settingGroups = [
    { id: "notifications", icon: Bell, label: "Notifications", sub: "Pop-ups and vibration" },
    { id: "privacy", icon: Shield, label: "Privacy", sub: "History and your data" },
    { id: "preferences", icon: Gear, label: "Preferences", sub: "Playback and data use" },
  ];

  const renderPanel = (id) => {
    if (id === "notifications") return (
      <>
        <Toggle label="Aura Radio pop-ups" sub="Tell me when similar songs are queued" checked={settings.radioAlerts} onChange={(v) => updateSettings({ radioAlerts: v })} />
        <Toggle label="Vibration on taps" sub="Haptic feedback for buttons and swipes" checked={settings.haptics} onChange={(v) => updateSettings({ haptics: v })} />
      </>
    );
    if (id === "privacy") return (
      <>
        <Toggle label="Pause listening history" sub="Songs you play won't be added to Recently Played" checked={settings.pauseHistory} onChange={(v) => updateSettings({ pauseHistory: v })} />
        <button className={styles.panelBtn} onClick={() => { if (confirm("Clear your listening history?")) clearHistory(); }}>
          <Trash size={16} /> Clear listening history
        </button>
        <button
          className={styles.panelBtn}
          onClick={() => {
            if (!confirm("Forget what AuraSynq learned about your taste? Recommendations start fresh.")) return;
            resetTaste();
            setTaste(tasteSummary());
            toast("Taste profile reset");
          }}
        >
          <Trash size={16} /> Reset taste profile
        </button>
        {isSignedIn && (
          <button className={`${styles.panelBtn} ${styles.panelDanger}`} onClick={handleDeleteAccount}>
            <Trash size={16} /> Delete my account
          </button>
        )}
      </>
    );
    return (
      <>
        <Toggle label="Autoplay similar songs" sub="When your queue ends, keep the vibe going" checked={settings.autoplay} onChange={(v) => updateSettings({ autoplay: v })} />
        <Toggle label="Data saver" sub="Don't pre-download the next song or keep songs offline automatically" checked={settings.dataSaver} onChange={(v) => updateSettings({ dataSaver: v })} />
      </>
    );
  };

  return (
    <div className={styles.container}>
      {/* Hero Header */}
      <div className={styles.hero}>
        <div className={styles.heroBg} />
        {avatarUrl ? (
          <img src={avatarUrl} alt="Avatar" className={styles.avatar} referrerPolicy="no-referrer" />
        ) : (
          <div className={styles.avatarPlaceholder}>
            {user ? displayName.charAt(0).toUpperCase() : <UserCircle size={44} />}
          </div>
        )}
        {editingName ? (
          <form className={styles.nameForm} onSubmit={(e) => { e.preventDefault(); saveName(); }}>
            <input
              className={styles.nameInput}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              maxLength={40}
              autoFocus
            />
            <button type="submit" className={styles.nameSave} title="Save name"><Check size={18} weight="bold" /></button>
          </form>
        ) : (
          <h1 className={styles.name}>
            {displayName}
            {isSignedIn && (
              <button
                className={styles.editName}
                onClick={() => { setNameDraft(user?.fullName || ""); setEditingName(true); }}
                title="Edit name"
              >
                <PencilSimple size={16} />
              </button>
            )}
          </h1>
        )}
        <p className={styles.email}>{email}</p>
        {memberSince && (
          <span className={styles.memberBadge}>🎵 Member since {memberSince}</span>
        )}
      </div>

      {/* Stats Row */}
      <div className={styles.statsRow}>
        <div className={styles.statCard}>
          <Clock size={22} color="#a855f7" />
          <h3>{totalMinutes}</h3>
          <p>Min Played</p>
        </div>
        <div className={styles.statCard}>
          <MusicNote size={22} color="#ec4899" />
          <h3>{songsPlayed}</h3>
          <p>Songs Played</p>
        </div>
        <div className={styles.statCard}>
          <Heart size={22} color="#f43f5e" />
          <h3>{uniqueArtists}</h3>
          <p>Artists</p>
        </div>
      </div>

      {/* Account sync */}
      <div className={`glass ${styles.syncCard}`}>
        <div className={styles.syncIcon}>
          {isSignedIn ? <Cloud size={22} weight="fill" /> : <CloudSlash size={22} />}
        </div>
        <div className={styles.syncInfo}>
          <h4>{isSignedIn ? "Library sync" : "Not syncing"}</h4>
          <p>
            {isSignedIn
              ? (syncState === "syncing" ? "Syncing your library…"
                : pendingCount > 0 ? `${pendingCount} ${pendingCount === 1 ? "change is" : "changes are"} waiting to sync${typeof navigator !== "undefined" && navigator.onLine === false ? " (offline)" : ""}`
                : lastSyncedAt ? `Everything is saved · ${timeAgo(lastSyncedAt)}` : "Connecting to your account…")
              : "Sign in to keep likes, playlists and history on every device"}
          </p>
        </div>
        {isSignedIn
          ? <SyncButton size="sm" onSync={syncNow} />
          : (
            <button className={styles.signInChip} onClick={() => signOut()}>
              <SignIn size={14} weight="bold" /> Sign in
            </button>
          )}
      </div>

      {/* Afterglow: the year in music */}
      <Link href="/afterglow" className={styles.afterglowCard}>
        <span className={styles.afterglowShine} aria-hidden="true" />
        <img src="/logo-emblem.png" alt="" className={styles.afterglowEmblem} />
        <div className={styles.afterglowText}>
          <small>Your year in sound</small>
          <h3>Afterglow {new Date().getFullYear()}</h3>
          <p>Top songs, artists, your music clock and more</p>
        </div>
        <CaretRight size={20} weight="bold" />
      </Link>

      {/* Aura Orb */}
      <div className={styles.auraSection}>
        <div className={styles.orbWrapper}>
          <div className={styles.auraOrb} />
          <div className={styles.orbRing} />
        </div>
        <div className={styles.auraText}>
          <h2>Your Sound Aura</h2>
          <p>
            {tasteProfile.stats
              ? `Your aura is a neon blend of ${tasteProfile.topGenre} and ${tasteProfile.dominantMood} vibes. You vibe heavily with ${tasteProfile.topArtist}.`
              : "Start playing songs to build your aura"}
          </p>
        </div>
      </div>

      {/* What the recommender learned from listening (ir/profile) */}
      {taste && (taste.languages.length > 0 || taste.artists.length > 0) && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>What AuraSynq Learned</h2>
          <div className={`glass ${styles.learnedCard}`}>
            {taste.languages.length > 0 && (
              <div className={styles.learnedRow}>
                <span className={styles.learnedLabel}>Languages</span>
                <div className={styles.chips}>
                  {taste.languages.map((l) => <span key={l.name} className={styles.chip}>{titleCase(l.name)}</span>)}
                </div>
              </div>
            )}
            {taste.moods.length > 0 && (
              <div className={styles.learnedRow}>
                <span className={styles.learnedLabel}>Moods</span>
                <div className={styles.chips}>
                  {taste.moods.map((m) => <span key={m.name} className={styles.chip}>{titleCase(m.name)}</span>)}
                </div>
              </div>
            )}
            {taste.artists.length > 0 && (
              <div className={styles.learnedRow}>
                <span className={styles.learnedLabel}>Artists</span>
                <div className={styles.chips}>
                  {taste.artists.slice(0, 4).map((a) => <span key={a.name} className={styles.chip}>{titleCase(a.name)}</span>)}
                </div>
              </div>
            )}
            {taste.radioPrecision !== null && (
              <p className={styles.learnedNote}>
                Aura Radio accuracy: <strong>{Math.round(taste.radioPrecision * 100)}%</strong> of its picks played through
                ({taste.radioJudged} songs)
              </p>
            )}
            <p className={styles.learnedNote}>Finish, like or skip songs and recommendations adjust to you.</p>
          </div>
        </section>
      )}

      {/* Taste Breakdown Details */}
      {tasteProfile.stats && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Aura Breakdown</h2>
          <div className={styles.breakdownCard}>
            <div className={styles.breakdownGroup}>
              <h3>Top Genres</h3>
              {tasteProfile.stats.genres.map(g => (
                <div key={g.name} className={styles.statProgressRow}>
                  <div className={styles.progressLabel}>
                    <span>{g.name}</span>
                    <span>{g.percentage}%</span>
                  </div>
                  <div className={styles.progressBar}>
                    <div 
                      className={styles.progressFill} 
                      style={{ width: `${g.percentage}%` }} 
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className={styles.breakdownGroup}>
              <h3>Mood Vibes</h3>
              {tasteProfile.stats.moods.map(m => (
                <div key={m.name} className={styles.statProgressRow}>
                  <div className={styles.progressLabel}>
                    <span>{m.name}</span>
                    <span>{m.percentage}%</span>
                  </div>
                  <div className={styles.progressBar}>
                    <div 
                      className={styles.progressFill} 
                      style={{ width: `${m.percentage}%` }} 
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Recently Played */}
      {playHistory.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2>Recently Played</h2>
          </div>
          <div className={styles.historyList}>
            {playHistory.slice(0, 8).map((track, i) => {
              const isActive = currentTrack?.id === track.id;
              return (
                <div
                  key={`${track.id}-${i}`}
                  className={`${styles.historyItem} ${isActive ? styles.activeItem : ""}`}
                  onClick={() => isActive ? togglePlay() : playTrack(track, playHistory)}
                >
                  <img src={track.cover} alt={track.title} className={styles.historyCover} />
                  <div className={styles.historyInfo}>
                    <h4 style={isActive ? { color: "#a855f7" } : {}}>
                      {track.title?.split("|")[0].split("(")[0].trim().slice(0, 30)}
                    </h4>
                    <p>{track.artist}</p>
                  </div>
                  <Play size={18} weight="fill" className={styles.historyPlay} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Offline Downloads */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2>Offline Downloads</h2>
          <span className={styles.downloadCount}>{downloadedSongs.length} tracks</span>
        </div>
        
        {downloadedSongs.length === 0 ? (
          <div className={styles.emptyDownloads}>
            <p>No offline tracks downloaded yet.</p>
            <p className={styles.emptySub}>Open a playlist in your Library and tap Sync to save its songs for offline listening!</p>
          </div>
        ) : (
          <div className={styles.downloadsList}>
            {downloadedSongs.map((track, i) => {
              const isActive = currentTrack?.id === track.id;
              return (
                <div
                  key={`${track.id}-${i}`}
                  className={`${styles.downloadItem} ${isActive ? styles.activeItem : ""}`}
                  onClick={() => isActive ? togglePlay() : playTrack(track, downloadedSongs)}
                >
                  <img src={track.cover} alt={track.title} className={styles.downloadCover} />
                  <div className={styles.downloadInfo}>
                    <h4 style={isActive ? { color: "#a855f7" } : {}}>
                      {track.title?.split("|")[0].split("(")[0].trim().slice(0, 30)}
                    </h4>
                    <p>{track.artist}</p>
                  </div>
                  <div className={styles.downloadControls}>
                    <button 
                      className={styles.deleteDownloadBtn}
                      onClick={(e) => handleDeleteDownload(track.id, e)}
                      title="Remove download"
                    >
                      <Trash size={18} />
                    </button>
                    <div className={styles.playIcon}>
                      {isActive && isPlaying
                        ? <Pause size={18} weight="fill" color="#a855f7" />
                        : <Play size={18} weight="fill" />
                      }
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Settings */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Settings</h2>
        <div className={styles.settingsList}>
          {showInstallButton && (
            <div className={styles.settingItem} onClick={handleInstallClick} style={{ cursor: "pointer" }}>
              <div className={`${styles.settingIcon} ${styles.installIcon}`}>
                <DownloadSimple size={20} color="#a855f7" />
              </div>
              <div className={styles.settingInfo}>
                <h4 style={{ color: "#a855f7" }}>Install AuraSynq</h4>
                <p>{isIOS ? "Show iOS installation details" : "Get the installable mobile app"}</p>
              </div>
              <CaretRight size={18} className={styles.chevron} />
            </div>
          )}

          {settingGroups.map(({ id, icon: Icon, label, sub }) => (
            <div key={id}>
              <div className={styles.settingItem} onClick={() => setOpenPanel(openPanel === id ? null : id)} style={{ cursor: "pointer" }}>
                <div className={styles.settingIcon}><Icon size={20} /></div>
                <div className={styles.settingInfo}>
                  <h4>{label}</h4>
                  <p>{sub}</p>
                </div>
                {openPanel === id
                  ? <CaretDown size={18} className={styles.chevron} />
                  : <CaretRight size={18} className={styles.chevron} />}
              </div>
              {openPanel === id && <div className={styles.panel}>{renderPanel(id)}</div>}
            </div>
          ))}

          <div className={styles.settingItem} onClick={() => window.dispatchEvent(new Event(OPEN_TASTE_EVENT))} style={{ cursor: "pointer" }}>
            <div className={`${styles.settingIcon} ${styles.installIcon}`}><Translate size={20} color="#ec4899" /></div>
            <div className={styles.settingInfo}>
              <h4>Languages &amp; artists</h4>
              <p>What you love to listen to: shapes your mixes, search and radio</p>
            </div>
            <CaretRight size={18} className={styles.chevron} />
          </div>

          <div className={styles.settingItem} onClick={() => window.dispatchEvent(new Event(START_TOUR_EVENT))} style={{ cursor: "pointer" }}>
            <div className={`${styles.settingIcon} ${styles.installIcon}`}><Planet size={20} color="#a855f7" /></div>
            <div className={styles.settingInfo}>
              <h4>Take the tour</h4>
              <p>A quick guided walk through AuraSynq</p>
            </div>
            <CaretRight size={18} className={styles.chevron} />
          </div>

          {isGuest ? (
            <div className={styles.settingItem} onClick={() => signOut()} style={{ cursor: "pointer" }}>
              <div className={`${styles.settingIcon} ${styles.installIcon}`}>
                <SignIn size={20} color="#a855f7" />
              </div>
              <div className={styles.settingInfo}>
                <h4 style={{ color: "#a855f7" }}>Sign in or create account</h4>
                <p>Your songs here will move into your account</p>
              </div>
              <CaretRight size={18} className={styles.chevron} />
            </div>
          ) : (
            <>
              <div className={styles.settingItem} onClick={() => signOut()} style={{ cursor: "pointer" }}>
                <div className={styles.settingIcon}><UserSwitch size={20} /></div>
                <div className={styles.settingInfo}>
                  <h4>Switch account</h4>
                  <p>Sign in with a different Google or email account</p>
                </div>
                <CaretRight size={18} className={styles.chevron} />
              </div>

              {/* Sign Out */}
              <div className={styles.settingItem} onClick={handleSignOut} style={{ cursor: "pointer" }}>
                <div className={`${styles.settingIcon} ${styles.dangerIcon}`}>
                  <SignOut size={20} />
                </div>
                <div className={styles.settingInfo}>
                  <h4 style={{ color: "#f43f5e" }}>Sign Out</h4>
                  <p>Log out of AuraSynq</p>
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <p className={styles.version}>AuraSynq v1.0 · Made with ❤️</p>

      {/* iOS Installation Guide Modal */}
      {showIosGuide && (
        <div className={styles.modalOverlay} onClick={() => setShowIosGuide(false)}>
          <div className={`glass ${styles.modalContent}`} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3>Install AuraSynq on iOS</h3>
              <button className={styles.closeBtn} onClick={() => setShowIosGuide(false)}>
                <X size={20} />
              </button>
            </div>
            <div className={styles.modalBody}>
              <p>Add AuraSynq to your Home Screen for a seamless full screen app experience on iOS:</p>
              <ol className={styles.instructionsList}>
                <li>
                  Open AuraSynq in the <strong>Safari</strong> browser.
                </li>
                <li>
                  Tap the <strong>Share</strong> button <Export size={20} style={{ verticalAlign: 'middle', margin: '0 2px' }} /> in Safari's toolbar.
                </li>
                <li>
                  Scroll down the menu and choose <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> in the top-right corner to finish.
                </li>
              </ol>
            </div>
            <button className={styles.dismissBtn} onClick={() => setShowIosGuide(false)}>
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
