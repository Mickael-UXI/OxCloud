import Link from 'next/link';
import type { ReactNode } from 'react';
import { Wordmark } from './brand';
import { NightSky } from './fx/night-sky';
import { PaperPlane } from './fx/paper-plane';
import { SoundToggle } from './sound-toggle';
import { SceneCanvas } from './three/scene-canvas';

/** Signed out screens: a card floating in the night sky, next to the brand art. */
export function AuthLayout({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="auth night dark-wordmark relative isolate flex min-h-screen flex-col overflow-hidden">
      <NightSky className="-z-10" />
      <SoundToggle className="sound-floating" />
      <div aria-hidden className="horizon-glow -z-10" />
      <div aria-hidden className="cloud-floor -z-10" />
      <span aria-hidden className="hero-flight">
        <PaperPlane size={110} />
      </span>
      <header className="px-5 py-5 sm:px-10">
        <Link href="/" className="inline-flex min-h-10 items-center">
          <Wordmark height={28} />
        </Link>
      </header>
      <div className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-12 px-5 pb-24 lg:grid-cols-[minmax(0,28rem)_1fr]">
        <main className="mx-auto w-full max-w-md">
          <div className="auth-card console-enter flex flex-col gap-4 p-6 sm:p-8">
            <h1 className="page-title focus-in">{title}</h1>
            {children}
            {footer ? <div className="text-sm text-muted">{footer}</div> : null}
          </div>
        </main>
        <aside aria-hidden className="hidden justify-center lg:flex">
          <SceneCanvas className="auth-scene" />
        </aside>
      </div>
    </div>
  );
}
