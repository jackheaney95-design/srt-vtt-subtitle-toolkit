import { describe, expect, test } from 'bun:test';
import { findFillers, parsePlain, parseSbv, parseSrt, parseSubtitles, parseTimestamp, parseVtt, PRESETS, resegment, shiftCues, stripFillers, toSbv, toSrt, toVtt, type Cue } from '../src/index';

const SRT = `1
00:00:02,000 --> 00:00:07,400
Um, hey everyone, welcome back to the show. I'm Sam, and today we're, like, finally talking about captions.

2
00:00:07,600 --> 00:00:12,900
So, uh, a lot of you asked how I edit subtitles for Shorts without paying for, you know, three apps.

3
00:00:13,100 --> 00:00:16,000
If I say I like this mic, that one has to stay.
`;

describe('parsing', () => {
  test('SRT', () => {
    const r = parseSrt(SRT);
    expect(r.format).toBe('srt');
    expect(r.cues.length).toBe(3);
    expect(r.cues[0]).toMatchObject({ start: 2000, end: 7400 });
  });
  test('WebVTT with header, NOTE, cue ids and settings', () => {
    const r = parseVtt('WEBVTT\n\nNOTE hi\n\nid-1\n00:01.000 --> 00:02.000 align:start\n<v Sam>Hello</v>\n');
    expect(r.cues).toEqual([{ start: 1000, end: 2000, text: 'Hello' }]);
  });
  test('SBV', () => {
    expect(parseSbv('0:00:01.000,0:00:02.500\nHi\n').cues).toEqual([{ start: 1000, end: 2500, text: 'Hi' }]);
  });
  test('plain transcript with timestamps', () => {
    expect(parsePlain('[00:00] One\n[00:05] Two').cues.map((c) => c.start)).toEqual([0, 5000]);
  });
  test('auto-detect', () => {
    expect(parseSubtitles(SRT).format).toBe('srt');
    expect(parseSubtitles('WEBVTT\n\n00:01.000 --> 00:02.000\nx').format).toBe('vtt');
    expect(parseTimestamp('01:02:03,456')).toBe(3_723_456);
  });
});

describe('shifting', () => {
  test('shift -2000 ms lines the first cue up at zero and clamps', () => {
    const s = shiftCues(parseSrt(SRT).cues, -2000);
    expect(s[0].start).toBe(0);
    expect(shiftCues([{ start: 500, end: 1500, text: 'a' }], -1000)).toEqual([{ start: 0, end: 500, text: 'a' }]);
  });
});

describe('filler words', () => {
  test('removes um / uh and aside "like" / "you know", keeps "I like this mic"', () => {
    const r = stripFillers(parseSrt(SRT).cues);
    expect(r.cues.map((c) => c.text)).toEqual([
      "Hey everyone, welcome back to the show. I'm Sam, and today we're finally talking about captions.",
      'So, a lot of you asked how I edit subtitles for Shorts without paying for three apps.',
      'If I say I like this mic, that one has to stay.',
    ]);
    expect(r.byWord).toEqual({ um: 1, like: 1, uh: 1, 'you know': 1 });
  });
  test('reports exact ranges', () => {
    const t = 'Okay, um, done.';
    const [h] = findFillers(t);
    expect(t.slice(h.start, h.end)).toBe('um,');
  });
});

describe('re-segmenting', () => {
  test('Shorts / Reels: one line of <= 3 words, no words lost, no overlaps', () => {
    const src = stripFillers(shiftCues(parseSrt(SRT).cues, -2000)).cues;
    const out = resegment(src, PRESETS.shorts.opts);
    for (const c of out) {
      expect(c.text).not.toContain('\n');
      expect(c.text.split(' ').length).toBeLessThanOrEqual(3);
    }
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].end);
    expect(out.map((c) => c.text).join(' ')).toBe(src.map((c) => c.text).join(' '));
  });
  test('YouTube: two lines of <= 42 characters', () => {
    for (const c of resegment(parseSrt(SRT).cues, PRESETS.youtube.opts)) {
      const lines = c.text.split('\n');
      expect(lines.length).toBeLessThanOrEqual(2);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(42);
    }
  });
});

describe('writers', () => {
  const cues: Cue[] = [{ start: 0, end: 1500, text: 'Hello' }];
  test('SRT, VTT and SBV round-trip', () => {
    expect(toSrt(cues)).toBe('1\n00:00:00,000 --> 00:00:01,500\nHello\n');
    expect(toVtt(cues)).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello\n');
    expect(toSbv(cues)).toBe('0:00:00.000,0:00:01.500\nHello\n');
    expect(parseVtt(toVtt(cues)).cues).toEqual(cues);
    expect(parseSbv(toSbv(cues)).cues).toEqual(cues);
  });
});
