// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  cleanCode,
  clearRecovery,
  isRecoveryFor,
  markRecovery,
  passwordBlocker,
  readResetArrival,
  updateFailure,
} from "./passwordReset";

describe("readResetArrival", () => {
  it("sees the code Supabase adds when the link was accepted", () => {
    expect(readResetArrival("?code=3f1c", "")).toEqual({ kind: "code" });
  });

  it("sees a token link, which the page has to verify itself", () => {
    expect(readResetArrival("?token_hash=pkce_abc&type=recovery", "")).toEqual({ kind: "token", tokenHash: "pkce_abc" });
  });

  it("does not take a token meant for something else", () => {
    expect(readResetArrival("?token_hash=abc&type=signup", "")).toEqual({ kind: "none" });
  });

  it("sees a refusal in the query string", () => {
    const search = "?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired";
    expect(readResetArrival(search, "")).toEqual({ kind: "refused" });
  });

  it("sees a refusal after the #", () => {
    expect(readResetArrival("", "#error=access_denied&error_code=otp_expired")).toEqual({ kind: "refused" });
  });

  it("puts a refusal before a code", () => {
    expect(readResetArrival("?code=abc&error=access_denied", "")).toEqual({ kind: "refused" });
  });

  it("finds nothing in a plain address", () => {
    expect(readResetArrival("", "")).toEqual({ kind: "none" });
    expect(readResetArrival("?v=3", "#top")).toEqual({ kind: "none" });
  });
});

describe("passwordBlocker", () => {
  it("asks for 8 characters", () => {
    expect(passwordBlocker("short1", "short1")).toBe("Use at least 8 characters.");
  });

  it("asks for the same password twice", () => {
    expect(passwordBlocker("long-enough-1", "long-enough-2")).toMatch(/not the same/);
  });

  it("lets a good pair through", () => {
    expect(passwordBlocker("long-enough-1", "long-enough-1")).toBeNull();
  });
});

describe("cleanCode", () => {
  it("drops the spaces authenticator apps show", () => {
    expect(cleanCode(" 123 456 ")).toBe("123456");
  });
});

describe("updateFailure", () => {
  it.each([
    [{ code: "same_password", message: "New password should be different from the old password." }, "same"],
    [{ message: "New password should be different from the old password." }, "same"],
    [{ code: "weak_password", message: "Password is too weak" }, "weak"],
    [{ name: "AuthWeakPasswordError", message: "weak" }, "weak"],
    [{ code: "insufficient_aal", message: "AAL2 session is required to update email or password when MFA is enabled." }, "needs-code"],
    [{ message: "AAL2 session is required to update email or password when MFA is enabled." }, "needs-code"],
    [{ code: "session_not_found", message: "Session from session_id claim in JWT does not exist" }, "session-gone"],
    [{ name: "AuthSessionMissingError", message: "Auth session missing!" }, "session-gone"],
    [{ code: "over_request_rate_limit", message: "Too many requests" }, "other"],
    [null, "other"],
  ])("names %j as %s", (error, expected) => {
    expect(updateFailure(error)).toBe(expected);
  });
});

describe("the note that a reset link was opened in this tab", () => {
  beforeEach(() => clearRecovery());

  it("is for one account only", () => {
    markRecovery("user-a");
    expect(isRecoveryFor("user-a")).toBe(true);
    expect(isRecoveryFor("user-b")).toBe(false);
  });

  it("is gone once cleared", () => {
    markRecovery("user-a");
    clearRecovery();
    expect(isRecoveryFor("user-a")).toBe(false);
  });
});
