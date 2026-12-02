// Tests for importing listening recorded before the Afterglow diary (run: node scripts/afterglow-import-test.mjs)
import assert from "node:assert/strict";
import { addSeconds, addPlay } from "../src/lib/afterglow/ledger.js";
import { buildAfterglow } from "../src/lib/afterglow/insights.js";
import { buildImport } from "../src/lib/afterglow/importer.js";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.stack}`); process.exitCode = 1; }
};

const day = (d, h) => new Date(2026, 10, d, h).getTime(); // November 2026
const input = () => ({
  lifetime: { seconds: 36000, plays: 60, artists: { "Anirudh Ravichander": 30, "Sid Sriram": 20, "Old Artist": 10 } },
  taste: { tracks: {
    aaaaaaaaaaa: { title: "Top", artist: "Anirudh Ravichander", completes: 9, replays: 3, skips: 0, pos: 12, neg: 0, at: day(20, 22) },
    bbbbbbbbbbb: { title: "Second", artist: "Sid Sriram", completes: 4, replays: 0, skips: 1, pos: 4, neg: 1, at: day(18, 21) },
    ccccccccccc: { title: "Skipped", artist: "Old Artist", completes: 0, replays: 0, skips: 5, pos: 0, neg: 5, at: day(10, 9) },
  } },
  history: [{ id: "aaaaaaaaaaa", title: "Top", artist: "Anirudh Ravichander", duration: 240, playedAt: day(25, 23) }],
  liked: [],
  accountCreated: new Date(2026, 9, 15).toISOString(), // October 15
});
const recap = (ledger) => buildAfterglow(ledger, 2026);

test("total listening time and plays match what was recorded", () => {
  const r = recap({ devices: { imported: buildImport(input()) } });
  assert.equal(r.ready, true);
  assert.equal(r.totalMinutes, 600);  // 36000 s exactly
  assert.equal(r.plays, 60 - 6);      // every start that wasn't a skip
  assert.equal(r.skips, 6);
});
test("real per-song counts decide the top song; artists keep their real share", () => {
  const r = recap({ devices: { imported: buildImport(input()) } });
  assert.equal(r.topSongs[0].track.id, "aaaaaaaaaaa");
  assert.ok(r.topSongs[0].plays >= 12); // 9 full plays + 3 replays at least
  assert.equal(r.topArtists[0].name, "Anirudh Ravichander");
  assert.equal(r.repeatSong.times, 4);
  assert.equal(r.since, "October 15"); // the account's start, not the first timestamp
  assert.ok(r.months[9].minutes > 0 && r.months[10].minutes > 0); // October (estimated) and November
});
test("new listening adds on top of the import, never doubles it", () => {
  const l = { devices: { imported: buildImport(input()) } };
  const t = { id: "aaaaaaaaaaa", title: "Top", artist: "Anirudh Ravichander" };
  const at = new Date(2026, 11, 2, 10).getTime();
  addPlay(l, "phone", t, at);
  addSeconds(l, "phone", t, 240, at);
  assert.equal(recap(l).totalMinutes, 604);
});
test("nothing recorded: nothing imported", () => {
  assert.equal(buildImport({ lifetime: { seconds: 0, plays: 0 }, taste: {}, history: [] }), null);
});

console.log(`\n${passed} passed`);
