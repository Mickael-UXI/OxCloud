'use client';

import { useSyncExternalStore } from 'react';
import { music } from '@/lib/music/player';

/** Turns the ambient music on and off. The choice lasts while the tab stays open. */
export function SoundToggle({ className = '', compact = false }: { className?: string; compact?: boolean }) {
  const playing = useSyncExternalStore(music.subscribe, music.isPlaying, () => false);

  return (
    <button
      type="button"
      className={`sound-toggle ${className}`}
      aria-label="Música"
      aria-pressed={playing}
      onClick={() => music.toggle()}
    >
      <span aria-hidden className="sound-bars" data-on={playing}>
        <i />
        <i />
        <i />
        <i />
      </span>
      {compact ? null : 'Música'}
    </button>
  );
}
