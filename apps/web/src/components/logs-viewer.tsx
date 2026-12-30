'use client';

import { ArrowDownToLine, Check, Copy, Download, Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { API_URL, api } from '@/lib/api';
import type { LogEntry } from '@/lib/types';
import { Empty, ErrorNotice, Loading } from './ui';

const ROW_HEIGHT = 22;
const OVERSCAN = 20;
const MAX_BUFFERED = 5000;

const sourceName: Record<string, string> = {
  build: 'construção',
  runtime: 'execução',
  platform: 'plataforma',
};

type Connection = 'connecting' | 'live' | 'reconnecting' | 'forbidden';

const connectionLabel: Record<Connection, string> = {
  connecting: 'Conectando',
  live: 'Ao vivo',
  reconnecting: 'Reconectando',
  forbidden: 'Acesso retirado',
};

/** HH:MM:SS.mmm in UTC, the same clock the application prints. */
const time = (value: string) => new Date(value).toISOString().slice(11, 23);

const PERIODS = [
  ['', 'Todo o histórico', 0],
  ['15m', 'Últimos 15 minutos', 15 * 60_000],
  ['1h', 'Última hora', 60 * 60_000],
  ['24h', 'Últimas 24 horas', 24 * 60 * 60_000],
  ['7d', 'Últimos 7 dias', 7 * 24 * 60 * 60_000],
] as const;

export interface LogPeriod {
  from: string;
  to?: string;
}

export function LogsViewer({
  environmentId,
  deploymentId,
  instanceId,
  incidentPeriod,
}: {
  environmentId: string;
  deploymentId?: string;
  instanceId?: string;
  /** The stretch of time around an incident, when the reader arrived from one. */
  incidentPeriod?: LogPeriod;
}) {
  const [period, setPeriod] = useState<{ key: string; from?: string; to?: string }>(() =>
    incidentPeriod ? { key: 'incident', ...incidentPeriod } : { key: '' },
  );
  const [source, setSource] = useState('');
  const [level, setLevel] = useState('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [gap, setGap] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(0);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(480);
  const viewport = useRef<HTMLDivElement>(null);
  const buffer = useRef<LogEntry[]>([]);
  const isPaused = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const filters = new URLSearchParams({
    ...(source ? { source } : {}),
    ...(level ? { level } : {}),
    ...(search ? { search } : {}),
    ...(deploymentId ? { deploymentId } : {}),
    ...(instanceId ? { instanceId } : {}),
    ...(period.from ? { from: period.from } : {}),
    ...(period.to ? { to: period.to } : {}),
  }).toString();

  const append = useCallback((incoming: LogEntry[]) => {
    setEntries((current) => {
      const last = current.at(-1)?.id ?? 0;
      const fresh = incoming.filter((entry) => entry.id > last);
      return fresh.length ? [...current, ...fresh].slice(-MAX_BUFFERED) : current;
    });
  }, []);

  // History first, then the stream resumes exactly after the last line received.
  useEffect(() => {
    let stream: EventSource | null = null;
    let closed = false;
    let flush: ReturnType<typeof setInterval> | undefined;
    const incoming: LogEntry[] = [];
    setLoading(true);
    setError(null);
    setEntries([]);
    setGap(false);
    setHeld(0);
    buffer.current = [];
    setConnection('connecting');

    api<{ entries: LogEntry[]; olderCursor: number | null; retentionGap: boolean }>(
      `/v1/environments/${environmentId}/logs?${filters}`,
    )
      .then((history) => {
        if (closed) return;
        setEntries(history.entries);
        setOlderCursor(history.olderCursor);
        setGap(history.retentionGap);
        setLoading(false);
        const after = history.entries.at(-1)?.id ?? 0;
        stream = new EventSource(
          `${API_URL}/v1/environments/${environmentId}/logs/stream?after=${after}&${filters}`,
          { withCredentials: true },
        );
        stream.addEventListener('ready', () => setConnection('live'));
        stream.addEventListener('log', (event) =>
          incoming.push(JSON.parse((event as MessageEvent<string>).data)),
        );
        stream.addEventListener('gap', () => setGap(true));
        stream.addEventListener('forbidden', () => {
          setConnection('forbidden');
          stream?.close();
        });
        stream.onerror = () => setConnection((value) => (value === 'forbidden' ? value : 'reconnecting'));
        // Lines are painted in batches so a chatty service does not freeze the page.
        flush = setInterval(() => {
          if (incoming.length === 0) return;
          const batch = incoming.splice(0);
          if (isPaused.current) {
            buffer.current = [...buffer.current, ...batch].slice(-MAX_BUFFERED);
            setHeld(buffer.current.length);
          } else append(batch);
        }, 250);
      })
      .catch((failure) => {
        if (closed) return;
        setError(failure);
        setLoading(false);
      });

    return () => {
      closed = true;
      stream?.close();
      clearInterval(flush);
    };
  }, [environmentId, filters, append]);

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new lines must move the view to the end.
  useLayoutEffect(() => {
    if (follow && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [entries, follow]);

  function togglePause() {
    isPaused.current = !isPaused.current;
    setPaused(isPaused.current);
    if (!isPaused.current) {
      append(buffer.current.splice(0));
      setHeld(0);
    }
  }

  async function loadOlder() {
    try {
      const older = await api<{ entries: LogEntry[]; olderCursor: number | null; retentionGap: boolean }>(
        `/v1/environments/${environmentId}/logs?before=${olderCursor}&${filters}`,
      );
      setFollow(false);
      setEntries((current) => [...older.entries, ...current].slice(0, MAX_BUFFERED));
      setOlderCursor(older.olderCursor);
      setGap((value) => value || older.retentionGap);
    } catch (failure) {
      setError(failure);
    }
  }

  async function copy(entry: LogEntry) {
    await navigator.clipboard.writeText(`${entry.ts} ${entry.source} ${entry.message}`);
    setCopied(entry.id);
    setTimeout(() => setCopied(null), 1200);
  }

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visible = entries.slice(first, first + Math.ceil(height / ROW_HEIGHT) + OVERSCAN * 2);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          className="input max-w-64"
          placeholder="Buscar no texto"
          aria-label="Buscar nos logs"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <select
          className="input w-auto"
          aria-label="Origem"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="">Todas as origens</option>
          <option value="build">Construção</option>
          <option value="runtime">Execução</option>
          <option value="platform">Plataforma</option>
        </select>
        <select
          className="input w-auto"
          aria-label="Nível"
          value={level}
          onChange={(event) => setLevel(event.target.value)}
        >
          <option value="">Todos os níveis</option>
          <option value="error">Erro</option>
          <option value="warn">Aviso</option>
          <option value="info">Informação</option>
          <option value="debug">Depuração</option>
        </select>
        <select
          className="input w-auto"
          aria-label="Período"
          value={period.key}
          onChange={(event) => {
            const [key, , span] = PERIODS.find(([value]) => value === event.target.value) ?? PERIODS[0];
            setPeriod({ key, from: span ? new Date(Date.now() - span).toISOString() : undefined });
          }}
        >
          {period.key === 'incident' ? <option value="incident">Ao redor do incidente</option> : null}
          {PERIODS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-small" onClick={togglePause} aria-pressed={paused}>
          {paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
          {paused ? `Retomar (${held} novas)` : 'Pausar'}
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setFollow(!follow)}
          aria-pressed={follow}
        >
          <ArrowDownToLine size={14} aria-hidden /> Acompanhar
        </button>
        <a
          className="btn btn-small"
          href={`${API_URL}/v1/environments/${environmentId}/logs/export?${filters}`}
          download
        >
          <Download size={14} aria-hidden /> Exportar
        </a>
        <span role="status" className="ml-auto text-[0.8125rem] text-muted">
          {connectionLabel[connection]} · UTC
        </span>
      </div>
      <ErrorNotice error={error} />
      {gap ? (
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-[0.8125rem] text-warn">
          Há um intervalo: linhas mais antigas já saíram da retenção do plano.
        </p>
      ) : null}
      {olderCursor ? (
        <button type="button" className="btn btn-small self-start" onClick={loadOlder}>
          Carregar anteriores
        </button>
      ) : null}
      {loading ? <Loading rows={4} /> : null}
      {!loading && !error && entries.length === 0 ? (
        <Empty title="Nenhuma linha com estes filtros">
          Novas linhas aparecem aqui assim que forem escritas.
        </Empty>
      ) : null}
      <div
        ref={viewport}
        role="log"
        aria-live="off"
        aria-label="Linhas de log"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
        tabIndex={0}
        hidden={loading || entries.length === 0}
        className="h-[60vh] min-h-64 overflow-auto rounded-xl border border-border bg-surface font-mono text-[0.8125rem]"
        onScroll={(event) => {
          const node = event.currentTarget;
          setScrollTop(node.scrollTop);
          const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < ROW_HEIGHT * 2;
          if (follow && !atEnd) setFollow(false);
        }}
      >
        <div style={{ height: entries.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ position: 'absolute', top: first * ROW_HEIGHT, minWidth: '100%' }}>
            {visible.map((entry) => (
              <div
                key={entry.id}
                style={{ height: ROW_HEIGHT }}
                className={`group flex w-max min-w-full items-center gap-2 whitespace-pre px-2 ${
                  entry.level === 'error' ? 'bg-danger-soft' : entry.level === 'warn' ? 'bg-warn-soft' : ''
                }`}
              >
                <button
                  type="button"
                  className="shrink-0 text-muted opacity-0 focus:opacity-100 group-hover:opacity-100"
                  aria-label="Copiar linha"
                  onClick={() => copy(entry)}
                >
                  {copied === entry.id ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                </button>
                <span className="text-muted" title={entry.ts}>
                  {time(entry.ts)}
                </span>
                <span className="w-20 text-muted">{sourceName[entry.source] ?? entry.source}</span>
                {entry.level === 'error' || entry.level === 'warn' ? (
                  <span className={entry.level === 'error' ? 'text-danger' : 'text-warn'}>
                    {entry.level === 'error' ? 'ERRO' : 'AVISO'}
                  </span>
                ) : null}
                <span>
                  {entry.message}
                  {entry.truncated ? ' [linha cortada]' : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
