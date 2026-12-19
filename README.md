# captiondrop-subtitle-toolkit

A small, dependency-free TypeScript toolkit for caption files. It's the subtitle core of [CaptionDrop](https://captiondrop.crispsuite.com), a browser-local transcription and subtitle studio, released as public-domain reference code.

- **Parse** SubRip (`.srt`), WebVTT (`.vtt`: header, `NOTE` / `STYLE` / `REGION` blocks, cue ids and settings handled), YouTube SubViewer (`.sbv`) and plain transcripts (`[00:12] text` lines, or untimed text split into sentences), with format auto-detection.
- **Write** SRT, WebVTT and SBV.
- **Shift** every timestamp by +/- milliseconds (clamped at zero).
- **Strip filler words**: `um` / `uh` / `er` always; `like`, `you know`, `I mean`, `sort of`, `basically` only when they're set off as an aside, so "I like this mic" survives. Returns counts per word and exact character ranges for a live diff.
- **Re-segment** captions for a target shape with built-in presets: Shorts / Reels / TikTok (1 line, up to 3 words / 18 characters), YouTube (2 lines of up to 42 characters) and Broadcast (2 lines of up to 37 characters, 1.2 s minimum). Word timings are estimated in proportion to word length; cuts prefer sentence ends, clause breaks and pauses, and lines are balanced.

All times are integer milliseconds. No dependencies; works in browsers, Bun, Deno and Node (via a TypeScript loader).

## Usage

```ts
import { parseSubtitles, shiftCues, stripFillers, resegment, PRESETS, toSrt, toVtt } from './src/index';

const { cues } = parseSubtitles(await Bun.file('episode.srt').text(), 'episode.srt');
const shifted = shiftCues(cues, -2000);                 // captions were 2 s late
const { cues: clean, removed, byWord } = stripFillers(shifted);
const shorts = resegment(clean, PRESETS.shorts.opts);   // or { ...PRESETS.youtube.opts, uppercase: true }

await Bun.write('episode-shorts.srt', toSrt(shorts));
await Bun.write('episode-shorts.vtt', toVtt(shorts));
console.log(`removed ${removed} fillers`, byWord);
```

## Tests

```sh
bun test
```

## Want the whole studio?

[CaptionDrop](https://captiondrop.crispsuite.com) adds local Whisper speech-to-text (WebGPU / WebAssembly, your audio never leaves your device), a live caption preview, find & replace, plain-text, YouTube chapter and timecoded marker CSV exports. The subtitle editor is free.

## Licence

[CC0 1.0 Universal](LICENSE): public domain. No attribution required. Not affiliated with OpenAI, Hugging Face, YouTube, Descript or any editor vendor; all trademarks belong to their owners.
