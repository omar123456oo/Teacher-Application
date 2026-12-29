'use strict';

const FRAME_SECONDS = 0.02;
const MIN_PAUSE_FRAMES = 10; // 0.2 seconds

// Finds the samples of a 16-bit mono WAV file.
function readWav(wav) {
  if (wav.toString('latin1', 0, 4) !== 'RIFF') throw new Error('not a WAV file');
  let rate = 24000;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString('latin1', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = wav.readUInt32LE(at + 12);
    // A streamed WAV can declare a size larger than the file.
    if (id === 'data') return { rate, data: wav.subarray(at + 8, Math.min(wav.length, at + 8 + size)) };
    at += 8 + size + (size % 2);
  }
  throw new Error('WAV has no data');
}

function findPauses({ rate, data }) {
  const frame = Math.round(rate * FRAME_SECONDS);
  const levels = [];
  for (let at = 0; at + frame * 2 <= data.length; at += frame * 2) {
    let sum = 0;
    for (let i = 0; i < frame; i += 1) sum += data.readInt16LE(at + i * 2) ** 2;
    levels.push(Math.sqrt(sum / frame));
  }
  const quiet = Math.max(60, Math.max(0, ...levels) * 0.03);
  const pauses = [];
  let start = -1;
  [...levels, Infinity].forEach((level, i) => {
    if (level < quiet) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start >= MIN_PAUSE_FRAMES) {
        pauses.push({ at: ((start + i) / 2) * FRAME_SECONDS, length: (i - start) * FRAME_SECONDS });
      }
      start = -1;
    }
  });
  return pauses;
}

// The whole narration is one recording. Each scene starts at the pause nearest to where its text should start.
function sceneTimes(wav, texts) {
  const audio = readWav(wav);
  const duration = audio.data.length / 2 / audio.rate;
  const pauses = findPauses(audio);
  const total = texts.reduce((sum, t) => sum + t.length, 0) || 1;
  const reach = Math.max(2, duration * 0.08);
  const starts = [0];
  let spoken = 0;
  for (const text of texts.slice(0, -1)) {
    spoken += text.length;
    const expected = (spoken / total) * duration;
    const previous = starts.at(-1);
    const best = pauses
      .filter((p) => p.at > previous + 0.5 && Math.abs(p.at - expected) <= reach)
      .map((p) => ({ at: p.at, score: p.length - Math.abs(p.at - expected) * 0.2 }))
      .sort((a, b) => b.score - a.score)[0];
    starts.push(best ? best.at : Math.max(expected, previous + 0.1));
  }
  return { duration, starts };
}

// Without audio, scenes last as long as reading the text takes.
function silentTimes(texts) {
  const starts = [];
  let at = 0;
  for (const text of texts) {
    starts.push(at);
    at += Math.max(4, text.split(/\s+/).length / 2.2);
  }
  return { duration: at, starts };
}

module.exports = { sceneTimes, silentTimes };
