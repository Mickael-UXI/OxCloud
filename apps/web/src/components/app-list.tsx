import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { formatRelative, sourceLabel } from '@/lib/format';
import type { ProjectApp } from '@/lib/types';
import { GlowCard } from './fx/glow-card';
import { appTypeLabel, environmentLabel, StatusBadge } from './status';

export interface AppRow extends ProjectApp {
  projectName?: string;
}

/** One line per environment: what is live, whether it is healthy and when it changed. */
export function AppList({ apps }: { apps: AppRow[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {apps.flatMap((app) =>
        app.environments.map((environment) => (
          <li key={environment.id} className="page-enter">
            <GlowCard className="grid gap-2 p-4 md:grid-cols-[1.3fr_1fr_1.2fr_auto] md:items-center">
              <div className="min-w-0">
                <Link
                  href={`/ambientes/${environment.id}`}
                  className="font-medium no-underline hover:underline"
                >
                  {app.name}
                </Link>
                <p className="truncate text-[0.8125rem] text-muted">
                  {appTypeLabel[app.type]}, {environmentLabel[environment.name]}
                  {app.projectName ? ` em ${app.projectName}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge state={environment.observedState} />
                {environment.latestStatus &&
                !['succeeded', 'superseded'].includes(environment.latestStatus) ? (
                  <StatusBadge state={environment.latestStatus} />
                ) : null}
              </div>
              <div className="min-w-0 text-[0.8125rem]">
                <p className="truncate">
                  {environment.activeRelease
                    ? `No ar: #${environment.activeRelease.number}, ${sourceLabel(environment.activeRelease.source)}`
                    : 'Nada publicado ainda'}
                </p>
                <p className="text-muted">Última mudança {formatRelative(environment.changedAt)}</p>
              </div>
              {environment.urls.host && environment.activeRelease ? (
                <a href={environment.urls.host} target="_blank" rel="noreferrer" className="btn btn-small">
                  <ExternalLink size={14} aria-hidden /> Abrir
                </a>
              ) : (
                <span />
              )}
            </GlowCard>
          </li>
        )),
      )}
    </ul>
  );
}
