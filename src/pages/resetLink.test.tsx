// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

/**
 * A reset link arriving, with the REAL Supabase client (lib/supabase.ts) and
 * only the network replaced. This is the part a stand-in client cannot show:
 * what the library itself does with `?code=…` in the address, when it
 * announces PASSWORD_RECOVERY, and what it sends to change the password.
 */

const PROJECT = "https://resetproj.supabase.co";
const STORE = "sb-resetproj-auth-token";

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const now = () => Math.floor(Date.now() / 1000);

function sessionFor(id: string, email: string, role: string, method: "recovery" | "password") {
  const user = {
    id,
    aud: "authenticated",
    role: "authenticated",
    email,
    app_metadata: { provider: "email", user_role: role },
    user_metadata: {},
    factors: [],
    created_at: "2026-01-01T00:00:00Z",
  };
  const claims = {
    sub: id,
    aud: "authenticated",
    role: "authenticated",
    email,
    aal: "aal1",
    amr: [{ method, timestamp: now() }],
    session_id: `session-${id}`,
    app_metadata: user.app_metadata,
    exp: now() + 3600,
    iat: now(),
  };
  return {
    access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.c2lnbmF0dXJl`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now() + 3600,
    refresh_token: `refresh-${id}`,
    user,
  };
}

const RIDER = sessionFor("11111111-1111-4111-8111-111111111111", "rider@kwamaiko.test", "rider", "recovery");
const ADMIN = sessionFor("22222222-2222-4222-8222-222222222222", "owner@kwamaiko.test", "admin", "password");

type Sent = { method: string; path: string; body: Record<string, unknown> | null; bearer: string | null };
let sent: Sent[] = [];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Supabase, as far as this page talks to it. */
async function supabase(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input as RequestInfo, init);
  const url = new URL(request.url);
  const path = url.pathname + url.search;
  const text = await request.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
  sent.push({ method: request.method, path, body, bearer });

  if (path === "/auth/v1/token?grant_type=pkce") {
    return body?.auth_code === "good-code" && body?.code_verifier === "the-verifier"
      ? json(200, RIDER)
      : json(400, { code: 400, error_code: "flow_state_not_found", msg: "invalid flow state, no valid flow state found" });
  }
  if (url.pathname === "/auth/v1/user") {
    const who = [RIDER, ADMIN].find((s) => s.access_token === bearer);
    return who ? json(200, who.user) : json(401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
  }
  if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (url.pathname === "/rest/v1/profiles") {
    const who = [RIDER, ADMIN].find((s) => s.access_token === bearer);
    return json(200, { role: who?.user.app_metadata.user_role ?? "customer" });
  }
  return json(404, { msg: `not expected in this test: ${request.method} ${path}` });
}

/** Loads the app fresh, as a browser does when the link in the email is opened. */
async function openLink(address: string) {
  window.history.replaceState(null, "", address);
  vi.resetModules();
  const { AuthProvider } = await import("../auth/AuthProvider");
  const { default: ResetPasswordPage } = await import("./ResetPasswordPage");
  return render(
    <MemoryRouter initialEntries={["/reset-password"]}>
      <AuthProvider>
        <Routes>
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/forgot-password" element={<p>ask for a link page</p>} />
          <Route path="/ride" element={<p>rider home</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

/** What resetPasswordForEmail() leaves in the browser that asked for the link. */
const askedHere = () => window.localStorage.setItem(`${STORE}-code-verifier`, JSON.stringify("the-verifier/recovery"));

beforeEach(() => {
  sent = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubEnv("VITE_SUPABASE_URL", PROJECT);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", vi.fn(supabase));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("a reset link opened in the browser that asked for it", () => {
  it("leads to the form and changes the password of the account in the link", async () => {
    askedHere();
    await openLink("/reset-password?code=good-code");

    expect(await screen.findByLabelText(/^New password/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText("For rider@kwamaiko.test")).toBeTruthy();
    // The library has used the code and taken it out of the address.
    expect(window.location.search).toBe("");
    expect(sent.filter((s) => s.path === "/auth/v1/token?grant_type=pkce")).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: "mbuzi-choma-2026" } });
    fireEvent.change(screen.getByLabelText(/^Type it again/), { target: { value: "mbuzi-choma-2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));

    expect((await screen.findByRole("status", undefined, { timeout: 4000 })).textContent).toMatch(/Your password has been changed/);
    const change = sent.find((s) => s.method === "PUT" && s.path === "/auth/v1/user");
    expect(change?.body?.password).toBe("mbuzi-choma-2026");
    expect(change?.bearer).toBe(RIDER.access_token);
    expect(sent.some((s) => s.path === "/auth/v1/logout?scope=others")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("rider home")).toBeTruthy();
  });

  it("says the link is spent when Supabase no longer takes the code", async () => {
    askedHere();
    await openLink("/reset-password?code=used-code");

    expect(await screen.findByText(/could not be used here/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
    expect(sent.some((s) => s.method === "PUT")).toBe(false);
  });
});

describe("a reset link opened in a different browser", () => {
  it("is not usable, and says so", async () => {
    await openLink("/reset-password?code=good-code");

    expect(await screen.findByText(/could not be used here/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
  });

  it("does not open the account of whoever is signed in there", async () => {
    window.localStorage.setItem(STORE, JSON.stringify(ADMIN));
    await openLink("/reset-password?code=good-code");

    expect(await screen.findByText(/could not be used here/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
    expect(screen.queryByText(/owner@kwamaiko.test/)).toBeNull();
    await waitFor(() => expect(sent.some((s) => s.method === "PUT")).toBe(false));
  });
});
