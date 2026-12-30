import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { GlowCard } from '@/components/fx/glow-card';
import { NightSky } from '@/components/fx/night-sky';
import { PaperPlane } from '@/components/fx/paper-plane';
import { Reveal } from '@/components/fx/reveal';
import { PublicHeader } from '@/components/public-header';

export const metadata: Metadata = { title: 'Documentação' };

const SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'primeiros-passos',
    title: 'Primeira publicação',
    body: (
      <p>
        Entre no painel, crie um projeto e escolha <strong>Nova aplicação</strong>. Selecione um exemplo ou um
        repositório conectado, confira a configuração e publique. A tela da publicação mostra cada etapa com a
        sua duração.
      </p>
    ),
  },
  {
    id: 'tipos',
    title: 'Tipos de aplicação',
    body: (
      <>
        <ul>
          <li>
            <strong>API</strong>: escuta na porta informada em <code>PORT</code> e responde ao caminho de
            saúde.
          </li>
          <li>
            <strong>Site estático</strong>: os arquivos da pasta de saída são servidos por um processo sem
            privilégios.
          </li>
          <li>
            <strong>Bot</strong>: processo sem porta pública. Nas trocas de versão há uma breve interrupção,
            porque a versão antiga é encerrada antes de a nova começar.
          </li>
        </ul>
        <p>
          Os repositórios podem trazer um <code>Dockerfile</code> ou usar as receitas de Node.js, Python e
          site estático. A imagem precisa rodar com um usuário sem privilégios e não pode declarar volumes
          próprios.
        </p>
      </>
    ),
  },
  {
    id: 'saude',
    title: 'Saúde e recuperação',
    body: (
      <p>
        Uma versão HTTP só recebe tráfego depois que o caminho de saúde responde com sucesso. Se o processo
        cair, a plataforma tenta reiniciar após 2, 5, 15, 30 e 60 segundos. Depois de cinco falhas em dez
        minutos o serviço fica como “Falha repetida” e espera a sua decisão. Parar um serviço mantém-no
        parado.
      </p>
    ),
  },
  {
    id: 'variaveis',
    title: 'Variáveis e segredos',
    body: (
      <p>
        Segredos são cifrados e nunca mais exibidos: para mudar um valor, substitua-o. As mudanças ficam como
        “Alterações pendentes” até você aplicar. Variáveis usadas na construção exigem uma nova imagem. Não
        use segredos como variáveis de construção se o resultado for público.
      </p>
    ),
  },
  {
    id: 'reversao',
    title: 'Reversão',
    body: (
      <p>
        Reverter publica a imagem de uma versão anterior, sem reconstruir, mantendo os segredos atuais. Banco
        de dados e volumes não são desfeitos: confira a prévia antes de confirmar.
      </p>
    ),
  },
  {
    id: 'dominios',
    title: 'Domínios',
    body: (
      <p>
        Crie o registro TXT mostrado no painel e clique em verificar. O domínio só passa a ser roteado depois
        da verificação. Certificados HTTPS dependem do proxy configurado nesta instalação.
      </p>
    ),
  },
  {
    id: 'logs',
    title: 'Logs',
    body: (
      <p>
        Os horários estão em UTC. Valores de segredos são mascarados quando aparecem exatamente como foram
        definidos; versões codificadas ou parciais podem passar, então evite imprimir credenciais. A retenção
        depende do plano.
      </p>
    ),
  },
  {
    id: 'limites',
    title: 'Limites desta instalação',
    body: (
      <p>
        O modo local foi feito para código que você confia, com os serviços acessíveis apenas neste
        computador. Ele não substitui o isolamento necessário para hospedar código de terceiros na internet.
      </p>
    ),
  },
];

export default function Docs() {
  return (
    <>
      <PublicHeader overSky />
      <main>
        <section className="short-sky night relative isolate overflow-hidden px-4 pb-48 pt-32 text-center">
          <NightSky className="-z-20" />
          <div aria-hidden className="horizon-glow -z-10" />
          <div aria-hidden className="cloud-floor -z-10" />
          <span aria-hidden className="hero-flight">
            <PaperPlane size={100} />
          </span>
          <h1 className="hero-title focus-in">Documentação</h1>
          <p className="mx-auto mt-4 max-w-[48ch] text-lg text-muted">
            Como publicar, acompanhar e recuperar um serviço.
          </p>
        </section>
        <div className="sheet">
          <div className="mx-auto grid max-w-6xl gap-8 px-4 py-14 lg:grid-cols-[15rem_1fr]">
            <nav aria-label="Nesta página" className="hidden self-start lg:sticky lg:top-24 lg:block">
              <ul className="flex flex-col gap-1 border-l border-border">
                {SECTIONS.map((section) => (
                  <li key={section.id}>
                    <a href={`#${section.id}`} className="doc-link">
                      {section.title}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="prose-doc flex min-w-0 flex-col gap-5">
              {SECTIONS.map((section) => (
                <Reveal key={section.id}>
                  <GlowCard className="p-6 md:p-8">
                    <h2 id={section.id}>{section.title}</h2>
                    {section.body}
                  </GlowCard>
                </Reveal>
              ))}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
