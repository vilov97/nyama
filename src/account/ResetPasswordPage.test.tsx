// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

/**
 * The page where a reset link lands, with the real AuthProvider, against a
 * stand-in for Supabase Auth. What the real Supabase client does with a link
 * is covered separately in resetLink.test.tsx.
 */

type Listener = (event: string, session: FakeSession | null) => unknown;
type FakeUser = { id: string; email: string; app_metadata: Record<string, unknown> };
type FakeSession = { access_token: string; user: FakeUser };

const ADMIN: FakeUser = { id: "u-admin", email: "owner@kwamaiko.test", app_metadata: { user_role: "admin" } };
const RIDER: FakeUser = { id: "u-rider", email: "rider@kwamaiko.test", app_metadata: { user_role: "rider" } };

const fake = {
  session: null as FakeSession | null,
  listeners: new Set<Listener>(),
  /** A verified authenticator on the account. */
  hasFactor: false,
  level: "aal1" as "aal1" | "aal2",
  /** The code the authenticator shows now. */
  goodCode: "654321",
  /** What a token link signs in, or null when the link is spent. */
  tokenUser: null as FakeUser | null,
  updateError: null as null | { code?: string; name?: string; message: string },
  signOutError: null as null | { message: string },
  calls: [] as string[],
  newPassword: null as string | null,
};

const client = {
  auth: {
    getSession: async () => ({ data: { session: fake.session }, error: null }),
    onAuthStateChange(cb: Listener) {
      fake.listeners.add(cb);
      return { data: { subscription: { unsubscribe: () => fake.listeners.delete(cb) } } };
    },
    async verifyOtp({ token_hash, type }: { token_hash: string; type: string }) {
      fake.calls.push(`verifyOtp:${type}:${token_hash}`);
      if (!fake.tokenUser) {
        return { data: { user: null, session: null }, error: { code: "otp_expired", message: "Email link is invalid or has expired" } };
      }
      fake.session = { access_token: "token", user: fake.tokenUser };
      return { data: { user: fake.tokenUser, session: fake.session }, error: null };
    },
    async updateUser({ password }: { password: string }) {
      fake.calls.push("updateUser");
      if (fake.hasFactor && fake.level !== "aal2") {
        return {
          data: { user: null },
          error: { code: "insufficient_aal", message: "AAL2 session is required to update email or password when MFA is enabled." },
        };
      }
      if (fake.updateError) return { data: { user: null }, error: fake.updateError };
      fake.newPassword = password;
      return { data: { user: fake.session?.user ?? null }, error: null };
    },
    async signOut({ scope }: { scope: string }) {
      fake.calls.push(`signOut:${scope}`);
      return { error: fake.signOutError };
    },
    mfa: {
      listFactors: async () => ({
        data: fake.hasFactor
          ? { totp: [{ id: "factor-1", status: "verified" }], all: [{ id: "factor-1", status: "verified" }] }
          : { totp: [], all: [] },
        error: null,
      }),
      getAuthenticatorAssuranceLevel: async () => ({
        data: { currentLevel: fake.level, nextLevel: fake.hasFactor ? "aal2" : "aal1" },
        error: null,
      }),
      async challengeAndVerify({ factorId, code }: { factorId: string; code: string }) {
        fake.calls.push(`code:${factorId}:${code}`);
        if (code !== fake.goodCode) return { data: null, error: { code: "mfa_verification_failed", message: "Invalid TOTP code entered" } };
        fake.level = "aal2";
        return { data: {}, error: null };
      },
    },
  },
  from() {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.single = async () => ({ data: { role: fake.session?.user.app_metadata.user_role ?? "customer" }, error: null });
    return q;
  },
};

vi.mock("../lib/supabase", () => ({
  isSupabaseConfigured: true,
  getSupabase: () => client,
}));

import { AuthProvider } from "../auth/AuthProvider";
import ResetPasswordPage from "./ResetPasswordPage";
import ForgotPasswordPage from "./ForgotPasswordPage";
import { clearRecovery, markRecovery } from "../lib/passwordReset";

/** What the Supabase client leaves behind once it has accepted a reset link (see lib/supabase.ts). */
const linkAccepted = (user: FakeUser) => {
  fake.session = { access_token: "token", user };
  markRecovery(user.id);
};

