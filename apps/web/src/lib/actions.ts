'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useToast } from '@/components/ui';
import { ApiError, api, idempotencyKey } from './api';

/** Runs one asynchronous command at a time and refreshes what it may have changed. */
export function useCommand() {
  const toast = useToast();
  const queries = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const run = useCallback(
    async <T>(
      name: string,
      path: string,
      options: { body?: unknown; method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; accepted?: string } = {},
    ): Promise<T | null> => {
      setBusy(name);
      try {
        const result = await api<T>(path, {
          method: options.method ?? 'POST',
          headers: idempotencyKey(),
          body: options.body,
        });
        if (options.accepted) toast(options.accepted);
        await queries.invalidateQueries();
        return result;
      } catch (error) {
        toast(error instanceof ApiError ? error.message : 'Não foi possível concluir o pedido.', 'danger');
        return null;
      } finally {
        setBusy(null);
      }
    },
    [queries, toast],
  );

  return { busy, run };
}
