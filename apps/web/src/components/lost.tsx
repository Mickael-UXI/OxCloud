import type { ReactNode } from 'react';
import { NightSky } from './fx/night-sky';
import { SoundToggle } from './sound-toggle';
import { SceneCanvas } from './three/scene-canvas';

/** A full screen of sky for the moments when there is no page to show. */
export function Lost({
  code,
  title,
  detail,
  children,
}: {
  code?: string;
  title: string;
  detail: string;
  children: ReactNode;
}) {
  return (
    <main className="short-sky auth night relative isolate flex min-h-screen flex-col items-center justify-center gap-4 overflow-hidden px-5 pb-40 pt-10 text-center">
      <NightSky className="-z-10" />
      <SoundToggle className="sound-floating" />
      <div aria-hidden className="horizon-glow -z-10" />
      <div aria-hidden className="cloud-floor -z-10" />
      <SceneCanvas variant="swarm" className="lost-scene" />
      {code ? <p className="lost-code font-display font-semibold">{code}</p> : null}
      <h1 className="page-title focus-in">{title}</h1>
      <p className="max-w-[46ch] text-muted">{detail}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-3">{children}</div>
    </main>
  );
}
