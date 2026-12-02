"use client";
// Sharing. Links go to AuraSynq's own share pages (aurasynq.web.app), which open the song straight
// in the app when it's installed, and songs are shared as a Spotify-style card image.
import { isMobileApp } from "@/lib/api";
import { shareOrCopy } from "@/lib/toast";
import { renderShareCard } from "@/lib/shareCard";

export const SHARE_ORIGIN = "https://aurasynq.web.app";

const cleanTitle = (title = "") => title.split("|")[0].split("(")[0].trim();

// https://aurasynq.web.app/s/<id>?t=<title>&a=<artist>: title and artist ride along so the
// receiver sees the song instantly
export const songLink = (track) => {
  const params = new URLSearchParams({ t: cleanTitle(track.title), a: track.artist || "" });
  return `${SHARE_ORIGIN}/s/${encodeURIComponent(track.id)}?${params}`;
};

// Anything else (blend invites, collaborative playlists) opens that screen in the app
export const appLink = (path) => `${SHARE_ORIGIN}/o?p=${encodeURIComponent(path)}`;

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1]);
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

export async function shareSong(track) {
  if (!track?.id) return;
  // counted for Afterglow (contexts/AudioContext listens)
  try { window.dispatchEvent(new CustomEvent("aurasynq:shared", { detail: { id: track.id } })); } catch (e) {}
  const title = cleanTitle(track.title);
  const link = songLink(track);
  const text = `🎵 ${title} — ${track.artist || "AuraSynq"}\nListen on AuraSynq`;
  let card = null;
  try {
    card = await renderShareCard({ title, artist: track.artist, cover: track.cover });
  } catch (e) {
    console.warn("AuraSynq: couldn't draw the share card", e);
  }

  if (await shareImage({ card, filename: `aurasynq-${track.id}.png`, title, text, url: link, dialogTitle: "Share this song" })) return;
  await shareOrCopy({ title, text, url: link }, "Song link copied to clipboard!");
}

// Shares an image (with text and a link) through the phone's share sheet, or the browser's where it
// can share files. Resolves true when it was shared or the person cancelled, false when the caller
// should fall back to sharing a plain link.
export async function shareImage({ card, filename, title, text, url, dialogTitle = "Share" }) {
  if (isMobileApp) {
    try {
      const [{ Share }, { Filesystem, Directory }] = await Promise.all([
        import("@capacitor/share"),
        import("@capacitor/filesystem"),
      ]);
      let files;
      if (card) {
        const { uri } = await Filesystem.writeFile({ path: filename, data: await blobToBase64(card), directory: Directory.Cache });
        files = [uri];
      }
      await Share.share({ title, text: url ? `${text}
${url}` : text, files, dialogTitle });
      return true;
    } catch (err) {
      if (/cancel/i.test(err?.message || "")) return true;
      console.warn("AuraSynq: native share failed", err);
    }
  }
  if (card && typeof navigator !== "undefined" && navigator.canShare) {
    const file = new File([card], filename, { type: "image/png" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ title, text, ...(url ? { url } : {}), files: [file] });
        return true;
      } catch (e) {
        if (e?.name === "AbortError") return true;
      }
    }
  }
  return false;
}

export async function shareInvite({ title, text, path }, successMessage) {
  await shareOrCopy({ title, text, url: appLink(path) }, successMessage);
}

