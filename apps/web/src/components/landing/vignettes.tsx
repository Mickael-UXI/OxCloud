'use client';

/** Small moving illustrations of what the panel shows. All of them are decorative. */
import { LIMITS } from '@oxcloud/config/limits';
import { motion, useInView } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useStill } from '@/lib/use-still';
import { PulseLine } from '../fx/pulse-line';

/** Counts from zero to `length - 1` and starts over, only while on screen. */
function useTicker(length: number, ms: number) {
  const reference = useRef<HTMLDivElement>(null);
  const inView = useInView(reference);
  const still = useStill();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!inView || still) return;
    const timer = setInterval(() => setTick((value) => (value + 1) % length), ms);
    return () => clearInterval(timer);
  }, [inView, still, length, ms]);
  return { reference, tick: still ? length - 1 : tick };
}

function Frame({ reference, children }: { reference?: React.Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={reference} aria-hidden className="vignette">
      {children}
    </div>
  );
}

const LOG_LINES = [
  { time: '12:04:01', text: 'GET /placar 200 3ms', id: 'b41f' },
  { time: '12:04:02', text: 'GET /versao 200 1ms', id: '9c02' },
  { time: '12:04:04', text: 'POST /placar 201 6ms', id: '77ae' },
  { time: '12:04:05', text: 'GET /healthz 200 1ms', id: '1d93' },
  { time: '12:04:07', text: 'GET /placar 200 2ms', id: 'e0c5' },
  { time: '12:04:09', text: 'GET /versao 200 1ms', id: '52bd' },
  { time: '12:04:11', text: 'POST /placar 201 5ms', id: '3a9f' },
  { time: '12:04:12', text: 'GET /placar 200 2ms', id: 'c648' },
];
const LOG_WINDOW = 6;

