import type { StoredRoute } from './state.ts';

const STREAM_CLOSE_DELAY = '30s';
export const DEPLOYMENT_HEADER = 'X-OxCloud-Deployment';

function handlers(route: StoredRoute) {
  if (route.stopped || !route.instanceName) {
    return [
      {
        handler: 'static_response',
        status_code: 503,
        headers: { 'Content-Type': ['text/plain; charset=utf-8'] },
        body: 'Aplicação parada.',
      },
    ];
  }
  return [
    {
      handler: 'headers',
      response: { deferred: true, set: { [DEPLOYMENT_HEADER]: [route.deploymentId] } },
    },
    {
      handler: 'reverse_proxy',
      upstreams: [{ dial: `${route.instanceName}:${route.port}` }],
      stream_close_delay: STREAM_CLOSE_DELAY,
    },
  ];
}

const fallback = {
  handle: [
    {
      handler: 'static_response',
      status_code: 404,
      headers: { 'Content-Type': ['text/plain; charset=utf-8'] },
      body: 'Nenhuma aplicação neste endereço.',
    },
  ],
};

/** The whole proxy configuration is derived from the stored routes. */
export function renderCaddyConfig(routes: Record<string, StoredRoute>, loopbackPorts: number[]) {
  const list = Object.values(routes);
  const server = (listen: string, serverRoutes: unknown[]) => ({
    listen: [listen],
    automatic_https: { disable: true },
    logs: { default_logger_name: 'oxc' },
    routes: serverRoutes,
  });
  const servers: Record<string, unknown> = {
    main: server(':80', [
      ...list
        .filter((route) => route.hosts.length > 0)
        .map((route) => ({
          match: [{ host: route.hosts }],
          handle: handlers(route),
          terminal: true,
        })),
      fallback,
    ]),
  };
  for (const port of loopbackPorts) {
    const route = list.find((candidate) => candidate.loopbackPort === port);
    servers[`p${port}`] = server(`:${port}`, route ? [{ handle: handlers(route) }] : [fallback]);
  }
  return {
    // The admin endpoint stays on the container's own loopback, out of reach of applications.
    admin: { listen: 'localhost:2019' },
    logging: {
      logs: {
        default: { level: 'WARN', exclude: ['http.log.access'] },
        access: {
          writer: { output: 'stdout' },
          encoder: { format: 'json' },
          include: ['http.log.access'],
        },
      },
    },
    apps: { http: { grace_period: '10s', servers } },
  };
}
