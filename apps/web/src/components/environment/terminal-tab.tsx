'use client';

import '@xterm/xterm/css/xterm.css';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNotice, Field, Panel } from '@/components/ui';
import { API_URL, ApiError, api } from '@/lib/api';
import type { EnvironmentDetail } from '@/lib/types';

interface Session {
  sessionId: string;
  token: string;
  expiresAt: string;
}

type Status = 'idle' | 'connecting' | 'open' | 'ended';

interface ServerMessage {
  type: 'ready' | 'output' | 'exit' | 'unavailable' | 'closed';
  data?: string;
  message?: string;
}

export function TerminalTab({ environment }: { environment: EnvironmentDetail }) {
  const host = useRef<HTMLDivElement>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [notice, setNotice] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const close = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
  }, []);
  useEffect(() => close, [close]);

  async function open() {
    close();
    setError(null);
    setNotice('');
    setStatus('connecting');
    let session: Session;
    try {
      session = await api<Session>(`/v1/environments/${environment.id}/terminal-sessions`, {
        method: 'POST',
      });
    } catch (failure) {
      setStatus('idle');
      if (failure instanceof ApiError && failure.code === 'REAUTH_REQUIRED') setNeedsPassword(true);
      else setError(failure);
      return;
    }
    const [{ Terminal }, { FitAddon }] = await Promise.all([
      import('@xterm/xterm'),
      import('@xterm/addon-fit'),
    ]);
    if (!host.current) return;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: "'IBM Plex Mono', monospace",
      fontSize: 13,
      theme: { background: '#121217' },
      screenReaderMode: true,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    host.current.replaceChildren();
    terminal.open(host.current);
    fit.fit();

    const socket = new WebSocket(
      `${API_URL.replace(/^http/, 'ws')}/v1/terminal?token=${encodeURIComponent(session.token)}&cols=${terminal.cols}&rows=${terminal.rows}`,
    );
    const send = (message: unknown) =>
      socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));
    const end = (message: string) => {
      setNotice(message);
      setStatus('ended');
    };
    let explained = false;
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data as string) as ServerMessage;
      if (message.type === 'ready') {
        setStatus('open');
        terminal.focus();
      } else if (message.type === 'output') terminal.write(message.data ?? '');
      else {
        explained = true;
        end(message.message ?? 'O shell foi encerrado.');
      }
    };
    socket.onclose = () => {
      if (!explained) end('A conexão com o terminal foi encerrada.');
    };
    const input = terminal.onData((data) => send({ type: 'input', data }));
    const resize = terminal.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host.current);

    cleanup.current = () => {
      observer.disconnect();
      input.dispose();
      resize.dispose();
      explained = true;
      socket.close();
      terminal.dispose();
    };
  }

  async function confirmPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      await api('/v1/me/reauthenticate', {
        method: 'POST',
        body: { password: new FormData(event.currentTarget).get('password') },
      });
      setNeedsPassword(false);
      await open();
    } catch (failure) {
      setError(failure);
    }
  }

  if (!environment.permissions.terminal) {
    return (
      <Panel title="Terminal">
        <p>Sua função não permite abrir o terminal deste serviço.</p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Terminal"
      actions={
        status === 'open' ? (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              close();
              setStatus('ended');
              setNotice('Sessão encerrada por você.');
            }}
          >
            Encerrar sessão
          </button>
        ) : null
      }
    >
      <p className="mb-3 text-[0.8125rem] text-muted">
        Um shell sem privilégios dentro do contêiner em execução. A abertura e o fechamento ficam registrados;
        o que você digita não é guardado. Mudanças em arquivos fora de volumes somem na próxima publicação.
      </p>
      <ErrorNotice error={error} />
      {needsPassword ? (
        <form onSubmit={confirmPassword} className="mb-3 flex max-w-sm flex-col gap-3">
          <Field label="Confirme sua senha para continuar">
            {(props) => (
              <input
                {...props}
                className="input"
                type="password"
                name="password"
                autoComplete="current-password"
                required
              />
            )}
          </Field>
          <button type="submit" className="btn btn-primary self-start">
            Confirmar e abrir
          </button>
        </form>
      ) : status === 'idle' || status === 'ended' ? (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" onClick={open}>
            {status === 'ended' ? 'Abrir outra sessão' : 'Abrir terminal'}
          </button>
          {notice ? <span role="status">{notice}</span> : null}
        </div>
      ) : status === 'connecting' ? (
        <p role="status" className="mb-3 text-muted">
          Conectando ao contêiner…
        </p>
      ) : null}
      <div
        ref={host}
        className={`h-[55vh] min-h-64 overflow-hidden rounded-lg bg-[#121217] p-2 ${status === 'idle' ? 'hidden' : ''}`}
      />
    </Panel>
  );
}
