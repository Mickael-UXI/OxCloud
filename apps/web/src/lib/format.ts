const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
const relative = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });

export const formatDateTime = (value: string | Date | null | undefined) =>
  value ? dateTime.format(new Date(value)) : '—';

export function formatRelative(value: string | Date | null | undefined, now = Date.now()) {
  if (!value) return '—';
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return relative.format(seconds, 'second');
}

export function formatDuration(ms: number | null | undefined) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1).replace('.', ',')} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

export function formatBytes(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined) return 'Indisponível';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0).replace('.', ',')} ${units[unit]}`;
}

export const formatMoney = (cents: number, currency = 'BRL') =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(cents / 100);

export const formatMemory = (mb: number) =>
  mb >= 1024 ? `${(mb / 1024).toLocaleString('pt-BR')} GiB` : `${mb} MiB`;

export const formatCpu = (millis: number) => `${(millis / 1000).toLocaleString('pt-BR')} vCPU`;

export interface SourceRef {
  kind: 'example' | 'github';
  exampleId?: string;
  variant?: string;
  repoFullName?: string;
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
}

/** Short description of what a publication was built from. */
export function sourceLabel(source: SourceRef | null | undefined) {
  if (!source) return '—';
  if (source.kind === 'example') return `Exemplo ${source.exampleId} (${source.variant})`;
  const message = source.commitMessage?.split('\n')[0] ?? '';
  return `${source.commitSha?.slice(0, 7) ?? source.branch} ${message}`.trim();
}
