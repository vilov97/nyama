import { useOrderSound, type SoundState } from "../lib/orderSound";

const LABEL: Record<Exclude<SoundState, "unsupported">, string> = {
  on: "Sound on",
  waiting: "Sound: tap to turn on",
  off: "Sound off",
};

const TITLE: Record<Exclude<SoundState, "unsupported">, string> = {
  on: "A sound plays when a new order arrives. Tap to turn it off.",
  waiting: "The browser allows sound only after you tap the page. Tap here to turn it on and hear it.",
  off: "No sound when a new order arrives. Tap to turn it on and hear it.",
};

const CLS: Record<Exclude<SoundState, "unsupported">, string> = {
  on: "border-neutral-900 bg-neutral-900 text-[#ffe500]",
  waiting: "border-amber-500 bg-amber-50 text-amber-900",
  off: "border-neutral-300 bg-white text-neutral-500",
};

/**
 * Turns the new-order sound on or off for this device. Turning it on plays
 * it once. Shown on the screens that receive orders: kitchen, dispatch, rider.
 *
 * `onDark` is for the rider's notice bar, which is black.
 */
export default function SoundToggle({ onDark = false }: { onDark?: boolean }) {
  const { state, toggle } = useOrderSound();
  if (state === "unsupported") return null;
  const tone = onDark
    ? state === "on"
      ? "border-[#ffe500] bg-transparent text-[#ffe500]"
      : state === "waiting"
        ? "border-amber-400 bg-transparent text-amber-300"
        : "border-neutral-500 bg-transparent text-neutral-300"
    : CLS[state];
  return (
    <button
      type="button"
      aria-pressed={state !== "off"}
      title={TITLE[state]}
      onClick={toggle}
      className={`cursor-pointer whitespace-nowrap border px-2 py-1 text-[0.7rem] font-bold uppercase tracking-widest transition-colors ${tone}`}
    >
      {LABEL[state]}
    </button>
  );
}
