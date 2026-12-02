// The listening diary behind Afterglow (the yearly recap). It records what was actually heard,
// so every number in the recap is exact rather than estimated:
//   - listening time is real playback seconds (seeks, pauses and stalls never count)
//   - a "play" is a stream: a song counts once it has been heard for 30 seconds (or to the end
//     of a shorter song), the same rule the big streaming services use, so skips never inflate it
//
// Shape: { devices: { deviceId: { [year]: yearSlot } } }
// yearSlot: {
//   seconds, plays, skips, first, last,          // totals; first/last = timestamps of the first/last play
//   songs:   { id: { p, s, f, t, a, c } },        // plays, seconds, first played, title, artist, cover
//   artists: { name: { p, s } },
//   months:  { "0".."11": { p, s } },
//   monthSongs: { "0".."11": { id: seconds } },   // which song led each month
//   hours:   { "0".."23": seconds },              // local time of day
//   weekdays:{ "0".."6": seconds },               // 0 = Sunday
//   days:    { "MM-DD": seconds },                // for streaks and the biggest day
//   repeat:  { id, n },                           // longest run of the same song back to back
// }
// Each device writes only its own slot and every counter only grows, so merging takes the larger
// value per counter (like the lifetime activity in library.js) and devices add up, never overwrite.

import { creditedArtists } from "../activity.js";

const SONG_CAP = 700;        // per year and device; the least-played are dropped past this
const ARTIST_CAP = 500;
const MONTH_SONG_CAP = 60;

export const emptyYear = () => ({
  seconds: 0, plays: 0, skips: 0, first: 0, last: 0,
  songs: {}, artists: {}, months: {}, monthSongs: {}, hours: {}, weekdays: {}, days: {}, repeat: { id: null, n: 0 },
  events: {}, // shares, pauses, likes
});

