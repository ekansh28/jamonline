import { lazy, Suspense } from 'preact/compat';
import type { ComponentType } from 'preact';
import { path, match } from './router.ts';

// Every page is its own chunk. The studio (audio engine, worklets) never loads on marketing pages.
type Page = ComponentType<{ params: Record<string, string> }>;
const routes: [string, Page][] = [
  ['/', lazy(() => import('./pages/landing.tsx'))],
  ['/login', lazy(() => import('./pages/auth.tsx'))],
  ['/signup', lazy(() => import('./pages/start.tsx'))],
  ['/start', lazy(() => import('./pages/start.tsx'))],
  ['/home', lazy(() => import('./pages/dashboard.tsx'))],
  ['/rooms', lazy(() => import('./pages/rooms.tsx'))],
  ['/rooms/new', lazy(() => import('./pages/create-room.tsx'))],
  ['/radar', lazy(() => import('./pages/radar.tsx'))],
  ['/u/:handle', lazy(() => import('./pages/profile.tsx'))],
  ['/bands', lazy(() => import('./pages/bands.tsx'))],
  ['/recordings', lazy(() => import('./pages/recordings.tsx'))],
  ['/settings', lazy(() => import('./pages/settings.tsx'))],
  ['/setup', lazy(() => import('./studio/setup-wizard.tsx'))],
  ['/diagnostics', lazy(() => import('./studio/diagnostics.tsx'))],
  ['/r/:id', lazy(() => import('./studio/studio.tsx'))],
  ['/i/:code', lazy(() => import('./pages/invite.tsx'))],
];
const NotFound = lazy(() => import('./pages/not-found.tsx'));

export function App() {
  const p = path.value;
  let Comp: Page = NotFound;
  let params: Record<string, string> = {};
  for (const [pattern, C] of routes) {
    const m = match(pattern, p);
    if (m) { Comp = C; params = m; break; }
  }
  return (
    <Suspense fallback={<div class="page-loading" aria-busy="true" />}>
      <Comp params={params} />
    </Suspense>
  );
}
