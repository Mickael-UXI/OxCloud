'use client';

import type { MetricRange } from '@oxcloud/contracts/states';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ErrorNotice, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import type { EnvironmentDetail } from '@/lib/types';

interface Point {
  t: string;
  cpuPercent: number | null;
  cpuCores: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  writableBytes: number | null;
  volumeBytes: number | null;
  httpRequests: number | null;
  httpErrors: number | null;
  httpLatencyMs: number | null;
}

interface Marker {
  at: string;
  kind: 'deployment' | 'incident';
  label: string;
  status: string;
  id: string;
}

interface MarkerGroup {
  at: string;
  label: string;
  incident: boolean;
}

interface Metrics {
  range: MetricRange;
  bucketSeconds: number;
  points: Point[];
  http: boolean;
  collectorOnline: boolean;
  current: {
    state: string;
    startedAt: string | null;
    restartCount: number;
    lastHealthAt: string | null;
    lastHealthOk: boolean | null;
  } | null;
  markers: Marker[];
}

/** Events that fall in the same bucket share one line, so their labels never overlap. */
function groupMarkers(data: Metrics): MarkerGroup[] {
  const width = data.bucketSeconds * 1000;
  const groups = new Map<string, Marker[]>();
  for (const marker of data.markers) {
    const at = new Date(marker.at).getTime();
    const point = data.points.find((candidate) => {
      const start = new Date(candidate.t).getTime();
      return at >= start && at < start + width;
    });
    // The axis is categorical, so a marker must sit exactly on a bucket.
    if (point) groups.set(point.t, [...(groups.get(point.t) ?? []), marker]);
  }
  return [...groups].map(([at, list]) => {
    const published = list.filter((marker) => marker.kind === 'deployment').map((marker) => marker.label);
    const incident = list.some((marker) => marker.kind === 'incident');
    const range = published.length > 2 ? `${published[0]} a ${published.at(-1)}` : published.join(' ');
    return { at, incident, label: [incident ? '⚠' : '', range].filter(Boolean).join(' ') };
  });
}

const ranges: [MetricRange, string][] = [
  ['15m', '15 min'],
  ['1h', '1 hora'],
  ['24h', '24 horas'],
  ['7d', '7 dias'],
];

interface Series {
  key: keyof Point;
  label: string;
  color: string;
}

const clock = (value: string, range: MetricRange) =>
  new Intl.DateTimeFormat(
    'pt-BR',
    range === '7d' ? { day: '2-digit', month: '2-digit' } : { hour: '2-digit', minute: '2-digit' },
  ).format(new Date(value));

const decimal = (value: number, digits = 1) =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: digits });

