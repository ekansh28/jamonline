export interface AvatarProps {
  name: string;
  /** Stable seed for the tint (user id or handle); defaults to name. */
  seed?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  /** Optional hex colour override (e.g. a peer's channel colour). */
  color?: string;
  /** Presence/status ring: "live" shows the accent ring. */
  status?: 'live' | null;
  class?: string;
}

export function initials(name: string): string {
  const parts = name.trim().split(/[\s_\-.]+/).filter(Boolean);
  if (!parts.length) return '?';
  const a = parts[0][0] ?? '';
  const b = parts.length > 1 ? parts[parts.length - 1][0] : parts[0][1] ?? '';
  return (a + b).toUpperCase();
}

function hue(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return Math.abs(h) % 360;
}

/** Initials avatar. No external images, ever. Decorative: pair with a visible name. */
export function Avatar({ name, seed, size = 'md', color, status, class: cls }: AvatarProps) {
  const style = color ? { '--av-c': color } : { '--av-h': hue(seed ?? name) };
  return (
    <span class={'avatar avatar-' + size + (color ? ' has-color' : '') + (status ? ' is-' + status : '') + (cls ? ' ' + cls : '')} style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
