'use client';

import type { Role } from '@oxcloud/contracts/states';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { EnvironmentDetail, ProjectApp } from './types';

export interface Project {
  id: string;
  name: string;
  apps: number;
  environments: number;
  people: { name: string; role: Role }[];
}

export const useProjects = (workspaceId: string) =>
  useQuery({
    queryKey: ['projects', workspaceId],
    queryFn: () => api<{ items: Project[]; canCreate: boolean }>(`/v1/workspaces/${workspaceId}/projects`),
  });

export interface ProjectApps {
  project: { id: string; name: string; workspaceId: string };
  items: ProjectApp[];
  canCreate: boolean;
}

export const projectAppsQuery = (projectId: string) => ({
  queryKey: ['project-apps', projectId],
  queryFn: () => api<ProjectApps>(`/v1/projects/${projectId}/apps`),
  refetchInterval: 5000,
});

export const useProjectApps = (projectId: string) => useQuery(projectAppsQuery(projectId));

export const useAllApps = (projects: Project[]) =>
  useQueries({ queries: projects.map((project) => projectAppsQuery(project.id)) });

const IN_PROGRESS = ['queued', 'fetching', 'building', 'starting', 'checking', 'promoting'];

/** Polls faster while something is changing. */
export const useEnvironment = (environmentId: string) =>
  useQuery({
    queryKey: ['environment', environmentId],
    queryFn: () => api<EnvironmentDetail>(`/v1/environments/${environmentId}`),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 5000;
      const moving =
        IN_PROGRESS.includes(data.latestDeployment?.status ?? '') ||
        data.observedState === 'restarting' ||
        data.desiredState !== (data.observedState === 'stopped' ? 'stopped' : 'running');
      return moving ? 1500 : 5000;
    },
  });
