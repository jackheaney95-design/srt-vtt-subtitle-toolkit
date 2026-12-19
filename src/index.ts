/**
 * captiondrop-subtitle-toolkit: a dependency-free TypeScript toolkit for SRT / WebVTT / SBV / plain-transcript captions.
 *
 *  - parseSrt / parseVtt / parseSbv / parsePlain / parseSubtitles (auto-detect)
 *  - toSrt / toVtt / toSbv
 *  - shiftCues: move every timestamp by +/- milliseconds
 *  - stripFillers / findFillers: remove "um", "uh" and (only when used as an aside) "like", "you know", "I mean"
 *  - resegment + PRESETS: re-cut captions for Shorts / Reels / TikTok, YouTube or broadcast
 *
 * Extracted from CaptionDrop (https://captiondrop.crispsuite.com), the browser-local Whisper transcription and subtitle studio.
 * Public domain: CC0 1.0 Universal. All times are integer milliseconds.
 */

/* ======================================================================== time */

/** Timestamp parsing/formatting. All cue times are integer milliseconds. */

export interface Cue {
  start: number;
  end: number;
  text: string;
}

const pad = (n: number, w = 2) => String(Math.floor(n)).padStart(w, '0');

function parts(ms: number): { h: number; m: number; s: number; f: number } {
  const t = Math.max(0, Math.round(ms));
  return { h: Math.floor(t / 3_600_000), m: Math.floor((t % 3_600_000) / 60_000), s: Math.floor((t % 60_000) / 1000), f: t % 1000 };
}

/** 00:01:02,345 */
export function formatSrtTime(ms: number): string {
  const { h, m, s, f } = parts(ms);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(f, 3)}`;
}

/** 00:01:02.345 */
export function formatVttTime(ms: number): string {
  const { h, m, s, f } = parts(ms);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(f, 3)}`;
}

/** 0:01:02.345 (YouTube .sbv) */
export function formatSbvTime(ms: number): string {
  const { h, m, s, f } = parts(ms);
  return `${h}:${pad(m)}:${pad(s)}.${pad(f, 3)}`;
}

