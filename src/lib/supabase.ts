import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { markRecovery } from "./passwordReset";

// Canonical app roles — must match the `app_role` enum in
// docs/supabase-auth-schema.sql (audit §5.1).
export type AppRole =
  | "customer"
  | "rider"
  | "kitchen"
  | "assistant_manager"
  | "manager"
  | "admin";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** False until the deploy is wired to Supabase (Phase 0). Pages degrade to a setup notice. */
export const isSupabaseConfigured = Boolean(url && anonKey);

let client: SupabaseClient | null = null;

/**
 * Lazily-created Supabase client (PKCE flow, refresh rotation).
 * Throws a clear error when env is missing instead of failing at import time,
 * so the public marketing pages still render without configuration.
 */
export function getSupabase(): SupabaseClient {
  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY."
    );
  }
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        flowType: "pkce",
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    });
    // Supabase announces a session that came from a password-reset link once,
    // as soon as it has used the link. Listening from the moment the client
    // exists means the announcement cannot be missed by a page that mounts
    // later. /reset-password reads the note this leaves.
    client.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" && session) markRecovery(session.user.id);
    });
  }
  return client;
}
