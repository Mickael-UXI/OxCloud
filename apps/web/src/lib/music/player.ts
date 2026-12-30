/**
 * Plays the ambient score with the Web Audio API. Nothing starts before a click:
 * browsers block it, and sound nobody asked for is unwelcome anyway.
 */

import { midiToHz, type Note, notesAt, STEP_SECONDS } from './score';

const SCHEDULE_EVERY_MS = 100;
const SCHEDULE_AHEAD_S = 0.35;
const MASTER_GAIN = 0.7;
const FADE_IN_S = 1.6;
const FADE_OUT_S = 0.5;
const REVERB_SECONDS = 3;
const ECHO_STEPS = 3;
const ECHO_FEEDBACK = 0.34;

interface Engine {
  context: AudioContext;
  master: GainNode;
  analyser: AnalyserNode;
  echo: GainNode;
  room: GainNode;
  samples: Uint8Array<ArrayBuffer>;
}

let engine: Engine | null = null;
let playing = false;
let step = 0;
let nextAt = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let fadeOut: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

/** Decaying noise, which is what a large room sounds like to the ear. */
function roomImpulse(context: AudioContext): AudioBuffer {
  const length = Math.floor(context.sampleRate * REVERB_SECONDS);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  }
  return buffer;
}

function build(): Engine {
  const context = new AudioContext();
  const master = context.createGain();
  master.gain.value = 0;
  const limiter = context.createDynamicsCompressor();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  master.connect(limiter).connect(analyser).connect(context.destination);

  const echo = context.createGain();
  const delay = context.createDelay(2);
  delay.delayTime.value = STEP_SECONDS * ECHO_STEPS;
  const feedback = context.createGain();
  feedback.gain.value = ECHO_FEEDBACK;
  echo.connect(delay);
  delay.connect(feedback).connect(delay);
  delay.connect(master);

  const room = context.createGain();
  const reverb = context.createConvolver();
  reverb.buffer = roomImpulse(context);
  const wet = context.createGain();
  wet.gain.value = 0.55;
  room.connect(reverb).connect(wet).connect(master);

  return { context, master, analyser, echo, room, samples: new Uint8Array(analyser.fftSize) };
}

/** A gain that rises to `peak`, holds and dies away, disconnected when its source ends. */
function envelope(
  context: AudioContext,
  at: number,
  { peak, attack, hold, release }: { peak: number; attack: number; hold: number; release: number },
): GainNode {
  const gain = context.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + attack);
  gain.gain.setValueAtTime(peak, at + attack + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
  return gain;
}

function oscillator(
  context: AudioContext,
  type: OscillatorType,
  frequency: number,
  at: number,
  until: number,
  detune = 0,
): OscillatorNode {
  const node = context.createOscillator();
  node.type = type;
  node.frequency.value = frequency;
  node.detune.value = detune;
  node.start(at);
  node.stop(until);
  node.onended = () => node.disconnect();
  return node;
}

