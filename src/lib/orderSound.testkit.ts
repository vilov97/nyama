import { vi } from "vitest";
import { resetOrderSoundForTests } from "./orderSound";

/**
 * A stand-in for the browser's sound, for tests: it makes no noise and counts
 * the notes instead. jsdom has no AudioContext of its own, so without this
 * the screens behave as on a browser that cannot make sound.
 */
export type FakeAudio = {
  /** Every note started, as [frequency, start time]. */
  notes: Array<{ hz: number; at: number }>;
  /** How many times the order sound was played: three notes each. */
  rings: () => number;
  /** How many audio contexts the page asked for. */
  contexts: number;
  /** False = the browser refuses sound, as it does before the first tap. */
  allowed: boolean;
  /** What `navigator.userActivation.hasBeenActive` says. Null = the browser has no such thing. */
  tapped: boolean | null;
  buzzes: number;
};

export function installFakeAudio(): FakeAudio {
  const audio: FakeAudio = {
    notes: [],
    rings: () => audio.notes.length / 3,
    contexts: 0,
    allowed: true,
    tapped: null,
    buzzes: 0,
  };

  class FakeAudioContext {
    state: "suspended" | "running" = "suspended";
    currentTime = 0;
    destination = {};
    private heard: Array<() => void> = [];
    constructor() {
      audio.contexts += 1;
    }
    addEventListener(_name: string, fn: () => void) {
      this.heard.push(fn);
    }
    resume() {
      if (audio.allowed && this.state !== "running") {
        this.state = "running";
        this.heard.forEach((fn) => fn());
      }
      return Promise.resolve();
    }
    createOscillator() {
      if (this.state !== "running") throw new Error("a note was started before sound was allowed");
      const note = { hz: 0, at: 0 };
      return {
        type: "sine",
        frequency: {
          setValueAtTime: (hz: number) => {
            note.hz = hz;
          },
        },
        connect: () => undefined,
        start: (at: number) => {
          note.at = at;
          audio.notes.push(note);
        },
        stop: () => undefined,
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
        connect: () => undefined,
      };
    }
  }

  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    get: () => (audio.tapped === null ? undefined : { hasBeenActive: audio.tapped }),
  });
  Object.defineProperty(navigator, "vibrate", {
    configurable: true,
    value: () => {
      audio.buzzes += 1;
      return true;
    },
  });
  window.localStorage.clear();
  resetOrderSoundForTests();
  return audio;
}

/** Puts the browser back as jsdom has it: no sound at all. */
export function removeFakeAudio(): void {
  vi.unstubAllGlobals();
  delete (navigator as unknown as { userActivation?: unknown }).userActivation;
  delete (navigator as unknown as { vibrate?: unknown }).vibrate;
  window.localStorage.clear();
  resetOrderSoundForTests();
}
