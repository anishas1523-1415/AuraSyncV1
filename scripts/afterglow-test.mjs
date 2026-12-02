// Tests for the Afterglow listening diary and its insights (run: node scripts/afterglow-test.mjs)
import assert from "node:assert/strict";
import { addSeconds, addPlay, addSkip, mergeLedger, yearTotals, ledgerYears } from "../src/lib/afterglow/ledger.js";
import { buildAfterglow } from "../src/lib/afterglow/insights.js";
import { stable } from "../src/lib/library.js";
import { buildImport } from "../src/lib/afterglow/importer.js";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.stack}`); process.exitCode = 1; }
};
const at = (month, day, hour, minute = 0) => new Date(2026, month, day, hour, minute).getTime();
const song = (id, artist = "Anirudh Ravichander") => ({ id, title: `Song ${id}`, artist, cover: `c/${id}` });

// A full listen: a stream plus its seconds
const listen = (ledger, device, track, time, seconds = 200, run = 1) => {
  addPlay(ledger, device, track, time, run);
  addSeconds(ledger, device, track, seconds, time);
};

console.log("diary");
test("seconds and plays land in the right year, month, hour, weekday and day", () => {
  const l = { devices: {} };
  listen(l, "p", song("a"), at(2, 4, 22), 180);
  const y = yearTotals(l, "2026");
  assert.equal(y.plays, 1);
  assert.equal(y.seconds, 180);
  assert.equal(y.months["2"].s, 180);
  assert.equal(y.hours["22"], 180);
  assert.equal(y.weekdays[String(new Date(2026, 2, 4).getDay())], 180);
  assert.equal(y.days["03-04"], 180);
});
test("featured artists each get the credit", () => {
  const l = { devices: {} };
  listen(l, "p", song("a", "A. R. Rahman, Shreya Ghoshal"), at(0, 10, 9), 120);
  const y = yearTotals(l, "2026");
  assert.equal(y.artists["A. R. Rahman"].s, 120);
  assert.equal(y.artists["Shreya Ghoshal"].p, 1);
});
test("two devices add up, never overwrite", () => {
  const phone = { devices: {} };
  const web = { devices: {} };
  listen(phone, "phone", song("a"), at(5, 1, 8), 100);
  listen(web, "web", song("a"), at(5, 1, 20), 50);
  const merged = mergeLedger(phone, web);
  const y = yearTotals(merged, "2026");
  assert.equal(y.plays, 2);
  assert.equal(y.songs.a.p, 2);
  assert.equal(y.seconds, 150);
});
test("merging is order-free and idempotent", () => {
  const a = { devices: {} };
  const b = { devices: {} };
  listen(a, "x", song("a"), at(1, 1, 1));
  listen(b, "y", song("b"), at(1, 2, 2));
  const ab = mergeLedger(a, b);
  assert.equal(stable(ab), stable(mergeLedger(b, a)));
  assert.equal(stable(ab), stable(mergeLedger(ab, ab)));
  assert.equal(stable(ab), stable(mergeLedger(ab, a)));
});
test("an older copy of the same device never lowers the counts", () => {
  const now = { devices: {} };
  listen(now, "x", song("a"), at(1, 1, 1));
  const old = JSON.parse(JSON.stringify(now));
  listen(now, "x", song("a"), at(1, 1, 2));
  assert.equal(yearTotals(mergeLedger(now, old), "2026").songs.a.p, 2);
});
test("years are kept apart", () => {
  const l = { devices: {} };
  listen(l, "x", song("a"), new Date(2025, 11, 31, 23).getTime());
  listen(l, "x", song("a"), at(0, 1, 0));
  assert.deepEqual(ledgerYears(l), ["2026", "2025"]);
  assert.equal(yearTotals(l, "2025").plays, 1);
});

console.log("insights");
const build = () => {
  const l = { devices: {} };
  // 6 plays of "a" (3 of them in a row), 2 of "b", 1 of "c" by someone else; nights mostly
  listen(l, "p", song("a"), at(0, 5, 23), 200, 1);
  listen(l, "p", song("a"), at(0, 6, 23), 200, 1);
  listen(l, "p", song("a"), at(0, 7, 23), 200, 2);
  listen(l, "p", song("a"), at(0, 7, 23, 4), 200, 3);
  listen(l, "p", song("b"), at(1, 1, 22), 150);
  listen(l, "w", song("b"), at(1, 2, 9), 150);
  listen(l, "w", song("c", "Sid Sriram"), at(1, 20, 21), 100);
  listen(l, "w", song("a"), at(2, 3, 0), 200);
  listen(l, "w", song("a"), at(2, 3, 1), 200);
  addSkip(l, "p", at(2, 3, 1));
  return buildAfterglow(l, 2026, { liked: [{ likedAt: at(3, 1, 1) }, { likedAt: new Date(2025, 1, 1).getTime() }] });
};
test("not enough listening yet: says how many plays are still needed", () => {
  const l = { devices: {} };
  listen(l, "p", song("a"), at(0, 1, 1));
  const r = buildAfterglow(l, 2026);
  assert.equal(r.ready, false);
  assert.equal(r.needed, 4);
});
test("top song, top artist and totals are exact", () => {
  const r = build();
  assert.equal(r.ready, true);
  assert.equal(r.plays, 9);
  assert.equal(r.totalMinutes, Math.round(1600 / 60));
  assert.equal(r.topSongs[0].track.id, "a");
  assert.equal(r.topSongs[0].plays, 6);
  assert.equal(r.topSongs[0].firstPlayed, "January 5");
  assert.equal(r.topArtists[0].name, "Anirudh Ravichander");
  assert.equal(r.topArtists[0].songs, 2);
  assert.equal(r.uniqueSongs, 3);
  assert.equal(r.uniqueArtists, 2);
});
test("time of day, streak, biggest day and repeat", () => {
  const r = build();
  assert.equal(r.peakHour.hour, 23);
  assert.equal(r.daypart.id, "night");
  assert.deepEqual(r.streak, { length: 3, start: "January 5", end: "January 7" });
  assert.equal(r.biggestDay.date, "January 7");
  assert.equal(r.biggestDay.minutes, 7);
  assert.equal(r.repeatSong.times, 3);
  assert.equal(r.firstSong.date, "January 5");
  assert.equal(r.peakMonth.name, "January");
  assert.equal(r.months[1].song.id, "b");
  assert.equal(r.likedThisYear, 1);
  assert.equal(r.since, null); // started in the first week of January: a full year
});
test("a diary that starts late in the year says so", () => {
  const l = { devices: {} };
  for (let i = 0; i < 6; i++) listen(l, "p", song(`s${i}`), at(11, 2, 10 + i));
  assert.equal(buildAfterglow(l, 2026).since, "December 2");
});

console.log(`\n${passed} passed`);
