#!/usr/bin/env node
/**
 * generate-audio.mjs
 *
 * Pre-generates all Icelandic drill phrases for Fallbeyging using Gemini TTS
 * and saves them into ./audio/<phrase-slug>.mp3 so the web app can be hosted
 * 100% statically with zero API keys or runtime costs.
 *
 * Requirements:
 *   - Node.js 18+ (no npm install needed)
 *   - ffmpeg installed on your PATH (to compress raw PCM into tiny ~10 KB MP3s)
 *   - A Gemini API key in the GEMINI_API_KEY environment variable
 *
 * Usage:
 *   # macOS / Linux:
 *   GEMINI_API_KEY="your-key-here" node generate-audio.mjs
 *
 *   # Windows (PowerShell):
 *   $env:GEMINI_API_KEY="your-key-here"; node generate-audio.mjs
 *
 *   # Optional flags:
 *   --delay=4500     Milliseconds between API calls (default: 4500ms for free tier)
 *   --limit=100      Stop after generating N new files (great for batching)
 *   --dry-run        Count total phrases without calling the API
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

// ---------------------------------------------------------------------------
// 1. CLI Flags & Environment Check
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const delayArg = args.find(a => a.startsWith("--delay="));
const limitArg = args.find(a => a.startsWith("--limit="));
const DELAY_MS = delayArg ? Math.max(200, Number(delayArg.split("=")[1])) : 4500;
const MAX_NEW_FILES = limitArg ? Number(limitArg.split("=")[1]) : Infinity;

const API_KEY = process.env.GEMINI_API_KEY || "";
if (!isDryRun && !API_KEY) {
  console.error("\nError: GEMINI_API_KEY environment variable is missing.");
  console.error('Example (macOS/Linux): GEMINI_API_KEY="AIza..." node generate-audio.mjs');
  console.error('Example (PowerShell):  $env:GEMINI_API_KEY="AIza..."; node generate-audio.mjs\n');
  process.exit(1);
}

// Verify ffmpeg is available (unless dry-run)
if (!isDryRun) {
  const ffCheck = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  if (ffCheck.error) {
    console.error("\nError: ffmpeg was not found on your PATH.");
    console.error("Install ffmpeg first so audio clips compress to tiny ~10 KB MP3 files:");
    console.error("  macOS:   brew install ffmpeg");
    console.error("  Windows: winget install Gyan.FFmpeg");
    console.error("  Linux:   sudo apt install ffmpeg\n");
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// 2. Deterministic Slug Helper (MUST match phraseToSlug in fallbeyging.html)
// ---------------------------------------------------------------------------
function phraseToSlug(phrase) {
  const map = {
    "á": "a", "ð": "d", "é": "e", "í": "i", "ó": "o",
    "ú": "u", "ý": "y", "þ": "th", "æ": "ae", "ö": "o"
  };
  const ascii = phrase
    .toLowerCase()
    .replace(/[áðéíóúýþæö]/g, ch => map[ch] || ch)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  let hash = 0x811c9dc5;
  for (let i = 0; i < phrase.length; i++) {
    hash ^= phrase.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6);
  return `${ascii}-${suffix}`;
}

// ---------------------------------------------------------------------------
// 3. Extract RAW_NOUNS & CASE_TRIGGERS directly from index.html / fallbeyging.html
// ---------------------------------------------------------------------------
const htmlFile = fs.existsSync("index.html")
  ? "index.html"
  : fs.existsSync("fallbeyging.html")
    ? "fallbeyging.html"
    : null;

if (!htmlFile) {
  console.error("Error: Could not find index.html or fallbeyging.html in this folder.");
  process.exit(1);
}

const htmlSource = fs.readFileSync(htmlFile, "utf8");

function extractConstBlock(source, constName) {
  const regex = new RegExp(`const\\s+${constName}\\s*=\\s*([\\s\\S]*?\\n\\s*[\\]}]);`);
  const match = source.match(regex);
  if (!match) {
    throw new Error(`Could not locate "const ${constName} = ..." in ${htmlFile}`);
  }
  return vm.runInNewContext(`(${match[1]})`);
}

const RAW_NOUNS = extractConstBlock(htmlSource, "RAW_NOUNS");
const CASE_TRIGGERS = extractConstBlock(htmlSource, "CASE_TRIGGERS");
const CASE_KEYS = ["nf", "tf", "tgf", "ef"];

// Build deduplicated list of every valid semantic trigger + noun phrase
const seenBases = new Set();
const phraseMap = new Map(); // slug -> phrase

for (const [nf, tf, tgf, ef, _gender, _en, tags] of RAW_NOUNS) {
  if (seenBases.has(nf)) continue;
  const uniqueForms = new Set([nf, tf, tgf, ef]);
  if (uniqueForms.size < 2) continue;
  seenBases.add(nf);

  const forms = { nf, tf, tgf, ef };
  for (const caseKey of CASE_KEYS) {
    const triggers = CASE_TRIGGERS[caseKey].filter(t =>
      t.allowedTags.some(tag => tags.includes(tag))
    );
    for (const trig of triggers) {
      const phrase = `${trig.is} ${forms[caseKey]}`;
      const slug = phraseToSlug(phrase);
      if (!phraseMap.has(slug)) {
        phraseMap.set(slug, phrase);
      }
    }
  }
}

const allEntries = Array.from(phraseMap.entries());
const AUDIO_DIR = path.resolve("audio");
fs.mkdirSync(AUDIO_DIR, { recursive: true });

const pendingEntries = allEntries.filter(
  ([slug]) => !fs.existsSync(path.join(AUDIO_DIR, `${slug}.mp3`))
);

console.log(`\nLoaded ${htmlFile}`);
console.log(`Total unique Icelandic phrases: ${allEntries.length}`);
console.log(`Already generated in ./audio/:  ${allEntries.length - pendingEntries.length}`);
console.log(`Remaining to generate:          ${pendingEntries.length}\n`);

if (isDryRun) {
  console.log("Dry run complete. Sample slugs:");
  for (const [slug, phrase] of allEntries.slice(0, 8)) {
    console.log(`  "${phrase}" -> audio/${slug}.mp3`);
  }
  process.exit(0);
}

if (pendingEntries.length === 0) {
  console.log("All audio files are already generated! Ready to upload.");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 4. Gemini TTS Fetch + ffmpeg MP3 Compression
// ---------------------------------------------------------------------------
async function generateGeminiAudio(phrase) {
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${API_KEY}`;
  const payload = {
    contents: [{
      parts: [{
        text: `Say the following Icelandic phrase naturally with an authentic Icelandic accent, clearly and at a moderate learner-friendly pace. Output only the spoken Icelandic phrase: "${phrase}"`
      }]
    }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: "Aoede" }
        }
      }
    },
    model: "gemini-2.5-flash-preview-tts"
  };

  const res = await fetch(apiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  if (res.status === 429) {
    const errText = await res.text();
    const err = new Error(`Rate limited (429): ${errText.slice(0, 200)}`);
    err.status = 429;
    throw err;
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find(p => p.inlineData && p.inlineData.data);
  if (!audioPart) {
    throw new Error("No audio data returned in response.");
  }

  const rawBuffer = Buffer.from(audioPart.inlineData.data, "base64");
  const mimeType = (audioPart.inlineData.mimeType || "audio/L16;rate=24000").toLowerCase();
  const rateMatch = mimeType.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? rateMatch[1] : "24000";

  return { rawBuffer, mimeType, sampleRate };
}

function saveAsMp3(rawBuffer, mimeType, sampleRate, outPath) {
  const isContainer =
    mimeType.includes("wav") ||
    mimeType.includes("mpeg") ||
    mimeType.includes("mp3") ||
    mimeType.includes("ogg");

  const ffArgs = isContainer
    ? ["-y", "-i", "pipe:0", "-codec:a", "libmp3lame", "-b:a", "48k", "-ac", "1", outPath]
    : ["-y", "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0", "-codec:a", "libmp3lame", "-b:a", "48k", outPath];

  const result = spawnSync("ffmpeg", ffArgs, {
    input: rawBuffer,
    stdio: ["pipe", "ignore", "pipe"]
  });

  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr?.toString().slice(0, 200)}`);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 5. Main Resumable Generation Loop
// ---------------------------------------------------------------------------
let generatedThisRun = 0;
let consecutive429s = 0;

for (let i = 0; i < pendingEntries.length; i++) {
  if (generatedThisRun >= MAX_NEW_FILES) {
    console.log(`\nReached --limit=${MAX_NEW_FILES}. Run the script again anytime to resume.`);
    break;
  }

  const [slug, phrase] = pendingEntries[i];
  const outPath = path.join(AUDIO_DIR, `${slug}.mp3`);
  const progress = `[${i + 1}/${pendingEntries.length}]`;

  try {
    const { rawBuffer, mimeType, sampleRate } = await generateGeminiAudio(phrase);
    saveAsMp3(rawBuffer, mimeType, sampleRate, outPath);
    generatedThisRun++;
    consecutive429s = 0;
    console.log(`${progress} Saved: audio/${slug}.mp3  ("${phrase}")`);
  } catch (err) {
    if (err.status === 429) {
      consecutive429s++;
      console.warn(`${progress} Rate limit hit for "${phrase}". Waiting 30s...`);
      if (consecutive429s >= 3) {
        console.error("\nDaily or per-minute quota reached. Progress is saved—run this script again later to resume automatically.");
        process.exit(0);
      }
      await sleep(30000);
      i--; // Retry this phrase
      continue;
    } else {
      console.error(`${progress} Failed "${phrase}": ${err.message}`);
    }
  }

  if (i < pendingEntries.length - 1 && generatedThisRun < MAX_NEW_FILES) {
    await sleep(DELAY_MS);
  }
}

console.log(`\nDone! Generated ${generatedThisRun} new MP3 file(s) in ./audio/`);