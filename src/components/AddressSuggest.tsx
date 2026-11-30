import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DEPOT, formatKm, haversineKm } from "../lib/dispatch";
import { GEOCODING_ON, MIN_QUERY, addressFor, searchPlaces, type Place } from "../lib/geocode";

/** Long enough that a typed word is one search, short enough to feel live. */
const WAIT_MS = 350;

type Lookup =
  | { state: "idle" }
  | { state: "searching" }
  | { state: "done"; query: string; places: Place[] }
  | { state: "failed" };

const matches = (place: Place, text: string) =>
  text === "" || place.title.toLowerCase().includes(text.toLowerCase());

/**
 * An address box that suggests places as you type. Picking one hands back the
 * place with its position, so the caller can move the pin there.
 *
 * Suggestions come from two sources: places this customer was delivered to
 * before (`used`, exact pins someone already confirmed) and the map's address
 * search (streets, estates and landmarks, never a house number).
 */
export default function AddressSuggest({
  id,
  value,
  onChange,
  onPick,
  used = [],
  className,
  placeholder,
  maxLength,
}: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  /** `text` is what belongs in the address box for this place. */
  onPick: (place: Place, text: string) => void;
  used?: readonly Place[];
  className?: string;
  placeholder?: string;
  maxLength?: number;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [active, setActive] = useState(-1);
  /** What a pick wrote into the box: there is nothing to look up for it. */
  const [settled, setSettled] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const running = useRef<AbortController | null>(null);
  /** The latest lookup, readable from the effect without making it a dependency. */
  const lookupRef = useRef<Lookup>(lookup);
  lookupRef.current = lookup;

  const query = value.trim();

  /** One search at a time: a newer one cancels the one before it. */
  const search = (text: string, waitMs: number) => {
    running.current?.abort();
    const stop = new AbortController();
    running.current = stop;
    setLookup({ state: "searching" });
    const go = () => {
      searchPlaces(text, stop.signal)
        .then((places) => {
          if (!stop.signal.aborted) setLookup({ state: "done", query: text, places });
        })
        .catch(() => {
          if (!stop.signal.aborted) setLookup({ state: "failed" });
        });
    };
    const timer = window.setTimeout(go, waitMs);
    stop.signal.addEventListener("abort", () => window.clearTimeout(timer));
  };

  // Search while the box is in use: for the customer's own words as soon as
  // the manager clicks into it, then for whatever is typed. Leaving the box
  // keeps the answers; a value set from outside (a pick, an undo) asks nothing.
  useEffect(() => {
    if (!GEOCODING_ON || !focused) return;
    if (query.length < MIN_QUERY || query === settled) {
      running.current?.abort();
      setLookup({ state: "idle" });
      return;
    }
    const known = lookupRef.current;
    if (known.state === "done" && known.query === query) return;
    search(query, WAIT_MS);
    // `search` only touches refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, settled, focused]);

  useEffect(() => () => running.current?.abort(), []);

  const usedShown = useMemo(() => used.filter((p) => matches(p, query)).slice(0, 4), [used, query]);
  const mapShown = lookup.state === "done" ? lookup.places : [];
  const options = useMemo(() => [...usedShown, ...mapShown], [usedShown, mapShown]);

  useEffect(() => {
    setActive(-1);
  }, [options.length, query]);

  const status =
    lookup.state === "searching"
      ? "Searching the map…"
      : lookup.state === "failed"
        ? "Address search is not answering. Place the pin on the map by hand."
        : lookup.state === "done" && lookup.places.length === 0
          ? "Nothing on the map by that name. Try the street, estate or a landmark nearby, or place the pin by hand."
          : null;

  const showList = open && (options.length > 0 || status !== null);

  const pick = (place: Place) => {
    const text = addressFor(place);
    running.current?.abort();
    setSettled(text.trim());
    setOpen(false);
    setLookup({ state: "idle" });
    onPick(place, text);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showList) return;
    if (e.key === "Escape") {
      // Close the suggestions only: the dialog around this box also listens for Escape.
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "ArrowDown" && options.length > 0) {
      e.preventDefault();
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp" && options.length > 0) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === "Enter" && active >= 0 && options[active]) {
      e.preventDefault();
      pick(options[active]);
    }
  };

  const option = (place: Place, index: number) => {
    const km = haversineKm(DEPOT, place);
    return (
      <li
        key={place.id}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === active}
        onMouseEnter={() => setActive(index)}
        onClick={() => pick(place)}
        className={`cursor-pointer px-2.5 py-2 ${index === active ? "bg-[#ffe500]" : "hover:bg-neutral-100"}`}
      >
        <span className="block text-sm font-semibold text-neutral-900">{place.title}</span>
        <span className="block text-[0.7rem] text-neutral-600">
          {place.source === "used" ? "Pin from an earlier order" : place.detail}
          {place.source === "used" || place.detail ? " · " : ""}
          {formatKm(km)} from the butchery
        </span>
      </li>
    );
  };

  return (
    <div className="relative">
      <input
        id={id}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        className={className}
        onChange={(e) => {
          setOpen(true);
          onChange(e.target.value);
        }}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />

      {showList && (
        <div
          // Keep the box focused while a suggestion is being clicked.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-0 right-0 top-full z-20 mt-px max-h-72 overflow-auto border border-neutral-900 bg-white shadow-lg"
        >
          <ul id={listId} role="listbox" aria-label="Suggested addresses">
            {usedShown.length > 0 && (
              <li role="presentation" className="bg-neutral-100 px-2.5 py-1 text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
                Delivered here before
              </li>
            )}
            {usedShown.map((p, i) => option(p, i))}
            {mapShown.length > 0 && (
              <li role="presentation" className="bg-neutral-100 px-2.5 py-1 text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
                On the map
              </li>
            )}
            {mapShown.map((p, i) => option(p, usedShown.length + i))}
          </ul>
          {status && (
            <p role="status" className="px-2.5 py-2 text-[0.7rem] text-neutral-600">
              {status}
            </p>
          )}
          {mapShown.length > 0 && (
            <p className="border-t border-neutral-200 px-2.5 py-1 text-[0.6rem] text-neutral-400">
              Streets and landmarks only, not house numbers. © MapTiler © OpenStreetMap contributors
            </p>
          )}
        </div>
      )}

    </div>
  );
}
