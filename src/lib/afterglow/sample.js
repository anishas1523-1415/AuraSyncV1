// A sample year for the Afterglow preview, shown (clearly labelled "Sample") before there is enough
// real listening. It uses the listener's own songs when there are any, with made-up counts.
import { addPlay, addSeconds, addSkip } from "./ledger.js";

const FALLBACK = [
  { id: "sample1", title: "Midnight Aurora", artist: "Nila Rays" },
  { id: "sample2", title: "Neon Monsoon", artist: "Kavi Tides" },
  { id: "sample3", title: "Slow Orbit", artist: "Nila Rays" },
  { id: "sample4", title: "Paper Lanterns", artist: "Ishaan Vale" },
  { id: "sample5", title: "Velvet Static", artist: "Mira Sol" },
  { id: "sample6", title: "Glasswing", artist: "Ishaan Vale" },
  { id: "sample7", title: "Coastline Dreams", artist: "Kavi Tides" },
  { id: "sample8", title: "Afterlight", artist: "Mira Sol" },
];

export function sampleLedger(tracks = [], year = new Date().getFullYear()) {
  const pool = (tracks.length >= 6 ? tracks : [...tracks, ...FALLBACK]).slice(0, 24);
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const ledger = { devices: {} };
  const now = Date.now();
  const end = Math.min(now, new Date(year, 11, 31, 23).getTime());
  const start = new Date(year, 0, 1).getTime();
  for (let i = 0; i < 520; i++) {
    // favourites come up far more often
    const track = pool[Math.min(pool.length - 1, Math.floor(Math.pow(rand(), 2.2) * pool.length))];
    const day = start + Math.floor(rand() * (end - start));
    const date = new Date(day);
    // mostly evenings and nights
    date.setHours([21, 22, 23, 20, 19, 8, 13, 0, 18, 22][Math.floor(rand() * 10)], Math.floor(rand() * 60));
    if (date.getTime() > now) continue;
    if (rand() < 0.12) { addSkip(ledger, "sample", date.getTime()); continue; }
    addPlay(ledger, "sample", track, date.getTime(), 1);
    addSeconds(ledger, "sample", track, 140 + rand() * 120, date.getTime());
  }
  const top = pool[0];
  addPlay(ledger, "sample", top, Math.min(now, new Date(year, 5, 14, 23).getTime()), 7);
  return ledger;
}
