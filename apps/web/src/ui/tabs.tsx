import type { ComponentChildren } from 'preact';
import { useId, useRef } from 'preact/hooks';
import { Icon, type IconName } from './icons.tsx';

export interface TabItem { id: string; label: string; icon?: IconName; /** e.g. a count */ meta?: string | number }

export interface TabsProps {
  /** Accessible name of the tab list. */
  label: string;
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Content of the active tab; rendered inside role="tabpanel". Omit to render panels yourself. */
  children?: ComponentChildren;
  /** 'line' (default, page sections) or 'segmented' (compact toggles inside panels). */
  variant?: 'line' | 'segmented';
  class?: string;
}

/**
 * WAI-ARIA tabs with automatic activation: Left/Right (and Home/End) move focus and select,
 * only the active tab is in the tab order.
 */
export function Tabs({ label, items, value, onChange, children, variant = 'line', class: cls }: TabsProps) {
  const base = 't' + useId();
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.id === value);
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = items.length - 1;
    if (n < 0) return;
    e.preventDefault();
    onChange(items[n].id);
    list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[n]?.focus();
  };
  return (
    <div class={'tabs tabs-' + variant + (cls ? ' ' + cls : '')}>
      <div class="tab-list" role="tablist" aria-label={label} ref={list} onKeyDown={onKeyDown}>
        {items.map((t) => {
          const on = t.id === value;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={base + '-' + t.id}
              aria-selected={on}
              aria-controls={children !== undefined ? base + '-panel' : undefined}
              tabIndex={on ? 0 : -1}
              class={'tab' + (on ? ' is-active' : '')}
              onClick={() => onChange(t.id)}
            >
              {t.icon && <Icon name={t.icon} size={16} />}
              <span>{t.label}</span>
              {t.meta !== undefined && <span class="tab-meta">{t.meta}</span>}
            </button>
          );
        })}
      </div>
      {children !== undefined && (
        <div class="tab-panel" role="tabpanel" id={base + '-panel'} aria-labelledby={base + '-' + value} tabIndex={0}>
          {children}
        </div>
      )}
    </div>
  );
}
