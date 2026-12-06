import type { JSX } from 'preact';

/**
 * Jamonline icon set. Drawn on a 20x20 grid, 1.5px stroke, round caps/joins, no fills
 * (except tiny solid details such as the record dot). Icons inherit currentColor.
 * Decorative by default (aria-hidden). Pass `label` to make an icon meaningful on its own.
 */
const P: Record<string, JSX.Element> = {
  mic: <><rect x="7.25" y="2.75" width="5.5" height="9" rx="2.75" /><path d="M4.75 9.5a5.25 5.25 0 0 0 10.5 0M10 14.75v2.5M7 17.25h6" /></>,
  headphones: <><path d="M3.75 13v-2.5a6.25 6.25 0 0 1 12.5 0V13" /><rect x="3" y="11.75" width="3.5" height="5" rx="1.25" /><rect x="13.5" y="11.75" width="3.5" height="5" rx="1.25" /></>,
  speaker: <><path d="M3.25 7.75h2.5l4-3.25v11l-4-3.25h-2.5z" /><path d="M12.75 7.25a3.5 3.5 0 0 1 0 5.5M14.75 5a6.5 6.5 0 0 1 0 10" /></>,
  guitar: <><path d="M12.25 7.75l4-4M14.75 2.75l2.5 2.5" /><path d="M9.6 7.9c-1-1-2.75-.85-3.6.45-.35.55-.9.9-1.55 1-1.5.25-2.35 1.95-1.6 3.3.4.75.4 1.65-.05 2.35-.7 1.05.4 2.6 1.6 2.25.8-.25 1.7-.1 2.35.45 1.15.95 2.95.55 3.55-.85.25-.6.75-1.05 1.35-1.25 1.45-.5 1.95-2.3.95-3.4" /><circle cx="9" cy="11" r="1.25" /></>,
  keys: <><rect x="2.75" y="4.75" width="14.5" height="10.5" rx="1" /><path d="M6.25 4.75v10.5M10 4.75v10.5M13.75 4.75v10.5" /><path d="M5.25 4.75v5.5h2V4.75M9 4.75v5.5h2V4.75M12.75 4.75v5.5h2V4.75" /></>,
  drum: <><ellipse cx="10" cy="7.5" rx="6.75" ry="2.5" /><path d="M3.25 7.5v5.25c0 1.4 3 2.5 6.75 2.5s6.75-1.1 6.75-2.5V7.5" /><path d="M6.5 9.75v5M13.5 9.75v5M12 2.5 8.75 6.5M15.5 3l-3.75 3.75" /></>,
  waveform: <path d="M2.75 10h1.5M6.25 7v6M9 4v12M11.75 6.5v7M14.5 8.25v3.5M17.25 10h-.5" />,
  metronome: <><path d="M7.25 3.25h5.5l3 13.5H4.25z" /><path d="M5.25 12.75h9.5M10 12.75 14.25 5" /></>,
  record: <><circle cx="10" cy="10" r="6.75" /><circle cx="10" cy="10" r="3.25" fill="currentColor" stroke="none" /></>,
  play: <path d="M6.25 4.25v11.5l9-5.75z" />,
  pause: <path d="M6.75 4.75v10.5M13.25 4.75v10.5" />,
  stop: <rect x="5" y="5" width="10" height="10" rx="1" />,
  users: <><circle cx="7.5" cy="7" r="2.75" /><path d="M2.75 16.25c.5-2.6 2.4-4.25 4.75-4.25s4.25 1.65 4.75 4.25" /><path d="M12.75 4.4a2.75 2.75 0 0 1 0 5.2M14.5 12.25c1.4.55 2.4 1.95 2.75 4" /></>,
  user: <><circle cx="10" cy="7" r="3.25" /><path d="M4.25 16.75c.6-3 2.95-4.75 5.75-4.75s5.15 1.75 5.75 4.75" /></>,
  chat: <path d="M3.25 5.25a1.5 1.5 0 0 1 1.5-1.5h10.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H8.5l-3.75 2.75v-2.75H4.75a1.5 1.5 0 0 1-1.5-1.5z" />,
  settings: <><path d="M3.25 6h7.5M14.75 6h2M3.25 14h2M9.25 14h7.5" /><circle cx="12.75" cy="6" r="2" /><circle cx="7.25" cy="14" r="2" /></>,
  signal: <path d="M3.75 16.25v-2.5M7.75 16.25v-5M11.75 16.25v-8M15.75 16.25V3.75" />,
  network: <><circle cx="10" cy="4.5" r="1.75" /><circle cx="4.5" cy="15.5" r="1.75" /><circle cx="15.5" cy="15.5" r="1.75" /><path d="M9.2 6.05 5.3 13.95M10.8 6.05l3.9 7.9M6.25 15.5h7.5" /></>,
  lock: <><rect x="4.25" y="8.75" width="11.5" height="8" rx="1.25" /><path d="M6.75 8.75V6.5a3.25 3.25 0 0 1 6.5 0v2.25M10 12v1.75" /></>,
  unlock: <><rect x="4.25" y="8.75" width="11.5" height="8" rx="1.25" /><path d="M6.75 8.75V6.5a3.25 3.25 0 0 1 6.2-1.4M10 12v1.75" /></>,
  link: <path d="M8.5 11.5a3 3 0 0 0 4.25 0l2.5-2.5a3 3 0 0 0-4.25-4.25l-.75.75M11.5 8.5a3 3 0 0 0-4.25 0l-2.5 2.5a3 3 0 0 0 4.25 4.25l.75-.75" />,
  search: <><circle cx="8.75" cy="8.75" r="5" /><path d="m12.5 12.5 4.25 4.25" /></>,
  plus: <path d="M10 4v12M4 10h12" />,
  minus: <path d="M4 10h12" />,
  close: <path d="m5 5 10 10M15 5 5 15" />,
  'chevron-down': <path d="m5.5 8 4.5 4.5L14.5 8" />,
  'chevron-up': <path d="M5.5 12 10 7.5l4.5 4.5" />,
  'chevron-right': <path d="M8 5.5l4.5 4.5L8 14.5" />,
  'chevron-left': <path d="M12 5.5 7.5 10l4.5 4.5" />,
  'arrow-right': <path d="M3.75 10h12M11.75 6l4 4-4 4" />,
  check: <path d="m4.25 10.5 3.5 3.5 8-8.25" />,
  alert: <><path d="M10 3.25 2.75 16.25h14.5z" /><path d="M10 8.25v3.75M10 14.25v.01" /></>,
  info: <><circle cx="10" cy="10" r="6.75" /><path d="M10 9.25v4.5M10 6.5v.01" /></>,
  radar: <><circle cx="10" cy="10" r="6.75" /><circle cx="10" cy="10" r="3.5" /><path d="M10 10l4.75-4.75" /><circle cx="13" cy="12.75" r=".9" fill="currentColor" stroke="none" /></>,
  calendar: <><rect x="3.25" y="4.25" width="13.5" height="12.5" rx="1.25" /><path d="M3.25 8.25h13.5M7 2.75v3M13 2.75v3" /></>,
  clock: <><circle cx="10" cy="10" r="6.75" /><path d="M10 6.25V10l2.5 1.75" /></>,
  video: <><rect x="2.75" y="5.25" width="10.5" height="9.5" rx="1.25" /><path d="m13.25 8.75 4-2.5v7.5l-4-2.5" /></>,
  'video-off': <><path d="M8 5.25h4a1.25 1.25 0 0 1 1.25 1.25v4M13.25 13.5a1.25 1.25 0 0 1-1.25 1.25H4a1.25 1.25 0 0 1-1.25-1.25v-7A1.25 1.25 0 0 1 4 5.25" /><path d="m13.25 8.75 4-2.5v7.5l-2-1.25M2.75 2.75l14.5 14.5" /></>,
  mute: <><path d="M3.25 7.75h2.5l4-3.25v11l-4-3.25h-2.5z" /><path d="m12.75 8 4 4M16.75 8l-4 4" /></>,
  solo: <><rect x="3.25" y="3.25" width="13.5" height="13.5" rx="1.5" /><path d="M12.25 7.25c-.4-.8-1.2-1.25-2.25-1.25-1.35 0-2.25.75-2.25 1.8 0 2.45 4.6 1.45 4.6 4.1 0 1.15-1 1.95-2.4 1.95-1.15 0-2-.5-2.45-1.35" /></>,
  logout: <><path d="M8.25 3.25h-3.5a1.5 1.5 0 0 0-1.5 1.5v10.5a1.5 1.5 0 0 0 1.5 1.5h3.5" /><path d="M8.75 10h8M13.75 6.5 17.25 10l-3.5 3.5" /></>,
  menu: <path d="M3.25 5.5h13.5M3.25 10h13.5M3.25 14.5h13.5" />,
  sun: <><circle cx="10" cy="10" r="3.25" /><path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M4.7 15.3l1.25-1.25M14.05 5.95l1.25-1.25" /></>,
  moon: <path d="M15.75 12.5A6.75 6.75 0 0 1 7.5 4.25a6.75 6.75 0 1 0 8.25 8.25" />,
  home: <><path d="M3.25 9 10 3.25 16.75 9" /><path d="M5 7.75v8.5h10v-8.5M8.25 16.25v-4.5h3.5v4.5" /></>,
  rooms: <><rect x="3.25" y="3.25" width="5.75" height="5.75" rx="1" /><rect x="11" y="3.25" width="5.75" height="5.75" rx="1" /><rect x="3.25" y="11" width="5.75" height="5.75" rx="1" /><rect x="11" y="11" width="5.75" height="5.75" rx="1" /></>,
  band: <><circle cx="10" cy="6" r="2.25" /><circle cx="4.75" cy="8" r="1.75" /><circle cx="15.25" cy="8" r="1.75" /><path d="M6.25 16.25c.25-2.5 1.75-4 3.75-4s3.5 1.5 3.75 4M2.5 15c.15-1.65 1-2.75 2.25-2.9M17.5 15c-.15-1.65-1-2.75-2.25-2.9" /></>,
  folder: <path d="M2.75 5.25a1 1 0 0 1 1-1h3.9l1.6 1.75h7a1 1 0 0 1 1 1v8.75a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1z" />,
  download: <path d="M10 3.25v9.5M6.25 9 10 12.75 13.75 9M3.75 16.25h12.5" />,
  trash: <><path d="M3.75 5.75h12.5M8 5.75V3.75h4v2M5.25 5.75l.75 10.5h8l.75-10.5" /><path d="M8.5 8.75v4.5M11.5 8.75v4.5" /></>,
  edit: <><path d="M12.75 3.75l3.5 3.5-8.5 8.5-4.25.75.75-4.25z" /><path d="M11 5.5 14.5 9" /></>,
  copy: <><rect x="7" y="7" width="9.75" height="9.75" rx="1.25" /><path d="M13 7V4.25A1 1 0 0 0 12 3.25H4.25a1 1 0 0 0-1 1V12a1 1 0 0 0 1 1H7" /></>,
  globe: <><circle cx="10" cy="10" r="6.75" /><path d="M3.25 10h13.5M10 3.25c1.9 1.9 2.75 4.15 2.75 6.75S11.9 14.85 10 16.75C8.1 14.85 7.25 12.6 7.25 10S8.1 5.15 10 3.25" /></>,
  marker: <path d="M5.25 16.75V3.25h9l-2 3.5 2 3.5h-9" />,
  sliders: <><path d="M5 3.25v13.5M10 3.25v13.5M15 3.25v13.5" /><rect x="3.25" y="10.5" width="3.5" height="2.5" rx=".5" fill="var(--surface-1, #000)" /><rect x="8.25" y="5.5" width="3.5" height="2.5" rx=".5" fill="var(--surface-1, #000)" /><rect x="13.25" y="12" width="3.5" height="2.5" rx=".5" fill="var(--surface-1, #000)" /></>,
  'user-plus': <><circle cx="8" cy="7" r="3" /><path d="M2.75 16.75c.55-2.85 2.6-4.5 5.25-4.5 1.3 0 2.45.4 3.35 1.15M15 10.5v5M12.5 13h5" /></>,
  refresh: <path d="M16.25 10a6.25 6.25 0 1 1-1.85-4.45M16.25 3.5v3.25H13" />,
  'external': <path d="M11.25 3.75h5v5M16.25 3.75 9.5 10.5M14.25 11.75v3.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1h3.5" />,
};

