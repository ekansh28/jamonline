import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { me, meLoaded } from '../session.ts';
import { api } from '../api.ts';
import { navigate, path } from '../router.ts';
import { Icon, type IconName } from './icons.tsx';
import { IconButton } from './button.tsx';
import { Avatar } from './avatar.tsx';
import { Toaster } from './toast.tsx';
import { theme, toggleTheme } from './theme.ts';

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: '/home', label: 'Home', icon: 'home' },
  { href: '/rooms', label: 'Rooms', icon: 'rooms' },
  { href: '/radar', label: 'Radar', icon: 'radar' },
  { href: '/bands', label: 'Bands', icon: 'band' },
  { href: '/recordings', label: 'Recordings', icon: 'waveform' },
];

/** The wordmark: two offset waveforms (two players, in time) + name. */
export function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <a href={href} class="wordmark" aria-label="Jamonline home">
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <rect x="0.75" y="0.75" width="20.5" height="20.5" rx="4" fill="none" stroke="currentColor" stroke-opacity="0.35" />
        <path d="M5 11h1.5M8 7.5v7M11 5v12M14 8v6M17 11h-.5" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" fill="none" />
      </svg>
      <span class="wordmark-text">Jamonline</span>
    </a>
  );
}

export async function logout() {
  try { await api.logout(); } catch { /* clear locally regardless */ }
  me.value = null;
  navigate('/');
}

function isActive(href: string, p: string) {
  return p === href || (href !== '/' && p.startsWith(href + '/')) || (href === '/rooms' && p.startsWith('/r/'));
}

/** Closes on outside click / Escape; returns focus to the toggle on Escape. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  // close on navigation
  const p = path.value;
  useEffect(() => setOpen(false), [p]);
  return { open, setOpen, root, btn };
}

function UserMenu() {
  const u = me.value!;
  const { open, setOpen, root, btn } = usePopover();
  return (
    <div class="usermenu" ref={root}>
      <button
        ref={btn}
        type="button"
        class="usermenu-btn"
        aria-expanded={open}
        aria-controls="usermenu-panel"
        aria-label={`Account menu for ${u.displayName}`}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={u.displayName} seed={u.id} size="sm" />
        <Icon name="chevron-down" size={16} />
      </button>
      {open && (
        <div class="popover usermenu-panel" id="usermenu-panel">
          <div class="usermenu-who">
            <strong class="truncate">{u.displayName}</strong>
            <span class="subtle text-sm truncate">{u.guest ? 'Profile on this browser' : '@' + u.handle}</span>
          </div>
          <ul class="plain menu-list">
            <li><a class="menu-item" href={'/u/' + u.handle}><Icon name="user" size={18} />Profile</a></li>
            <li><a class="menu-item" href="/settings"><Icon name="settings" size={18} />Settings</a></li>
            <li><a class="menu-item" href="/setup"><Icon name="sliders" size={18} />Audio setup</a></li>
            {u.guest && <li><a class="menu-item" href="/settings#keep"><Icon name="user" size={18} />Use on other devices</a></li>}
            <li class="menu-sep" role="separator" />
            <li><button type="button" class="menu-item" onClick={logout}><Icon name="logout" size={18} />{u.guest ? 'Sign out and forget me' : 'Log out'}</button></li>
          </ul>
        </div>
      )}
    </div>
  );
}

function MobileMenu() {
  const { open, setOpen, root, btn } = usePopover();
  const p = path.value;
  const u = me.value;
  return (
    <div class="mobilemenu" ref={root}>
      <button ref={btn} type="button" class="btn icon-btn btn-ghost btn-md" aria-expanded={open} aria-controls="mobilemenu-panel" aria-label="Menu" onClick={() => setOpen(!open)}>
        <Icon name={open ? 'close' : 'menu'} />
      </button>
      {open && (
        <nav class="popover mobilemenu-panel" id="mobilemenu-panel" aria-label="Primary">
          {u ? (
            <>
              <ul class="plain menu-list">
                {NAV.map((n) => (
                  <li key={n.href}>
                    <a class="menu-item" href={n.href} aria-current={isActive(n.href, p) ? 'page' : undefined}><Icon name={n.icon} size={18} />{n.label}</a>
                  </li>
                ))}
                <li class="menu-sep" role="separator" />
                <li><a class="menu-item" href={'/u/' + u.handle}><Icon name="user" size={18} />Profile</a></li>
                <li><a class="menu-item" href="/settings"><Icon name="settings" size={18} />Settings</a></li>
                <li><button type="button" class="menu-item" onClick={toggleTheme}><Icon name={theme.value === 'dark' ? 'sun' : 'moon'} size={18} />{theme.value === 'dark' ? 'Light theme' : 'Dark theme'}</button></li>
                <li><button type="button" class="menu-item" onClick={logout}><Icon name="logout" size={18} />{u.guest ? 'Sign out and forget me' : 'Log out'}</button></li>
              </ul>
            </>
          ) : (
            <ul class="plain menu-list">
              <li><a class="menu-item" href="/rooms"><Icon name="rooms" size={18} />Browse rooms</a></li>
              <li><a class="menu-item" href="/recordings"><Icon name="waveform" size={18} />Recordings</a></li>
              <li><button type="button" class="menu-item" onClick={toggleTheme}><Icon name={theme.value === 'dark' ? 'sun' : 'moon'} size={18} />{theme.value === 'dark' ? 'Light theme' : 'Dark theme'}</button></li>
              <li class="menu-sep" role="separator" />
              <li><a class="menu-item" href="/start">Get started</a></li>
              <li><a class="menu-item" href="/login">Log in</a></li>
            </ul>
          )}
        </nav>
      )}
    </div>
  );
}

export interface AppShellProps {
  children: ComponentChildren;
  /** Content width: default (1200px container), narrow (720px), form (520px) or full (edge to edge, e.g. studio). */
  width?: 'default' | 'narrow' | 'form' | 'full';
  /** Extra class on <main>. */
  class?: string;
}

