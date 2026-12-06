import { signal } from '@preact/signals';
import { Icon, type IconName } from './icons.tsx';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';
export interface Toast { id: number; kind: ToastKind; message: string; action?: { label: string; run: () => void } }

/** The queue. Newest last. At most 4 are shown. */
export const toasts = signal<Toast[]>([]);
let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export interface ToastOptions {
  kind?: ToastKind;
  /** ms before auto-dismiss; 0 = sticky. Default 5000, errors 8000. */
  timeout?: number;
  action?: { label: string; run: () => void };
}

/** Show a toast. Returns its id (for dismissToast). Errors are announced assertively. */
export function toast(message: string, opts: ToastOptions = {}): number {
  const kind = opts.kind ?? 'info';
  const id = nextId++;
  toasts.value = [...toasts.value, { id, kind, message, action: opts.action }].slice(-4);
  const timeout = opts.timeout ?? (kind === 'error' ? 8000 : 5000);
  if (timeout > 0) timers.set(id, setTimeout(() => dismissToast(id), timeout));
  return id;
}
toast.success = (m: string, o?: Omit<ToastOptions, 'kind'>) => toast(m, { ...o, kind: 'success' });
toast.error = (m: string, o?: Omit<ToastOptions, 'kind'>) => toast(m, { ...o, kind: 'error' });
toast.warning = (m: string, o?: Omit<ToastOptions, 'kind'>) => toast(m, { ...o, kind: 'warning' });

export function dismissToast(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

const ICON: Record<ToastKind, IconName> = { info: 'info', success: 'check', warning: 'alert', error: 'alert' };

/** Mount once per screen (AppShell does it; full-screen views like the studio should mount their own). */
export function Toaster() {
  const list = toasts.value;
  return (
    <div class="toaster">
      {/* Two live regions so errors interrupt and the rest wait politely. */}
      <div role="status" aria-live="polite" class="toaster-stack">
        {list.filter((t) => t.kind !== 'error').map((t) => <ToastItem key={t.id} t={t} />)}
      </div>
      <div role="alert" aria-live="assertive" class="toaster-stack">
        {list.filter((t) => t.kind === 'error').map((t) => <ToastItem key={t.id} t={t} />)}
      </div>
    </div>
  );
}

function ToastItem({ t }: { t: Toast }) {
  return (
    <div class={'toast toast-' + t.kind}>
      <Icon name={ICON[t.kind]} size={18} />
      <p class="toast-msg">{t.message}</p>
      {t.action && (
        <button type="button" class="toast-action" onClick={() => { t.action!.run(); dismissToast(t.id); }}>{t.action.label}</button>
      )}
      <button type="button" class="toast-close" aria-label="Dismiss notification" onClick={() => dismissToast(t.id)}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
