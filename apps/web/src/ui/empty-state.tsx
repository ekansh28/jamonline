import type { ComponentChildren } from 'preact';
import { Icon, type IconName } from './icons.tsx';
import { Button } from './button.tsx';
import { errorMessage } from './format.ts';

export interface EmptyStateProps {
  icon?: IconName;
  title: ComponentChildren;
  children?: ComponentChildren;
  /** Buttons / links. */
  actions?: ComponentChildren;
  /** compact = inside a panel; default = page section. */
  compact?: boolean;
  tone?: 'neutral' | 'error';
  class?: string;
}

export function EmptyState({ icon, title, children, actions, compact, tone = 'neutral', class: cls }: EmptyStateProps) {
  return (
    <div class={'empty' + (compact ? ' empty-compact' : '') + ' empty-' + tone + (cls ? ' ' + cls : '')}>
      {icon && <span class="empty-icon"><Icon name={icon} size={compact ? 20 : 24} /></span>}
      <h3 class="empty-title">{title}</h3>
      {children && <div class="empty-body">{children}</div>}
      {actions && <div class="empty-actions">{actions}</div>}
    </div>
  );
}

/** Standard "couldn't load" state with retry. */
export function ErrorState({ error, onRetry, what = 'this', compact }: { error: unknown; onRetry?: () => void; what?: string; compact?: boolean }) {
  return (
    <EmptyState
      icon="alert"
      tone="error"
      compact={compact}
      title={`Couldn't load ${what}`}
      actions={onRetry && <Button size="sm" icon="refresh" onClick={onRetry}>Try again</Button>}
    >
      <p>{errorMessage(error)}</p>
    </EmptyState>
  );
}

export interface AlertProps {
  tone?: 'info' | 'ok' | 'warn' | 'danger';
  title?: ComponentChildren;
  children?: ComponentChildren;
  /** role="alert" for messages that appear in response to an action. */
  live?: boolean;
  class?: string;
}

/** Inline notice inside forms and panels. */
export function Alert({ tone = 'info', title, children, live, class: cls }: AlertProps) {
  const icon: IconName = tone === 'ok' ? 'check' : tone === 'info' ? 'info' : 'alert';
  return (
    <div class={'alert alert-' + tone + (cls ? ' ' + cls : '')} role={live ? 'alert' : undefined}>
      <Icon name={icon} size={18} />
      <div class="alert-content">
        {title && <p class="alert-title">{title}</p>}
        {children && <div class="alert-body">{children}</div>}
      </div>
    </div>
  );
}

/** Loading skeleton rows (aria-hidden; pair with aria-busy on the container). */
export function Skeleton({ rows = 3, height = 56 }: { rows?: number; height?: number }) {
  return (
    <div class="stack gap-2" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => <div key={i} class="skeleton" style={{ height: height + 'px' }} />)}
    </div>
  );
}
