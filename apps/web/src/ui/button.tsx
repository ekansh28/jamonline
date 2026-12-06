import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { Icon, type IconName } from './icons.tsx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

type NativeButton = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'size'>;

export interface ButtonProps extends NativeButton {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. */
  icon?: IconName;
  /** Trailing icon (e.g. chevron, arrow). */
  iconEnd?: IconName;
  /** Shows a spinner, sets aria-busy and blocks clicks while keeping the label for screen readers. */
  loading?: boolean;
  /** Render as a link (<a href>) styled as a button. Router intercepts same-origin paths. */
  href?: string;
  /** Stretch to container width. */
  block?: boolean;
  children?: ComponentChildren;
}

const ICON_SIZE: Record<ButtonSize, number> = { sm: 16, md: 18, lg: 20 };

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

export function Button({
  variant = 'secondary', size = 'md', icon, iconEnd, loading, href, block, children,
  class: cls, type = 'button', disabled, ...rest
}: ButtonProps) {
  const className = cx('btn', 'btn-' + variant, 'btn-' + size, block && 'btn-block', loading && 'is-loading', cls as string);
  const inner = (
    <>
      {loading ? <span class="spinner" aria-hidden="true" /> : icon && <Icon name={icon} size={ICON_SIZE[size]} />}
      {children != null && <span class="btn-label">{children}</span>}
      {iconEnd && <Icon name={iconEnd} size={ICON_SIZE[size]} />}
    </>
  );
  if (href && !disabled) {
    return (
      <a class={className} href={href} {...(rest as any)}>
        {inner}
      </a>
    );
  }
  return (
    <button
      class={className}
      type={type}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      {...rest}
      onClick={loading ? (e) => e.preventDefault() : rest.onClick}
    >
      {inner}
    </button>
  );
}

export interface IconButtonProps extends Omit<NativeButton, 'aria-label' | 'children'> {
  /** Required accessible name; also shown as a native tooltip. */
  label: string;
  icon: IconName;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Toggle buttons (mute, solo, record arm): sets aria-pressed and the "on" style. */
  pressed?: boolean;
  /** Colour of the pressed state: accent (default), warn (solo), danger (record/mute). */
  tone?: 'accent' | 'warn' | 'danger';
  /** Hide the native title tooltip (e.g. when a visible label sits next to it). */
  noTooltip?: boolean;
}

export function IconButton({
  label, icon, variant = 'ghost', size = 'md', pressed, tone = 'accent', noTooltip, class: cls, type = 'button', ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      class={cx('btn', 'icon-btn', 'btn-' + variant, 'btn-' + size, pressed && 'is-on', pressed && 'tone-' + tone, cls as string)}
      aria-label={label}
      title={noTooltip ? undefined : label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      {...rest}
    >
      <Icon name={icon} size={ICON_SIZE[size]} />
    </button>
  );
}
