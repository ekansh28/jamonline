# Jamonline design system

Jamonline should feel like a well-made piece of studio equipment: calm, dense where it has to be, honest about what it's measuring. The identity is graphite surfaces, one cobalt accent and monospaced readouts. It avoids gloss.

Source of truth: `apps/web/src/styles/tokens.css` (tokens), `base.css` (reset, type, utilities), `components.css` (primitives), `pages.css` (shell and page layouts), and `apps/web/src/ui/*` (components).

## Principles

1. **Signal over decoration.** Colour has a job: the accent marks focus, selection and the primary action, and the semantic colours carry levels and latency. Everything else is graphite.
2. **Be honest.** Show measured numbers with units and a text grade. Never show invented stats, counts or testimonials. Empty, loading and error states are real states, so design them.
3. **Never use colour alone.** Latency badges pair colour with a number, a word and a bar glyph. Meters sit next to text status where clipping matters.
4. **Quiet motion.** Use 60-260 ms transitions only for state changes such as hover, open and toast. Nothing loops except loading indicators, and `prefers-reduced-motion` removes it all.
5. **The audio thread comes first.** Controls write to the DOM directly and never re-render the console. A busy UI must never cause an audio dropout.
6. **Keyboard first.** Every control is reachable and operable by keyboard, with a visible focus ring.

## Tokens

| Group | Tokens | Notes |
|---|---|---|
| Surfaces | `--surface-0` app bg, `-1` panels, `-2` controls, `-3` hover, `-4` pressed, `--surface-inset` wells | Dark: #0c0d0f to #2b2f35. Light theme under `[data-theme="light"]` |
| Lines | `--line-1` hairline, `--line-2` component border, `--line-3` strong | Borders carry elevation; shadows only on floating layers (`--shadow-pop`) |
| Text | `--text-1` 15.9:1, `--text-2` 9.4:1, `--text-3` 5.6:1, `--text-disabled`, `--text-on-accent` | All AA on surface-1 in both themes |
| Accent | `--accent`, `-hover`, `-press`, `--accent-text` (links), `--accent-tint`, `--accent-line` | Cobalt #8fa2ff dark / #3a4fd0 light |
| Semantic | `--ok`, `--warn`, `--danger` (+ `-text`, `-tint`), `--danger-solid` | |
| Levels | `--level-ok` < -18 dBFS, `--level-hot` -18 to -6, `--level-clip` > -6, `--level-off` | Meter only |
| Latency | `--lat-excellent` <= 20 ms, `--lat-good` 20-35, `--lat-noticeable` 35-50, `--lat-difficult` > 50, `--lat-unknown` | One-way, mouth to ear |
| Type | `--font-sans` (Inter, then system-ui), `--font-mono` (ui-monospace, SF Mono, JetBrains Mono...) | No webfonts are downloaded (CSP `'self'`) |
| Type scale | `--fs-2xs` 11, `xs` 12, `sm` 13, `md` 14 (UI default), `lg` 16, `xl` 19, `2xl` 24, `3xl` 32, `4xl` 44 | |
| Spacing | `--s-1` 4px to `--s-20` 80px (4px base) | |
| Radii | `--r-1` 2px, `--r-2` 4px (controls), `--r-3` 6px (cards, dialogs), `--r-round` (avatars and dots only) | |
| Controls | `--h-sm` 28, `--h-md` 34, `--h-lg` 42; coarse pointers get min 40px | |
| Focus | `--focus-outline` 2px accent, offset 2px | `:focus-visible` only |
| Motion | `--dur-instant` 60, `-fast` 120, `-base` 180, `-slow` 260; `--ease-out`, `--ease-in-out` | |
| Layout | `--shell-h` 52, `--w-content` 1200, `--w-narrow` 720, `--w-form` 520, `--gutter` 24 (16 on phones) | |

## Typography

- UI text is 14px with 1.55 line height. Long-form landing copy is 16px. Headings are semibold with slightly negative tracking and balanced wrapping.
- **Every number that changes is set in mono with tabular figures** (`.mono` / `.tnum`): dB, ms, BPM, durations, sizes and counts. This stops readouts from jittering.
- Use `.caps` (11px, uppercase, tracked, `--text-3`) for micro-labels on meters, panels and metadata keys. Don't use it for sentences.
- Write in sentence case. Use no exclamation marks and no emoji.

