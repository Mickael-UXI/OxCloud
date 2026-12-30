import { afterEach, describe, expect, it, vi } from 'vitest';

// Loaded by a path the type checker does not follow: the framework types behind the
// configuration would change the type of process.env for every other test.
const CONFIG = '../../apps/web/next.config.ts';

interface PanelConfig {
  redirects?: () => Promise<unknown[]>;
}

/** The redirects of the panel as they are computed for a configured address. */
async function redirectsFor(panel: string) {
  vi.resetModules();
  vi.stubEnv('PANEL_URL', panel);
  const { default: config } = (await import(CONFIG)) as { default: PanelConfig };
  return (await config.redirects?.()) ?? [];
}

afterEach(() => vi.unstubAllEnvs());

describe('endereço do painel', () => {
  it('leva quem abre por 127.0.0.1 ao endereço que a API aceita', async () => {
    expect(await redirectsFor('http://localhost:3000')).toEqual([
      {
        source: '/:path*',
        has: [{ type: 'host', value: '127.0.0.1' }],
        destination: 'http://localhost:3000/:path*',
        permanent: false,
      },
    ]);
  });

  it('não redireciona uma instalação com domínio próprio', async () => {
    expect(await redirectsFor('https://painel.exemplo.com.br')).toEqual([]);
  });
});