/** YouTube chapter stamp: 0:00, 4:05, 1:02:03 (seconds floored). */
export function formatChapterTime(ms: number): string {
  const { h, m, s } = parts(ms);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Short human clock for the UI: 1:02.3 */
export function formatClock(ms: number): string {
  const { h, m, s, f } = parts(ms);
  const tenth = Math.floor(f / 100);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}.${tenth}` : `${m}:${pad(s)}.${tenth}`;
}

/** SMPTE-style HH:MM:SS:FF at a (possibly fractional) frame rate. Non-drop-frame. */
export function formatTimecode(ms: number, fps = 25): string {
  const nominal = Math.round(fps);
  const totalFrames = Math.floor((Math.max(0, ms) / 1000) * fps + 1e-3);
  const ff = totalFrames % nominal;
  const totalSec = Math.floor(totalFrames / nominal);
  return `${pad(Math.floor(totalSec / 3600))}:${pad(Math.floor((totalSec % 3600) / 60))}:${pad(totalSec % 60)}:${pad(ff)}`;
}

/**
 * Parse "HH:MM:SS,mmm", "HH:MM:SS.mmm", "H:MM:SS.mmm", "MM:SS.mmm", "MM:SS", "SS.mmm" (and 1–3 fraction digits).
 * Returns milliseconds, or NaN when the string isn't a timestamp.
 */
export function parseTimestamp(raw: string): number {
  const s = raw.trim();
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s) ?? /^(\d+)()()(?:[.,](\d{1,3}))?$/.exec(s);
  if (!m) return NaN;
  let h = 0;
  let min = 0;
  let sec = 0;
  if (m[2] === '' && m[3] === '') {
    sec = Number(m[1]);
  } else {
    h = m[1] ? Number(m[1]) : 0;
    min = Number(m[2]);
    sec = Number(m[3]);
    if (min > 59 && m[1]) return NaN;
    if (sec > 59) return NaN;
  }
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return ((h * 60 + min) * 60 + sec) * 1000 + frac;
}

/* ======================================================================== parse */

export type SubtitleFormat = 'srt' | 'vtt' | 'sbv' | 'txt';

export interface ParseResult {
  format: SubtitleFormat;
  cues: Cue[];
  /** Blocks that couldn't be read (kept short for the UI). */
  skipped: number;
}

const TS = String.raw`(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?`;
const ARROW_RE = new RegExp(String.raw`^\s*(${TS})\s*-->\s*(${TS})(?:\s+.*)?$`);
const SBV_RE = new RegExp(String.raw`^\s*(${TS})\s*,\s*(${TS})\s*$`);

function normalise(input: string): string {
  return input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function blocks(input: string): string[][] {
  return normalise(input)
    .split(/\n[ \t]*\n+/)
    .map((b) => b.split('\n').filter((l, i, a) => !(l.trim() === '' && (i === 0 || i === a.length - 1))))
    .filter((b) => b.some((l) => l.trim() !== ''));
}

/** Strip VTT/SRT inline markup (<i>, <b>, <c.x>, <00:00:01.000>, {\an8}) but keep the words. */
export function stripMarkup(text: string): string {
  return text
    .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, '')
    .replace(/<\/?(?:i|b|u|c|v|lang|ruby|rt|font)(?:[.\s][^>]*)?>/gi, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function cleanLines(lines: string[]): string {
  return lines
    .map((l) => stripMarkup(l).trim())
    .filter(Boolean)
    .join('\n');
}

function sortCues(cues: Cue[]): Cue[] {
  return cues.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end)).sort((a, b) => a.start - b.start || a.end - b.end);
}

/** SubRip (.srt). Tolerates missing indexes, "." decimal separators, extra blank lines and position coordinates. */
export function parseSrt(input: string): ParseResult {
  const cues: Cue[] = [];
  let skipped = 0;
  for (const b of blocks(input)) {
    const at = b.findIndex((l) => ARROW_RE.test(l));
    if (at === -1 || at > 1) {
      skipped++;
      continue;
    }
    const m = ARROW_RE.exec(b[at])!;
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    const text = cleanLines(b.slice(at + 1));
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
      skipped++;
      continue;
    }
    cues.push({ start, end: Math.max(end, start), text });
  }
  return { format: 'srt', cues: sortCues(cues), skipped };
}

/** WebVTT (.vtt). Skips the header, NOTE, STYLE and REGION blocks; drops cue identifiers and cue settings. */
export function parseVtt(input: string): ParseResult {
  const cues: Cue[] = [];
  let skipped = 0;
  const bs = blocks(input);
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    const first = b[0].trim();
    if (i === 0 && /^WEBVTT/.test(first)) {
      // The header block may be immediately followed by a cue without a blank line in sloppy files.
      const at = b.findIndex((l) => ARROW_RE.test(l));
      if (at === -1) continue;
      bs[i] = b.slice(at);
      i--;
      continue;
    }
    if (/^(NOTE|STYLE|REGION)\b/.test(first)) continue;
    const at = b.findIndex((l) => ARROW_RE.test(l));
    if (at === -1) {
      skipped++;
      continue;
    }
    const m = ARROW_RE.exec(b[at])!;
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    const text = cleanLines(b.slice(at + 1));
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
      skipped++;
      continue;
    }
    cues.push({ start, end: Math.max(end, start), text });
  }
  return { format: 'vtt', cues: sortCues(cues), skipped };
}

/** YouTube SubViewer (.sbv): "0:00:01.000,0:00:04.000" then text lines. */
export function parseSbv(input: string): ParseResult {
  const cues: Cue[] = [];
  let skipped = 0;
  for (const b of blocks(input)) {
    const m = SBV_RE.exec(b[0]);
    if (!m) {
      skipped++;
      continue;
    }
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    const text = cleanLines(b.slice(1));
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
      skipped++;
      continue;
    }
    cues.push({ start, end: Math.max(end, start), text });
  }
  return { format: 'sbv', cues: sortCues(cues), skipped };
}

const LEAD_TS = /^\s*[[(]?((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s*(?:[-–—:|]\s*)?(.*)$/;

/** Words per second used to time untimed transcripts (a comfortable speaking pace). */
export const WORDS_PER_SECOND = 2.6;

/**
 * Plain transcript. Lines starting with a timestamp ("[00:12] text", "0:12 text", "00:00:12.5 - text") become timed cues that run
 * until the next stamp. Untimed text is split into sentences and timed at ~2.6 words per second from 0:00.
 * Speaker labels ("Sam: ...") are kept as text.
 */
export function parsePlain(input: string): ParseResult {
  const lines = normalise(input).split('\n').map((l) => l.trim()).filter(Boolean);
  const stamped: { start: number; text: string[] }[] = [];
  let untimed: string[] = [];
  for (const l of lines) {
    const m = LEAD_TS.exec(l);
    const t = m ? parseTimestamp(m[1]) : NaN;
    if (m && Number.isFinite(t)) {
      stamped.push({ start: t, text: m[2] ? [m[2]] : [] });
    } else if (stamped.length) {
      stamped[stamped.length - 1].text.push(l);
    } else {
      untimed.push(l);
    }
  }
  if (stamped.length) {
    if (untimed.length) stamped.unshift({ start: 0, text: untimed });
    untimed = [];
    const cues: Cue[] = [];
    stamped.sort((a, b) => a.start - b.start);
    for (let i = 0; i < stamped.length; i++) {
      const text = stamped[i].text.join(' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const words = text.split(' ').length;
      const natural = Math.round((words / WORDS_PER_SECOND) * 1000);
      const next = stamped[i + 1]?.start;
      const end = next !== undefined && next > stamped[i].start ? Math.min(next, stamped[i].start + Math.max(natural, 1000) * 2) : stamped[i].start + Math.max(natural, 1000);
      cues.push({ start: stamped[i].start, end, text });
    }
    return { format: 'txt', cues, skipped: 0 };
  }
  const sentences = untimed
    .join(' ')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…])\s+(?=\S)/)
    .map((s) => s.trim())
    .filter(Boolean);
  const cues: Cue[] = [];
  let t = 0;
  for (const s of sentences) {
    const dur = Math.max(1000, Math.round((s.split(' ').length / WORDS_PER_SECOND) * 1000));
    cues.push({ start: t, end: t + dur, text: s });
    t += dur;
  }
  return { format: 'txt', cues, skipped: 0 };
}

export function detectFormat(input: string, filename = ''): SubtitleFormat {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  const s = normalise(input).trimStart();
  if (/^WEBVTT/.test(s) || ext === 'vtt') return 'vtt';
  if (ext === 'sbv') return 'sbv';
  const firstLines = s.split('\n').slice(0, 8);
  if (firstLines.some((l) => ARROW_RE.test(l))) return 'srt';
  if (firstLines.some((l) => SBV_RE.test(l))) return 'sbv';
  if (ext === 'srt') return 'srt';
  return 'txt';
}

/** Detect the format and parse. Falls back to the plain-transcript reader when a subtitle parse yields nothing. */
export function parseSubtitles(input: string, filename = ''): ParseResult {
  const f = detectFormat(input, filename);
  const r = f === 'vtt' ? parseVtt(input) : f === 'srt' ? parseSrt(input) : f === 'sbv' ? parseSbv(input) : parsePlain(input);
  if (!r.cues.length && f !== 'txt') {
    const p = parsePlain(input);
    if (p.cues.length) return p;
  }
  return r;
}

/* ======================================================================== ops */

/* ------------------------------------------------------------------ shift */

/** Shift every cue by `ms` (negative = earlier). Times clamp at 0; cues pushed entirely before 0 are dropped. */
export function shiftCues(cues: Cue[], ms: number): Cue[] {
  const d = Math.round(ms);
  const out: Cue[] = [];
  for (const c of cues) {
    const end = c.end + d;
    if (end <= 0) continue;
    out.push({ ...c, start: Math.max(0, c.start + d), end });
  }
  return out;
}

/* ---------------------------------------------------------------- fillers */

export interface FillerRule {
  id: string;
  label: string;
  /** Always a filler (um, uh) vs only when set off by commas / sentence edges (like, you know). */
  kind: 'always' | 'aside';
  words: string[];
}

export const FILLER_RULES: FillerRule[] = [
  { id: 'um', label: 'um / umm', kind: 'always', words: ['um', 'umm', 'ummm', 'erm', 'hmm', 'mm'] },
  { id: 'uh', label: 'uh / er / ah', kind: 'always', words: ['uh', 'uhh', 'uhm', 'er', 'ah', 'eh'] },
  { id: 'like', label: 'like (as a filler)', kind: 'aside', words: ['like'] },
  { id: 'youknow', label: 'you know', kind: 'aside', words: ['you know'] },
  { id: 'imean', label: 'I mean', kind: 'aside', words: ['i mean'] },
  { id: 'sortof', label: 'sort of / kind of', kind: 'aside', words: ['sort of', 'kind of', 'kinda', 'sorta'] },
  { id: 'basically', label: 'basically / actually / literally', kind: 'aside', words: ['basically', 'actually', 'literally'] },
];

export const DEFAULT_FILLERS = ['um', 'uh', 'like', 'youknow', 'imean'];

export interface FillerHit {
  start: number;
  end: number;
  word: string;
  kind: FillerRule['kind'];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ruleRegexes(ids: string[]): { always: RegExp | null; aside: RegExp | null } {
  const rules = FILLER_RULES.filter((r) => ids.includes(r.id));
  const alt = (k: FillerRule['kind']) =>
    rules
      .filter((r) => r.kind === k)
      .flatMap((r) => r.words)
      .sort((a, b) => b.length - a.length)
      .map((w) => w.split(' ').map(esc).join('\\s+'))
      .join('|');
  const a = alt('always');
  const s = alt('aside');
  return {
    // "um", "um,", "Um..." anywhere (word-bounded), with trailing punctuation that belonged to the filler.
    always: a ? new RegExp(String.raw`(?<![\p{L}\p{N}'’])(?:${a})(?![\p{L}\p{N}'’])(?:\s*(?:,|\.{2,}|…|-{1,2}|—))?`, 'giu') : null,
    // "like" / "you know" only when set off: ", like," / "like," at a clause start / ", you know." at a clause end.
    aside: s
      ? new RegExp(
          String.raw`(?:(?<=^|[,.;:!?—–-]\s*|\b(?:um|uh|er|so|and|but)\s+)(?:${s})(?![\p{L}\p{N}'’])\s*(?:,|\.{2,}|…|—)|(?<=,\s*)(?:${s})(?=\s*[.!?;]|\s*$))`,
          'giu',
        )
      : null,
  };
}

/** Locate filler words in one line of text (non-overlapping, sorted). */
export function findFillers(text: string, ids: string[] = DEFAULT_FILLERS): FillerHit[] {
  const { always, aside } = ruleRegexes(ids);
  const hits: FillerHit[] = [];
  for (const [kind, re] of [['always', always], ['aside', aside]] as const) {
    if (!re) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[0] === '') {
        re.lastIndex++;
        continue;
      }
      hits.push({ start: m.index, end: m.index + m[0].length, word: m[0].replace(/[\s,.…—–-]+$/u, '').toLowerCase().replace(/\s+/g, ' '), kind });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const out: FillerHit[] = [];
  for (const h of hits) if (!out.length || h.start >= out[out.length - 1].end) out.push(h);
  return out;
}

/** Tidy text after removals: spacing, doubled / leading punctuation, sentence capitalisation. */
export function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.!?;:…])/g, '$1')
        .replace(/,(\s*,)+/g, ',')
        .replace(/,\s*([.!?;:])/g, '$1')
        .replace(/^[\s,;:—–-]+/, '')
        .replace(/[\s,;—–-]+$/, (m) => (m.includes('—') ? '' : ''))
        .replace(/([.!?]\s+|^)(\p{Ll})/gu, (_m, p: string, c: string) => p + c.toUpperCase())
        .trim(),
    )
    .filter(Boolean)
    .join('\n');
}