const open = (address: string) => {
  window.history.replaceState(null, "", address);
  return render(
    <MemoryRouter initialEntries={["/reset-password"]}>
      <AuthProvider>
        <Routes>
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/forgot-password" element={<p>ask for a link page</p>} />
          <Route path="/login" element={<p>sign in page</p>} />
          <Route path="/admin" element={<p>admin home</p>} />
          <Route path="/ride" element={<p>rider home</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
};

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
const fill = (password: string, again = password) => {
  type(/^New password/, password);
  type(/^Type it again/, again);
};

beforeEach(() => {
  fake.session = null;
  fake.listeners.clear();
  fake.hasFactor = false;
  fake.level = "aal1";
  fake.tokenUser = null;
  fake.updateError = null;
  fake.signOutError = null;
  fake.calls = [];
  fake.newPassword = null;
  clearRecovery();
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("arriving on /reset-password", () => {
  it("shows the form, with the account's email, after an accepted link", async () => {
    linkAccepted(RIDER);
    open("/reset-password?code=3f1c");

    expect(await screen.findByLabelText(/^New password/)).toBeTruthy();
    expect(screen.getByText("For rider@kwamaiko.test")).toBeTruthy();
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });

  it("still shows the form after a reload, when the code is gone from the address", async () => {
    linkAccepted(RIDER);
    open("/reset-password");

    expect(await screen.findByLabelText(/^New password/)).toBeTruthy();
  });

  it("says the link is spent when Supabase refused it", async () => {
    open("/reset-password?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");

    expect(await screen.findByText(/expired or was already used/)).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Send a new link" }));
    expect(await screen.findByText("ask for a link page")).toBeTruthy();
  });

  it("says so when the link was opened in another browser and nobody is signed in", async () => {
    open("/reset-password?code=3f1c");

    expect(await screen.findByText(/could not be used here/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
  });

  it("does not offer a colleague's account when the link failed on a shared device", async () => {
    // The admin is signed in on this browser; the rider's link was asked for elsewhere.
    fake.session = { access_token: "token", user: ADMIN };
    open("/reset-password?code=3f1c");

    expect(await screen.findByText(/could not be used here/, undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
    expect(fake.calls).not.toContain("updateUser");
  });

  it("does not let a signed-in person change the password without a link", async () => {
    fake.session = { access_token: "token", user: RIDER };
    open("/reset-password");

    expect(await screen.findByText(/open the link in the reset email/)).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
  });

  it("asks a visitor with no link to request one", async () => {
    open("/reset-password");

    expect(await screen.findByText(/open the link in the reset email/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toBeTruthy();
  });

  it("verifies a token link itself and takes the token out of the address", async () => {
    fake.tokenUser = RIDER;
    open("/reset-password?token_hash=pkce_abc&type=recovery");

    expect(await screen.findByLabelText(/^New password/)).toBeTruthy();
    expect(fake.calls).toContain("verifyOtp:recovery:pkce_abc");
    expect(window.location.search).toBe("");
  });

  it("says a token link is spent when Supabase does not take it", async () => {
    open("/reset-password?token_hash=pkce_old&type=recovery");

    expect(await screen.findByText(/expired or was already used/)).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
  });
});

describe("choosing the new password", () => {
  it("changes it, signs other devices out and goes on to the person's own page", async () => {
    linkAccepted(RIDER);
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026");
    save();

    expect((await screen.findByRole("status")).textContent).toMatch(/Your password has been changed/);
    expect(screen.getByRole("status").textContent).toMatch(/has been signed out/);
    expect(fake.newPassword).toBe("mbuzi-choma-2026");
    expect(fake.calls).toEqual(["updateUser", "signOut:others"]);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("rider home")).toBeTruthy();
  });

  it("cannot be used a second time from the same link", async () => {
    linkAccepted(RIDER);
    const first = open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);
    fill("mbuzi-choma-2026");
    save();
    await screen.findByRole("status");
    first.unmount();

    open("/reset-password");
    expect(await screen.findByText(/open the link in the reset email/)).toBeTruthy();
  });

  it("refuses a short password without asking Supabase", async () => {
    linkAccepted(RIDER);
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("short1");
    save();

    expect((await screen.findByRole("alert")).textContent).toBe("Use at least 8 characters.");
    expect(fake.calls).toEqual([]);
  });

  it("refuses two passwords that differ", async () => {
    linkAccepted(RIDER);
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026", "mbuzi-choma-2027");
    save();

    expect((await screen.findByRole("alert")).textContent).toMatch(/not the same/);
    expect(fake.calls).toEqual([]);
  });

  it("explains when the new password is the old one", async () => {
    linkAccepted(RIDER);
    fake.updateError = { code: "same_password", message: "New password should be different from the old password." };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026");
    save();

    expect((await screen.findByRole("alert")).textContent).toMatch(/already has/);
    expect(screen.getByLabelText(/^New password/)).toBeTruthy();
  });

  it("explains a password Supabase finds too weak", async () => {
    linkAccepted(RIDER);
    fake.updateError = { code: "weak_password", name: "AuthWeakPasswordError", message: "Password is known to be weak" };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("password1234");
    save();

    expect((await screen.findByRole("alert")).textContent).toMatch(/too easy to guess/);
  });

  it("shows any other refusal as Supabase worded it", async () => {
    linkAccepted(RIDER);
    fake.updateError = { code: "over_request_rate_limit", message: "Too many requests. Wait a minute." };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026");
    save();

    expect((await screen.findByRole("alert")).textContent).toBe("Too many requests. Wait a minute.");
  });

  it("sends the person for a new link when the session has ended", async () => {
    linkAccepted(RIDER);
    fake.updateError = { code: "session_not_found", message: "Session from session_id claim in JWT does not exist" };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026");
    save();

    expect(await screen.findByText(/could not be used here/)).toBeTruthy();
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
  });

  it("says so when the other devices could not be signed out", async () => {
    linkAccepted(RIDER);
    fake.signOutError = { message: "network" };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText(/^New password/);

    fill("mbuzi-choma-2026");
    save();

    expect((await screen.findByRole("status")).textContent).toMatch(/could not be signed out/);
    expect(fake.newPassword).toBe("mbuzi-choma-2026");
  });
});

describe("an account protected by an authenticator app", () => {
  beforeEach(() => {
    fake.hasFactor = true;
    linkAccepted(ADMIN);
  });

  it("asks for the code as well", async () => {
    open("/reset-password?code=3f1c");

    expect(await screen.findByLabelText("Authenticator code")).toBeTruthy();
  });

  it("does not change the password without the code", async () => {
    open("/reset-password?code=3f1c");
    await screen.findByLabelText("Authenticator code");

    fill("mbuzi-choma-2026");
    save();

    expect((await screen.findByRole("alert")).textContent).toMatch(/6-digit code/);
    expect(fake.calls).toEqual([]);
    expect(fake.newPassword).toBeNull();
  });

  it("does not change the password on a wrong code", async () => {
    open("/reset-password?code=3f1c");
    await screen.findByLabelText("Authenticator code");

    fill("mbuzi-choma-2026");
    type(/^Authenticator code/, "111111");
    save();

    expect((await screen.findByRole("alert")).textContent).toMatch(/code was not accepted/);
    expect(fake.calls).toEqual(["code:factor-1:111111"]);
    expect(fake.newPassword).toBeNull();
  });

  it("changes the password once the code is right, and goes on to the admin page", async () => {
    open("/reset-password?code=3f1c");
    await screen.findByLabelText("Authenticator code");

    fill("mbuzi-choma-2026");
    type(/^Authenticator code/, "654 321");
    save();

    expect((await screen.findByRole("status")).textContent).toMatch(/Your password has been changed/);
    expect(fake.calls).toEqual(["code:factor-1:654321", "updateUser", "signOut:others"]);
    expect(fake.newPassword).toBe("mbuzi-choma-2026");

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("admin home")).toBeTruthy();
  });

  it("does not ask for the code twice when only the password was refused", async () => {
    fake.updateError = { code: "same_password", message: "New password should be different from the old password." };
    open("/reset-password?code=3f1c");
    await screen.findByLabelText("Authenticator code");

    fill("mbuzi-choma-2026");
    type(/^Authenticator code/, "654321");
    save();
    await screen.findByRole("alert");
    await waitFor(() => expect(screen.queryByLabelText("Authenticator code")).toBeNull());

    fake.updateError = null;
    fill("mbuzi-choma-2027");
    save();

    expect((await screen.findByRole("status")).textContent).toMatch(/Your password has been changed/);
    expect(fake.calls.filter((c) => c.startsWith("code:"))).toHaveLength(1);
  });

  it("skips the code when the session already passed it", async () => {
    fake.level = "aal2";
    open("/reset-password?code=3f1c");

    expect(await screen.findByLabelText(/^New password/)).toBeTruthy();
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });
});

describe("asking for the link", () => {
  it("tells Supabase to send the person to /reset-password", async () => {
    const sent: Array<{ email: string; redirectTo?: string }> = [];
    (client.auth as unknown as Record<string, unknown>).resetPasswordForEmail = async (
      email: string,
      options: { redirectTo?: string }
    ) => {
      sent.push({ email, redirectTo: options.redirectTo });
      return { data: {}, error: null };
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <ForgotPasswordPage />
        </AuthProvider>
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: "rider@kwamaiko.test" } });
    fireEvent.click(screen.getByRole("button"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].email).toBe("rider@kwamaiko.test");
    expect(sent[0].redirectTo).toBe(`${window.location.origin}/reset-password`);
    expect(await screen.findByText(/in this browser/)).toBeTruthy();
  });
});
