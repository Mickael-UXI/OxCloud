import type { ReactNode } from 'react';
import { NightSky } from './night-sky';
import { PaperPlane } from './paper-plane';

/** The patch of sky that opens a panel page: stars, clouds and the paper plane. */
export function Sky({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <header className="night banner sky mb-6">
      <NightSky />
      <div aria-hidden className="banner-clouds" />
      <span aria-hidden className="banner-plane">
        <PaperPlane size={84} />
      </span>
      <div className="relative flex flex-wrap items-end justify-between gap-5 p-6 md:p-8">{children}</div>
      {footer ? <div className="sky-footer relative">{footer}</div> : null}
    </header>
  );
}
