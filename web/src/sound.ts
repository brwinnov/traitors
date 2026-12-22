/** Small synthesised sounds, so there are no audio files to load. Only public moments make noise. */
import type { Phase } from '../../shared/protocol';

let audio: AudioContext | null = null;

/** Browsers only allow sound after a tap, so call this from click handlers. */
export function unlockSound() {
  audio ??= new AudioContext();
  if (audio.state === 'suspended') void audio.resume();
}

function tone(freq: number, at: number, length: number, volume: number, type: OscillatorType = 'sine', slideTo?: number) {
  if (!audio) return;
  const t = audio.currentTime + at;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + length);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + length + 0.05);
}

/** Inharmonic partials are what make it a bell rather than a beep. */
function bell(freq: number, at = 0, volume = 0.16) {
  [[1, 1, 3.2], [2.01, 0.5, 2.2], [2.76, 0.35, 1.5], [5.4, 0.15, 0.7]].forEach(([ratio, level, length]) =>
    tone(freq * ratio!, at, length!, volume * level!));
}

export function playPhase(phase: Phase) {
  if (!audio || audio.state !== 'running') return;
  switch (phase) {
    case 'ROLE_REVEAL': return bell(196);
    case 'DAY_DISCUSSION': bell(392, 0, 0.1); return bell(523, 0.35, 0.08);
    case 'VOTE': bell(262); return bell(262, 0.8);
    case 'NIGHT': tone(82, 0, 4, 0.14, 'triangle', 55); return bell(147, 0.4, 0.1);
    case 'BANISH_REVEAL':
    case 'DAWN_REVEAL': tone(70, 0, 2.6, 0.2, 'triangle', 110); return bell(131, 2.6, 0.2);
    case 'GAME_OVER': bell(196); bell(247, 0.4); return bell(294, 0.8);
  }
}

export function playTick() {
  if (audio?.state === 'running') tone(880, 0, 0.06, 0.05, 'square');
}
