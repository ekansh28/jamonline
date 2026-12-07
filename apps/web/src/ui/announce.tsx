// Screen-reader announcements for things that change without the user doing anything
// (someone joined, the metronome started). Visually hidden polite live region.
import { signal } from '@preact/signals';

const message = signal('');
let flip = false;

/** Queue a polite announcement. Repeating the same text is still read out. */
export function announce(text: string) {
  flip = !flip;
  message.value = text + (flip ? '​' : '');
}

export function Announcer() {
  return <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">{message.value}</div>;
}