export interface StripResult {
  cues: Cue[];
  removed: number;
  byWord: Record<string, number>;
  /** Cues that changed: index into the ORIGINAL list, before and after text. */
  changes: { index: number; before: string; after: string; hits: FillerHit[] }[];
  /** Cues that became empty and were dropped. */
  dropped: number;
}

export function stripFillers(cues: Cue[], ids: string[] = DEFAULT_FILLERS): StripResult {
  const out: Cue[] = [];
  const byWord: Record<string, number> = {};
  const changes: StripResult['changes'] = [];
  let removed = 0;
  let dropped = 0;
  cues.forEach((c, index) => {
    const hits = findFillers(c.text, ids);
    if (!hits.length) {
      out.push(c);
      return;
    }
    let text = '';
    let at = 0;
    for (const h of hits) {
      let before = c.text.slice(at, h.start);
      // "it's, like, huge" -> "it's huge": an aside set off by two commas takes both with it.
      if (h.kind === 'aside' && /[,—]$/.test(c.text.slice(h.start, h.end))) before = before.replace(/\s*,\s*$/, ' ');
      text += before + ' ';
      at = h.end;
      byWord[h.word] = (byWord[h.word] ?? 0) + 1;
      removed++;
    }
    text = tidy(text + c.text.slice(at));
    changes.push({ index, before: c.text, after: text, hits });
    if (/[\p{L}\p{N}]/u.test(text)) out.push({ ...c, text });
    else dropped++;
  });
  return { cues: out, removed, byWord, changes, dropped };
}

