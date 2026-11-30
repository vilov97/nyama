import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import { getSupabase, isSupabaseConfigured, type AppRole } from "../lib/supabase";
import { staffMfaRequired } from "./roles";

type AuthState = {
  /** False until VITE_SUPABASE_* env is wired (Phase 0). Pages degrade gracefully. */
  configured: boolean;
  user: User | null;
  session: Session | null;
  /** UX-only role mirror. Postgres RLS re-authorizes every query (audit §5.5). */
  role: AppRole | null;
  /**
   * Where `role` came from. "jwt" = trusted app_metadata claim (works even when
   * PostgREST is rejecting tokens); "profile" = profiles row; "none" = unknown.
   */
  roleSource: "jwt" | "profile" | "none";
  /**
   * Non-null when the role could not be confirmed. Surfacing this matters: a
   * failed profile read must never silently downgrade an admin to customer.
   */
  roleError: string | null;
  /** True when staff (manager/admin) has no verified TOTP factor (audit F-08). */
  mfaRequired: boolean;
  /** True when a verified factor exists but the session is still aal1. */
  mfaStepUpRequired: boolean;
  /** 'aal1' (password only) or 'aal2' (second factor completed). */
  aal: "aal1" | "aal2" | null;
  loading: boolean;
  /**
   * True while a signed-in user's role is still being looked up and none is
   * known yet. Guards must wait on this rather than treat "no role yet" as
   * "wrong role".
   */
  roleResolving: boolean;
  /** Re-reads the current session and its role. Safe to call right after sign-in. */
  refreshProfile: () => Promise<void>;
  signOutEverywhere: () => Promise<void>;
};

const AuthCtx = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRole] = useState<AppRole | null>(null);
  const [roleSource, setRoleSource] = useState<"jwt" | "profile" | "none">("none");
  const [roleError, setRoleError] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaStepUpRequired, setMfaStepUpRequired] = useState(false);
  const [aal, setAal] = useState<"aal1" | "aal2" | null>(null);
  const [loading, setLoading] = useState(true);
  const [roleLoading, setRoleLoading] = useState(false);

  // Lookups overlap (initial load, sign-in event, an explicit refresh). Only
  // the most recently started one may write state, so a slow or stale lookup
  // can never overwrite a newer answer.
  const syncSeq = useRef(0);
  const syncedUserId = useRef<string | null>(null);

  const syncProfile = useCallback(async (user: User | null | undefined) => {
    const seq = ++syncSeq.current;
    const stale = () => seq !== syncSeq.current;

    if (!user) {
      syncedUserId.current = null;
      setRole(null);
      setRoleSource("none");
      setRoleError(null);
      setMfaRequired(false);
      setMfaStepUpRequired(false);
      setAal(null);
      setRoleLoading(false);
      return;
    }

    // A different account: drop the previous account's role straight away so
    // it is never applied to the new one while the lookup is in flight.
    if (syncedUserId.current !== user.id) {
      syncedUserId.current = user.id;
      setRole(null);
      setRoleSource("none");
      setRoleError(null);
      setMfaRequired(false);
      setMfaStepUpRequired(false);
      setAal(null);
    }
    setRoleLoading(true);

    try {
      // The app_metadata.user_role claim is set server-side by an admin and is
      // signed into the JWT, so it is safe to trust for UX routing. It also keeps
      // the portal correct when PostgREST cannot read profiles (e.g. a token
      // verification outage), instead of silently demoting the user.
      const jwtRole = (user.app_metadata as { user_role?: AppRole } | undefined)?.user_role;

      const supabase = getSupabase();
      const { data, error } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .single();
      if (stale()) return;

      let resolved: AppRole;
      let source: "jwt" | "profile";
      let problem: string | null = null;
      if (!error && data?.role) {
        resolved = data.role as AppRole;
        source = "profile";
      } else if (jwtRole) {
        resolved = jwtRole;
        source = "jwt";
        problem = error
          ? `Could not read your profile (${error.message}); using the role from your token instead.`
          : null;
      } else {
        setRole(null);
        setRoleSource("none");
        setRoleError(error?.message ?? "Your account has no role assigned yet.");
        setMfaRequired(false);
        setMfaStepUpRequired(false);
        setAal(null);
        return;
      }

      // Staff must complete two factors. Two distinct cases:
      //   mfaRequired        — no verified factor yet, so they must enrol
      //   mfaStepUpRequired  — factor verified but this session is only aal1,
      //                        so they must verify (otherwise abandoning the
      //                        prompt would leave a usable password-only session)
      let needsEnrol = false;
      let needsStepUp = false;
      let level: "aal1" | "aal2" | null = null;
      if (staffMfaRequired(resolved, user.app_metadata)) {
        const [{ data: factors, error: fErr }, { data: levels, error: lErr }] =
          await Promise.all([
            supabase.auth.mfa.listFactors(),
            supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
          ]);
        if (stale()) return;

        if (fErr || lErr) {
          // A failed check must fail closed: assume the user still owes a factor.
          needsEnrol = true;
        } else {
          const verified = factors?.totp?.some((f) => f.status === "verified") ?? false;
          needsEnrol = !verified;
          level = (levels?.currentLevel as "aal1" | "aal2" | null) ?? null;
          needsStepUp =
            verified && levels?.currentLevel === "aal1" && levels?.nextLevel === "aal2";
        }
      }

      // Role and second-factor status land together, so a guard never sees a
      // staff role without knowing whether a factor is still owed.
      setRole(resolved);
      setRoleSource(source);
      setRoleError(problem);
      setMfaRequired(needsEnrol);
      setMfaStepUpRequired(needsStepUp);
      setAal(level);
    } finally {
      if (!stale()) setRoleLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }
    let mounted = true;
    const init = async () => {
      try {
        const { data } = await getSupabase().auth.getSession();
        if (!mounted) return;
        setSession(data.session);
        await syncProfile(data.session?.user);
      } catch {
        if (mounted) setSession(null);
      } finally {
        if (mounted) setLoading(false);
      }
    };
    const { data: sub } = getSupabase().auth.onAuthStateChange(
      async (_event, next) => {
        if (!mounted) return;
        setSession(next);
        await syncProfile(next?.user);
      }
    );
    void init();
    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [syncProfile]);

  // Reads the session from the client rather than from React state: a caller
  // that has just signed in still holds the callback from before the sign-in,
  // and state captured there would say "nobody is signed in".
  const refreshProfile = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const { data } = await getSupabase().auth.getSession();
    setSession(data.session);
    await syncProfile(data.session?.user);
  }, [syncProfile]);

  const signOutEverywhere = useCallback(async () => {
    if (isSupabaseConfigured) {
      await getSupabase().auth.signOut({ scope: "global" });
    }
    setSession(null);
    await syncProfile(null);
  }, [syncProfile]);

  return (
    <AuthCtx.Provider
      value={{
        configured: isSupabaseConfigured,
        user: session?.user ?? null,
        session,
        role,
        roleSource,
        roleError,
        mfaRequired,
        mfaStepUpRequired,
        aal,
        loading,
        roleResolving: roleLoading && role === null && session !== null,
        refreshProfile,
        signOutEverywhere,
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}

// Re-export the User type helper for pages (keeps imports tidy).
export type { User };