export type IconName =
  | 'mic' | 'headphones' | 'speaker' | 'guitar' | 'keys' | 'drum' | 'waveform' | 'metronome'
  | 'record' | 'play' | 'pause' | 'stop' | 'users' | 'user' | 'chat' | 'settings' | 'signal' | 'network'
  | 'lock' | 'unlock' | 'link' | 'search' | 'plus' | 'minus' | 'close'
  | 'chevron-down' | 'chevron-up' | 'chevron-right' | 'chevron-left' | 'arrow-right'
  | 'check' | 'alert' | 'info' | 'radar' | 'calendar' | 'clock' | 'video' | 'video-off' | 'mute' | 'solo'
  | 'logout' | 'menu' | 'sun' | 'moon' | 'home' | 'rooms' | 'band' | 'folder' | 'download' | 'trash'
  | 'edit' | 'copy' | 'globe' | 'marker' | 'sliders' | 'user-plus' | 'external' | 'refresh';

export const ICON_NAMES = Object.keys(P) as IconName[];

export interface IconProps {
  name: IconName;
  /** Pixel size; the 20px grid scales cleanly to 16 and 24. */
  size?: number;
  /** Accessible name. Omit for decorative icons next to visible text. */
  label?: string;
  class?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 20, label, class: cls, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg
      class={cls ? 'icon ' + cls : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined}
      aria-label={label}
      focusable="false"
    >
      {P[name]}
    </svg>
  );
}

/** Instrument -> icon mapping for profiles, channel strips and room cards. */
export function instrumentIcon(instrument: string | null | undefined): IconName {
  switch (instrument) {
    case 'vocals': return 'mic';
    case 'electric-guitar': case 'acoustic-guitar': case 'bass': case 'violin': case 'cello': return 'guitar';
    case 'drums': case 'percussion': return 'drum';
    case 'keys': case 'synth': return 'keys';
    case 'dj': return 'headphones';
    default: return 'waveform';
  }
}