/* ---------------------------------------------------------- find/replace */

export interface ReplaceOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

function findRegex(find: string, o: ReplaceOptions): RegExp {
  const body = esc(find);
  return new RegExp(o.wholeWord ? String.raw`(?<![\p{L}\p{N}_])${body}(?![\p{L}\p{N}_])` : body, o.caseSensitive ? 'gu' : 'giu');
}

export function countMatches(cues: Cue[], find: string, o: ReplaceOptions = {}): number {
  if (!find) return 0;
  const re = findRegex(find, o);
  return cues.reduce((n, c) => n + (c.text.match(re)?.length ?? 0), 0);
}

export function findReplace(cues: Cue[], find: string, replace: string, o: ReplaceOptions = {}): { cues: Cue[]; count: number } {
  if (!find) return { cues, count: 0 };
  const re = findRegex(find, o);
  let count = 0;
  const out = cues.map((c) => {
    const text = c.text.replace(re, () => {
      count++;
      return replace;
    });
    return text === c.text ? c : { ...c, text: text.replace(/[ \t]{2,}/g, ' ').trim() };
  });
  return { cues: out.filter((c) => c.text.trim() !== ''), count };
}

/* ------------------------------------------------------------- resegment */

export interface SegmentOptions {
  maxCharsPerLine: number;
  maxLines: number;
  maxWords: number;
  /** Longest a cue may stay on screen. */
  maxDurationMs: number;
  /** Shortest a cue may be (extended into following silence when possible). */
  minDurationMs: number;
  /** Force upper case (a common Shorts / Reels style). */
  uppercase?: boolean;
}

