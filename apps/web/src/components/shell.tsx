'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CreditCard,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import type { Me } from '@/lib/types';
import { Mark, Wordmark } from './brand';
import { SoundToggle } from './sound-toggle';
import { roleLabel } from './status';
import { ThemeToggle } from './theme-toggle';
import { ErrorNotice, Loading } from './ui';

interface Session {
  me: Me;
  workspace: Me['workspaces'][number];
  setWorkspace(id: string): void;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession fora da área autenticada');
  return session;
}

const links = [
  { href: '/painel', label: 'Visão geral', Icon: LayoutDashboard },
  { href: '/projetos', label: 'Projetos', Icon: FolderKanban },
  { href: '/equipe', label: 'Equipe e conta', Icon: Users },
  { href: '/uso', label: 'Uso e cobrança', Icon: CreditCard },
];

export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queries = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/v1/me'), refetchInterval: 30_000 });

  useEffect(() => {
    setSelected(localStorage.getItem('oxc-workspace'));
    setCollapsed(localStorage.getItem('oxc-sidebar') === 'collapsed');
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: closing the menu follows navigation
  useEffect(() => setOpen(false), [pathname]);

  const unauthenticated = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (unauthenticated) router.replace(`/entrar?voltar=${encodeURIComponent(location.pathname)}`);
  }, [unauthenticated, router]);

  if (!me.data) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        {me.error && !unauthenticated ? (
          <ErrorNotice error={me.error} onRetry={() => me.refetch()} />
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  const workspace = me.data.workspaces.find((item) => item.id === selected) ?? me.data.workspaces[0];
  const items = me.data.user.isOperator
    ? [...links, { href: '/operacao', label: 'Operação', Icon: Activity }]
    : links;

  if (!workspace) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <ErrorNotice
          error={
            new ApiError(
              403,
              'NO_WORKSPACE',
              'Sua conta não participa de nenhum workspace. Peça um novo convite.',
            )
          }
        />
      </div>
    );
  }

  const chooseWorkspace = (id: string) => {
    localStorage.setItem('oxc-workspace', id);
    setSelected(id);
    queries.invalidateQueries();
    router.push('/painel');
  };

  const signOut = async () => {
    await api('/v1/auth/sign-out', { method: 'POST', body: {} });
    queries.clear();
    router.replace('/entrar');
  };

  const nav = (
    <>
      <div className={`flex items-center gap-2 ${collapsed ? 'md:flex-col' : 'justify-between'}`}>
        <Link href="/painel" className="flex min-h-10 items-center">
          {collapsed ? <Mark size={30} /> : <Wordmark height={26} />}
        </Link>
        <button
          type="button"
          className="btn btn-quiet btn-small hidden md:inline-flex"
          aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
          onClick={() => {
            localStorage.setItem('oxc-sidebar', collapsed ? 'open' : 'collapsed');
            setCollapsed(!collapsed);
          }}
        >
          {collapsed ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftClose size={16} aria-hidden />}
        </button>
      </div>
      <label className={collapsed ? 'sr-only' : 'flex flex-col gap-1 text-[0.8125rem] text-muted'}>
        Workspace
        <select
          className="input"
          value={workspace.id}
          onChange={(event) => chooseWorkspace(event.target.value)}
        >
          {me.data.workspaces.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <nav aria-label="Principal" className="flex flex-col gap-1">
        {items.map(({ href, label, Icon }) => {
          const current =
            pathname === href ||
            pathname.startsWith(`${href}/`) ||
            (href === '/projetos' && (pathname.startsWith('/ambientes') || pathname.startsWith('/deploys')));
          return (
            <Link
              key={href}
              href={href}
              aria-current={current ? 'page' : undefined}
              title={collapsed ? label : undefined}
              className={`nav-link relative flex min-h-10 items-center gap-3 rounded-lg px-3 no-underline ${
                current ? 'font-medium text-accent-text' : 'text-muted hover:bg-surface-2 hover:text-text'
              } ${collapsed ? 'md:justify-center md:px-0' : ''}`}
            >
              {current ? <motion.span layoutId="nav-current" aria-hidden className="nav-current" /> : null}
              <Icon size={18} aria-hidden className="relative" />
              <span className={`relative ${collapsed ? 'md:sr-only' : ''}`}>{label}</span>
            </Link>
          );
        })}
      </nav>
      <div
        className={`mt-auto flex flex-col gap-1 border-t border-border pt-3 ${collapsed ? 'md:items-center' : 'items-start'}`}
      >
        <div className={collapsed ? 'sr-only' : 'min-w-0 px-2'}>
          <p className="truncate font-medium">{me.data.user.name}</p>
          <p className="truncate text-[0.8125rem] text-muted">{roleLabel[workspace.role]}</p>
        </div>
        <ThemeToggle compact={collapsed} />
        <SoundToggle className="sound-in-sidebar" compact={collapsed} />
        <button type="button" className="btn btn-quiet btn-small" onClick={signOut} aria-label="Sair">
          <LogOut size={16} aria-hidden />
          {collapsed ? null : 'Sair'}
        </button>
      </div>
    </>
  );

  return (
    <SessionContext.Provider value={{ me: me.data, workspace, setWorkspace: chooseWorkspace }}>
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 btn"
      >
        Ir para o conteúdo
      </a>
      <div className="flex min-h-screen flex-col md:flex-row">
        <header className="topbar night dark-wordmark flex items-center justify-between border-b border-border px-4 py-2 md:hidden">
          <Wordmark height={24} />
          <button
            type="button"
            className="btn btn-quiet"
            aria-expanded={open}
            aria-label={open ? 'Fechar menu' : 'Abrir menu'}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
        </header>
        <aside
          className={`sidebar night dark-wordmark ${open ? 'flex' : 'hidden'} shrink-0 flex-col gap-4 border-b border-border p-3 md:sticky md:top-0 md:flex md:h-screen md:border-b-0 md:border-r ${
            collapsed ? 'md:w-[4.5rem]' : 'md:w-60'
          }`}
        >
          {nav}
        </aside>
        <main id="conteudo" className="min-w-0 flex-1 px-4 py-6 md:px-8">
          {me.isError ? (
            <p role="status" className="mb-4 flex items-center gap-2 rounded-lg bg-warn-soft p-3 text-warn">
              <WifiOff size={16} aria-hidden /> Sem conexão com a API. Os dados abaixo podem estar
              desatualizados.
            </p>
          ) : null}
          <div key={pathname} className="page-enter mx-auto max-w-6xl">
            {children}
          </div>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
