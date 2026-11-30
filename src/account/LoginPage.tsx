import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { User } from "@supabase/supabase-js";
import { getSupabase, type AppRole } from "../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import AuthLayout, {
  errorBoxCls,
  infoBoxCls,
  inputCls,
  labelCls,
  primaryBtnCls,
} from "../auth/AuthLayout";
import PasswordInput from "../auth/PasswordInput";
import { CUSTOMER_LOGIN, afterSignIn } from "../auth/roles";
import { cart } from "../lib/cart";
import SetupNotice from "../components/SetupNotice";
import { authErrorDetail, describeAuthError } from "../lib/authErrors";

/**
 * Email+password login with TOTP second step when the account has a
 * verified factor. All failures show GENERIC messages (anti-enumeration,
 * audit §6.4). Staff without MFA are forced through /mfa-enroll by
 * RequireRole after login.
 *
 * There are two doors onto the same form. `/login` is the customers' one,
 * reached from the shop and from checkout. `/staff/login` (`staff`) is for
 * riders, kitchen and managers, and is not linked from the shop. Either door
 * accepts any account and sends the person where their role belongs, so
 * nobody is locked out by using the wrong one. A guard that turned someone
 * away passes `state.from`, and they are taken back there once signed in.
 */
export default function LoginPage({ staff = false }: { staff?: boolean }) {
  const { configured, refreshProfile, user: sessionUser, role: sessionRole, loading, roleResolving } =
    useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: unknown } | null)?.from;
  const cameFrom = typeof from === "string" ? from : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"credentials" | "mfa">("credentials");
  const [factorId, setFactorId] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set once the form is used; from then on the form's own flow decides where to go.
  const submitted = useRef(false);

  // Someone who is already signed in and opens this page (the "Sign in" link,
  // the back button, a bookmark) is taken to their own page instead of being
  // shown an empty form, which reads as "you were logged out".
  useEffect(() => {
    if (submitted.current) return;
    if (loading || roleResolving || !sessionUser || !sessionRole) return;
    navigate(afterSignIn(sessionRole, cameFrom, cart.get().length > 0), { replace: true });
  }, [loading, roleResolving, sessionUser, sessionRole, navigate, cameFrom]);

  if (!configured) return <SetupNotice />;

  const roleAndGo = async (user: User) => {
    // Prefer the signed app_metadata claim: it is authoritative for routing and
    // still works when the profiles read is unavailable (e.g. token-verification
    // problems), so a valid admin is never silently sent to the customer portal.
    const claimed = (user.app_metadata as { user_role?: AppRole } | undefined)?.user_role;
    let role: AppRole = claimed ?? "customer";

    const { data, error } = await getSupabase()
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (!error && data?.role) {
      role = data.role as AppRole;
    } else if (!claimed) {
      setError(
        "Signed in, but your role could not be loaded. Ask an admin to check your account."
      );
      setDetail(error?.message ?? null);
    }

    await refreshProfile();
    // Back to the page that asked for the sign-in when this role may open it;
    // a customer on the way to paying goes to checkout; otherwise their own page.
    navigate(afterSignIn(role, cameFrom, cart.get().length > 0), { replace: true });
  };

  const handleCredentials = async (e: FormEvent) => {
    e.preventDefault();
    submitted.current = true;
    setError(null);
    setDetail(null);
    setBusy(true);
    try {
      const sb = getSupabase();
      const { data, error: signErr } = await sb.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signErr || !data.user) {
        setError(describeAuthError(signErr) ?? "Invalid email or password. Please try again.");
        setDetail(authErrorDetail(signErr));
        return;
      }
      const { data: factors } = await sb.auth.mfa.listFactors();
      const verified =
        factors?.totp?.filter((f) => f.status === "verified") ?? [];
      if (verified.length > 0 && verified[0]) {
        const { data: ch, error: chErr } = await sb.auth.mfa.challenge({
          factorId: verified[0].id,
        });
        if (chErr || !ch) {
          setError("Could not start the MFA challenge. Please try again.");
          return;
        }
        setFactorId(verified[0].id);
        setChallengeId(ch.id);
        setStep("mfa");
        return;
      }
      await roleAndGo(data.user);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleMfa = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDetail(null);
    setBusy(true);
    try {
      const sb = getSupabase();
      const { data, error: vErr } = await sb.auth.mfa.verify({
        factorId,
        challengeId,
        code: code.trim().replace(/\s+/g, ""),
      });
      if (vErr || !data.user) {
        setError("Invalid authentication code. Please try again.");
        setDetail(authErrorDetail(vErr));
        return;
      }
      await roleAndGo(data.user);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      kicker={staff ? "Staff access" : "Your account"}
      title={step === "mfa" ? "Enter your code" : staff ? "Staff sign in" : "Sign in"}
      subtitle={
        step === "mfa"
          ? "Open your authenticator app and enter the 6-digit code."
          : staff
            ? "For riders, kitchen and managers. Staff accounts are set up by the manager."
            : cameFrom === "/checkout"
              ? "Sign in to finish your order. Your basket is kept."
              : "Sign in to pay for an order and to see your orders."
      }
    >
      {error && (
        <div className={errorBoxCls}>
          {error}
          {detail && (
            <details className="mt-1.5 opacity-70">
              <summary className="cursor-pointer select-none">Technical details</summary>
              <p className="mt-1 break-words font-mono text-[0.65rem] leading-snug">{detail}</p>
            </details>
          )}
        </div>
      )}

      {step === "credentials" ? (
        <form onSubmit={handleCredentials} className="space-y-4">
          <div>
            <label className={labelCls} htmlFor="email">Email</label>
            <input
              id="email" type="email" required autoComplete="email"
              className={inputCls} placeholder="you@example.com"
              value={email} onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="password">Password</label>
            <PasswordInput
              id="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={setPassword}
            />
          </div>
          <button type="submit" disabled={busy} className={primaryBtnCls}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <div className="flex items-center justify-between pt-1 text-xs">
            <Link to="/forgot-password" className="text-neutral-500 underline hover:text-neutral-900">
              Forgot password?
            </Link>
            {staff ? (
              <Link to={CUSTOMER_LOGIN} className="text-neutral-500 underline hover:text-neutral-900">
                Customer? Sign in here
              </Link>
            ) : (
              <Link to="/signup" className="text-neutral-500 underline hover:text-neutral-900">
                New customer? Sign up
              </Link>
            )}
          </div>
        </form>
      ) : (
        <form onSubmit={handleMfa} className="space-y-4">
          <div className={infoBoxCls}>
            Password accepted. This account is protected with two-factor
            authentication.
          </div>
          <div>
            <label className={labelCls} htmlFor="code">6-digit code</label>
            <input
              id="code" inputMode="numeric" autoComplete="one-time-code" required
              className={`${inputCls} text-center text-lg tracking-[0.3em]`}
              placeholder="000000" maxLength={6}
              value={code} onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <button type="submit" disabled={busy} className={primaryBtnCls}>
            {busy ? "Verifying…" : "Verify & sign in"}
          </button>
          <button
            type="button"
            onClick={() => { setStep("credentials"); setCode(""); setError(null); }}
            className="w-full py-1 text-center text-xs text-neutral-500 underline hover:text-neutral-900"
          >
            Back to password
          </button>
        </form>
      )}
    </AuthLayout>
  );
}
