// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const auth = { role: "admin" as string | null };

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    role: auth.role,
    user: { id: "me", email: "owner@example.com" },
    roleError: null,
    signOutEverywhere: async () => undefined,
  }),
}));

import PortalShell from "../auth/PortalShell";
import { THEME_KEY, readTheme, storeTheme } from "./theme";

const shell = () =>
  render(
    <MemoryRouter initialEntries={["/admin"]}>
      <PortalShell kicker="k" title="t">
        <p>body</p>
      </PortalShell>
    </MemoryRouter>
  );

const onPage = () => document.documentElement.getAttribute("data-theme");

beforeEach(() => {
  auth.role = "admin";
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the stored choice", () => {
  it("is light until dark is chosen", () => {
    expect(readTheme()).toBe("light");
    storeTheme("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(readTheme()).toBe("dark");
    storeTheme("light");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect(readTheme()).toBe("light");
  });

  it("treats anything unexpected as light", () => {
    window.localStorage.setItem(THEME_KEY, "purple");
    expect(readTheme()).toBe("light");
  });

  it("stays light when the browser refuses storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readTheme()).toBe("light");
  });
});

describe("dark mode on the staff screens", () => {
  it("starts light, with a button to make it dark", () => {
    shell();
    expect(onPage()).toBeNull();
    expect(screen.getByRole("button", { name: "Dark mode" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Light mode" })).toBeNull();
  });

  it("turns dark and back, and remembers the choice", () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Dark mode" }));
    expect(onPage()).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Light mode" }));
    expect(onPage()).toBeNull();
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Dark mode" })).toBeTruthy();
  });

  it("opens dark when dark was chosen before", () => {
    window.localStorage.setItem(THEME_KEY, "dark");
    shell();
    expect(onPage()).toBe("dark");
    expect(screen.getByRole("button", { name: "Light mode" })).toBeTruthy();
  });

  it("leaves the rest of the site light when the staff screen is left", () => {
    window.localStorage.setItem(THEME_KEY, "dark");
    const view = shell();
    expect(onPage()).toBe("dark");
    view.unmount();
    expect(onPage()).toBeNull();
    // The choice itself is kept for the next staff screen.
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("still works for this visit when the browser refuses storage", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Dark mode" }));
    expect(onPage()).toBe("dark");
  });

  it("follows a change made in another tab", () => {
    shell();
    window.localStorage.setItem(THEME_KEY, "dark");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: THEME_KEY, newValue: "dark" }));
    });
    expect(onPage()).toBe("dark");
    expect(screen.getByRole("button", { name: "Light mode" })).toBeTruthy();
  });

  it.each(["manager", "assistant_manager", "kitchen", "rider"])("is offered to a %s", (role) => {
    auth.role = role;
    shell();
    expect(screen.getByRole("button", { name: "Dark mode" })).toBeTruthy();
  });

  it("is not offered to a customer, whose pages stay light", () => {
    auth.role = "customer";
    window.localStorage.setItem(THEME_KEY, "dark");
    shell();
    expect(onPage()).toBeNull();
    expect(screen.queryByRole("button", { name: /mode/i })).toBeNull();
  });
});
