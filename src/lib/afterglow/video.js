"use client";
// Afterglow as a short video (about 20 s, 720x1280): the story cards one after another with slow
// zooms, crossfades and drifting stars, over an original ambient soundtrack made on the device
// (Web Audio), recorded with MediaRecorder. MP4 where the phone can record it, WebM otherwise.
import { renderAfterglowCanvas } from "./card";

const VW = 720;
const VH = 1280;
const FPS = 30;
const SCENE = 3.2;   // seconds per card
const FADE = 0.7;    // crossfade between cards
const HOLD = 4.2;    // the summary stays a little longer

export const videoSupported = () => typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined"
  && typeof HTMLCanvasElement !== "undefined" && !!HTMLCanvasElement.prototype.captureStream;

function pickType() {
  const types = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  return types.find((t) => MediaRecorder.isTypeSupported?.(t)) || "";
}

// A soft four-chord pad with a pulse, so the video isn't silent (no song audio can be recorded)
function soundtrack(ac, destination, seconds) {
  const master = ac.createGain();
  master.gain.setValueAtTime(0, ac.currentTime);
  master.gain.linearRampToValueAtTime(0.5, ac.currentTime + 1.2);
  master.gain.setValueAtTime(0.5, ac.currentTime + seconds - 1.8);
  master.gain.linearRampToValueAtTime(0, ac.currentTime + seconds);
  const filter = ac.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1800;
  master.connect(filter).connect(destination);

  const chords = [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [55, 59, 62, 67]]; // Am F C G
  const freq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const bar = 2.4;
  for (let t = 0, i = 0; t < seconds; t += bar, i++) {
    const chord = chords[i % chords.length];
    const start = ac.currentTime + t;
    chord.forEach((note, n) => {
      const osc = ac.createOscillator();
      osc.type = n === 0 ? "sine" : "triangle";
      osc.frequency.value = freq(note);
      osc.detune.value = (n - 1.5) * 4;
      const g = ac.createGain();
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.06, start + 0.5);
      g.gain.linearRampToValueAtTime(0.0001, start + bar + 0.4);
      osc.connect(g).connect(master);
      osc.start(start);
      osc.stop(start + bar + 0.5);
    });
    // bass and a gentle pulse on each beat
    const bass = ac.createOscillator();
    bass.type = "sine";
    bass.frequency.value = freq(chord[0] - 12);
    const bg = ac.createGain();
    bg.gain.setValueAtTime(0.12, start);
    bg.gain.exponentialRampToValueAtTime(0.0001, start + bar);
    bass.connect(bg).connect(master);
    bass.start(start);
    bass.stop(start + bar);
    for (let beat = 0; beat < 4; beat++) {
      const bs = start + beat * (bar / 4);
      const pluck = ac.createOscillator();
      pluck.type = "sine";
      pluck.frequency.value = freq(chord[(beat + 1) % 4] + 12);
      const pg = ac.createGain();
      pg.gain.setValueAtTime(0.035, bs);
      pg.gain.exponentialRampToValueAtTime(0.0001, bs + 0.35);
      pluck.connect(pg).connect(master);
      pluck.start(bs);
      pluck.stop(bs + 0.4);
    }
  }
}

// Resolves { blob, type, extension }; onProgress(0..1)
export async function renderAfterglowVideo(recap, { onProgress } = {}) {
  if (!videoSupported()) throw new Error("Video recording isn't supported on this device");
  const kinds = ["intro", "minutes", "artists", "songs", "persona", "summary"];
  const cards = [];
  for (const kind of kinds) cards.push(await renderAfterglowCanvas(recap, kind));
  const total = SCENE * (cards.length - 1) + HOLD;

  const canvas = document.createElement("canvas");
  canvas.width = VW;
  canvas.height = VH;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#070a14";
  ctx.fillRect(0, 0, VW, VH);

  const stream = canvas.captureStream(FPS);
  let ac = null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ac = new AC();
    await ac.resume();
    const dest = ac.createMediaStreamDestination();
    soundtrack(ac, dest, total);
    dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
  } catch (e) { /* a silent video is still a video */ }

  const type = pickType();
  const recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 3_500_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

  // drifting stars over every card
  const stars = Array.from({ length: 40 }, (_, i) => ({ x: (i * 97) % VW, y: (i * 151) % VH, r: 0.8 + (i % 3) * 0.7, v: 6 + (i % 5) * 4, p: i }));

  const drawCard = (img, local, alpha) => {
    const zoom = 1.02 + 0.06 * Math.min(1, local / (SCENE + FADE)); // slow push-in
    const w = VW * zoom;
    const h = VH * zoom;
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (VW - w) / 2, (VH - h) / 2 - (1 - Math.min(1, local / 0.8)) * 24, w, h);
    ctx.globalAlpha = 1;
  };

  recorder.start(250);
  const t0 = performance.now();
  await new Promise((resolve) => {
    const frame = () => {
      const t = (performance.now() - t0) / 1000;
      if (t >= total) { resolve(); return; }
      const i = Math.min(cards.length - 1, Math.floor(t / SCENE));
      const local = t - i * SCENE;
      ctx.fillStyle = "#070a14";
      ctx.fillRect(0, 0, VW, VH);
      drawCard(cards[i], local, i === 0 ? Math.min(1, t / 0.6) : 1);
      if (i < cards.length - 1 && local > SCENE - FADE) {
        drawCard(cards[i + 1], local - SCENE, (local - (SCENE - FADE)) / FADE);
      }
      for (const s of stars) {
        const y = (s.y - t * s.v + VH) % VH;
        ctx.globalAlpha = 0.25 + 0.5 * Math.abs(Math.sin(t * 1.3 + s.p));
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(s.x, y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // fade out at the very end
      if (t > total - 0.6) { ctx.fillStyle = `rgba(7, 10, 20, ${(t - (total - 0.6)) / 0.6})`; ctx.fillRect(0, 0, VW, VH); }
      onProgress?.(t / total);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  recorder.stop();
  await stopped;
  stream.getTracks().forEach((track) => track.stop());
  ac?.close().catch(() => {});
  onProgress?.(1);
  const mime = (recorder.mimeType || type || "video/webm").split(";")[0];
  return { blob: new Blob(chunks, { type: mime }), type: mime, extension: mime.includes("mp4") ? "mp4" : "webm" };
}
