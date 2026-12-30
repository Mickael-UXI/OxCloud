'use client';

import { useEffect, useState } from 'react';

const TYPING_PAUSE_MS = 500;

/** The value once it stops changing, so typing does not send one request per letter. */
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
