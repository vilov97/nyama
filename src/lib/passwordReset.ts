/**
 * Reading what a password-reset link brought back to the site, and wording
 * what Supabase Auth says when the new password is refused.
 */

export type ResetArrival =
  /** `?code=…`: the link was opened; the Supabase client trades the code for a session by itself. */
  | { kind: "code" }
  /** `?token_hash=…&type=recovery`: a link that works on any device; the page must verify it. */
  | { kind: "token"; tokenHash: string }
  /** Supabase refused the link before sending the person here (expired, already used). */
  | { kind: "refused" }
  /** No link in the address at all. */
  | { kind: "none" };

/** Supabase puts its answer in the query string or after the `#`, depending on the flow. */
export function readResetArrival(search: string, hash: string): ResetArrival {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ""));
  const get = (name: string) => query.get(name) ?? fragment.get(name);

  if (get("error") || get("error_code") || get("error_description")) return { kind: "refused" };
  const tokenHash = get("token_hash");
  if (tokenHash && (get("type") ?? "recovery") === "recovery") return { kind: "token", tokenHash };
  if (query.get("code")) return { kind: "code" };
  return { kind: "none" };
}

export const MIN_PASSWORD = 8;

/** Why this new password cannot be sent, or null when it can. */
export function passwordBlocker(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The two passwords are not the same. Type them again.";
  return null;
}

/** An authenticator code as people type it: "123 456" is the same as "123456". */
export function cleanCode(code: string): string {
  return code.replace(/\s+/g, "");
}

export type UpdateFailure = "same" | "weak" | "needs-code" | "session-gone" | "other";

/** Which of the known refusals this is, from the error Supabase Auth returned. */
export function updateFailure(error: unknown): UpdateFailure {
  const e = (error ?? {}) as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const text = typeof e.message === "string" ? e.message.toLowerCase() : "";
  if (code === "same_password" || text.includes("different from the old password")) return "same";
  if (code === "weak_password" || e.name === "AuthWeakPasswordError") return "weak";
  if (code === "insufficient_aal" || text.includes("aal2")) return "needs-code";
  if (code === "session_not_found" || code === "session_expired" || e.name === "AuthSessionMissingError") {
    return "session-gone";
  }
  return "other";
}

/**
 * Remembers, for this browser tab only, whose reset link was opened here.
 *
 * The form that changes a password is shown only to the account that came in
 * through a reset link. Being signed in is not enough: on a shared till a
 * colleague may still be signed in, and a link that failed must never end up
 * changing that colleague's password.
 */
const MARK = "kwamaiko:password-reset";

function tabStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null; // storage switched off in the browser
  }
}

export function markRecovery(userId: string): void {
  tabStore()?.setItem(MARK, userId);
}

export function isRecoveryFor(userId: string): boolean {
  return tabStore()?.getItem(MARK) === userId;
}

export function clearRecovery(): void {
  tabStore()?.removeItem(MARK);
}
