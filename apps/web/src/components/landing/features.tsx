import { GlowCard } from '../fx/glow-card';
import { Reveal } from '../fx/reveal';
import { Tilt } from '../fx/tilt';
import {
  HealthPulse,
  LogStream,
  RecoveryLadder,
  RollbackStack,
  SecretField,
  Sparklines,
  TerminalLine,
} from './vignettes';

const features = [
  {
    title: 'Logs ao vivo',
    text: 'Construção, execução e plataforma no mesmo lugar, com busca pelo identificador da requisição.',
    Art: LogStream,
    wide: true,
  },
  {
    title: 'Saúde à vista',
    text: 'A versão só assume o endereço depois de responder à verificação.',
    Art: HealthPulse,
    wide: false,
  },
  {
    title: 'Recuperação automática',
    text: 'Processo caiu? Ele volta sozinho, e a falha repetida vira um incidente com explicação.',
    Art: RecoveryLadder,
    wide: false,
  },
  {
    title: 'Segredos protegidos',
    text: 'Variáveis cifradas, mascaradas nos logs e separadas por ambiente.',
    Art: SecretField,
    wide: false,
  },
  {
    title: 'Terminal no contêiner',
    text: 'Sem privilégios, com confirmação de senha e sessão limitada.',
    Art: TerminalLine,
    wide: false,
  },
  {
    title: 'Métricas com marcadores',
    text: 'CPU, memória e requisições, com cada publicação marcada no gráfico.',
    Art: Sparklines,
    wide: true,
  },
  {
    title: 'Reverter sem reconstruir',
    text: 'Volte a uma versão anterior vendo antes o que muda, com a mesma imagem.',
    Art: RollbackStack,
    wide: false,
  },
];

export function Features() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 md:px-8">
      <Reveal>
        <h2 className="section-title">Tudo o que muda, na sua frente</h2>
        <p className="mt-3 max-w-[56ch] text-lg text-muted">
          Da construção da imagem à última requisição, sem abrir outra ferramenta.
        </p>
      </Reveal>
      <ul className="mt-12 grid gap-5 md:grid-cols-3">
        {features.map(({ title, text, Art, wide }, index) => (
          <li key={title} className={wide ? 'md:col-span-2' : ''}>
            <Reveal delay={(index % 3) * 0.1} className="h-full">
              <Tilt className="h-full">
                <GlowCard className="flex h-full flex-col gap-5 p-6">
                  <Art />
                  <div>
                    <h3 className="text-lg">{title}</h3>
                    <p className="mt-1 text-muted">{text}</p>
                  </div>
                </GlowCard>
              </Tilt>
            </Reveal>
          </li>
        ))}
      </ul>
    </section>
  );
}
