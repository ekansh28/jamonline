import { effect, signal } from '@preact/signals';

export type Theme = 'dark' | 'light';
const KEY = 'jam-theme';

function initial(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* storage disabled */ }
  return 'dark'; // studio default; light is opt-in
}

/** Current theme. Persisted in localStorage("jam-theme"), applied as <html data-theme>. */
export const theme = signal<Theme>(initial());

effect(() => {
  document.documentElement.dataset.theme = theme.value;
  try { localStorage.setItem(KEY, theme.value); } catch { /* ignore */ }
});

export const toggleTheme = () => { theme.value = theme.value === 'dark' ? 'light' : 'dark'; };
