/**
 * The ambient piece as data: which notes start on each sixteenth of a slow loop.
 * It is composed here and synthesised in the browser, so no audio file is shipped.
 */

export type Voice = 'pad' | 'bass' | 'pluck' | 'bell' | 'pulse';

export interface Note {
  voice: Voice;
  midi: number;
  seconds: number;
  gain: number;
}

const TEMPO = 72;
export const STEPS_PER_BAR = 16;
export const STEP_SECONDS = 60 / TEMPO / 4;
const BARS_PER_CHORD = 2;

/** Am9, Fmaj7, Cmaj7, G6. */
const CHORDS: readonly (readonly number[])[] = [
  [57, 60, 64, 67, 71],
  [53, 57, 60, 64],
  [48, 52, 55, 59],
  [55, 59, 62, 64],
];

const CHORD_STEPS = BARS_PER_CHORD * STEPS_PER_BAR;
export const LOOP_STEPS = CHORD_STEPS * CHORDS.length;

/** Sixteenths of a bar where the arpeggio plays, and which chord tone it picks. */
const ARPEGGIO = new Map([
  [0, 0],
  [3, 2],
  [6, 1],
  [10, 3],
  [12, 2],
  [14, 1],
]);
const BELL_STEPS = [4, 10];
const PULSE_STEPS = [0, 8];

export const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export function chordAt(step: number): readonly number[] {
  return CHORDS[Math.floor((step % LOOP_STEPS) / CHORD_STEPS)]!;
}

export function notesAt(step: number): Note[] {
  const position = step % LOOP_STEPS;
  const chord = chordAt(position);
  const inBar = position % STEPS_PER_BAR;
  const bar = Math.floor(position / STEPS_PER_BAR);
  const notes: Note[] = [];

  if (position % CHORD_STEPS === 0) {
    const seconds = CHORD_STEPS * STEP_SECONDS;
    for (const midi of chord) notes.push({ voice: 'pad', midi, seconds, gain: 0.05 });
    notes.push({ voice: 'bass', midi: chord[0]! - 12, seconds, gain: 0.2 });
  }
  if (PULSE_STEPS.includes(inBar)) notes.push({ voice: 'pulse', midi: 33, seconds: 0.35, gain: 0.22 });

  const tone = ARPEGGIO.get(inBar);
  if (tone !== undefined) {
    notes.push({ voice: 'pluck', midi: chord[tone]! + 12, seconds: 0.5, gain: 0.09 });
  }
  // A high answer every other bar keeps the loop from sounding mechanical.
  if (bar % 2 === 1 && BELL_STEPS.includes(inBar)) {
    const index = (bar + BELL_STEPS.indexOf(inBar)) % chord.length;
    notes.push({ voice: 'bell', midi: chord[index]! + 24, seconds: 2, gain: 0.05 });
  }
  return notes;
}
