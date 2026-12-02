// Turns a year of the listening diary (ledger.js) into the facts Afterglow shows. Everything here
// is computed from recorded listening: nothing is estimated, sampled or made up. When a fact can't
// be known (no listening yet in some month, say), it is left out instead of guessed.

import { yearTotals } from "./ledger.js";
import { creditedArtists } from "../activity.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MIN_PLAYS = 5; // fewer streams than this and there's no story to tell yet

const num = (v) => Number(v) || 0;
const minutes = (seconds) => Math.round(num(seconds) / 60);

const hourLabel = (h) => {
  const suffix = h < 12 ? "AM" : "PM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour} ${suffix}`;
};

// When in the day the listening happened decides the listener's "time of day" identity
const DAYPARTS = [
  { id: "dawn", name: "Dawn Chaser", hours: [5, 6, 7, 8, 9, 10], line: "Your mornings had a soundtrack before the world woke up." },
  { id: "day", name: "Daylight Drifter", hours: [11, 12, 13, 14, 15, 16], line: "Music carried you through the middle of the day." },
  { id: "dusk", name: "Golden Hour Soul", hours: [17, 18, 19, 20], line: "Evenings were when your music came alive." },
  { id: "night", name: "Midnight Aurora", hours: [21, 22, 23, 0, 1], line: "Your aura glows brightest after dark." },
  { id: "late", name: "Insomniac Orbit", hours: [2, 3, 4], line: "While the world slept, you were still listening." },
];

const dateFromDay = (year, key) => {
  const [m, d] = key.split("-").map(Number);
  return new Date(Number(year), m - 1, d);
};
const formatDate = (date) => `${MONTHS[date.getMonth()]} ${date.getDate()}`;

// Longest run of consecutive days with any listening
function longestStreak(year, days) {
  const sorted = Object.keys(days).filter((k) => num(days[k]) > 0).map((k) => dateFromDay(year, k)).sort((a, b) => a - b);
  let best = { length: 0, start: null, end: null };
  let start = null;
  let prev = null;
  let length = 0;
  for (const day of sorted) {
    const gap = prev ? Math.round((day - prev) / 86400000) : null;
    if (gap === 1) length += 1;
    else { length = 1; start = day; }
    if (length > best.length) best = { length, start, end: day };
    prev = day;
  }
  return best.length ? { length: best.length, start: formatDate(best.start), end: formatDate(best.end) } : null;
}

const asTrack = (id, s) => ({ id, title: s.t || "Unknown title", artist: s.a || "Unknown Artist", cover: s.c || (/^[\w-]{11}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : ""), url: `https://www.youtube.com/watch?v=${id}` });

// The listener's personality, picked from measured behaviour (each comes with the reason)
function personality({ plays, skips, uniqueSongs, uniqueArtists, topArtistShare, repeat, topSongShare }) {
  const skipRate = plays + skips ? skips / (plays + skips) : 0;
  const varietyRatio = plays ? uniqueSongs / plays : 0;
  const options = [
    {
      id: "loyalist", name: "The Devotee", score: topArtistShare / 0.35,
      reason: `${Math.round(topArtistShare * 100)}% of your listening time went to one artist.`,
      line: "You know what you love, and you love it deeply.",
    },
    {
      id: "repeater", name: "The Replayer", score: Math.max(repeat / 6, topSongShare / 0.12),
      reason: repeat >= 3 ? `You played one song ${repeat} times in a row.` : `One song alone was ${Math.round(topSongShare * 100)}% of your plays.`,
      line: "When a song gets you, it really gets you.",
    },
    {
      id: "explorer", name: "The Explorer", score: (varietyRatio / 0.7) * Math.min(1, uniqueArtists / 25),
      reason: `${uniqueSongs} different songs from ${uniqueArtists} artists.`,
      line: "Always chasing the next sound you haven't heard.",
    },
    {
      id: "curator", name: "The Curator", score: skipRate / 0.35,
      reason: `You skipped ${Math.round(skipRate * 100)}% of songs within 30 seconds.`,
      line: "Only the perfect song survives your queue.",
    },
    {
      id: "flow", name: "The Free Flow", score: (1 - skipRate) * 0.9 * (skipRate < 0.12 ? 1.1 : 0.6),
      reason: `You let ${Math.round((1 - skipRate) * 100)}% of songs play past 30 seconds.`,
      line: "You let the music lead the way.",
    },
  ];
  return options.sort((a, b) => b.score - a.score)[0];
}