function Chart({
  title,
  data,
  series,
  range,
  markers,
  format,
}: {
  title: string;
  data: Point[];
  series: Series[];
  range: MetricRange;
  markers: MarkerGroup[];
  format: (value: number) => string;
}) {
  const empty = data.every((point) => series.every((item) => point[item.key] === null));
  const latest = [...data].reverse().find((point) => point[series[0]!.key] !== null);
  return (
    <Panel
      title={title}
      actions={
        series.length > 1 ? (
          <ul className="flex gap-3 text-[0.8125rem]">
            {series.map((item) => (
              <li key={item.label} className="flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-sm" style={{ background: item.color }} />
                {item.label}
              </li>
            ))}
          </ul>
        ) : latest ? (
          <span className="font-display text-lg">{format(latest[series[0]!.key] as number)}</span>
        ) : null
      }
    >
      {empty ? (
        <p className="flex h-44 items-center justify-center text-muted">Indisponível neste período</p>
      ) : (
        <ResponsiveContainer width="100%" height={176}>
          <AreaChart data={data} margin={{ top: 14, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="t"
              tickFormatter={(value: string) => clock(value, range)}
              minTickGap={40}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              stroke="var(--border-strong)"
            />
            <YAxis
              width={64}
              tickFormatter={(value: number) => format(value)}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              domain={[0, 'auto']}
            />
            <Tooltip
              contentStyle={{
                background: 'var(--surface)',
                border: '1px solid var(--border-strong)',
                borderRadius: 8,
              }}
              labelStyle={{ color: 'var(--muted)' }}
              itemStyle={{ color: 'var(--text)' }}
              labelFormatter={(value) => formatDateTime(value as string)}
              formatter={(value, name) => [typeof value === 'number' ? format(value) : 'Indisponível', name]}
            />
            {series.map((item) => (
              <Area
                key={item.label}
                name={item.label}
                dataKey={item.key}
                stroke={item.color}
                strokeWidth={2}
                fill={item.color}
                fillOpacity={0.1}
                connectNulls={false}
                dot={false}
                isAnimationActive={false}
              />
            ))}
            {markers.map((marker) => (
              <ReferenceLine
                key={marker.at}
                x={marker.at}
                stroke={marker.incident ? 'var(--danger)' : 'var(--muted)'}
                strokeDasharray="4 3"
                label={{
                  value: marker.label,
                  position: 'insideTopRight',
                  fontSize: 10,
                  fill: marker.incident ? 'var(--danger)' : 'var(--muted)',
                }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      )}
    </Panel>
  );
}

export function MetricsTab({ environment }: { environment: EnvironmentDetail }) {
  const [range, setRange] = useState<MetricRange>('1h');
  const [table, setTable] = useState(false);
  const metrics = useQuery({
    queryKey: ['metrics', environment.id, range],
    queryFn: () => api<Metrics>(`/v1/environments/${environment.id}/metrics?range=${range}`),
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

  if (metrics.isLoading) return <Loading rows={4} />;
  const data = metrics.data;
  if (!data) return <ErrorNotice error={metrics.error} onRetry={() => metrics.refetch()} />;

  const markers = groupMarkers(data);
  const chart = { data: data.points, range: data.range, markers };
  const current = data.current;
  const lastSample = data.points.findLast((point) => point.cpuPercent !== null || point.memoryBytes !== null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <fieldset className="flex gap-1">
          <legend className="sr-only">Período</legend>
          {ranges.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`btn btn-small ${range === value ? 'btn-primary' : ''}`}
              aria-pressed={range === value}
              onClick={() => setRange(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <button
          type="button"
          className="btn btn-small ml-auto"
          aria-pressed={table}
          onClick={() => setTable(!table)}
        >
          {table ? 'Ver gráficos' : 'Ver tabela'}
        </button>
      </div>
      <ErrorNotice error={metrics.error} />
      {!data.collectorOnline ? (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-warn">
          O coletor não está respondendo. Os dados recentes podem estar faltando.
        </p>
      ) : null}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ['Última amostra', lastSample ? formatDateTime(lastSample.t) : 'Nenhuma neste período'],
          ['No ar desde', current?.startedAt ? formatRelative(current.startedAt) : 'Indisponível'],
          ['Reinícios desta instância', current ? String(current.restartCount) : 'Indisponível'],
          [
            'Última verificação de saúde',
            current?.lastHealthAt
              ? `${current.lastHealthOk ? 'Passou' : 'Falhou'} ${formatRelative(current.lastHealthAt)}`
              : 'Indisponível',
          ],
        ].map(([term, value]) => (
          <div key={term} className="panel p-3">
            <dt className="text-[0.8125rem] text-muted">{term}</dt>
            <dd className="font-display text-lg">{value}</dd>
          </div>
        ))}
      </dl>
      {table ? (
        <Panel title="Amostras">
          <div className="max-h-[60vh] overflow-auto">
            <table className="table min-w-[44rem]">
              <thead>
                <tr>
                  <th scope="col">Horário</th>
                  <th scope="col">CPU (% da cota)</th>
                  <th scope="col">Memória</th>
                  <th scope="col">Disco gravável</th>
                  <th scope="col">Volume</th>
                  {data.http ? <th scope="col">Requisições / erros</th> : null}
                  {data.http ? <th scope="col">Latência</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.points
                  .filter((point) =>
                    Object.entries(point).some(([key, value]) => key !== 't' && value !== null),
                  )
                  .reverse()
                  .map((point) => (
                    <tr key={point.t}>
                      <th scope="row">{formatDateTime(point.t)}</th>
                      <td>{point.cpuPercent === null ? '—' : `${decimal(point.cpuPercent)}%`}</td>
                      <td>{formatBytes(point.memoryBytes)}</td>
                      <td>{formatBytes(point.writableBytes)}</td>
                      <td>{formatBytes(point.volumeBytes)}</td>
                      {data.http ? (
                        <td>
                          {point.httpRequests ?? '—'} / {point.httpErrors ?? '—'}
                        </td>
                      ) : null}
                      {data.http ? (
                        <td>{point.httpLatencyMs === null ? '—' : `${decimal(point.httpLatencyMs)} ms`}</td>
                      ) : null}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <Chart
            {...chart}
            title="CPU, % da cota"
            series={[{ key: 'cpuPercent', label: 'CPU', color: 'var(--chart)' }]}
            format={(value) => `${decimal(value)}%`}
          />
          <Chart
            {...chart}
            title="Memória"
            series={[{ key: 'memoryBytes', label: 'Memória', color: 'var(--chart)' }]}
            format={(value) => formatBytes(value)}
          />
          <Chart
            {...chart}
            title="Disco"
            series={[
              { key: 'writableBytes', label: 'Camada gravável', color: 'var(--chart)' },
              { key: 'volumeBytes', label: 'Volume', color: 'var(--chart-2)' },
            ]}
            format={(value) => formatBytes(value)}
          />
          {data.http ? (
            <>
              <Chart
                {...chart}
                title="Requisições"
                series={[
                  { key: 'httpRequests', label: 'Total', color: 'var(--chart)' },
                  { key: 'httpErrors', label: 'Erros 5xx', color: 'var(--danger)' },
                ]}
                format={(value) => decimal(value, 0)}
              />
              <Chart
                {...chart}
                title="Latência média"
                series={[{ key: 'httpLatencyMs', label: 'Latência', color: 'var(--chart)' }]}
                format={(value) => `${decimal(value)} ms`}
              />
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