/**
 * Page frame: skip link, compact top bar (wordmark, primary nav, theme toggle, user menu), <main>, Toaster.
 * Below 900px the nav collapses into a menu button.
 */
export function AppShell({ children, width = 'default', class: cls }: AppShellProps) {
  const p = path.value;
  const u = me.value;
  const loaded = meLoaded.value;
  return (
    <>
      <a class="skip-link btn btn-primary btn-sm" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header class="topbar">
        <div class="topbar-inner">
          <Wordmark href={u ? '/home' : '/'} />
          {u && (
            <nav class="topnav" aria-label="Primary">
              <ul class="plain">
                {NAV.map((n) => (
                  <li key={n.href}>
                    <a href={n.href} class="topnav-link" aria-current={isActive(n.href, p) ? 'page' : undefined}>{n.label}</a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <div class="topbar-end">
            <IconButton
              class="theme-toggle"
              icon={theme.value === 'dark' ? 'sun' : 'moon'}
              label={theme.value === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={toggleTheme}
            />
            {u ? <UserMenu /> : loaded && (
              <div class="topbar-auth">
                <a href="/login" class="btn btn-ghost btn-sm">Log in</a>
                <a href="/start" class="btn btn-primary btn-sm">Get started</a>
              </div>
            )}
            <MobileMenu />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} class={'main' + (cls ? ' ' + cls : '')}>
        {width === 'full' ? children : <div class={'container' + (width !== 'default' ? ' ' + width : '')}>{children}</div>}
      </main>
      <Toaster />
    </>
  );
}

/** Standard page heading row: title, optional description and actions. */
export function PageHeader({ title, description, actions, eyebrow }: { title: ComponentChildren; description?: ComponentChildren; actions?: ComponentChildren; eyebrow?: ComponentChildren }) {
  return (
    <div class="page-header">
      <div class="stack gap-1 grow">
        {eyebrow && <p class="caps">{eyebrow}</p>}
        <h1>{title}</h1>
        {description && <p class="muted page-desc">{description}</p>}
      </div>
      {actions && <div class="cluster page-actions">{actions}</div>}
    </div>
  );
}
