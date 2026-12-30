import { BRAND } from '@oxcloud/config/brand';
import Link from 'next/link';
import { Wordmark } from '../brand';
import { NightSky } from '../fx/night-sky';
import { Reveal } from '../fx/reveal';

export function Closing() {
  return (
    <>
      <section className="night relative isolate overflow-hidden">
        <NightSky className="-z-10" />
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 py-20 md:grid-cols-2 md:px-8 md:py-28">
          <Reveal>
            <h2 className="section-title text-white">Coloque o primeiro projeto no ar</h2>
            <p className="mt-4 max-w-[46ch] text-lg text-white/70">
              Comece pela API de placar de exemplo: publique, quebre de propósito e veja a versão anterior
              continuar respondendo.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/painel" className="btn-launch">
                Publicar um projeto
              </Link>
              <Link href="/docs" className="btn-ghost">
                Ler a documentação
              </Link>
            </div>
          </Reveal>
          <Reveal delay={0.2}>
            {/* biome-ignore lint/performance/noImgElement: static brand art */}
            <img src="/brand/hero-dark.webp" alt="" className="stack-art mx-auto w-full max-w-xl" />
          </Reveal>
        </div>
      </section>
      <footer className="night border-t border-white/10">
        <div className="dark-wordmark mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-8 md:px-8">
          <Wordmark height={28} />
          <nav aria-label="Rodapé" className="flex gap-5 text-white/70">
            <Link href="/#planos">Planos</Link>
            <Link href="/docs">Documentação</Link>
            <Link href="/entrar">Entrar</Link>
          </nav>
          <p className="w-full text-sm text-white/45">{BRAND.name}</p>
        </div>
      </footer>
    </>
  );
}
