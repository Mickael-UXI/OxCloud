import { describe, expect, it } from 'vitest';
import { chordAt, LOOP_STEPS, midiToHz, notesAt, STEPS_PER_BAR } from '../../apps/web/src/lib/music/score.ts';

const loop = Array.from({ length: LOOP_STEPS }, (_, step) => ({ step, notes: notesAt(step) }));
const pitchClass = (midi: number) => midi % 12;

describe('ambient score', () => {
  it('tunes to concert pitch', () => {
    expect(midiToHz(69)).toBeCloseTo(440);
    expect(midiToHz(57)).toBeCloseTo(220);
  });

  it('only plays notes that belong to the chord of the moment', () => {
    for (const { step, notes } of loop) {
      const allowed = new Set(chordAt(step).map(pitchClass));
      for (const note of notes.filter((item) => item.voice !== 'pulse')) {
        expect(allowed.has(pitchClass(note.midi)), `step ${step} ${note.voice} ${note.midi}`).toBe(true);
      }
    }
  });

  it('changes the pad only when the chord changes', () => {
    const padSteps = loop.filter(({ notes }) => notes.some((note) => note.voice === 'pad'));
    expect(padSteps.map(({ step }) => step)).toEqual([0, 1, 2, 3].map((n) => n * 2 * STEPS_PER_BAR));
  });

  it('repeats seamlessly', () => {
    for (const step of [0, 5, 37, 100]) expect(notesAt(step + LOOP_STEPS)).toEqual(notesAt(step));
  });

  it('keeps every note audible and short of clipping', () => {
    const notes = loop.flatMap((entry) => entry.notes);
    expect(new Set(notes.map((note) => note.voice))).toEqual(
      new Set(['pad', 'bass', 'pluck', 'bell', 'pulse']),
    );
    for (const note of notes) {
      expect(note.seconds).toBeGreaterThan(0);
      expect(note.gain).toBeGreaterThan(0);
      expect(note.gain).toBeLessThanOrEqual(0.3);
    }
  });
});
