import { useEffect, useSyncExternalStore } from "react";

/**
 * The sound a staff screen makes when a new order reaches it: the kitchen
 * queue, the dispatch board and the rider's run list.
 *
 * The sound is made in the browser (Web Audio), not played from a file, so
 * there is nothing to download and nothing for the content policy to block.
 *
 * Browsers do not let a page make sound until the person has tapped, clicked
 * or typed on it. After signing in that has already happened. After a plain
 * reload it has not, so the sound stays "waiting" until the first tap, and
 * the screen says so.
 *
 * On or off is remembered on the device, not on the account: a kitchen tablet
 * and a manager's own phone want different things.
 */

const STORAGE_KEY = "kwamaiko.orderSound";

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

function audioCtor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** True when this browser can make the sound at all. */
export const soundSupported = (): boolean => audioCtor() !== null;

/** On unless this device was told otherwise. */
export function soundWanted(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSoundWanted(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    /* private mode: the choice lasts for this page only, which is to say not at all */
  }
  changed();
}

/** True once the browser lets this page make sound. */
export const soundReady = (): boolean => ctx !== null && ctx.state === "running";

/**
 * Asks the browser for permission to make sound. Only works from a tap, a
 * click or a key press, or once one has happened on this page.
 */
export async function unlockSound(): Promise<boolean> {
  const Ctor = audioCtor();
  if (!Ctor) return false;
  try {
    if (!ctx) {
      ctx = new Ctor();
      ctx.addEventListener?.("statechange", changed);
    }
    if (ctx.state !== "running") await ctx.resume();
  } catch {
    /* refused: still waiting for a tap */
  }
  changed();
  return soundReady();
}

/** Three rising notes, about a second: short enough to repeat, clear enough for a kitchen. */
const NOTES: ReadonlyArray<{ at: number; hz: number; for: number }> = [
  { at: 0, hz: 880, for: 0.22 },
  { at: 0.17, hz: 1174.66, for: 0.22 },
  { at: 0.34, hz: 1567.98, for: 0.6 },
];
const PEAK = 0.4;

/** The person has tapped, clicked or typed on this page. Unknown on old browsers: assume so. */
function activated(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return activation ? activation.hasBeenActive : true;
}

function ring(audio: AudioContext): void {
  const t0 = audio.currentTime + 0.02;
  for (const note of NOTES) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(note.hz, t0 + note.at);
    gain.gain.setValueAtTime(0.0001, t0 + note.at);
    gain.gain.exponentialRampToValueAtTime(PEAK, t0 + note.at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.at + note.for);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t0 + note.at);
    osc.stop(t0 + note.at + note.for + 0.05);
  }
  try {
    navigator.vibrate?.([180, 80, 180]);
  } catch {
    /* no buzzer */
  }
}

/**
 * Plays the new-order sound, and buzzes a phone that can. Returns true when
 * it sounded at once: false when sound is off, not supported, or still
 * waiting for the first tap.
 */
export function playOrderSound(): boolean {
  if (!soundWanted()) return false;
  if (ctx && ctx.state === "running") {
    ring(ctx);
    return true;
  }
  // The person may have tapped since the page opened; then the browser lets
  // the sound start now, a moment late. Without a tap, asking only earns a warning.
  if (activated()) {
    void unlockSound().then((ok) => {
      if (ok && ctx) ring(ctx);
    });
  }
  return false;
}

/**
 * Tells what is new since the last look. The first look only takes note of
 * what is there: orders already on the screen when it opens are not news.
 *
 * `seen` is a ref the screen keeps; it is replaced on every look, so an order
 * that left the list and comes back counts as new again.
 */
export function arrivals(seen: { current: Set<string> | null }, keys: string[]): number {
  const before = seen.current;
  seen.current = new Set(keys);
  if (before === null) return 0;
  return keys.filter((k) => !before.has(k)).length;
}

const UNLOCK_EVENTS = ["pointerup", "click", "keydown"] as const;

export type SoundState = "on" | "waiting" | "off" | "unsupported";

const state = (): SoundState =>
  !soundSupported() ? "unsupported" : !soundWanted() ? "off" : soundReady() ? "on" : "waiting";

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * For the on/off button. Also arranges for the sound to be allowed at the
 * first tap or key press on the page, so nobody has to find the button.
 */
export function useOrderSound(): { state: SoundState; toggle: () => void } {
  const current = useSyncExternalStore(subscribe, state, () => "off" as SoundState);

  useEffect(() => {
    if (current !== "waiting") return;
    // Already tapped somewhere on this page (signing in, say): no need to wait.
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (activation?.hasBeenActive) void unlockSound();
    // Still listen: if that was refused, the next tap settles it.
    // The end of a tap is what counts on a touch screen, not its start.
    const unlock = () => void unlockSound();
    for (const name of UNLOCK_EVENTS) window.addEventListener(name, unlock);
    return () => {
      for (const name of UNLOCK_EVENTS) window.removeEventListener(name, unlock);
    };
  }, [current]);

  const toggle = () => {
    if (current === "unsupported") return;
    if (current === "on") {
      setSoundWanted(false);
      return;
    }
    // Turning it on, or tapping it while it waits: this tap is the permission,
    // and the sound plays once so the person hears what to expect.
    setSoundWanted(true);
    void unlockSound().then((ok) => {
      if (ok) playOrderSound();
    });
  };

  return { state: current, toggle };
}

/** True when a new order would be heard right now. A hidden tab keeps checking for orders only then. */
export const soundAudible = (): boolean => soundWanted() && soundReady();

/** For tests: forget the audio context, as a fresh page would. */
export function resetOrderSoundForTests(): void {
  ctx = null;
  changed();
}
