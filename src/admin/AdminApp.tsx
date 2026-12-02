import { useCallback, useEffect, useState } from "react";
import { getSupabase, type AppRole } from "../lib/supabase";
import PortalShell, {
  fieldCls,
  fieldLabelCls,
  Card,
  Empty,
  portalErrorCls,
  smallBtnCls,
  tdCls,
  thCls,
} from "../auth/PortalShell";
import { ROLE_LABEL } from "../auth/roles";
import { errorText } from "../lib/errors";
import StaffPanel from "./manager/StaffPanel";
import AdminOverview from "./AdminOverview";
import AuditTrail from "./AuditTrail";

type Profile = {
  id: string;
  full_name: string | null;
  role: AppRole;
  phone: string | null;
  is_active: boolean;
  created_at: string;
};

/**
 * The users whose name, phone, role or status holds every word typed.
 * "kitchen off" finds kitchen staff who are switched off.
 */
export function findUsers<T extends { full_name: string | null; phone: string | null; role: AppRole; is_active: boolean }>(
  users: readonly T[],
  query: string
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...users];
  return users.filter((u) => {
    const text = [u.full_name ?? "", u.phone ?? "", ROLE_LABEL[u.role] ?? u.role, u.is_active ? "active" : "switched off"]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const ROLES: AppRole[] = ["customer", "rider", "kitchen", "assistant_manager", "manager", "admin"];

/**
 * Admin panel: the day at a glance with the way to every working screen
 * (AdminOverview), then staff registration, role assignment and the audit
 * trail in plain words (AuditTrail; audit P-16/17/20). Roles and on/off go through staff_set_role() and
 * staff_set_active(), which write the signed claim as well as the profile, so
 * the two cannot drift apart. The person is signed out and picks the change up
 * at their next sign-in.
 */
export default function AdminApp() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  /** Counts the changes made on this page, so the audit trail below shows each one at once. */
  const [changes, setChanges] = useState(0);
  /** What is typed in the search box over the user list. */
  const [find, setFind] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = getSupabase();
      const profilesRes = await sb.from("profiles").select("id, full_name, role, phone, is_active, created_at")
        .order("created_at", { ascending: false }).limit(100);
      if (profilesRes.error) throw profilesRes.error;
      setProfiles((profilesRes.data as Profile[]) ?? []);
    } catch (e) {
      setError(errorText(e, "Could not load admin data."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setRole = async (id: string, role: AppRole) => {
    setBusy(id);
    setError(null);
    try {
      const { error: uErr } = await getSupabase().rpc("staff_set_role", { p_id: id, p_role: role });
      if (uErr) throw uErr;
      setChanges((n) => n + 1);
      await load();
    } catch (e) {
      setError(errorText(e, "Role change rejected."));
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (id: string, next: boolean) => {
    setBusy(id);
    setError(null);
    try {
      const { error: uErr } = await getSupabase().rpc("staff_set_active", {
        p_id: id,
        p_active: next,
      });
      if (uErr) throw uErr;
      setChanges((n) => n + 1);
      await load();
    } catch (e) {
      setError(errorText(e, "Update rejected."));
    } finally {
      setBusy(null);
    }
  };

  const shownProfiles = findUsers(profiles, find);

  return (
    <PortalShell kicker="Admin · Control room" title="The shop today">
      {/* Loads by itself: a problem with the user list below must not hide it, nor the other way round. */}
      <AdminOverview />
      {error && <div className={portalErrorCls}>{error}</div>}
      {loading ? (
        <p className="py-8 text-center text-sm uppercase tracking-widest text-neutral-500">
          Loading…
        </p>
      ) : (
        <>
          <StaffPanel
            actorRole="admin"
            showList={false}
            onChanged={() => {
              setChanges((n) => n + 1);
              void load();
            }}
          />

          <Card title="All users — assign roles">
            {profiles.length === 0 ? (
              <Empty text="No users yet." />
            ) : (
              <>
              <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-2">
                <label className={`${fieldLabelCls} min-w-0 flex-1 basis-56`}>
                  Search users
                  <input
                    type="search"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    placeholder="Name, phone or role"
                    autoComplete="off"
                    className={`${fieldCls} mt-1.5`}
                  />
                </label>
                <p role="status" className="pb-2 text-sm font-semibold tabular-nums text-neutral-800">
                  {find.trim() === ""
                    ? `${profiles.length} ${profiles.length === 1 ? "user" : "users"}`
                    : `${shownProfiles.length} of ${profiles.length} users`}
                </p>
              </div>
              {shownProfiles.length === 0 ? (
                <Empty text={`No user matches “${find.trim()}”.`} />
              ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Name</th>
                      <th className={thCls}>Phone</th>
                      <th className={thCls}>Role</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownProfiles.map((p) => (
                      <tr key={p.id}>
                        <td className={tdCls}>
                          <span className="font-semibold text-neutral-900">{p.full_name || "No name"}</span>

                        </td>
                        <td className={`${tdCls} tabular-nums`}>{p.phone || "—"}</td>
                        <td className={tdCls}>
                          <select
                            disabled={busy === p.id}
                            value={p.role}
                            onChange={(e) => void setRole(p.id, e.target.value as AppRole)}
                            className="rounded border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900"
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                            ))}
                          </select>
                        </td>
                        <td className={tdCls}>
                          {p.is_active ? "Active" : <span className="font-semibold text-red-700">Switched off</span>}
                        </td>
                        <td className={tdCls}>
                          <button
                            disabled={busy === p.id}
                            onClick={() => void setActive(p.id, !p.is_active)}
                            className={smallBtnCls}
                          >
                            {p.is_active ? "Switch off" : "Switch on"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              )}
              </>
            )}
            <p className="pt-4 text-sm leading-relaxed text-neutral-600">
              Every change is logged in the audit trail below. Changing a role or switching an
              account off signs that person out; a new role applies from their
              next sign-in. New staff are added with the form above.
            </p>
          </Card>

        </>
      )}
      {/* Loads by itself, and stays put while the lists above reload, so its filters are kept. */}
      <AuditTrail refreshKey={changes} />
    </PortalShell>
  );
}