export type PresetId = 'shorts' | 'youtube' | 'broadcast';

export const PRESETS: Record<PresetId, { label: string; note: string; opts: SegmentOptions }> = {
  shorts: {
    label: 'Shorts / Reels / TikTok',
    note: '1 line, up to 3 words / 18 characters: punchy, centred vertical captions',
    opts: { maxCharsPerLine: 18, maxLines: 1, maxWords: 3, maxDurationMs: 2500, minDurationMs: 400 },
  },
  youtube: {
    label: 'YouTube',
    note: '2 lines of up to 42 characters, sentence-aware',
    opts: { maxCharsPerLine: 42, maxLines: 2, maxWords: 16, maxDurationMs: 7000, minDurationMs: 1000 },
  },
  broadcast: {
    label: 'Broadcast',
    note: '2 lines of up to 37 characters, at least 1.2 s per cue',
    opts: { maxCharsPerLine: 37, maxLines: 2, maxWords: 14, maxDurationMs: 6000, minDurationMs: 1200 },
  },
};

export interface TimedWord {
  text: string;
  start: number;
  end: number;
  /** Last word of its source cue (a natural break point). */
  cueEnd: boolean;
}

/** Spread each cue's duration over its words in proportion to their length (+1 for the gap). */
export function cuesToWords(cues: Cue[]): TimedWord[] {
  const out: TimedWord[] = [];
  for (const c of cues) {
    const words = c.text.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const weights = words.map((w) => w.length + 1);
    const total = weights.reduce((a, b) => a + b, 0);
    const span = Math.max(0, c.end - c.start);
    let acc = 0;
    words.forEach((w, i) => {
      const s = c.start + Math.round((span * acc) / total);
      acc += weights[i];
      const e = c.start + Math.round((span * acc) / total);
      out.push({ text: w, start: s, end: e, cueEnd: i === words.length - 1 });
    });
  }
  return out;
}

