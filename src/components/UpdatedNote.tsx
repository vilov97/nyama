import { shopTime } from "../lib/checkout";

/**
 * Says how fresh a self-updating screen is. A screen that refreshes itself
 * must also say when it could not: otherwise a lost connection looks exactly
 * like a quiet hour, and new orders are missed.
 */
export default function UpdatedNote({ at, stale }: { at: Date | null; stale: boolean }) {
  if (stale) {
    return (
      <p role="status" className="text-[0.65rem] font-semibold text-amber-700">
        {at ? `Not updated since ${shopTime(at)}.` : "Not updated yet."} Check the connection. Still trying.
      </p>
    );
  }
  if (!at) return null;
  return <p className="text-[0.65rem] text-neutral-500">Updates by itself · last at {shopTime(at)}</p>;
}
