/** State is never shown by color alone: every state has an icon and a word. */
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  CircleStop,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';

type Tone = 'ok' | 'warn' | 'danger' | 'progress' | 'idle';

const tones: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  progress: 'bg-accent-soft text-accent-text',
  idle: 'bg-idle-soft text-idle',
};

const states: Record<string, { label: string; tone: Tone; Icon: typeof CircleCheck; spin?: boolean }> = {
  healthy: { label: 'Saudável', tone: 'ok', Icon: CircleCheck },
  degraded: { label: 'Com falhas', tone: 'warn', Icon: TriangleAlert },
  restarting: { label: 'Reiniciando', tone: 'warn', Icon: RefreshCw, spin: true },
  starting: { label: 'Iniciando', tone: 'progress', Icon: LoaderCircle, spin: true },
  crash_loop: { label: 'Falha repetida', tone: 'danger', Icon: CircleAlert },
  stopped: { label: 'Parado', tone: 'idle', Icon: CircleStop },
  unknown: { label: 'Estado desconhecido', tone: 'idle', Icon: CircleHelp },

  queued: { label: 'Na fila', tone: 'idle', Icon: CircleDashed },
  fetching: { label: 'Obtendo código', tone: 'progress', Icon: LoaderCircle, spin: true },
  building: { label: 'Construindo', tone: 'progress', Icon: LoaderCircle, spin: true },
  checking: { label: 'Verificando saúde', tone: 'progress', Icon: LoaderCircle, spin: true },
  promoting: { label: 'Promovendo', tone: 'progress', Icon: LoaderCircle, spin: true },
  succeeded: { label: 'Publicado', tone: 'ok', Icon: CircleCheck },
  failed: { label: 'Falhou', tone: 'danger', Icon: CircleAlert },
  canceled: { label: 'Cancelado', tone: 'idle', Icon: CircleSlash },
  superseded: { label: 'Substituído', tone: 'idle', Icon: CircleSlash },

  running: { label: 'Em andamento', tone: 'progress', Icon: LoaderCircle, spin: true },
  pending: { label: 'Pendente', tone: 'idle', Icon: CircleDashed },
  skipped: { label: 'Não executada', tone: 'idle', Icon: CircleSlash },
  active: { label: 'Ativo', tone: 'ok', Icon: CircleCheck },
  error: { label: 'Erro', tone: 'danger', Icon: CircleAlert },
  past_due: { label: 'Pagamento pendente', tone: 'warn', Icon: TriangleAlert },
  paid: { label: 'Paga', tone: 'ok', Icon: CircleCheck },
  open: { label: 'Em aberto', tone: 'warn', Icon: TriangleAlert },
};

export function StatusBadge({ state, label }: { state: string; label?: string }) {
  const entry = states[state] ?? states.unknown!;
  const { Icon } = entry;
  // What is serving right now breathes, so it stands out from past results.
  const live = state === 'healthy' || state === 'active';
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[0.8125rem] font-medium ${tones[entry.tone]} ${live ? 'badge-live' : ''}`}
    >
      <Icon size={14} aria-hidden className={entry.spin ? 'animate-spin' : undefined} />
      {label ?? entry.label}
    </span>
  );
}

export const triggerLabel: Record<string, string> = {
  manual: 'Manual',
  push: 'Push no GitHub',
  rollback: 'Reversão',
  retry: 'Nova tentativa',
  config: 'Mudança de configuração',
};

export const stepLabel: Record<string, string> = {
  fetch: 'Obter código',
  build: 'Construir imagem',
  start: 'Iniciar contêiner',
  check: 'Verificar saúde',
  promote: 'Publicar no endereço',
};

export const environmentLabel: Record<string, string> = { production: 'Produção', staging: 'Homologação' };

export const appTypeLabel: Record<string, string> = { api: 'API', site: 'Site estático', bot: 'Bot' };

export const roleLabel: Record<string, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  developer: 'Desenvolvedor',
  viewer: 'Leitura',
};
