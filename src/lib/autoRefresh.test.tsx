// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { AUTO_REFRESH_MS, sameData, useAutoRefresh } from "./autoRefresh";

function Screen({
  refresh,
  paused,
  whenHidden,
}: {
  refresh: () => Promise<void>;
  paused: boolean;
  whenHidden?: () => boolean;
}) {
  useAutoRefresh(refresh, paused, AUTO_REFRESH_MS, whenHidden);
  return null;
}

/** Mounts a screen and hands back its repeating check, to run as the clock would. */
function mount(refresh: () => Promise<void>, paused = false) {
  const timers = vi.spyOn(window, "setInterval");
  const view = render(<Screen refresh={refresh} paused={paused} />);
  const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;
  return { tick, view };
}

const setVisible = (visible: boolean) =>
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAutoRefresh", () => {
  it("refreshes every 20 seconds", async () => {
    const refresh = vi.fn(async () => undefined);
    const { tick } = mount(refresh);
    expect(AUTO_REFRESH_MS).toBe(20_000);
    expect(refresh).not.toHaveBeenCalled();

    await act(async () => tick());
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("waits while the person is in the middle of something", async () => {
    const refresh = vi.fn(async () => undefined);
    const { tick, view } = mount(refresh, true);

    await act(async () => tick());
    expect(refresh).not.toHaveBeenCalled();

    view.rerender(<Screen refresh={refresh} paused={false} />);
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while the tab is hidden, and at once when it is shown again", async () => {
    const refresh = vi.fn(async () => undefined);
    const { tick } = mount(refresh);

    setVisible(false);
    await act(async () => tick());
    expect(refresh).not.toHaveBeenCalled();

    setVisible(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps asking in a hidden tab for as long as the screen says it should", async () => {
    const refresh = vi.fn(async () => undefined);
    let audible = true;
    const timers = vi.spyOn(window, "setInterval");
    render(<Screen refresh={refresh} paused={false} whenHidden={() => audible} />);
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;

    setVisible(false);
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(1);

    // The sound was turned off: back to asking nothing.
    audible = false;
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("still waits in a hidden tab while the person is in the middle of something", async () => {
    const refresh = vi.fn(async () => undefined);
    const timers = vi.spyOn(window, "setInterval");
    render(<Screen refresh={refresh} paused={true} whenHidden={() => true} />);
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;

    setVisible(false);
    await act(async () => tick());
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes when the window is come back to", async () => {
    const refresh = vi.fn(async () => undefined);
    mount(refresh);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not ask again while the last answer has not come", async () => {
    let answer: () => void = () => undefined;
    const refresh = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const { tick } = mount(refresh);

    await act(async () => tick());
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => answer());
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a refresh that failed", async () => {
    const refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    const { tick } = mount(refresh);

    await act(async () => tick());
    await act(async () => tick());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("uses the newest refresh function without starting a new timer", async () => {
    const first = vi.fn(async () => undefined);
    const second = vi.fn(async () => undefined);
    const { tick, view } = mount(first);
    const started = vi.mocked(window.setInterval).mock.calls.length;

    view.rerender(<Screen refresh={second} paused={false} />);
    await act(async () => tick());

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(vi.mocked(window.setInterval).mock.calls.length).toBe(started);
  });

  it("stops when the screen is left", async () => {
    const stop = vi.spyOn(window, "clearInterval");
    const refresh = vi.fn(async () => undefined);
    const { view } = mount(refresh);

    view.unmount();
    expect(stop).toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("sameData", () => {
  it("is true for the same rows read twice", () => {
    expect(sameData([{ id: "a", n: 1 }], [{ id: "a", n: 1 }])).toBe(true);
  });

  it("is false when a row changed, came or went", () => {
    expect(sameData([{ id: "a", n: 1 }], [{ id: "a", n: 2 }])).toBe(false);
    expect(sameData([{ id: "a" }], [{ id: "a" }, { id: "b" }])).toBe(false);
    expect(sameData([{ id: "a" }], [])).toBe(false);
  });
});
