/**
 * The illustrative publication shown on the public page. The steps and messages
 * mirror what the panel shows for the score API example.
 */

export const STEPS = [
  'Obter código',
  'Construir imagem',
  'Iniciar contêiner',
  'Verificar saúde',
  'Publicar no endereço',
] as const;

export type StepState = 'idle' | 'working' | 'done' | 'failed' | 'skipped';

export interface Line {
  text: string;
  tone?: 'ok' | 'danger' | 'muted';
}

export interface Frame {
  /** How long this frame stays before the next one. */
  ms: number;
  steps: StepState[];
  lines: Line[];
}

export interface Scenario {
  id: 'publish' | 'broken' | 'rollback';
  label: string;
  version: string;
  before: string;
  after: string;
  summary: string;
  frames: Frame[];
}

export const PAUSE_BETWEEN_MS = 4200;

/** Builds the frames from short notes: each entry moves one step forward. */
function frames(
  entries: { at: number; state: StepState; ms: number; line?: Line; also?: [number, StepState][] }[],
): Frame[] {
  const steps: StepState[] = STEPS.map(() => 'idle');
  const lines: Line[] = [];
  return entries.map((entry) => {
    for (const [index, state] of entry.also ?? []) steps[index] = state;
    steps[entry.at] = entry.state;
    if (entry.line) lines.push(entry.line);
    return { ms: entry.ms, steps: [...steps], lines: [...lines] };
  });
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'publish',
    label: 'Publicar',
    version: '#2',
    before: '#1',
    after: '#2',
    summary: 'A nova versão passa na verificação de saúde e assume o endereço.',
    frames: frames([
      { at: 0, state: 'working', ms: 900, line: { text: 'Publicação #2: obtendo o código.' } },
      {
        at: 1,
        state: 'working',
        ms: 1100,
        also: [[0, 'done']],
        line: { text: 'Construindo a imagem com Node.js 22.' },
      },
      { at: 1, state: 'working', ms: 900, line: { text: 'Dependências instaladas.', tone: 'muted' } },
      {
        at: 2,
        state: 'working',
        ms: 900,
        also: [[1, 'done']],
        line: { text: 'Contêiner iniciado sem privilégios.' },
      },
      {
        at: 3,
        state: 'working',
        ms: 1300,
        also: [[2, 'done']],
        line: { text: 'Verificando /healthz por até 60 s.' },
      },
      {
        at: 4,
        state: 'working',
        ms: 800,
        also: [[3, 'done']],
        line: { text: 'Verificação de saúde aprovada.', tone: 'ok' },
      },
      { at: 4, state: 'done', ms: 0, line: { text: 'Publicação #2 está no ar.', tone: 'ok' } },
    ]),
  },
  {
    id: 'broken',
    label: 'Versão com erro',
    version: '#3',
    before: '#2',
    after: '#2',
    summary: 'A candidata falha, é descartada e a versão anterior continua respondendo.',
    frames: frames([
      { at: 0, state: 'working', ms: 800, line: { text: 'Publicação #3: obtendo o código.' } },
      {
        at: 1,
        state: 'working',
        ms: 1000,
        also: [[0, 'done']],
        line: { text: 'Construindo a imagem com Node.js 22.' },
      },
      {
        at: 2,
        state: 'working',
        ms: 900,
        also: [[1, 'done']],
        line: { text: 'Contêiner iniciado sem privilégios.' },
      },
      {
        at: 3,
        state: 'working',
        ms: 1100,
        also: [[2, 'done']],
        line: { text: 'Verificando /healthz por até 60 s.' },
      },
      { at: 3, state: 'working', ms: 1100, line: { text: 'GET /healthz respondeu 503.', tone: 'danger' } },
      {
        at: 3,
        state: 'failed',
        ms: 0,
        also: [[4, 'skipped']],
        line: { text: 'A candidata foi descartada. A versão anterior continua ativa.', tone: 'danger' },
      },
    ]),
  },
  {
    id: 'rollback',
    label: 'Reverter',
    version: '#4',
    before: '#2',
    after: '#4',
    summary: 'A reversão reaproveita a imagem da versão #1, sem construir de novo.',
    frames: frames([
      {
        at: 1,
        state: 'skipped',
        ms: 900,
        also: [[0, 'skipped']],
        line: { text: 'Publicação #4 reutiliza a imagem da #1.' },
      },
      { at: 2, state: 'working', ms: 800, line: { text: 'Contêiner iniciado sem privilégios.' } },
      {
        at: 3,
        state: 'working',
        ms: 1000,
        also: [[2, 'done']],
        line: { text: 'Verificando /healthz por até 60 s.' },
      },
      {
        at: 4,
        state: 'working',
        ms: 700,
        also: [[3, 'done']],
        line: { text: 'Verificação de saúde aprovada.', tone: 'ok' },
      },
      { at: 4, state: 'done', ms: 0, line: { text: 'Publicação #4 está no ar.', tone: 'ok' } },
    ]),
  },
];
