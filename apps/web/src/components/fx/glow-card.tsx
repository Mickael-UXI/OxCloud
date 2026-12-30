'use client';

import type { PointerEvent, ReactNode } from 'react';

/** Tells the glow of a card where the pointer is. */
export function followPointer(event: PointerEvent<HTMLElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty('--x', `${event.clientX - box.left}px`);
  event.currentTarget.style.setProperty('--y', `${event.clientY - box.top}px`);
}

/** A card whose border lights up where the pointer is. The effect lives in CSS. */
export function GlowCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div onPointerMove={followPointer} className={`glow-card ${className}`}>
      {children}
    </div>
  );
}