function sound({ context, master, echo, room }: Engine, note: Note, at: number) {
  const hz = midiToHz(note.midi);
  const end = at + note.seconds;

  if (note.voice === 'pad') {
    const attack = 1.4;
    const release = 2;
    const amp = envelope(context, at, { peak: note.gain, attack, hold: note.seconds - attack, release });
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(500, at);
    filter.frequency.linearRampToValueAtTime(1500, at + note.seconds / 2);
    filter.frequency.linearRampToValueAtTime(600, end + release);
    for (const detune of [-7, 7]) {
      oscillator(context, 'sawtooth', hz, at, end + release, detune).connect(filter);
    }
    filter.connect(amp);
    amp.connect(master);
    amp.connect(room);
    return;
  }

  if (note.voice === 'bass') {
    const amp = envelope(context, at, { peak: note.gain, attack: 0.4, hold: note.seconds - 1, release: 0.9 });
    oscillator(context, 'sine', hz, at, end + 0.4).connect(amp);
    amp.connect(master);
    return;
  }

  if (note.voice === 'pulse') {
    const amp = envelope(context, at, { peak: note.gain, attack: 0.008, hold: 0, release: note.seconds });
    const thump = oscillator(context, 'sine', hz * 2, at, end + 0.05);
    thump.frequency.exponentialRampToValueAtTime(hz, at + 0.12);
    thump.connect(amp);
    amp.connect(master);
    return;
  }

  const amp = envelope(context, at, { peak: note.gain, attack: 0.012, hold: 0, release: note.seconds });
  const carrier = oscillator(context, note.voice === 'pluck' ? 'triangle' : 'sine', hz, at, end + 0.1);
  if (note.voice === 'bell') {
    // A little frequency modulation gives the glassy overtones of a bell.
    const depth = context.createGain();
    depth.gain.setValueAtTime(hz * 1.4, at);
    depth.gain.exponentialRampToValueAtTime(1, end);
    oscillator(context, 'sine', hz * 2.76, at, end + 0.1).connect(depth);
    depth.connect(carrier.frequency);
  }
  carrier.connect(amp);
  amp.connect(master);
  amp.connect(echo);
  amp.connect(room);
}

function schedule() {
  if (!engine) return;
  while (nextAt < engine.context.currentTime + SCHEDULE_AHEAD_S) {
    for (const note of notesAt(step)) sound(engine, note, nextAt);
    step += 1;
    nextAt += STEP_SECONDS;
  }
}

function announce() {
  for (const listener of listeners) listener();
}

// Music that keeps playing in a hidden tab is a nuisance.
function followVisibility() {
  if (!engine || !playing) return;
  if (document.hidden) void engine.context.suspend();
  else void engine.context.resume();
}

async function start() {
  clearTimeout(fadeOut);
  if (!engine) {
    engine = build();
    document.addEventListener('visibilitychange', followVisibility);
  }
  const { context, master } = engine;
  await context.resume();
  step = 0;
  nextAt = context.currentTime + 0.05;
  master.gain.cancelScheduledValues(context.currentTime);
  master.gain.setValueAtTime(master.gain.value, context.currentTime);
  master.gain.linearRampToValueAtTime(MASTER_GAIN, context.currentTime + FADE_IN_S);
  clearInterval(timer);
  timer = setInterval(schedule, SCHEDULE_EVERY_MS);
  schedule();
}

function stop() {
  clearInterval(timer);
  if (!engine) return;
  const { context, master } = engine;
  master.gain.cancelScheduledValues(context.currentTime);
  master.gain.setValueAtTime(master.gain.value, context.currentTime);
  master.gain.linearRampToValueAtTime(0, context.currentTime + FADE_OUT_S);
  fadeOut = setTimeout(() => void context.suspend(), FADE_OUT_S * 1000 + 100);
}

export const music = {
  isSupported: () => typeof window !== 'undefined' && 'AudioContext' in window,
  isPlaying: () => playing,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  toggle() {
    playing = !playing;
    announce();
    if (!playing) return stop();
    start().catch(() => {
      playing = false;
      announce();
    });
  },
  /** Loudness right now, from 0 to 1, so visuals can move with the sound. */
  level(): number {
    if (!engine || !playing) return 0;
    engine.analyser.getByteTimeDomainData(engine.samples);
    let sum = 0;
    for (const sample of engine.samples) sum += ((sample - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / engine.samples.length) * 4);
  },
  /** A rising sweep for when the stack opens. Silent unless music is on. */
  whoosh() {
    if (!engine || !playing) return;
    const { context, master, room } = engine;
    const at = context.currentTime;
    const amp = envelope(context, at, { peak: 0.09, attack: 0.25, hold: 0, release: 0.5 });
    const sweep = oscillator(context, 'sawtooth', 120, at, at + 0.8);
    sweep.frequency.exponentialRampToValueAtTime(900, at + 0.6);
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(300, at);
    filter.frequency.exponentialRampToValueAtTime(2400, at + 0.6);
    sweep.connect(filter).connect(amp);
    amp.connect(master);
    amp.connect(room);
  },
};