const num = (v) => Number(v) || 0;
const pad = (n) => String(n).padStart(2, "0");
export const dayKey = (date) => `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const trim = (map, cap, weight) => {
  const keys = Object.keys(map);
  if (keys.length <= cap) return map;
  const keep = keys.sort((a, b) => weight(map[b]) - weight(map[a])).slice(0, cap);
  return Object.fromEntries(keep.map((k) => [k, map[k]]));
};

const slotFor = (ledger, deviceId, year) => {
  if (!ledger.devices) ledger.devices = {};
  if (!ledger.devices[deviceId]) ledger.devices[deviceId] = {};
  if (!ledger.devices[deviceId][year]) ledger.devices[deviceId][year] = emptyYear();
  return ledger.devices[deviceId][year];
};

const songEntry = (slot, track, at) => {
  if (!slot.songs[track.id]) slot.songs[track.id] = { p: 0, s: 0, f: at };
  const song = slot.songs[track.id];
  song.t = track.title || song.t || "";
  song.a = track.artist || song.a || "";
  song.c = track.cover || song.c || "";
  return song;
};

// Real listening time for a song, credited to the hour/day/month it was heard in
export function addSeconds(ledger, deviceId, track, seconds, at = Date.now()) {
  if (!track?.id || !(seconds > 0)) return ledger;
  const date = new Date(at);
  const slot = slotFor(ledger, deviceId, String(date.getFullYear()));
  const add = (map, key, n = seconds) => { map[key] = Math.round((num(map[key]) + n) * 10) / 10; };
  const round = (n) => Math.round(n * 10) / 10;

  slot.seconds = round(num(slot.seconds) + seconds);
  const song = songEntry(slot, track, at);
  song.s = round(num(song.s) + seconds);
  for (const name of creditedArtists(track.artist)) {
    const artist = slot.artists[name] || (slot.artists[name] = { p: 0, s: 0 });
    artist.s = round(num(artist.s) + seconds);
  }
  const month = String(date.getMonth());
  const m = slot.months[month] || (slot.months[month] = { p: 0, s: 0 });
  m.s = round(num(m.s) + seconds);
  const monthSongs = slot.monthSongs[month] || (slot.monthSongs[month] = {});
  add(monthSongs, track.id);
  slot.monthSongs[month] = trim(monthSongs, MONTH_SONG_CAP, (v) => num(v));
  add(slot.hours, String(date.getHours()));
  add(slot.weekdays, String(date.getDay()));
  add(slot.days, dayKey(date));
  slot.songs = trim(slot.songs, SONG_CAP, (v) => num(v.p) * 1e6 + num(v.s));
  slot.artists = trim(slot.artists, ARTIST_CAP, (v) => num(v.s));
  return ledger;
}

// A stream: the song was heard for 30 seconds (or to its end). `run` is how many times in a row
// this same song has now streamed, for the "on repeat" moment.
export function addPlay(ledger, deviceId, track, at = Date.now(), run = 1) {
  if (!track?.id) return ledger;
  const date = new Date(at);
  const slot = slotFor(ledger, deviceId, String(date.getFullYear()));
  slot.plays = num(slot.plays) + 1;
  if (!slot.first || at < slot.first) slot.first = at;
  slot.last = Math.max(num(slot.last), at);
  const song = songEntry(slot, track, at);
  song.p = num(song.p) + 1;
  for (const name of creditedArtists(track.artist)) {
    const artist = slot.artists[name] || (slot.artists[name] = { p: 0, s: 0 });
    artist.p = num(artist.p) + 1;
  }
  const month = String(date.getMonth());
  const m = slot.months[month] || (slot.months[month] = { p: 0, s: 0 });
  m.p = num(m.p) + 1;
  if (run > num(slot.repeat?.n)) slot.repeat = { id: track.id, n: run };
  return ledger;
}

// Left before 30 seconds
export function addSkip(ledger, deviceId, at = Date.now()) {
  const slot = slotFor(ledger, deviceId, String(new Date(at).getFullYear()));
  slot.skips = num(slot.skips) + 1;
  return ledger;
}

// A share, pause or like
export function addEvent(ledger, deviceId, kind, at = Date.now()) {
  const slot = slotFor(ledger, deviceId, String(new Date(at).getFullYear()));
  if (!slot.events) slot.events = {};
  slot.events[kind] = num(slot.events[kind]) + 1;
  return ledger;
}

// ─── Merging (conflict-free: per counter maximum, slot by slot) ───

const maxNum = (a, b) => Math.max(num(a), num(b));
const maxFlat = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = maxNum(out[k], v);
  return out;
};
const maxPS = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = { p: maxNum(out[k]?.p, v?.p), s: maxNum(out[k]?.s, v?.s) };
  return out;
};
const minTime = (a, b) => (num(a) && num(b) ? Math.min(num(a), num(b)) : num(a) || num(b));

export function mergeYear(a = emptyYear(), b = emptyYear()) {
  const songs = { ...a.songs };
  for (const [id, s] of Object.entries(b.songs || {})) {
    const o = songs[id];
    songs[id] = o
      ? { p: maxNum(o.p, s.p), s: maxNum(o.s, s.s), f: minTime(o.f, s.f), t: o.t || s.t, a: o.a || s.a, c: o.c || s.c }
      : { ...s };
  }
  const monthSongs = { ...a.monthSongs };
  for (const [m, map] of Object.entries(b.monthSongs || {})) monthSongs[m] = maxFlat(monthSongs[m], map);
  const ra = a.repeat || { id: null, n: 0 };
  const rb = b.repeat || { id: null, n: 0 };
  return {
    seconds: maxNum(a.seconds, b.seconds),
    plays: maxNum(a.plays, b.plays),
    skips: maxNum(a.skips, b.skips),
    first: minTime(a.first, b.first),
    last: maxNum(a.last, b.last),
    songs,
    artists: maxPS(a.artists, b.artists),
    months: maxPS(a.months, b.months),
    monthSongs,
    hours: maxFlat(a.hours, b.hours),
    weekdays: maxFlat(a.weekdays, b.weekdays),
    days: maxFlat(a.days, b.days),
    events: maxFlat(a.events, b.events),
    repeat: num(rb.n) > num(ra.n) ? rb : ra,
  };
}

export function mergeLedger(a, b) {
  const devices = {};
  for (const source of [a?.devices, b?.devices]) {
    for (const [id, years] of Object.entries(source || {})) {
      devices[id] = devices[id] || {};
      for (const [year, slot] of Object.entries(years || {})) {
        devices[id][year] = mergeYear(devices[id][year], slot);
      }
    }
  }
  return { devices };
}

// One year across every device (devices add up)
export function yearTotals(ledger, year) {
  const total = emptyYear();
  total.repeat = { id: null, n: 0 };
  const addPS = (into, from) => {
    for (const [k, v] of Object.entries(from || {})) {
      const o = into[k] || (into[k] = { p: 0, s: 0 });
      o.p += num(v.p); o.s += num(v.s);
    }
  };
  const addFlat = (into, from) => { for (const [k, v] of Object.entries(from || {})) into[k] = num(into[k]) + num(v); };
  for (const years of Object.values(ledger?.devices || {})) {
    const slot = years?.[year];
    if (!slot) continue;
    total.seconds += num(slot.seconds);
    total.plays += num(slot.plays);
    total.skips += num(slot.skips);
    total.first = minTime(total.first, slot.first);
    total.last = Math.max(total.last, num(slot.last));
    for (const [id, s] of Object.entries(slot.songs || {})) {
      const o = total.songs[id];
      if (o) { o.p += num(s.p); o.s += num(s.s); o.f = minTime(o.f, s.f); o.t = o.t || s.t; o.a = o.a || s.a; o.c = o.c || s.c; }
      else total.songs[id] = { p: num(s.p), s: num(s.s), f: num(s.f), t: s.t, a: s.a, c: s.c };
    }
    addPS(total.artists, slot.artists);
    addPS(total.months, slot.months);
    for (const [m, map] of Object.entries(slot.monthSongs || {})) addFlat(total.monthSongs[m] || (total.monthSongs[m] = {}), map);
    addFlat(total.hours, slot.hours);
    addFlat(total.weekdays, slot.weekdays);
    addFlat(total.days, slot.days);
    addFlat(total.events, slot.events);
    if (num(slot.repeat?.n) > total.repeat.n) total.repeat = { id: slot.repeat.id, n: num(slot.repeat.n) };
  }
  return total;
}

export const ledgerYears = (ledger) => [...new Set(
  Object.values(ledger?.devices || {}).flatMap((years) => Object.keys(years || {})),
)].sort((a, b) => b - a);