export function buildAfterglow(ledger, year, { liked = [] } = {}) {
  year = String(year);
  const t = yearTotals(ledger, year);
  if (num(t.plays) < MIN_PLAYS) return { year, ready: false, plays: num(t.plays), needed: MIN_PLAYS - num(t.plays) };

  const songs = Object.entries(t.songs)
    .filter(([, s]) => num(s.p) > 0)
    .sort(([, a], [, b]) => num(b.p) - num(a.p) || num(b.s) - num(a.s));
  const topSongs = songs.slice(0, 5).map(([id, s]) => ({ track: asTrack(id, s), plays: num(s.p), minutes: minutes(s.s), firstPlayed: s.f ? formatDate(new Date(s.f)) : null }));

  const by = (name) => ([, s]) => creditedArtists(s.a).includes(name);
  const artistCover = (name) => {
    const found = songs.find(by(name));
    return found ? asTrack(found[0], found[1]) : null;
  };
  const artistSongCount = (name) => songs.filter(by(name)).length;
  // Artists you actually played (a stream), ranked by listening time
  const artists = Object.entries(t.artists)
    .filter(([, a]) => num(a.p) > 0)
    .sort(([, a], [, b]) => num(b.s) - num(a.s) || num(b.p) - num(a.p));
  const topArtists = artists.slice(0, 5).map(([name, a]) => ({
    name, minutes: minutes(a.s), plays: num(a.p), songs: artistSongCount(name), topTrack: artistCover(name),
  }));

  // Months: listening per month and the song that led it
  const months = MONTHS.map((name, i) => {
    const m = t.months[String(i)] || { p: 0, s: 0 };
    const leader = Object.entries(t.monthSongs[String(i)] || {}).sort((a, b) => b[1] - a[1])[0];
    const song = leader && t.songs[leader[0]] ? asTrack(leader[0], t.songs[leader[0]]) : null;
    return { name, short: SHORT_MONTHS[i], minutes: minutes(m.s), plays: num(m.p), song };
  });
  const activeMonths = months.filter((m) => m.minutes > 0 || m.plays > 0);
  const peakMonth = activeMonths.length ? [...activeMonths].sort((a, b) => b.minutes - a.minutes)[0] : null;

  // Time of day
  const hours = Array.from({ length: 24 }, (_, h) => minutes(t.hours[String(h)]));
  const hourSeconds = Array.from({ length: 24 }, (_, h) => num(t.hours[String(h)]));
  const peakHour = hourSeconds.indexOf(Math.max(...hourSeconds));
  const totalHourSeconds = hourSeconds.reduce((a, b) => a + b, 0) || 1;
  const dayparts = DAYPARTS.map((d) => ({ ...d, share: d.hours.reduce((sum, h) => sum + hourSeconds[h], 0) / totalHourSeconds }));
  const daypart = [...dayparts].sort((a, b) => b.share - a.share)[0];

  const weekdaySeconds = Array.from({ length: 7 }, (_, d) => num(t.weekdays[String(d)]));
  const peakWeekday = WEEKDAYS[weekdaySeconds.indexOf(Math.max(...weekdaySeconds))];

  // Days
  const dayEntries = Object.entries(t.days).filter(([, s]) => num(s) > 0);
  const biggest = dayEntries.sort((a, b) => num(b[1]) - num(a[1]))[0];
  const biggestDay = biggest ? { date: formatDate(dateFromDay(year, biggest[0])), minutes: minutes(biggest[1]) } : null;
  const calendar = Object.fromEntries(Object.entries(t.days).map(([k, s]) => [k, minutes(s)]));

  // The very first song of the year
  const firstSong = songs.length ? [...songs].filter(([, s]) => num(s.f)).sort(([, a], [, b]) => num(a.f) - num(b.f))[0] : null;

  const repeatSong = t.repeat?.id && t.songs[t.repeat.id] && t.repeat.n >= 2
    ? { track: asTrack(t.repeat.id, t.songs[t.repeat.id]), times: t.repeat.n }
    : null;

  const totalMinutes = minutes(t.seconds);
  // Share of your real listening time (a song with featured artists counts fully for each of them)
  const totalSeconds = num(t.seconds) || 1;
  const persona = personality({
    plays: num(t.plays),
    skips: num(t.skips),
    uniqueSongs: songs.length,
    uniqueArtists: artists.length,
    topArtistShare: artists.length ? Math.min(1, num(artists[0][1].s) / totalSeconds) : 0,
    topSongShare: songs.length ? num(songs[0][1].p) / num(t.plays) : 0,
    repeat: repeatSong?.times || 0,
  });

  const likedThisYear = liked.filter((s) => s.likedAt && new Date(s.likedAt).getFullYear() === Number(year)).length;
  const since = t.first ? new Date(t.first) : null;
  // When listening was only recorded for part of the year, the recap says so
  const partialYear = since && (since.getMonth() > 0 || since.getDate() > 7) ? formatDate(since) : null;

  return {
    year,
    ready: true,
    since: partialYear,
    totalMinutes,
    totalHours: Math.round((num(t.seconds) / 3600) * 10) / 10,
    plays: num(t.plays),
    skips: num(t.skips),
    uniqueSongs: songs.length,
    uniqueArtists: artists.length,
    topSongs,
    topArtists,
    months,
    peakMonth,
    hours,
    peakHour: { hour: peakHour, label: hourLabel(peakHour), minutes: hours[peakHour] },
    daypart: { id: daypart.id, name: daypart.name, line: daypart.line, share: Math.round(daypart.share * 100) },
    peakWeekday,
    daysListened: dayEntries.length,
    biggestDay,
    streak: longestStreak(year, t.days),
    calendar,
    firstSong: firstSong ? { track: asTrack(firstSong[0], firstSong[1]), date: formatDate(new Date(firstSong[1].f)) } : null,
    repeatSong,
    persona: { id: persona.id, name: persona.name, reason: persona.reason, line: persona.line },
    likedThisYear,
    shares: num(t.events?.share),
    pauses: num(t.events?.pause),
  };
}
