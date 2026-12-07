// Tuner: your own input's pitch, nearest note and how many cents off. Runs only while open.
import { useEffect, useRef } from 'preact/hooks';
import { useSignal } from '@preact/signals';
import { Dialog } from '../ui/dialog.tsx';
import { noteOf, type Note } from '../audio/pitch.ts';
import type { JamSession } from './session.ts';

const IN_TUNE_CENTS = 3;

export function TunerDialog({ s, open, onClose }: { s: JamSession; open: boolean; onClose: () => void }) {
  const note = useSignal<(Note & { hz: number }) | null>(null);
  const spoken = useSignal('');
  const unavailable = useSignal(false);
  const lastHeard = useRef(0);
  const lastSpoken = useRef(0);

  useEffect(() => {
    if (!open) return;
    const t = s.startTuner();
    unavailable.value = !t;
    if (!t) return;
    let smooth = 0;
    const id = setInterval(() => {
      const p = t.read();
      const now = performance.now();
      if (p && p.clarity > 0.8) {
        smooth = smooth && Math.abs(1200 * Math.log2(p.hz / smooth)) < 50 ? smooth * 0.6 + p.hz * 0.4 : p.hz;
        note.value = { ...noteOf(smooth), hz: smooth };
        lastHeard.current = now;
      } else if (now - lastHeard.current > 800) { note.value = null; smooth = 0; }
      // Screen readers: a short summary at most every 1.5 s, not every frame.
      if (now - lastSpoken.current > 1500 && note.value) {
        const n = note.value;
        spoken.value = `${n.name}${n.octave}, ${Math.abs(n.cents) <= IN_TUNE_CENTS ? 'in tune' : `${Math.abs(n.cents)} cents ${n.cents < 0 ? 'flat' : 'sharp'}`}`;
        lastSpoken.current = now;
      }
    }, 80);
    return () => { clearInterval(id); t.stop(); note.value = null; };
  }, [open]);

  const n = note.value;
  const inTune = !!n && Math.abs(n.cents) <= IN_TUNE_CENTS;
  return (
    <Dialog open={open} onClose={onClose} title="Tuner" size="sm" description="Play one string or note. Others don't hear the tuner, and you can mute while tuning.">
      {unavailable.value ? <p>The tuner needs your audio input. Join as a musician to use it.</p> : (
        <div class={'tuner' + (inTune ? ' in-tune' : '')}>
          <div class="tuner-note" aria-hidden="true">{n ? <>{n.name}<sub>{n.octave}</sub></> : '–'}</div>
          <div class="tuner-scale" aria-hidden="true">
            <span class="tuner-center" />
            {n && <span class="tuner-needle" style={{ left: `${50 + Math.max(-50, Math.min(50, n.cents))}%` }} />}
          </div>
          <div class="tuner-read" aria-hidden="true">
            {n ? <>{inTune ? 'In tune' : `${Math.abs(n.cents)} cents ${n.cents < 0 ? 'flat' : 'sharp'}`} · {n.hz.toFixed(1)} Hz</> : 'Waiting for a note…'}
          </div>
          <p class="sr-only" role="status" aria-live="polite">{spoken.value}</p>
        </div>
      )}
    </Dialog>
  );
}
