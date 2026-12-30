'use client';

import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const [theme, setTheme] = useState<string | null>(null);
  useEffect(() => setTheme(document.documentElement.dataset.theme ?? 'dark'), []);
  const next = theme === 'light' ? 'dark' : 'light';
  const label = next === 'light' ? 'Usar tema claro' : 'Usar tema escuro';
  return (
    <button
      type="button"
      className="btn btn-quiet btn-small"
      aria-label={label}
      title={label}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        localStorage.setItem('oxc-theme', next);
        setTheme(next);
      }}
    >
      {next === 'light' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
      {compact ? null : <span>{next === 'light' ? 'Tema claro' : 'Tema escuro'}</span>}
    </button>
  );
}
