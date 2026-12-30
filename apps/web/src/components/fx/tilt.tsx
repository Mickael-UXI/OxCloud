'use client';

import type { PointerEvent, ReactNode } from 'react';

const MAX_TILT_DEG = 7;

function lean(event: PointerEvent<HTMLElement>) {
  // Touch would leave the card crooked after the finger lifts.
  if (event.pointerType !== 'mouse') return;
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width - 0.5;
  const y = (event.clientY - box.top) / box.height - 0.5;
  event.currentTarget.style.setProperty('--rx', `${-y * MAX_TILT_DEG}deg`);
  event.currentTarget.style.setProperty('--ry', `${x * MAX_TILT_DEG}deg`);
}

function settle(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty('--rx');
  event.currentTarget.style.removeProperty('--ry');
}

/** Leans its content toward the pointer, as if the card had depth. */
export function Tilt({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div onPointerMove={lean} onPointerLeave={settle} className={`tilt ${className}`}>
      {children}
    </div>
  );
}
