// Reading aids for lyrics: Tamil and Devanagari (Hindi) words written in Latin letters, the way
// fans type them ("அடியே அங்க" -> "adiyae anga"), so anyone can sing along.
// Colloquial rules rather than a strict scheme: க is "g" between vowels, த is "dh", doubled
// consonants stay doubled ("vittu"), ற்ற is "tr", ன்ற is "ndr".

const TA_VOWELS = { "அ": "a", "ஆ": "aa", "இ": "i", "ஈ": "ee", "உ": "u", "ஊ": "oo", "எ": "e", "ஏ": "ae", "ஐ": "ai", "ஒ": "o", "ஓ": "o", "ஔ": "au", "ஃ": "h" };
const TA_SIGNS = { "ா": "aa", "ி": "i", "ீ": "ee", "ு": "u", "ூ": "oo", "ெ": "e", "ே": "ae", "ை": "ai", "ொ": "o", "ோ": "o", "ௌ": "au" };
const TA_VIRAMA = "்";
// [word start / after a hard consonant, between vowels or after a nasal, doubled]
const TA_CONS = {
  "க": ["k", "g", "kk"], "ங": ["ng", "ng", "ng"], "ச": ["s", "s", "cch"], "ஞ": ["nj", "nj", "nj"],
  "ட": ["d", "d", "tt"], "ண": ["n", "n", "nn"], "த": ["th", "dh", "tth"], "ந": ["n", "n", "nn"],
  "ப": ["p", "b", "pp"], "ம": ["m", "m", "mm"], "ய": ["y", "y", "yy"], "ர": ["r", "r", "rr"],
  "ல": ["l", "l", "ll"], "வ": ["v", "v", "vv"], "ழ": ["zh", "zh", "zh"], "ள": ["l", "l", "ll"],
  "ற": ["r", "r", "tr"], "ன": ["n", "n", "nn"], "ஜ": ["j", "j", "jj"], "ஷ": ["sh", "sh", "sh"],
  "ஸ": ["s", "s", "ss"], "ஹ": ["h", "h", "h"], "ஶ": ["sh", "sh", "sh"],
};
const NASALS = new Set(["ங", "ஞ", "ண", "ந", "ம", "ன"]);

function tamilWord(word) {
  const chars = [...word];
  let out = "";
  let prevCons = null;     // consonant just written without a vowel (virama)
  let afterVowel = false;  // the previous sound was a vowel
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (TA_VOWELS[ch]) { out += TA_VOWELS[ch]; afterVowel = true; prevCons = null; continue; }
    const forms = TA_CONS[ch];
    if (!forms) { out += ch; afterVowel = false; prevCons = null; continue; }
    const next = chars[i + 1];
    let sound;
    if (prevCons === ch) {
      sound = forms[2]; // doubled: the dead consonant was written already, replace it
      out = out.slice(0, out.length - (TA_CONS[ch][0].length));
    } else if (ch === "ற" && prevCons === "ன") {
      sound = "dr";
    } else if (ch === "க" && prevCons === "ங") {
      sound = ""; // ங்க is sung "nga" (anga, singam)
    } else if (prevCons && NASALS.has(prevCons)) {
      sound = forms[1];
    } else if (afterVowel) {
      sound = forms[1];
    } else {
      sound = forms[0];
    }
    if (next === TA_VIRAMA) {
      out += prevCons === ch ? sound : forms[0] === sound ? sound : sound;
      prevCons = ch;
      afterVowel = false;
      i += 1;
      continue;
    }
    const sign = TA_SIGNS[next];
    out += sound + (sign ?? "a");
    if (sign) i += 1;
    prevCons = null;
    afterVowel = true;
  }
  return out;
}

// Devanagari (Hindi): consonants carry "a" unless a vowel sign or virama follows; a final
// "a" is dropped ("dil", not "dila")
const DV_VOWELS = { "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au" };
const DV_SIGNS = { "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e" };
const DV_CONS = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
  "ष": "sh", "स": "s", "ह": "h", "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f",
};
const DV_MARKS = { "ं": "n", "ँ": "n", "ः": "h", "़": "" };

function devanagariWord(word) {
  const chars = [...word.normalize("NFC")];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    let ch = chars[i];
    if (chars[i + 1] === "़" && DV_CONS[ch + "़"]) { ch += "़"; i += 1; }
    if (DV_VOWELS[ch]) { out += DV_VOWELS[ch]; continue; }
    if (DV_MARKS[ch] !== undefined) { out += DV_MARKS[ch]; continue; }
    const cons = DV_CONS[ch];
    if (!cons) { out += ch; continue; }
    const next = chars[i + 1];
    if (next === "्") { out += cons; i += 1; continue; }
    if (DV_SIGNS[next]) { out += cons + DV_SIGNS[next]; i += 1; continue; }
    // inherent "a", dropped at the end of the word
    const atEnd = i === chars.length - 1 || !/[ऀ-ॿ]/.test(chars[i + 1] || "");
    out += atEnd && i > 0 ? cons : cons + "a";
  }
  return out;
}

export const scriptOf = (text = "") => (/[஀-௿]/.test(text) ? "tamil" : /[ऀ-ॿ]/.test(text) ? "devanagari" : null);

// One reading per word of the line (same order as line.split(" ")), or null when the line is
// already in Latin letters
export function transliterateWords(line = "") {
  const script = scriptOf(line);
  if (!script) return null;
  const convert = script === "tamil" ? tamilWord : devanagariWord;
  return line.split(/\s+/).filter(Boolean).map((word) => {
    const core = word.replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, "");
    if (!core || !scriptOf(core)) return word;
    const lead = word.slice(0, word.indexOf(core));
    const tail = word.slice(word.indexOf(core) + core.length);
    // hyphenated parts ("மீறணும்-மீறணும்") are read part by part
    return lead + core.split("-").map((part) => (scriptOf(part) ? convert(part) : part)).join("-") + tail;
  });
}
