// Brings what AuraSynq recorded before the Afterglow diary existed into the diary, once per account.
// It lives in its own slot ("imported"), so it adds to new listening instead of replacing it.
//
// What is real (recorded per song or per event):
//   - total listening time and songs started (lifetime activity, every device)
//   - per song: times played to the end, times skipped, times replayed, when it was last heard
//     (the personalisation model, up to 400 most recent songs)
//   - the date and time of the last 50 plays, and when each liked song was liked
//   - how many times each artist was played (lifetime activity)
// What is estimated from those (nothing recorded it exactly):
//   - plays heard for 30 s+ without finishing: the plays left over after full plays and skips,
//     shared out by how much each song was enjoyed
//   - how the listening time splits across songs, hours, days and months: in proportion to the real
//     plays and timestamps above; listening before the first timestamp goes to those earlier months
//   - "in a row": the most replays of one song

import { creditedArtists } from "../activity.js";
import { emptyYear, dayKey } from "./ledger.js";

export const IMPORT_SLOT = "imported";
const num = (v) => Number(v) || 0;
const DEFAULT_LENGTH = 210; // seconds, when a song's length is unknown

export function buildImport({ lifetime, history = [], liked = [], taste = {}, accountCreated = null, diarySeconds = 0 }) {
  const totalSeconds = Math.max(0, num(lifetime?.seconds) - num(diarySeconds));
  const totalStarts = num(lifetime?.plays);
  if (totalSeconds < 60 && totalStarts < 1) return null;

  const tracks = taste?.tracks || {};
  const byId = new Map();
  const song = (id, info = {}) => {
    if (!byId.has(id)) byId.set(id, { id, t: info.title || "", a: info.artist || "", c: info.cover || "", len: num(info.duration), p: 0, weight: 0, times: [] });
    const s = byId.get(id);
    s.t = s.t || info.title || "";
    s.a = s.a || info.artist || "";
    s.c = s.c || info.cover || "";
    s.len = s.len || num(info.duration);
    return s;
  };

  // Real per-song counts from the personalisation model
  let skips = 0;
  for (const [id, e] of Object.entries(tracks)) {
    const s = song(id, e);
    s.p += num(e.completes) + num(e.replays);
    s.weight = Math.max(0, num(e.pos) - 0.6 * num(e.neg));
    s.replays = num(e.replays);
    skips += num(e.skips);
    if (e.at) s.times.push(num(e.at));
  }
  // Real timestamps of recent plays and likes
  for (const h of history) {
    const s = song(h.id, h);
    if (h.playedAt) s.times.push(num(h.playedAt));
    if (s.p === 0) s.p = 1; // it's in the history, so it was played
  }
  for (const l of liked) {
    const s = song(l.id, l);
    if (l.likedAt) s.times.push(num(l.likedAt));
  }
  for (const s of byId.values()) if (!s.c && /^[\w-]{11}$/.test(s.id)) s.c = `https://i.ytimg.com/vi/${s.id}/hqdefault.jpg`;

  // Plays (streams): every start that wasn't a skip. What full plays don't explain is shared out
  // by how much each song was enjoyed (estimate).
  const streams = Math.max(totalStarts - skips, [...byId.values()].reduce((a, s) => a + s.p, 0));
  let leftover = streams - [...byId.values()].reduce((a, s) => a + s.p, 0);
  const enjoyed = [...byId.values()].filter((s) => s.weight > 0).sort((a, b) => b.weight - a.weight);
  const weightSum = enjoyed.reduce((a, s) => a + s.weight, 0);
  if (leftover > 0 && weightSum > 0) {
    const shares = enjoyed.map((s) => ({ s, exact: (leftover * s.weight) / weightSum }));
    shares.forEach((x) => { x.whole = Math.floor(x.exact); x.s.p += x.whole; });
    let rest = leftover - shares.reduce((a, x) => a + x.whole, 0);
    shares.sort((a, b) => (b.exact - b.whole) - (a.exact - a.whole)).forEach((x) => { if (rest > 0) { x.s.p += 1; rest -= 1; } });
    leftover = 0;
  }

  // Listening time per song: plays x length, scaled so it adds up to the real total
  const played = [...byId.values()].filter((s) => s.p > 0);
  const rawSeconds = played.reduce((a, s) => a + s.p * (s.len || DEFAULT_LENGTH), 0) || 1;
  const songSeconds = (s) => (totalSeconds * s.p * (s.len || DEFAULT_LENGTH)) / rawSeconds;

  // Every real timestamp, weighted by its song's plays, decides when the listening happened
  const events = [];
  for (const s of played) {
    const times = s.times.length ? s.times : [];
    times.forEach((at) => events.push({ at, w: s.p / times.length, s }));
  }
  if (!events.length) return null;
  events.sort((a, b) => a.at - b.at);
  const firstEvent = events[0].at;
  const created = num(accountCreated && new Date(accountCreated).getTime());
  const start = created && created < firstEvent ? created : firstEvent;
  const knownDays = Math.max(1, (Date.now() - firstEvent) / 86400000);
  const earlyDays = Math.max(0, (firstEvent - start) / 86400000);
  // Listening before the first timestamp (estimate): the same daily rate, at most half the total
  const earlyShare = earlyDays > 0 ? Math.min(0.5, earlyDays / (earlyDays + knownDays)) : 0;
  const knownSeconds = totalSeconds * (1 - earlyShare);
  const eventWeight = events.reduce((a, e) => a + e.w, 0) || 1;

  const years = {};
  const slotOf = (at) => {
    const y = String(new Date(at).getFullYear());
    if (!years[y]) years[y] = emptyYear();
    return years[y];
  };
  const addFlat = (map, key, n) => { map[key] = Math.round((num(map[key]) + n) * 10) / 10; };
  const addPS = (map, key, p, sec) => {
    const o = map[key] || (map[key] = { p: 0, s: 0 });
    o.p += p;
    o.s = Math.round((o.s + sec) * 10) / 10;
  };

  // Spread the known-period time over the real timestamps
  for (const e of events) {
    const sec = (knownSeconds * e.w) / eventWeight;
    const date = new Date(e.at);
    const slot = slotOf(e.at);
    addFlat(slot.hours, String(date.getHours()), sec);
    addFlat(slot.weekdays, String(date.getDay()), sec);
    addFlat(slot.days, dayKey(date), sec);
    addPS(slot.months, String(date.getMonth()), 0, sec);
    const ms = slot.monthSongs[String(date.getMonth())] || (slot.monthSongs[String(date.getMonth())] = {});
    addFlat(ms, e.s.id, sec);
  }
  // The earlier period, month by month (no day or hour is claimed for it)
  if (earlyShare > 0) {
    const early = totalSeconds * earlyShare;
    const months = [];
    for (let d = new Date(start); d.getTime() < firstEvent; d.setDate(d.getDate() + 1)) months.push(new Date(d));
    months.forEach((d) => addPS(slotOf(d.getTime()).months, String(d.getMonth()), 0, early / months.length));
  }

  // Songs, artists and plays go to the year of each song's latest timestamp
  const latestYear = (s) => String(new Date(Math.max(...(s.times.length ? s.times : [firstEvent]))).getFullYear());
  for (const s of played) {
    const slot = years[latestYear(s)] || slotOf(Math.max(...(s.times.length ? s.times : [firstEvent])));
    const sec = songSeconds(s);
    const first = s.times.length ? Math.min(...s.times) : firstEvent;
    slot.songs[s.id] = { p: s.p, s: Math.round(sec * 10) / 10, f: first, t: s.t, a: s.a, c: s.c };
    slot.plays += s.p;
    slot.seconds = Math.round((slot.seconds + sec) * 10) / 10;
    for (const name of creditedArtists(s.a)) addPS(slot.artists, name, s.p, sec);
    const m = String(new Date(Math.max(...(s.times.length ? s.times : [firstEvent]))).getMonth());
    if (slot.months[m]) slot.months[m].p += s.p;
  }

  // Lifetime artist counts are real and cover songs the model no longer holds: an artist is never
  // shown with fewer plays than those counts imply (starts that weren't skips)
  const streamRatio = totalStarts ? Math.min(1, streams / totalStarts) : 1;
  const mainYear = Object.keys(years).sort().pop();
  if (mainYear && lifetime?.artists) {
    const slot = years[mainYear];
    const artistSum = Object.values(lifetime.artists).reduce((a, n) => a + num(n), 0) || 1;
    for (const [name, count] of Object.entries(lifetime.artists)) {
      const p = Math.round(num(count) * streamRatio);
      if (p <= 0) continue;
      const o = slot.artists[name] || (slot.artists[name] = { p: 0, s: 0 });
      if (p > o.p) {
        o.p = p;
        o.s = Math.max(o.s, Math.round(((totalSeconds * num(count)) / artistSum) * 10) / 10);
      }
    }
  }

  // Totals, skips, first/last, repeat
  for (const [y, slot] of Object.entries(years)) {
    const share = Object.keys(years).length === 1 ? 1 : slot.plays / (played.reduce((a, s) => a + s.p, 0) || 1);
    slot.skips = Math.round(skips * share);
    slot.seconds = Math.round(Object.values(slot.months).reduce((a, m) => a + num(m.s), 0) * 10) / 10;
    const yearStart = new Date(Number(y), 0, 1).getTime();
    slot.first = Math.max(start, yearStart);
    slot.last = Math.max(...events.filter((e) => String(new Date(e.at).getFullYear()) === y).map((e) => e.at), slot.first);
    const top = played.filter((s) => slot.songs[s.id]).sort((a, b) => num(b.replays) - num(a.replays))[0];
    if (top && num(top.replays) >= 2) slot.repeat = { id: top.id, n: num(top.replays) + 1 };
  }
  return years;
}
