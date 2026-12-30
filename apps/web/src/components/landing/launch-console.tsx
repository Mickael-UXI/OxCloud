'use client';

import { CircleCheck, CircleX, Info, Pause, Play, ShieldCheck } from 'lucide-react';
import { AnimatePresence, motion, useInView } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useStill } from '@/lib/use-still';
import { Lattice } from '../fx/lattice';
import { PaperPlane } from '../fx/paper-plane';
import { PAUSE_BETWEEN_MS, SCENARIOS, STEPS } from './launch-script';

const VISIBLE_LINES = 6;
const BURST = Array.from({ length: 18 }, (_, index) => {
  const angle = (index / 18) * Math.PI * 2;
  const reach = index % 2 === 0 ? 110 : 70;
  return { id: index, x: Math.cos(angle) * reach, y: Math.sin(angle) * reach };
});

/** A publication playing on its own: success, a broken candidate and a rollback. */
export function LaunchConsole() {
  const still = useStill();
  const root = useRef<HTMLDivElement>(null);
  const inView = useInView(root, { amount: 0.3 });
  const [scenario, setScenario] = useState(0);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);

  const current = SCENARIOS[scenario]!;
  const last = current.frames.length - 1;
  const shown = current.frames[still ? last : Math.min(frame, last)]!;
  const finished = still || frame >= last;
  const succeeded = finished && current.id !== 'broken';
  const live = succeeded ? current.after : current.before;

  useEffect(() => {
    if (still || !playing || !inView) return;
    const atEnd = frame >= last;
    const timer = setTimeout(
      () => {
        if (atEnd) {
          setScenario((value) => (value + 1) % SCENARIOS.length);
          setFrame(0);
        } else {
          setFrame((value) => value + 1);
        }
      },
      atEnd ? PAUSE_BETWEEN_MS : current.frames[frame]!.ms,
    );
    return () => clearTimeout(timer);
  }, [still, playing, inView, frame, last, current]);

  const choose = (index: number) => {
    setScenario(index);
    setFrame(0);
    setPlaying(true);
  };

  return (
    <div ref={root} className="console-shell">
      <div className="console">
        <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-3">
          <p className="font-mono text-[0.8125rem] text-white/70">api-de-placar, produção</p>
          <fieldset className="ml-auto flex flex-wrap items-center gap-1">
            <legend className="sr-only">Cenário da demonstração</legend>
            {SCENARIOS.map((item, index) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={index === scenario}
                onClick={() => choose(index)}
                className="console-tab"
              >
                {index === scenario ? (
                  <motion.span layoutId="console-tab" className="console-tab-pill" aria-hidden />
                ) : null}
                <span className="relative">{item.label}</span>
              </button>
            ))}
            {still ? null : (
              <button
                type="button"
                onClick={() => setPlaying(!playing)}
                className="console-tab"
                aria-label={playing ? 'Pausar demonstração' : 'Continuar demonstração'}
              >
                {playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
              </button>
            )}
          </fieldset>
        </div>

        <div className="grid md:grid-cols-[15rem_1fr]">
          <ol className="border-b border-white/10 p-3 md:border-b-0 md:border-r">
            {STEPS.map((label, index) => {
              const state = shown.steps[index]!;
              return (
                <li key={label} className={`console-step console-step-${state}`}>
                  {state === 'done' ? (
                    <CircleCheck size={16} aria-hidden className="pop-in shrink-0 text-[#6ff0a8]" />
                  ) : state === 'failed' ? (
                    <CircleX size={16} aria-hidden className="pop-in shrink-0 text-[#ff9b9b]" />
                  ) : (
                    <Lattice state={state === 'working' ? 'working' : 'idle'} />
                  )}
                  <span className="min-w-0 flex-1">{label}</span>
                  {state === 'skipped' ? <span className="text-xs text-white/45">pulada</span> : null}
                </li>
              );
            })}
          </ol>

          <div className="flex min-h-56 flex-col justify-end gap-1.5 overflow-hidden p-4 font-mono text-[0.8125rem]">
            <AnimatePresence initial={false} mode="popLayout">
              {shown.lines.slice(-VISIBLE_LINES).map((line) => (
                <motion.p
                  layout
                  key={`${current.id}-${line.text}`}
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0 }}
                  className={
                    line.tone === 'ok'
                      ? 'text-[#6ff0a8]'
                      : line.tone === 'danger'
                        ? 'text-[#ff9b9b]'
                        : line.tone === 'muted'
                          ? 'text-white/45'
                          : 'text-white/85'
                  }
                >
                  <span className="console-typed">{line.text}</span>
                </motion.p>
              ))}
            </AnimatePresence>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/10 px-4 py-3">
          <span className="text-white/60">No ar</span>
          <span className="version-window">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.strong
                key={live}
                className="inline-block font-display text-2xl text-white"
                initial={{ y: 26, opacity: 0, rotateX: -80 }}
                animate={{ y: 0, opacity: 1, rotateX: 0 }}
                exit={{ y: -26, opacity: 0, rotateX: 80 }}
                transition={{ type: 'spring', stiffness: 220, damping: 20 }}
              >
                {live}
              </motion.strong>
            </AnimatePresence>
          </span>
          <span className="min-w-0 break-all font-mono text-[0.8125rem] text-white/60">
            api-de-placar.apps.localhost
          </span>
          <span className="ml-auto flex items-center gap-2 text-[#6ff0a8]">
            {finished && current.id === 'broken' ? (
              <>
                <ShieldCheck size={16} aria-hidden /> Versão anterior preservada
              </>
            ) : (
              <>
                <span className="live-dot" aria-hidden /> Saudável
              </>
            )}
          </span>
        </div>

        {succeeded && !still ? (
          <span key={`${current.id}-done`} aria-hidden className="pointer-events-none absolute inset-0">
            <motion.span
              className="absolute bottom-6 left-24"
              initial={{ x: 0, y: 0, opacity: 0, rotate: 8, scale: 0.7 }}
              animate={{ x: [0, 260, 620, 980], y: [0, -40, -190, -380], opacity: [0, 1, 1, 0], rotate: -6 }}
              transition={{ duration: 2.2, ease: 'easeIn' }}
            >
              <PaperPlane size={96} />
            </motion.span>
            {BURST.map((spark) => (
              <motion.span
                key={spark.id}
                className="absolute bottom-6 left-24 h-1.5 w-1.5 rounded-full bg-[#b794ff]"
                initial={{ x: 0, y: 0, opacity: 1 }}
                animate={{ x: spark.x, y: spark.y, opacity: 0, scale: 0.3 }}
                transition={{ duration: 0.9, ease: 'easeOut' }}
              />
            ))}
          </span>
        ) : null}
      </div>
      <p className="console-caption">
        <Info size={16} aria-hidden className="mt-0.5 shrink-0" />
        <span>{current.summary} Demonstração ilustrativa com o exemplo API de placar.</span>
      </p>
    </div>
  );
}