## Components (`src/ui`)

| Component | API (props) | Accessibility |
|---|---|---|
| `Icon` | `name: IconName`, `size=20`, `label?`, `strokeWidth=1.5` | Decorative (`aria-hidden`) unless `label` is given. Drawn on a 20px grid with 1.5px strokes |
| `Button` | `variant: primary\|secondary\|ghost\|danger`, `size: sm\|md\|lg`, `icon`, `iconEnd`, `loading`, `href`, `block`, plus native button props | `href` renders an `<a>`. `loading` sets `aria-busy` and blocks clicks |
| `IconButton` | `label` (required), `icon`, `variant=ghost`, `size`, `pressed?`, `tone: accent\|warn\|danger` | `aria-label` plus a tooltip. `pressed` sets `aria-pressed` for mute, solo and arm toggles |
| `Field` | `label`, `hint?`, `error?`, `optional?`, `aside?`, `id?`, one child control | Injects `id`, `aria-describedby` and `aria-invalid`. Errors use `role=alert` |
| `Input` / `Select` / `Textarea` | native props; `Select` takes `options`, `placeholder` | Use inside `Field` |
| `Checkbox` / `Switch` | `label`, `hint?`, `checked`, `onChange(bool)` | `Switch` is a checkbox with `role=switch` |
| `Fader` | `value: number \| Signal<number>` (dB), `onInput(db)`, `onChange?(db)`, `label`, `min=-60`, `max=6`, `defaultValue=0`, `step=0.5`, `height=180`, `scale`, `readout` | `role=slider`, vertical, `aria-valuetext` like "-6.0 dB" or "minus infinity dB, silent". Arrows ±0.5 (Shift ±0.1), PgUp/PgDn ±6, Home is -inf, End is max, Enter or 0 resets, and double-click or Alt+click resets |
| `PanKnob` | `value: number \| Signal<number>` (-1..1), `onInput`, `onChange?`, `label`, `size=34` | `role=slider`, valuetext "Centre" or "Left 30 percent". Arrows ±0.05, PgUp/PgDn ±0.25, Home is L, End is R, C, 0 or Enter centres, and double-click resets. Drag up or right to turn right |
| `Meter` | `db: Signal<number>` (dBFS), `peak?: Signal`, `min=-60`, `orientation`, `length`, `thickness` | `aria-hidden`; add a text status such as "Clipping" where it matters |
| `Tabs` | `label`, `items[{id,label,icon?,meta?}]`, `value`, `onChange`, `variant: line\|segmented`, children = active panel | Uses a roving tabindex. Arrows, Home and End select the tab |
| `Dialog` | `open`, `onClose`, `title`, `description?`, `footer?`, `size`, `dismissible` | Native `<dialog>` with `showModal()`, which gives a focus trap, inert background and Esc to close. Focus returns to the opener |
| `toast()` / `<Toaster/>` | `toast(msg, {kind, timeout, action})`, `toast.success/.error/.warning`, `dismissToast(id)` | Polite live region, plus an assertive one for errors. At most 4 show at once |
| `Badge` | `tone`, `icon?`, `dot?`, `outline?` | |
| `LatencyBadge` | `ms: number \| null`, `compact?`, `label?` | Has `role=img` and a full sentence label. Colour, word and bar glyph always appear together. `latencyGrade(ms)` is exported |
| `Avatar` | `name`, `seed?`, `size: xs..xl`, `color?`, `status?: 'live'` | Initials only; no external images |
| `EmptyState` / `ErrorState` / `Alert` / `Skeleton` | see source | |
| `AppShell` | `width: default\|narrow\|form\|full` | Includes a skip link, `<main id=main>`, the theme toggle and the Toaster |

