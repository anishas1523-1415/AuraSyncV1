"use client";
// Afterglow as story images (1080x1920 PNG): one branded frame (aurora night sky, a quiet
// "AFTERGLOW 2026" tag at the top, the AuraSynq mark at the bottom) and a few layouts inside it.
// Used for Share and Download.
import { isMobileApp } from "@/lib/api";
import { loadImage, loadCover, dominantColor, roundRect, wrapText } from "@/lib/shareCard";
import { hiResImage } from "@/lib/musicTracks";

const W = 1080;
const H = 1920;
const FONT = "Inter, system-ui, sans-serif";

const clean = (title = "") => title.split("|")[0].split("(")[0].split("[")[0].trim() || title;
const fmt = (n) => Number(n || 0).toLocaleString("en-US");

function glow(ctx, x, y, radius, color) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

const gradientText = (ctx, x0, x1, from = "#ffffff", to = "#f0abfc") => {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  return g;
};

// The shared frame: backdrop tinted by the lead cover, aurora glows, tag and brand mark
async function frame(recap, leadCover) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  // Sharpest artwork: big Google images, or the HD frame of a video thumbnail when it exists
  const hd = leadCover && /i\.ytimg\.com\/vi\//.test(leadCover) ? leadCover.replace(/\/(hq|mq|sd)?default\.jpg/, "/maxresdefault.jpg") : hiResImage(leadCover, 1200);
  const [best, logo] = await Promise.all([loadCover(hd), loadImage("/logo-emblem.png").catch(() => null)]);
  const cover = best && best.width > 120 ? best : await loadCover(leadCover);
  const [r, g, b] = cover ? dominantColor(cover) : [70, 30, 120];

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, `rgb(${r}, ${g}, ${b})`);
  bg.addColorStop(0.42, "#0c1222");
  bg.addColorStop(1, "#070a14");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  glow(ctx, 120, 1500, 600, "rgba(138, 43, 226, 0.34)");
  glow(ctx, 980, 1820, 480, "rgba(236, 72, 153, 0.26)");
  glow(ctx, 920, 200, 420, "rgba(56, 189, 248, 0.14)");

  // Tag: thin rule, letter-spaced caps
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
  ctx.font = `600 30px ${FONT}`;
  ctx.letterSpacing = "10px";
  ctx.fillText(`AFTERGLOW ${recap.year}`, W / 2, 120);
  ctx.letterSpacing = "0px";
  ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
  ctx.fillRect(W / 2 - 40, 150, 80, 2);

  // Brand mark: emblem + wordmark, small and centred
  const markY = H - 120;
  ctx.globalAlpha = 0.92;
  if (logo) ctx.drawImage(logo, W / 2 - 150, markY - 46, 70, 57);
  ctx.textAlign = "left";
  ctx.fillStyle = gradientText(ctx, W / 2 - 66, W / 2 + 160, "#c084fc", "#f472b6");
  ctx.font = `800 46px ${FONT}`;
  ctx.fillText("AuraSynq", W / 2 - 66, markY);
  ctx.globalAlpha = 1;
  if (recap.sample) {
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255, 255, 255, 0.5)";
    ctx.font = `600 26px ${FONT}`;
    ctx.fillText("SAMPLE DATA", W / 2, markY + 56);
  }
  return { canvas, ctx, cover };
}

function disc(ctx, img, cx, cy, radius) {
  ctx.save();
  ctx.shadowColor = "rgba(168, 85, 247, 0.75)";
  ctx.shadowBlur = 90;
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 12, 0, Math.PI * 2);
  ctx.fillStyle = gradientText(ctx, cx - radius, cx + radius, "#a855f7", "#ec4899");
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    ctx.fillStyle = "#1a1a2e";
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    // no artwork: the aura gradient with the emblem's glow
    const fill = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    fill.addColorStop(0, "#7c3aed");
    fill.addColorStop(1, "#db2777");
    ctx.fillStyle = fill;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }
  if (img) {
    const side = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, cx - radius, cy - radius, radius * 2, radius * 2);
  }
  ctx.restore();
}

function label(ctx, text, y, size = 40, alpha = 0.7) {
  ctx.textAlign = "center";
  ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.fillText(text, W / 2, y);
}

