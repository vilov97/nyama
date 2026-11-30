// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

/**
 * Signing in, with the real AuthProvider, RequireRole and LoginPage wired
 * together against a stand-in for Supabase Auth.
 *
 * The stand-in copies the one behaviour of supabase-js that matters here:
 * signInWithPassword() notifies every onAuthStateChange subscriber and waits
 * for them BEFORE it returns. Code running after it therefore sees a provider
 * that already knows the user, and must not undo that.
 */

type Listener = (event: string, session: FakeSession | null) => unknown;
type FakeUser = { id: string; email: string; app_metadata: Record<string, unknown> };
type FakeSession = { access_token: string; user: FakeUser };

const accounts: Record<string, { id: string; password: string; role: string; meta?: Record<string, unknown> }> = {
  "demo-customer@kwamaiko.test": { id: "u-customer", password: "pw-customer", role: "customer" },
  "demo-kitchen@kwamaiko.test": { id: "u-kitchen", password: "pw-kitchen", role: "kitchen" },
  "demo-manager@kwamaiko.test": { id: "u-manager", password: "pw-manager", role: "manager", meta: { mfa_exempt: true } },
  "real-manager@kwamaiko.test": { id: "u-manager-2", password: "pw-manager-2", role: "manager" },
  "assistant@kwamaiko.test": { id: "u-assistant", password: "pw-assistant", role: "assistant_manager" },
  "demo-rider@kwamaiko.test": { id: "u-rider", password: "pw-rider", role: "rider" },
};

const fake = {
  session: null as FakeSession | null,
  listeners: new Set<Listener>(),
  /** Milliseconds the profiles read takes. */
  profileDelay: 0,
  /** When true, subscribers are told after signInWithPassword() has returned. */
  notifyLate: false,
  profileReads: 0,
};

const emit = async (event: string) => {
  await Promise.all(Array.from(fake.listeners).map((l) => l(event, fake.session)));
};

function makeClient() {
  return {
    auth: {
      getSession: async () => ({ data: { session: fake.session }, error: null }),
      onAuthStateChange(cb: Listener) {
        fake.listeners.add(cb);
        return { data: { subscription: { unsubscribe: () => fake.listeners.delete(cb) } } };
      },
      async signInWithPassword({ email, password }: { email: string; password: string }) {
        const account = accounts[email];
        if (!account || account.password !== password) {
          return {
            data: { user: null, session: null },
            error: Object.assign(new Error("Invalid login credentials"), {
              status: 400,
              code: "invalid_credentials",
            }),
          };
        }
        const user: FakeUser = {
          id: account.id,
          email,
          app_metadata: { provider: "email", user_role: account.role, ...account.meta },
        };
        fake.session = { access_token: "token", user };
        if (fake.notifyLate) setTimeout(() => void emit("SIGNED_IN"), 0);
        else await emit("SIGNED_IN");
        return { data: { user, session: fake.session }, error: null };
      },
      async signOut() {
        fake.session = null;
        await emit("SIGNED_OUT");
        return { error: null };
      },
      mfa: {
        listFactors: async () => ({ data: { totp: [], all: [] }, error: null }),
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1", nextLevel: "aal1" },
          error: null,
        }),
      },
    },
    from(table: string) {
      let id: unknown = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (_col: string, v: unknown) => {
        id = v;
        return q;
      };
      q.single = async () => {
        if (table === "profiles") fake.profileReads += 1;
        if (fake.profileDelay > 0) await new Promise((r) => setTimeout(r, fake.profileDelay));
        const account = Object.values(accounts).find((a) => a.id === id);
        return account && table === "profiles"
          ? { data: { role: account.role }, error: null }
          : { data: null, error: { message: "no rows" } };
      };
      return q;
    },
  };
}

const client = makeClient();
vi.mock("../lib/supabase", () => ({
  isSupabaseConfigured: true,
  getSupabase: () => client,
}));

import { AuthProvider } from "./AuthProvider";
import { RequireRole } from "./RequireRole";
import LoginPage from "../account/LoginPage";
import ForbiddenPage from "../account/ForbiddenPage";
import PortalShell from "./PortalShell";
import Navbar from "../components/Navbar";
import { cart } from "../lib/cart";
import type { MenuItem } from "../lib/basket";

