import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { useSignalEffect } from '@preact/signals';
import { me, meLoaded } from '../session.ts';
import { navigate, path, query } from '../router.ts';

export interface AsyncState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
  /** Replace data locally (optimistic updates) without refetching. */
  set: (data: T) => void;
}

/** Load data once per `deps` change. Ignores stale responses. Pass `enabled=false` to defer (e.g. until logged in). */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = [], enabled = true): AsyncState<T> {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: enabled });
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const run = useCallback(() => {
    const id = ++seq.current;
    setState((s) => ({ data: s.data, loading: true }));
    fnRef.current().then(
      (data) => { if (id === seq.current) setState({ data, loading: false }); },
      (error) => { if (id === seq.current) setState({ error, loading: false }); },
    );
  }, []);

  useEffect(() => { if (enabled) run(); }, [...deps, enabled]);

  const set = useCallback((data: T) => setState({ data, loading: false }), []);
  return { data: state.data, error: state.error, loading: state.loading, reload: run, set };
}

/**
 * Pages that need a profile. Once the session check finishes and this browser has none,
 * send the visitor to /start?next=<current path> (pick a name, no sign-up). Returns the user (null while unknown).
 */
export function useRequireAuth() {
  useSignalEffect(() => {
    if (meLoaded.value && !me.value) {
      const here = path.peek() + (query.peek().toString() ? '?' + query.peek().toString() : '');
      navigate('/start?next=' + encodeURIComponent(here), true);
    }
  });
  return me.value;
}

/** Set document.title as "<title> · Jamonline". */
export function useTitle(title: string) {
  useEffect(() => { document.title = title ? title + ' · Jamonline' : 'Jamonline'; }, [title]);
}