function headline(ctx, text, y, size = 96, maxLines = 2) {
  ctx.textAlign = "center";
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.fillStyle = gradientText(ctx, 120, W - 120);
  const lines = wrapText(ctx, text, W - 180, maxLines);
  lines.forEach((line, i) => ctx.fillText(line, W / 2, y + i * size * 1.12));
  return y + lines.length * size * 1.12;
}

function rankList(ctx, title, rows, y) {
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.font = `700 34px ${FONT}`;
  ctx.fillText(title, 130, y);
  rows.slice(0, 5).forEach((row, i) => {
    const ry = y + 110 + i * 150;
    ctx.save();
    roundRect(ctx, 110, ry - 80, W - 220, 124, 34);
    ctx.fillStyle = i === 0 ? "rgba(240, 171, 252, 0.12)" : "rgba(255, 255, 255, 0.05)";
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = i === 0 ? "#f0abfc" : "rgba(255, 255, 255, 0.45)";
    ctx.font = `800 52px ${FONT}`;
    ctx.fillText(String(i + 1), 150, ry);
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 44px ${FONT}`;
    ctx.fillText(wrapText(ctx, row.name, 600, 1)[0] || "", 230, ry - 8);
    ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
    ctx.font = `500 30px ${FONT}`;
    ctx.fillText(wrapText(ctx, row.detail, 600, 1)[0] || "", 230, ry + 34);
  });
}

// ─── Layouts ───

const LAYOUTS = {
  // Title card (the video's opening)
  async intro(recap) {
    const { canvas, ctx } = await frame(recap, recap.leadImage || recap.topSongs[0]?.track.cover);
    const logo = await loadImage("/logo-emblem.png").catch(() => null);
    if (logo) {
      ctx.save();
      ctx.shadowColor = "rgba(236, 72, 153, 0.8)";
      ctx.shadowBlur = 80;
      ctx.drawImage(logo, W / 2 - 150, 560, 300, 243);
      ctx.restore();
    }
    label(ctx, "MY YEAR IN SOUND", 960, 36, 0.7);
    ctx.textAlign = "center";
    ctx.font = `900 180px ${FONT}`;
    ctx.fillStyle = gradientText(ctx, 120, W - 120, "#ffffff", "#f0abfc");
    ctx.fillText("Afterglow", W / 2, 1150);
    ctx.font = `300 64px ${FONT}`;
    ctx.letterSpacing = "30px";
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillText(String(recap.year), W / 2 + 15, 1260);
    ctx.letterSpacing = "0px";
    return canvas;
  },

  async summary(recap) {
    const lead = recap.leadImage || (recap.topArtists[0]?.topTrack || recap.topSongs[0]?.track)?.cover;
    const { canvas, ctx, cover } = await frame(recap, lead);
    disc(ctx, cover, W / 2, 440, 200);
    const columns = [
      { x: 90, title: "Top Artists", rows: recap.topArtists.map((a) => a.name) },
      { x: 570, title: "Top Songs", rows: recap.topSongs.map((s) => clean(s.track.title)) },
    ];
    ctx.textAlign = "left";
    for (const col of columns) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.font = `700 32px ${FONT}`;
      ctx.fillText(col.title, col.x, 780);
      col.rows.slice(0, 5).forEach((row, i) => {
        const y = 860 + i * 72;
        ctx.fillStyle = i === 0 ? "#f0abfc" : "rgba(255, 255, 255, 0.45)";
        ctx.font = `800 38px ${FONT}`;
        ctx.fillText(String(i + 1), col.x, y);
        ctx.fillStyle = "#ffffff";
        ctx.font = `${i === 0 ? 800 : 600} 36px ${FONT}`;
        ctx.fillText(wrapText(ctx, row, 370, 1)[0] || "", col.x + 46, y);
      });
    }
    [{ label: "Minutes listened", value: fmt(recap.totalMinutes) }, { label: "Listening personality", value: recap.persona.name }]
      .forEach((tile, i) => {
        const x = 90 + i * 460;
        const y = 1270;
        ctx.save();
        roundRect(ctx, x, y, 440, 196, 36);
        ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
        ctx.font = `600 28px ${FONT}`;
        ctx.fillText(tile.label, x + 34, y + 60);
        ctx.fillStyle = gradientText(ctx, x, x + 400);
        let size = 62; // shrink until it fits the tile
        do { ctx.font = `800 ${size}px ${FONT}`; size -= 2; } while (size > 30 && ctx.measureText(tile.value).width > 372);
        ctx.fillText(wrapText(ctx, tile.value, 372, 1)[0] || "", x + 34, y + 146);
      });
    const facts = [`${fmt(recap.plays)} plays`, `${fmt(recap.uniqueArtists)} artists`, recap.streak ? `${recap.streak.length}-day streak` : null].filter(Boolean).join("   ·   ");
    label(ctx, facts, 1560, 30, 0.6);
    return canvas;
  },

  async minutes(recap) {
    const { canvas, ctx } = await frame(recap, recap.topSongs[0]?.track.cover);
    label(ctx, recap.since ? `Since ${recap.since} I listened for` : "This year I listened for", 640, 44);
    ctx.textAlign = "center";
    ctx.font = `900 230px ${FONT}`;
    ctx.fillStyle = gradientText(ctx, 100, W - 100);
    ctx.fillText(fmt(recap.totalMinutes), W / 2, 900);
    label(ctx, "minutes", 990, 56, 0.9);
    label(ctx, `${recap.totalHours} hours · ${fmt(recap.plays)} plays · ${recap.daysListened} days`, 1130, 34, 0.6);
    return canvas;
  },

  async artists(recap) {
    const { canvas, ctx, cover } = await frame(recap, recap.leadImage || recap.topArtists[0]?.topTrack?.cover);
    disc(ctx, cover, W / 2, 400, 150);
    rankList(ctx, "My top artists", recap.topArtists.map((a) => ({ name: a.name, detail: `${fmt(a.minutes)} min · ${fmt(a.plays)} plays` })), 680);
    return canvas;
  },

  async songs(recap) {
    const { canvas, ctx, cover } = await frame(recap, recap.topSongs[0]?.track.cover);
    disc(ctx, cover, W / 2, 400, 150);
    rankList(ctx, "My top songs", recap.topSongs.map((s) => ({ name: clean(s.track.title), detail: `${fmt(s.plays)} plays · ${s.track.artist}` })), 680);
    return canvas;
  },

  async persona(recap) {
    const { canvas, ctx } = await frame(recap, recap.leadImage || recap.topArtists[0]?.topTrack?.cover);
    label(ctx, "My listening personality", 700, 42);
    const y = headline(ctx, recap.persona.name, 860, 120);
    label(ctx, recap.persona.line, y + 40, 38, 0.85);
    label(ctx, recap.persona.reason, y + 110, 32, 0.55);
    label(ctx, `${recap.daypart.name} · most at ${recap.peakHour.label}`, y + 260, 32, 0.6);
    return canvas;
  },
};

export const CARD_KINDS = Object.keys(LAYOUTS);

export const renderAfterglowCanvas = (recap, kind = "summary") => (LAYOUTS[kind] || LAYOUTS.summary)(recap);

export async function renderAfterglowCard(recap, kind = "summary") {
  const canvas = await (LAYOUTS[kind] || LAYOUTS.summary)(recap);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't draw the card"))), "image/png"));
}

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1]);
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

// Saves the image to the device: Pictures/AuraSynq on the phone (shows up in the gallery), a normal
// download in the browser. Resolves "saved" | "shared" (fell back to the share sheet) | "failed".
export const saveImage = (blob, filename) => saveFile(blob, filename, "Pictures/AuraSynq");

export async function saveFile(blob, filename, folder = "Pictures/AuraSynq") {
  if (isMobileApp) {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const data = await blobToBase64(blob);
    try {
      await Filesystem.writeFile({ path: `${folder}/${filename}`, data, directory: Directory.ExternalStorage, recursive: true });
      return "saved";
    } catch (e) {
      try {
        // Older Android versions need the storage permission for shared folders
        const status = await Filesystem.requestPermissions();
        if (status.publicStorage === "granted") {
          await Filesystem.writeFile({ path: `${folder}/${filename}`, data, directory: Directory.ExternalStorage, recursive: true });
          return "saved";
        }
      } catch (err) { /* fall through to the share sheet */ }
      try {
        const { Share } = await import("@capacitor/share");
        const { uri } = await Filesystem.writeFile({ path: filename, data, directory: Directory.Cache });
        await Share.share({ files: [uri], dialogTitle: "Save your Afterglow" });
        return "shared";
      } catch (err) {
        return /cancel/i.test(err?.message || "") ? "shared" : "failed";
      }
    }
  }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return "saved";
  } catch (e) {
    return "failed";
  }
}