Other helpers: `theme` signal and `toggleTheme` (`ui/theme.ts`); `useAsync`, `useRequireAuth`, `useTitle` (`ui/use-async.ts`); and labels and formatters (`ui/format.ts`: `MODE_INFO`, `REGION_LABEL`, `duration`, `errorMessage`, and so on).

## Layout and breakpoints

| Name | Width | Behaviour |
|---|---|---|
| Compact | < 600px (design at 390) | 16px gutter, single column, room filters fold behind a button, actions stretch |
| Medium | 600-1023 (design at 834) | 2-column quick actions; the split layout stacks. The top nav collapses into a menu below 768 |
| Wide | >= 1024 (design at 1440) | 1200px content, `.split` main plus a 360px aside, room rows as a table-like grid |

## Studio layout guidance (for `src/studio`)

The studio is a full-screen tool, not a page. Use `AppShell width="full"`, or no shell at all with your own `<Toaster/>`.

- **Header (sticky).** Row 1: wordmark, room name and mode badge, tempo (BPM, time signature, beat lights; read-only for non-hosts), then on the right the connection badge (opens **Connection details**), shortcuts and Leave. Row 2, the **dock**: labelled tools (icon + text) for Mute, Click (host), Record, Invite, Mixer, Chat (unread badge) and Lock (host). Every tool has an `aria-label` that starts with its visible text and names its shortcut. Under 760px the dock becomes a fixed bottom bar, icon over label, 56px tall.
- **Stage (main).** One card per musician: avatar, name, instrument, a horizontal level meter, role/muted/ready badges, and connection status as a word plus a `LatencyBadge` ("Connected directly", "Connected through a relay", "Connecting…"). Your own card says whether others can hear you; "Too loud: lower your input gain" appears only on your own card. Listeners are an **Audience** disclosure with a count. Moderator actions are a per-person menu (arrow keys, Escape returns focus).
- **Connection details.** A `Dialog size="lg"` with the full numbers table (delay, round trip, jitter, lost packets, buffer, route) in a focusable scroll region. Plain words in the stage; numbers here.
- **Invite.** A `Dialog` with the play and listen links, Copy, and the system share sheet where available.
- **Announcements.** `ui/announce.tsx` reads joins, leaves, role changes, metronome and recording changes to screen readers through one polite live region.
- **Central workspace.** Put the mode-specific view here: in Live mode, the big shared click and beat position; in Interval mode, the loop progress ring, clearly labelled "You hear others 1 loop late"; in Studio mode, takes and markers.
- **Mixer console (bottom dock, resizable, about 300px).** It is a horizontal scrolling row of channel strips, each about 72px wide: name with a colour chip, input `Meter` beside the `Fader`, `PanKnob` above, then mute (`tone="danger"`) and solo (`tone="warn"`). Put the latency badge at the top of the strip. Strips sit on `--surface-1`, separated by `--line-1`.
- **Master section.** Pin it to the right of the console: master fader, stereo meter, the click level and monitor (self) level.
- **Chat.** A right drawer, collapsible (`IconButton icon="chat"` with an unread count). Never overlay the console.
- **Effects panel.** A slide-over or `Dialog size="lg"` per channel, using segmented `Tabs` for sections. Don't put effects inline on the strips.
- **Latency and status.** Show it always, both as numbers and as text. Use `Alert tone="warn"` in the workspace when a link becomes Noticeable or Difficult, and suggest Interval mode for Difficult links.
- **Performance mode.** One toggle hides chat, the participant list and all animation, and enlarges the beat indicator and your own meter. Use it while actually playing.
- **Performance rules.** Drive meters from one `requestAnimationFrame` loop that writes signals, and never from component state. Faders and knobs call `onInput` straight into `AudioParam.setTargetAtTime`. Send network updates from `onChange`.

## Do / Don't

**Do:** use tokens rather than raw hex; label every control; show units ("ms", "dB", "BPM"); pair every grade colour with words; design empty and error states with a next action; keep cards flat with 1px borders.

**Don't:** use gradients on surfaces, glows, glassmorphism or blur, emoji icons, fake numbers or user counts, colour-only status, radii above 6px (avatars excepted), or animation that loops while someone is playing; don't use toasts for errors that need a decision (use `Dialog`).