export function LogStream() {
  const { reference, tick } = useTicker(LOG_LINES.length, 1100);
  const rows = Array.from(
    { length: LOG_WINDOW },
    (_, index) => LOG_LINES[(tick + index) % LOG_LINES.length]!,
  );
  return (
    <Frame reference={reference}>
      <div className="flex h-full flex-col justify-end gap-1 font-mono text-[0.75rem]">
        {rows.map((row, index) => (
          <motion.p
            layout
            key={row.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex gap-2"
          >
            <span className="text-muted">{row.time}</span>
            <span className="truncate">{row.text}</span>
            <span
              className={`ml-auto rounded px-1 ${index === LOG_WINDOW - 1 ? 'bg-accent text-on-accent' : 'text-muted'}`}
            >
              {row.id}
            </span>
          </motion.p>
        ))}
      </div>
    </Frame>
  );
}

export function HealthPulse() {
  return (
    <Frame>
      <div className="flex h-full flex-col justify-center gap-3">
        <PulseLine />
        <p className="flex items-center gap-2 text-sm text-ok">
          <span className="live-dot" /> Saudável, verificado há poucos segundos
        </p>
      </div>
    </Frame>
  );
}

export function RecoveryLadder() {
  const delays = LIMITS.recovery.delaysSec;
  const { reference, tick } = useTicker(delays.length + 2, 850);
  const gaveUp = tick >= delays.length;
  return (
    <Frame reference={reference}>
      <div className="flex h-full flex-col justify-end gap-3">
        <div className="flex items-end gap-2">
          {delays.map((delay, index) => (
            <div key={delay} className="flex flex-1 flex-col items-center gap-1">
              <div
                className={`w-full rounded-md transition-all duration-500 ${index <= tick ? 'bg-accent' : 'bg-surface-2'}`}
                style={{ height: 14 + index * 13 }}
              />
              <span className="font-mono text-[0.75rem] text-muted">{delay} s</span>
            </div>
          ))}
        </div>
        <p className={`text-sm transition-colors ${gaveUp ? 'text-danger' : 'text-muted'}`}>
          {gaveUp ? 'Falha repetida: incidente aberto' : 'Nova tentativa, cada vez com mais espaço'}
        </p>
      </div>
    </Frame>
  );
}

const SECRET = 'sk-exemplo-91f3a7';

export function SecretField() {
  const { reference, tick } = useTicker(SECRET.length * 2 + 8, 110);
  const typed = Math.min(tick, SECRET.length);
  const hidden = Math.max(0, Math.min(tick - SECRET.length - 3, SECRET.length));
  const value = '•'.repeat(Math.min(hidden, typed)) + SECRET.slice(hidden, typed);
  return (
    <Frame reference={reference}>
      <div className="flex h-full flex-col justify-center gap-2 font-mono text-sm">
        <span className="text-muted">API_TOKEN</span>
        <span className="rounded-lg border border-border-strong bg-surface px-3 py-2">
          {value || '\u00a0'}
          <span className="caret" />
        </span>
        <span className="font-sans text-[0.8125rem] text-muted">
          Depois de salvo, o valor não volta à tela.
        </span>
      </div>
    </Frame>
  );
}

const COMMAND = 'id';

export function TerminalLine() {
  const { reference, tick } = useTicker(26, 190);
  const typed = COMMAND.slice(0, Math.max(0, tick - 3));
  return (
    <Frame reference={reference}>
      <div className="h-full rounded-lg bg-[var(--terminal)] p-3 font-mono text-[0.8125rem] text-[#d9d9e3]">
        <p>
          <span className="text-[#b794ff]">app@api:/app$</span> {typed}
          {tick < 9 ? <span className="caret" /> : null}
        </p>
        {tick >= 9 ? <p>uid=10001(app) gid=10001(app)</p> : null}
        {tick >= 14 ? (
          <p>
            <span className="text-[#b794ff]">app@api:/app$</span> <span className="caret" />
          </p>
        ) : null}
      </div>
    </Frame>
  );
}

const CPU = 'M0 46C20 44 30 20 52 26S84 48 108 38s34-30 58-22 34 26 74 6';
const MEMORY = 'M0 30C30 30 46 26 70 27s40 8 66 4 40-8 60-6 28 2 44 1';

export function Sparklines() {
  return (
    <Frame>
      <div className="flex h-full flex-col justify-center gap-2">
        <svg
          aria-hidden="true"
          viewBox="0 0 240 60"
          className="h-20 w-full"
          fill="none"
          preserveAspectRatio="none"
        >
          <path className="draw-line" d={CPU} stroke="var(--chart)" strokeWidth="2" />
          <path className="draw-line draw-line-late" d={MEMORY} stroke="var(--chart-2)" strokeWidth="2" />
        </svg>
        <p className="flex gap-4 text-[0.8125rem] text-muted">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-[var(--chart)]" /> CPU
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-[var(--chart-2)]" /> Memória
          </span>
        </p>
      </div>
    </Frame>
  );
}

const VERSIONS = ['#1', '#2', '#3'];

export function RollbackStack() {
  const { reference, tick } = useTicker(2, 2200);
  const live = tick === 0 ? 2 : 1;
  return (
    <Frame reference={reference}>
      <div className="flex h-full flex-col justify-center gap-4">
        <ul className="flex gap-3">
          {VERSIONS.map((version, index) => (
            <li key={version} className="relative flex-1 rounded-xl border border-border py-4 text-center">
              {index === live ? (
                <motion.span
                  layoutId="live-version"
                  className="absolute inset-[-1px] rounded-xl border-2 border-accent bg-accent-soft"
                  transition={{ type: 'spring', stiffness: 200, damping: 24 }}
                />
              ) : null}
              <span className="relative font-display text-lg font-semibold">{version}</span>
            </li>
          ))}
        </ul>
        <p className="text-center text-[0.8125rem] text-muted">
          {live === 2 ? 'No ar: a versão #3' : 'Revertido para a #2, com a mesma imagem'}
        </p>
      </div>
    </Frame>
  );
}
