import type { ServiceSettingsInput } from './settings.ts';
import type { AppType } from './states.ts';

export interface ExampleVariant {
  id: string;
  label: string;
  description: string;
}

export interface Example {
  id: string;
  label: string;
  description: string;
  type: AppType;
  /** Directory under examples/. The catalog is the only way to reach host files. */
  directory: string;
  defaultVariant: string;
  variants: ExampleVariant[];
  settings: ServiceSettingsInput;
}

export const EXAMPLES: readonly Example[] = [
  {
    id: 'api-placar',
    label: 'API de placar',
    description: 'API Node.js com /healthz, /versao e /placar. Traz variantes para demonstrar trocas.',
    type: 'api',
    directory: 'api-placar',
    defaultVariant: 'v1',
    variants: [
      { id: 'v1', label: 'v1', description: 'Versão inicial saudável.' },
      { id: 'v2', label: 'v2', description: 'Nova versão saudável.' },
      {
        id: 'falha-saude',
        label: 'Falha de prontidão',
        description: 'Falha proposital: /healthz responde 503 para demonstrar a proteção da versão atual.',
      },
    ],
    settings: {
      runtime: 'node',
      startCommand: 'node server.js',
      port: 3000,
      healthPath: '/healthz',
      startupTimeoutSec: 20,
      cpuMillis: 100,
      memoryMb: 128,
    },
  },
  {
    id: 'bot-ping',
    label: 'Bot de ping',
    description: 'Worker Python sem porta pública que responde "pong" a eventos locais de teste.',
    type: 'bot',
    directory: 'bot-ping',
    defaultVariant: 'v1',
    variants: [
      { id: 'v1', label: 'v1', description: 'Responde pong e emite sinal de vida.' },
      { id: 'v2', label: 'v2', description: 'Inclui contador de respostas.' },
    ],
    settings: { runtime: 'python', startCommand: 'python -u bot.py', cpuMillis: 100, memoryMb: 128 },
  },
  {
    id: 'site-arcade',
    label: 'Site Arcade',
    description: 'Site estático responsivo servido por um processo sem privilégios.',
    type: 'site',
    directory: 'site-arcade',
    defaultVariant: 'v1',
    variants: [{ id: 'v1', label: 'v1', description: 'Página inicial do Arcade.' }],
    settings: {
      runtime: 'static',
      port: 8080,
      healthPath: '/healthz',
      startupTimeoutSec: 20,
      cpuMillis: 100,
      memoryMb: 64,
    },
  },
];

export function findExample(id: string): Example | undefined {
  return EXAMPLES.find((example) => example.id === id);
}