const RIBS: MenuItem = {
  id: "d7988171-c780-4fad-b015-957f0e7b33a6",
  name: "Goat Ribs",
  description: null,
  price_ksh: 900,
  unit: "kg",
  is_available: true,
};

/** A page with something to lose, to show whether a guard remounted it. */
function Checkout() {
  const [note, setNote] = useState("");
  return (
    <div>
      <p>checkout page</p>
      <input aria-label="Delivery note" value={note} onChange={(e) => setNote(e.target.value)} />
    </div>
  );
}

/** The manager page, saying which tab the address asked for. */
function ManagerStub() {
  const { search } = useLocation();
  return <p>manager page{search}</p>;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<Navbar />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/staff/login" element={<LoginPage staff />} />
          <Route path="/403" element={<ForbiddenPage />} />
          <Route path="/mfa-enroll" element={<p>authenticator page</p>} />
          <Route path="/checkout" element={<RequireRole allow={["customer"]}><Checkout /></RequireRole>} />
          <Route path="/app" element={<RequireRole allow={["customer"]}><p>my orders page</p></RequireRole>} />
          <Route path="/kitchen" element={<RequireRole allow={["kitchen", "manager", "admin"]}><p>kitchen page</p></RequireRole>} />
          <Route path="/manager" element={<RequireRole allow={["assistant_manager", "manager", "admin"]}><ManagerStub /></RequireRole>} />
          <Route path="/ride" element={<RequireRole allow={["rider"]}><PortalShell kicker="Rider" title="rider page">runs</PortalShell></RequireRole>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );

const signIn = async (email: string, password: string) => {
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: email } });
  fireEvent.change(document.getElementById("password") as HTMLInputElement, { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
};

const forbidden = () => screen.queryByText("Wrong portal for this account");

beforeEach(() => {
  window.localStorage.clear();
  cart.clear();
  fake.session = null;
  fake.listeners.clear();
  fake.profileDelay = 0;
  fake.notifyLate = false;
  fake.profileReads = 0;
});

afterEach(() => cleanup());

describe("signing in on the way to checkout", () => {
  it("takes a customer with a cart from the sign-in page to checkout", async () => {
    cart.add(RIBS);
    renderAt("/checkout");

    await signIn("demo-customer@kwamaiko.test", "pw-customer");

    expect(await screen.findByText("checkout page")).toBeTruthy();
    expect(forbidden()).toBeNull();
    expect(cart.get()).toHaveLength(1);
  });

  it("still gets there when the profile read is slow", async () => {
    fake.profileDelay = 30;
    cart.add(RIBS);
    renderAt("/checkout");

    await signIn("demo-customer@kwamaiko.test", "pw-customer");

    expect(await screen.findByText("checkout page")).toBeTruthy();
    expect(forbidden()).toBeNull();
  });

  it("waits for the role instead of refusing when the session arrives first", async () => {
    fake.notifyLate = true;
    fake.profileDelay = 30;
    cart.add(RIBS);
    renderAt("/checkout");

    await signIn("demo-customer@kwamaiko.test", "pw-customer");

    expect(await screen.findByText("checkout page")).toBeTruthy();
    expect(forbidden()).toBeNull();
  });
});

describe("where each account lands", () => {
  it("sends a customer with an empty cart to their orders", async () => {
    renderAt("/login");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");
    expect(await screen.findByText("my orders page")).toBeTruthy();
  });

  it("sends kitchen staff to the kitchen even with a cart left in the browser", async () => {
    cart.add(RIBS);
    renderAt("/login");
    await signIn("demo-kitchen@kwamaiko.test", "pw-kitchen");
    expect(await screen.findByText("kitchen page")).toBeTruthy();
    expect(forbidden()).toBeNull();
  });

  it("sends the exempt demo manager straight to the manager page", async () => {
    renderAt("/login");
    await signIn("demo-manager@kwamaiko.test", "pw-manager");
    expect(await screen.findByText("manager page")).toBeTruthy();
  });

  it("sends a manager without the exemption to set up an authenticator, not into the dashboard", async () => {
    renderAt("/login");
    await signIn("real-manager@kwamaiko.test", "pw-manager-2");
    expect(await screen.findByText("authenticator page")).toBeTruthy();
    expect(screen.queryByText("manager page")).toBeNull();
  });

  it("sends an assistant manager to the manager page, with no authenticator step", async () => {
    renderAt("/login");
    await signIn("assistant@kwamaiko.test", "pw-assistant");
    expect(await screen.findByText("manager page")).toBeTruthy();
    expect(screen.queryByText("authenticator page")).toBeNull();
  });

  it("does not carry one account's role over to the next sign-in", async () => {
    fake.session = {
      access_token: "token",
      user: { id: "u-kitchen", email: "demo-kitchen@kwamaiko.test", app_metadata: { user_role: "kitchen" } },
    };
    fake.profileDelay = 20;
    renderAt("/login");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");

    expect(await screen.findByText("my orders page")).toBeTruthy();
    expect(screen.queryByText("kitchen page")).toBeNull();
  });

  it("keeps a wrong password on the sign-in page", async () => {
    renderAt("/login");
    await signIn("demo-customer@kwamaiko.test", "nope");
    expect(await screen.findByText(/Invalid email or password/)).toBeTruthy();
    expect(fake.session).toBeNull();
  });
});

describe("the guard still refuses the wrong role", () => {
  it("shows the 403 page, naming the role, to a customer who opens the kitchen", async () => {
    fake.session = {
      access_token: "token",
      user: { id: "u-customer", email: "demo-customer@kwamaiko.test", app_metadata: { user_role: "customer" } },
    };
    renderAt("/kitchen");

    expect(await screen.findByText("Wrong portal for this account")).toBeTruthy();
    expect(screen.getByText("customer")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to my portal" }).getAttribute("href")).toBe("/app");
    expect(screen.queryByText("kitchen page")).toBeNull();
  });

  it("sends a signed-out visitor to sign in", async () => {
    renderAt("/kitchen");
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  });
});

describe("two doors: customers and staff", () => {
  const heading = () => screen.findByRole("heading", { level: 1 });

  it("sends a signed-out visitor to a staff page to the staff sign-in", async () => {
    renderAt("/kitchen");
    expect((await heading()).textContent).toBe("Staff sign in");
    // Staff accounts are made by the manager: nothing here invites a sign-up.
    expect(screen.queryByText(/Sign up/)).toBeNull();
  });

  it("sends a signed-out visitor to checkout to the customers' sign-in, which says the basket is kept", async () => {
    renderAt("/checkout");
    expect((await heading()).textContent).toBe("Sign in");
    expect(screen.getByText("Sign in to finish your order. Your basket is kept.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New customer? Sign up" })).toBeTruthy();
  });

  it("does not point customers at the staff sign-in", async () => {
    renderAt("/login");
    await heading();
    expect(screen.queryByText(/staff/i)).toBeNull();
    expect(document.querySelector('a[href="/staff/login"]')).toBeNull();
  });

  it("lets a customer who opened the staff sign-in get to the customers' one", async () => {
    renderAt("/staff/login");
    fireEvent.click(await screen.findByRole("link", { name: "Customer? Sign in here" }));
    expect((await heading()).textContent).toBe("Sign in");
  });

  it("brings staff back to the page they asked for", async () => {
    renderAt("/kitchen");
    await signIn("demo-kitchen@kwamaiko.test", "pw-kitchen");
    expect(await screen.findByText("kitchen page")).toBeTruthy();
  });

  it("keeps the tab the manager asked for", async () => {
    renderAt("/manager?tab=inventory");
    await signIn("demo-manager@kwamaiko.test", "pw-manager");
    expect(await screen.findByText("manager page?tab=inventory")).toBeTruthy();
  });

  it("brings a customer back to their orders, even with a basket waiting", async () => {
    cart.add(RIBS);
    renderAt("/app");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");
    expect(await screen.findByText("my orders page")).toBeTruthy();
  });

  it("brings a customer back to checkout with the basket untouched", async () => {
    cart.add(RIBS);
    renderAt("/checkout");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");
    expect(await screen.findByText("checkout page")).toBeTruthy();
    expect(cart.get()).toHaveLength(1);
  });

  it("takes staff to their own page when they asked for one they may not open", async () => {
    renderAt("/manager");
    await signIn("demo-kitchen@kwamaiko.test", "pw-kitchen");
    expect(await screen.findByText("kitchen page")).toBeTruthy();
    expect(forbidden()).toBeNull();
  });

  it("takes a customer who used the staff door to their own orders, not to a refusal", async () => {
    renderAt("/staff/login");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");
    expect(await screen.findByText("my orders page")).toBeTruthy();
    expect(forbidden()).toBeNull();
  });

  it("takes a customer sent to the staff door from a staff page to their own orders", async () => {
    renderAt("/kitchen");
    await signIn("demo-customer@kwamaiko.test", "pw-customer");
    expect(await screen.findByText("my orders page")).toBeTruthy();
    expect(screen.queryByText("kitchen page")).toBeNull();
    expect(forbidden()).toBeNull();
  });

  it("still lets staff in through the customers' door", async () => {
    renderAt("/login");
    await signIn("demo-kitchen@kwamaiko.test", "pw-kitchen");
    expect(await screen.findByText("kitchen page")).toBeTruthy();
  });

  it("returns staff to the staff sign-in when they sign out", async () => {
    renderAt("/staff/login");
    await signIn("demo-rider@kwamaiko.test", "pw-rider");
    await screen.findByText("rider page");

    fireEvent.click(screen.getByRole("button", { name: /Sign out/i }));

    expect((await heading()).textContent).toBe("Staff sign in");
  });

  it("returns a session that ended on a staff page to the staff sign-in", async () => {
    renderAt("/staff/login");
    await signIn("demo-kitchen@kwamaiko.test", "pw-kitchen");
    await screen.findByText("kitchen page");

    await act(async () => {
      await client.auth.signOut();
    });

    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Staff sign in"));
  });
});

describe("a session that is already open", () => {
  const openSession = () => {
    fake.session = {
      access_token: "token",
      user: { id: "u-customer", email: "demo-customer@kwamaiko.test", app_metadata: { user_role: "customer" } },
    };
  };

  it("is remembered after a reload: checkout opens without signing in again", async () => {
    openSession();
    renderAt("/checkout");
    expect(await screen.findByText("checkout page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("does not wipe a half-filled page when the browser re-announces the session", async () => {
    openSession();
    fake.profileDelay = 20;
    renderAt("/checkout");
    const note = (await screen.findByLabelText("Delivery note")) as HTMLInputElement;
    fireEvent.change(note, { target: { value: "blue gate" } });

    // supabase-js re-emits SIGNED_IN when the tab regains focus, and
    // TOKEN_REFRESHED roughly hourly.
    await act(async () => {
      await emit("SIGNED_IN");
      await emit("TOKEN_REFRESHED");
    });

    expect(screen.queryByText(/Checking session/)).toBeNull();
    expect((screen.getByLabelText("Delivery note") as HTMLInputElement).value).toBe("blue gate");
  });

  it("returns to the sign-in page after signing out", async () => {
    openSession();
    renderAt("/checkout");
    await screen.findByText("checkout page");

    await act(async () => {
      await client.auth.signOut();
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
    expect(forbidden()).toBeNull();
  });

  it("still shows as signed in on the home page: no Sign in link, a way back to their orders", async () => {
    openSession();
    renderAt("/");
    const back = await screen.findByRole("link", { name: "My orders" });
    expect(back.getAttribute("href")).toBe("/app");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("points staff on the home page back to their dashboard", async () => {
    fake.session = {
      access_token: "token",
      user: { id: "u-manager", email: "demo-manager@kwamaiko.test", app_metadata: { user_role: "manager", mfa_exempt: true } },
    };
    renderAt("/");
    const back = await screen.findByRole("link", { name: "Dashboard" });
    expect(back.getAttribute("href")).toBe("/manager");
  });

  it("goes straight to the person's own page when the sign-in page is opened again", async () => {
    openSession();
    renderAt("/login");
    expect(await screen.findByText("my orders page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("signs out from the home page only when Sign out is pressed", async () => {
    openSession();
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(fake.session).toBeNull();
  });
});

describe("the home page for a visitor", () => {
  it("offers Sign in when nobody is signed in", async () => {
    renderAt("/");
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});
