// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PageBoundary, lazyPage } from "./lazyPage";

const FLAG = "kwamaiko:reloaded-for-new-version";
let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.sessionStorage.clear();
  reload = vi.fn();
  // jsdom's location.reload cannot be spied on directly.
  vi.stubGlobal("location", { ...window.location, reload });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (Page: ReturnType<typeof lazyPage>) =>
  render(
    <PageBoundary>
      <Page />
    </PageBoundary>
  );

describe("lazyPage", () => {
  it("shows Loading… and then the page", async () => {
    const Page = lazyPage(async () => ({ default: () => <p>kitchen screen</p> }));
    show(Page);

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(await screen.findByText("kitchen screen")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads the tab once when the page file is gone after a new release", async () => {
    const Page = lazyPage(async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    show(Page);

    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(FLAG)).toBe("1");
    // It keeps waiting for the reload rather than flashing an error.
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not reload in a loop: the second failure is shown, with a way to try again", async () => {
    window.sessionStorage.setItem(FLAG, "1");
    const Page = lazyPage(async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    show(Page);

    expect((await screen.findByRole("alert")).textContent).toBe("Check your connection and try again.");
    expect(reload).not.toHaveBeenCalled();

    screen.getByRole("button", { name: "Try again" }).click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(FLAG)).toBeNull();
  });

  it("forgets the earlier reload once a page loads, so the next release can reload again", async () => {
    window.sessionStorage.setItem(FLAG, "1");
    const Page = lazyPage(async () => ({ default: () => <p>rider screen</p> }));
    show(Page);

    expect(await screen.findByText("rider screen")).toBeTruthy();
    expect(window.sessionStorage.getItem(FLAG)).toBeNull();
  });
});
