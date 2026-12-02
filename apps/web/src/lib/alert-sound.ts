// Subtle two-note chime synthesized with Web Audio API (no external audio assets, works offline).
// Fails quietly if the browser blocks autoplay before user interaction or lacks AudioContext.

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
}

export const soundSupported = () => Boolean(audioContextCtor());

let sharedContext: AudioContext | undefined;

function getContext(): AudioContext | undefined {
  const Ctor = audioContextCtor();
  if (!Ctor) return undefined;
  if (!sharedContext || sharedContext.state === 'closed') sharedContext = new Ctor();
  return sharedContext;
}

/** Plays a soft two-tone chime (E5 -> A5, ~260ms) for new Needs attention items. Returns true when audible. */
export async function playAlertSound(context = getContext()): Promise<boolean> {
  if (!context) return false;
  try {
    if (context.state === 'suspended') await context.resume();
    if (context.state !== 'running') return false;
    const now = context.currentTime;
    const notes: [number, number, number][] = [
      [659.25, now, 0.13],
      [880.0, now + 0.085, 0.19],
    ];
    for (const [frequency, start, duration] of notes) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.075, start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(context.destination);
      osc.start(start);
      osc.stop(start + duration + 0.01);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    }
    return true;
  } catch {
    return false;
  }
}
