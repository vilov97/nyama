import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { useAuth } from "../auth/AuthProvider";
import AuthLayout, { errorBoxCls, infoBoxCls, inputCls, labelCls, primaryBtnCls } from "../auth/AuthLayout";
import PasswordInput from "../auth/PasswordInput";
import { homeForRole } from "../auth/roles";
import SetupNotice from "../components/SetupNotice";
import {
  MIN_PASSWORD,
  cleanCode,
  clearRecovery,
  isRecoveryFor,
  markRecovery,
  passwordBlocker,
  readResetArrival,
  updateFailure,
} from "../lib/passwordReset";

/** How long to wait for Supabase to announce that the link was accepted. */
const ANNOUNCE_WAIT_MS = 1500;

async function announced(userId: string): Promise<boolean> {
  const until = Date.now() + ANNOUNCE_WAIT_MS;
  while (!isRecoveryFor(userId)) {
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  return true;
}

type Stage =
  | { at: "checking" }
  | { at: "form" }
  | { at: "done"; othersSignedOut: boolean }
  /** `refused`: the link is spent. `no-session`: it could not be used in this browser. `none`: no link. */
  | { at: "stopped"; why: "refused" | "no-session" | "none" };

/**
 * The second half of "Forgot password": the link in the email lands here and
 * the person chooses a new password.
 *
 * Only someone who arrived through a reset link gets the form. An account
 * protected by an authenticator app must also give its code: Supabase does
 * not let a password be changed on such an account without it, so the email
 * alone is not enough to take the account over.
 */
export default function ResetPasswordPage() {
  const { configured, role, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const started = useRef(false);
  // Read once, before the Supabase client tidies the address bar.
  const [arrival] = useState(() => readResetArrival(window.location.search, window.location.hash));

  const [stage, setStage] = useState<Stage>({ at: "checking" });
  const [email, setEmail] = useState("");
  /** The authenticator to check before the password can change; null when the account has none. */
  const [factorId, setFactorId] = useState<string | null>(null);
  const [codeAccepted, setCodeAccepted] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!configured || started.current) return;
    started.current = true;

    const open = async () => {
      const sb = getSupabase();
      let session = null;

      if (arrival.kind === "refused") {
        setStage({ at: "stopped", why: "refused" });
        return;
      }
      if (arrival.kind === "token") {
        const { data, error: otpErr } = await sb.auth.verifyOtp({ token_hash: arrival.tokenHash, type: "recovery" });
        if (otpErr || !data.session) {
          setStage({ at: "stopped", why: "refused" });
          return;
        }
        session = data.session;
        markRecovery(session.user.id);
        // The link is spent now: take it out of the address so a reload does not try it again.
        window.history.replaceState(window.history.state, "", window.location.pathname);
      } else {
        // getSession() waits until the client has finished with a code in the address.
        const { data } = await sb.auth.getSession();
        session = data.session;
        // A code in the address is not proof: only Supabase's own announcement
        // (noted in lib/supabase.ts) says the link was accepted for this account.
        const accepted =
          session !== null &&
          (arrival.kind === "code" ? await announced(session.user.id) : isRecoveryFor(session.user.id));
        if (!session || !accepted) {
          setStage({ at: "stopped", why: arrival.kind === "code" ? "no-session" : "none" });
          return;
        }
      }

      setEmail(session.user.email ?? "");

      const { data: level } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      if (level?.nextLevel === "aal2" && level.currentLevel !== "aal2") {
        const { data: factors } = await sb.auth.mfa.listFactors();
        setFactorId(factors?.totp?.find((f) => f.status === "verified")?.id ?? null);
      }
      setStage({ at: "form" });
    };

    open().catch((e) => {
      setError(errorText(e, "Could not check the reset link."));
      setStage({ at: "stopped", why: "no-session" });
    });
  }, [configured, arrival]);

  if (!configured) return <SetupNotice />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const blocker = passwordBlocker(password, confirm);
    if (blocker) {
      setError(blocker);
      return;
    }
    const needsCode = factorId !== null && !codeAccepted;
    if (needsCode && !/^\d{6}$/.test(cleanCode(code))) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }

    setBusy(true);
    try {
      const sb = getSupabase();
      if (needsCode && factorId) {
        const { error: codeErr } = await sb.auth.mfa.challengeAndVerify({ factorId, code: cleanCode(code) });
        if (codeErr) {
          setError("That code was not accepted. Check your authenticator app and try again. Your password has not changed.");
          return;
        }
        setCodeAccepted(true);
      }

      const { error: updateErr } = await sb.auth.updateUser({ password });
      if (updateErr) {
        const why = updateFailure(updateErr);
        if (why === "session-gone") {
          clearRecovery();
          setStage({ at: "stopped", why: "no-session" });
        } else if (why === "same") {
          setError("That is the password this account already has. Choose a different one, or go back and sign in with it.");
        } else if (why === "weak") {
          setError("That password is too easy to guess. Use a longer one that you do not use anywhere else.");
        } else if (why === "needs-code") {
          setError(
            "This account is protected by an authenticator app, and its code is needed to change the password. " +
              "If you no longer have the app, ask the admin to reset your sign-in."
          );
        } else {
          setError(errorText(updateErr, "Could not change the password. Try again."));
        }
        return;
      }

      // The old password may be known to someone else: end every other session.
      const { error: outErr } = await sb.auth.signOut({ scope: "others" });
      clearRecovery();
      await refreshProfile();
      setStage({ at: "done", othersSignedOut: !outErr });
    } catch (err) {
      setError(errorText(err, "Could not change the password. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const askAgain = (
    <Link to="/forgot-password" className={`${primaryBtnCls} block text-center no-underline`}>
      Send a new link
    </Link>
  );

  return (
    <AuthLayout
      kicker="Account recovery"
      title="Choose a new password"
      subtitle={stage.at === "form" && email ? `For ${email}` : undefined}
    >
      {error && (
        <div role="alert" className={errorBoxCls}>
          {error}
        </div>
      )}

      {stage.at === "checking" && (
        <p className="py-6 text-center text-xs uppercase tracking-widest text-neutral-400">Checking your link…</p>
      )}

      {stage.at === "stopped" && stage.why === "refused" && (
        <div>
          <div className={infoBoxCls}>
            This reset link has expired or was already used. A link works once, for one hour. Ask for a new one.
          </div>
          {askAgain}
        </div>
      )}

      {stage.at === "stopped" && stage.why === "no-session" && (
        <div>
          <div className={infoBoxCls}>
            This reset link could not be used here. It works once, for one hour, and only in the browser where you
            asked for it. Ask for a new link and open it on this device, in this browser.
          </div>
          {askAgain}
        </div>
      )}

      {stage.at === "stopped" && stage.why === "none" && (
        <div>
          <div className={infoBoxCls}>
            To choose a new password, open the link in the reset email. If you have no email yet, ask for one.
          </div>
          {askAgain}
          <p className="pt-3 text-center text-xs text-neutral-500">
            <Link to="/login" className="underline hover:text-neutral-900">
              Back to sign in
            </Link>
          </p>
        </div>
      )}

      {stage.at === "form" && (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div>
            <label className={labelCls} htmlFor="new-password">
              New password ({MIN_PASSWORD}+ characters)
            </label>
            <PasswordInput id="new-password" autoComplete="new-password" value={password} onChange={setPassword} />
          </div>
          <div>
            <label className={labelCls} htmlFor="confirm-password">
              Type it again
            </label>
            <PasswordInput id="confirm-password" autoComplete="new-password" value={confirm} onChange={setConfirm} />
          </div>
          {factorId !== null && !codeAccepted && (
            <div>
              <label className={labelCls} htmlFor="reset-code">
                Authenticator code
              </label>
              <input
                id="reset-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={7}
                placeholder="123 456"
                className={inputCls}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <p className="mt-1.5 text-[0.7rem] leading-relaxed text-neutral-500">
                This account is protected by an authenticator app. Enter the 6-digit code it shows now.
              </p>
            </div>
          )}
          <button type="submit" disabled={busy} className={primaryBtnCls}>
            {busy ? "Saving…" : "Save new password"}
          </button>
        </form>
      )}

      {stage.at === "done" && (
        <div>
          <div role="status" className={infoBoxCls}>
            Your password has been changed. Use the new one from now on.{" "}
            {stage.othersSignedOut
              ? "Any other device that was signed in to this account has been signed out."
              : "Other devices could not be signed out: sign out on them yourself if someone else may know the old password."}
          </div>
          <button type="button" onClick={() => navigate(homeForRole(role), { replace: true })} className={primaryBtnCls}>
            Continue
          </button>
        </div>
      )}
    </AuthLayout>
  );
}