/** Wrap words into at most `maxLines` lines, balancing line lengths (the classic "pyramid" split for 2 lines). */
export function wrapLines(words: string[], maxCharsPerLine: number, maxLines: number): string[] {
  const one = words.join(' ');
  if (maxLines <= 1 || one.length <= maxCharsPerLine || words.length < 2) return [one];
  if (maxLines === 2) {
    let best = -1;
    let bestScore = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ');
      const b = words.slice(i).join(' ');
      const over = Math.max(0, a.length - maxCharsPerLine) + Math.max(0, b.length - maxCharsPerLine);
      // Prefer: fits, then balanced, then breaking after punctuation, then a slightly shorter top line.
      const score = over * 1000 + Math.abs(a.length - b.length) - (/[,.;:!?]$/.test(words[i - 1]) ? 6 : 0) + (a.length > b.length ? 0.5 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }
  const lines: string[] = [];
  let cur: string[] = [];
  for (const w of words) {
    if (cur.length && [...cur, w].join(' ').length > maxCharsPerLine && lines.length < maxLines - 1) {
      lines.push(cur.join(' '));
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) lines.push(cur.join(' '));
  return lines;
}

/**
 * Re-cut captions to a target shape. Words keep (proportionally estimated) timing from their source cues; new cues break at
 * the character / word / duration limits, after sentence punctuation, and at silences longer than 700 ms.
 */
export function resegment(cues: Cue[], o: SegmentOptions): Cue[] {
  const words = cuesToWords(cues);
  const maxChars = Math.max(4, o.maxCharsPerLine) * Math.max(1, o.maxLines);
  const groups: TimedWord[][] = [];
  let cur: TimedWord[] = [];
  const len = (ws: TimedWord[]) => ws.map((w) => w.text).join(' ').length;
  const fits = (ws: TimedWord[]) => {
    if (len(ws) > maxChars) return false;
    const lines = wrapLines(
      ws.map((w) => w.text),
      o.maxCharsPerLine,
      o.maxLines,
    );
    return lines.length <= Math.max(1, o.maxLines) && lines.every((l) => l.length <= o.maxCharsPerLine || !l.includes(' '));
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const tooLong = !fits([...cur, w]) || cur.length + 1 > Math.max(1, o.maxWords) || w.end - cur[0].start > o.maxDurationMs;
      const gap = w.start - prev.end > 700;
      const sentence = /[.!?…]["'”’)]*$/.test(prev.text);
      const clause = /[,;:—]$/.test(prev.text) && len(cur) >= maxChars * 0.6;
      if (tooLong || gap || sentence || clause) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);

  // Avoid one-word orphans at the end of a sentence when they fit with the previous group.
  for (let i = 1; i < groups.length; i++) {
    const g = groups[i];
    const p = groups[i - 1];
    if (g.length === 1 && o.maxWords > 2 && !/[.!?…]$/.test(p[p.length - 1].text) && fits([...p, ...g]) && p.length + 1 <= o.maxWords && g[0].start - p[p.length - 1].end <= 700) {
      p.push(...g);
      groups.splice(i, 1);
      i--;
    }
  }

  const out: Cue[] = groups.map((g) => {
    const lines = wrapLines(
      g.map((w) => w.text),
      o.maxCharsPerLine,
      o.maxLines,
    );
    const text = lines.join('\n');
    return { start: g[0].start, end: g[g.length - 1].end, text: o.uppercase ? text.toUpperCase() : text };
  });
  // Minimum duration, extended into the gap before the next cue (never overlapping it).
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1]?.start ?? Infinity;
    if (out[i].end - out[i].start < o.minDurationMs) out[i].end = Math.min(out[i].start + o.minDurationMs, Math.max(out[i].end, next));
    if (out[i].end > next) out[i].end = next;
  }
  return out;
}

/* ------------------------------------------------------------- utilities */

/** Make the list well-formed: sorted, non-negative, end >= start, no overlaps with the next cue. */
export function normaliseCues(cues: Cue[]): Cue[] {
  const s = cues
    .map((c) => ({ start: Math.max(0, Math.round(c.start)), end: Math.max(0, Math.round(c.end)), text: c.text.trim() }))
    .filter((c) => c.text)
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < s.length; i++) {
    if (s[i].end < s[i].start) s[i].end = s[i].start;
    const n = s[i + 1];
    if (n && s[i].end > n.start) s[i].end = Math.max(s[i].start, n.start);
  }
  return s;
}

export function wordCount(cues: Cue[]): number {
  return cues.reduce((n, c) => n + c.text.split(/\s+/).filter(Boolean).length, 0);
}

export function duration(cues: Cue[]): number {
  return cues.reduce((m, c) => Math.max(m, c.end), 0);
}

/** Index of the cue showing at time t (ms), or -1. */
export function activeCueIndex(cues: Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= t) lo = mid + 1;
    else if (cues[mid].start > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}

/* ======================================================================== writers */

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`).join('\n');
}

const vttText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/-->/g, '--&gt;');

export function toVtt(cues: Cue[]): string {
  return `WEBVTT\n\n${cues.map((c) => `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${vttText(c.text)}\n`).join('\n')}`;
}

export function toSbv(cues: Cue[]): string {
  return cues.map((c) => `${formatSbvTime(c.start)},${formatSbvTime(c.end)}\n${c.text}\n`).join('\n');
}
