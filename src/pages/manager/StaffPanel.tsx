import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getSupabase, type AppRole } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls, tdCls, thCls } from "../../auth/PortalShell";
import { ROLE_LABEL } from "../../auth/roles";
import { errorText } from "../../lib/errors";
import {
  EMPTY_STAFF_FORM,
  registrableRoles,
  staffFormProblem,
  staffRegisterArgs,
  welcomeText,
  type StaffField,
  type StaffForm,
  type StaffRole,
} from "../../lib/staff";
import { fieldCls, fieldLabelCls, primarySmallBtnCls } from "./ui";

type StaffRow = {
  id: string;
  full_name: string | null;
  role: AppRole;
  phone: string | null;
  email: string | null;
  is_active: boolean;
  max_stops: number;
  last_sign_in_at: string | null;
  created_at: string;
  can_manage: boolean;
};

/** Sign-in details to hand over. The password exists only here, once. */
type Handover = {
  kind: "created" | "promoted" | "reset";
  name: string;
  email: string;
  role?: AppRole;
  password: string | null;
};

type RegisterResult = {
  id: string;
  email: string;
  role: AppRole;
  full_name: string;
  created: boolean;
  temp_password: string | null;
};

/**
 * Staff accounts. A manager registers riders and assistant managers here; an
 * admin can also register kitchen staff and managers. Nobody is added through
 * the Supabase dashboard any more.
 *
 * The work is done by database functions (staff_register, staff_set_active,
 * staff_reset_password) that check the caller's role themselves, so hiding a
 * button here is a convenience and not the protection.
 */
export default function StaffPanel({
  actorRole,
  showList = true,
  onChanged,
}: {
  actorRole: AppRole | null;
  /** The admin page has its own table of every user, so it shows the form only. */
  showList?: boolean;
  onChanged?: () => void;
}) {
  const roles = registrableRoles(actorRole);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(showList);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<StaffForm>(EMPTY_STAFF_FORM);
  const [problem, setProblem] = useState<{ field: StaffField; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [copied, setCopied] = useState(false);
  const [showOff, setShowOff] = useState(false);

  const load = useCallback(async () => {
    if (!showList) return;
    setLoading(true);
    try {
      const { data, error: qErr } = await getSupabase().rpc("staff_list");
      if (qErr) throw qErr;
      setStaff((data as StaffRow[]) ?? []);
    } catch (e) {
      setError(errorText(e, "Could not load the staff list."));
    } finally {
      setLoading(false);
    }
  }, [showList]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof StaffForm>(key: K, value: StaffForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (problem?.field === key) setProblem(null);
  };

  const register = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const bad = staffFormProblem(form, actorRole);
    setProblem(bad);
    if (bad) return;
    setSaving(true);
    try {
      const { data, error: rErr } = await getSupabase().rpc("staff_register", staffRegisterArgs(form));
      if (rErr) throw rErr;
      const res = data as RegisterResult;
      setHandover({
        kind: res.created ? "created" : "promoted",
        name: res.full_name,
        email: res.email,
        role: res.role,
        password: res.temp_password,
      });
      setCopied(false);
      setForm({ ...EMPTY_STAFF_FORM, role: form.role });
      await load();
      onChanged?.();
    } catch (err) {
      setError(errorText(err, "Could not register this person."));
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (row: StaffRow, next: boolean) => {
    if (
      !next &&
      !window.confirm(
        `Switch off ${row.full_name || "this account"}?\n\nThey are signed out and cannot sign in until you switch them on again.`
      )
    ) {
      return;
    }
    setBusyId(row.id);
    setError(null);
    try {
      const { error: rErr } = await getSupabase().rpc("staff_set_active", {
        p_id: row.id,
        p_active: next,
      });
      if (rErr) throw rErr;
      await load();
      onChanged?.();
    } catch (err) {
      setError(errorText(err, "Could not change this account."));
    } finally {
      setBusyId(null);
    }
  };

  const resetPassword = async (row: StaffRow) => {
    if (
      !window.confirm(
        `Give ${row.full_name || "this person"} a new password?\n\nTheir old password stops working and they are signed out.`
      )
    ) {
      return;
    }
    setBusyId(row.id);
    setError(null);
    try {
      const { data, error: rErr } = await getSupabase().rpc("staff_reset_password", { p_id: row.id });
      if (rErr) throw rErr;
      const res = data as { email: string; temp_password: string };
      setHandover({
        kind: "reset",
        name: row.full_name || res.email,
        email: res.email,
        password: res.temp_password,
      });
      setCopied(false);
    } catch (err) {
      setError(errorText(err, "Could not reset the password."));
    } finally {
      setBusyId(null);
    }
  };

  const copyHandover = async () => {
    if (!handover?.password) return;
    try {
      await navigator.clipboard.writeText(
        welcomeText({
          name: handover.name,
          email: handover.email,
          password: handover.password,
          siteUrl: window.location.origin,
        })
      );
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const active = staff.filter((s) => s.is_active);
  const off = staff.filter((s) => !s.is_active);
  const visible = showOff ? staff : active;
  const fieldError = (field: StaffField) =>
    problem?.field === field ? (
      <p className="mt-1 text-[0.65rem] font-semibold text-red-600">{problem.message}</p>
    ) : null;

  return (
    <>
      {error && <div className={portalErrorCls}>{error}</div>}

      {handover && (
        <div
          role="status"
          className="mb-6 border-2 border-neutral-900 bg-[#fffdf0] p-4 text-xs leading-relaxed text-neutral-800"
        >
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-bold text-neutral-900">
              {handover.kind === "created" && `${handover.name} is registered`}
              {handover.kind === "promoted" &&
                `${handover.name} is now ${handover.role ? ROLE_LABEL[handover.role].toLowerCase() : "staff"}`}
              {handover.kind === "reset" && `New password for ${handover.name}`}
            </p>
            <button onClick={() => setHandover(null)} className={smallBtnCls}>
              Done
            </button>
          </div>
          {handover.password ? (
            <>
              <p className="mt-1">
                Give them these sign-in details now. The password is shown this once and is not
                saved anywhere you can read it again.
              </p>
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-neutral-500">Email</dt>
                <dd className="break-all font-mono text-neutral-900">{handover.email}</dd>
                <dt className="text-neutral-500">Password</dt>
                <dd className="break-all font-mono text-base font-bold text-neutral-900">
                  {handover.password}
                </dd>
              </dl>
              <button onClick={() => void copyHandover()} className={`mt-3 ${primarySmallBtnCls}`}>
                {copied ? "Copied" : "Copy message to send"}
              </button>
            </>
          ) : (
            <p className="mt-1">
              {handover.email} already had a customer account, so it was upgraded. They keep their
              own password. They were signed out and must sign in again to see their new page.
            </p>
          )}
        </div>
      )}

      {roles.length > 0 && (
        <Card title="Register staff">
          <form onSubmit={(e) => void register(e)} noValidate>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="staff-name" className={fieldLabelCls}>
                  Full name
                </label>
                <input
                  id="staff-name"
                  value={form.full_name}
                  onChange={(e) => set("full_name", e.target.value)}
                  autoComplete="off"
                  className={fieldCls}
                />
                {fieldError("full_name")}
              </div>
              <div>
                <label htmlFor="staff-role" className={fieldLabelCls}>
                  Role
                </label>
                <select
                  id="staff-role"
                  value={form.role}
                  onChange={(e) => set("role", e.target.value as StaffRole)}
                  className={fieldCls}
                >
                  {roles.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
                {fieldError("role")}
              </div>
              <div>
                <label htmlFor="staff-email" className={fieldLabelCls}>
                  Email (they sign in with it)
                </label>
                <input
                  id="staff-email"
                  type="email"
                  inputMode="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                  autoComplete="off"
                  className={fieldCls}
                />
                {fieldError("email")}
              </div>
              <div>
                <label htmlFor="staff-phone" className={fieldLabelCls}>
                  Phone
                </label>
                <input
                  id="staff-phone"
                  type="tel"
                  inputMode="tel"
                  placeholder="0712 345 678"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  autoComplete="off"
                  className={fieldCls}
                />
                {fieldError("phone")}
              </div>
              {form.role === "rider" && (
                <div>
                  <label htmlFor="staff-stops" className={fieldLabelCls}>
                    Most stops on one run
                  </label>
                  <input
                    id="staff-stops"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={50}
                    value={form.max_stops}
                    onChange={(e) => set("max_stops", e.target.value)}
                    className={fieldCls}
                  />
                  {fieldError("max_stops")}
                </div>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="submit" disabled={saving} className={primarySmallBtnCls}>
                {saving ? "Registering…" : "Register"}
              </button>
              <p className="max-w-md text-[0.65rem] leading-relaxed text-neutral-500">
                You get a one-time password to hand over. If this person already signed up as a
                customer with the same email, that account becomes their staff account.
              </p>
            </div>
          </form>
        </Card>
      )}

      {showList && (
        <Card title={`Staff (${active.length} active)`}>
          {loading ? (
            <Empty text="Loading…" />
          ) : staff.length === 0 ? (
            <Empty text="No staff yet. Register the first rider above." />
          ) : (
            <>
              {visible.length === 0 ? (
                <Empty text="No active staff." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        <th className={thCls}>Name</th>
                        <th className={thCls}>Role</th>
                        <th className={thCls}>Phone</th>
                        <th className={thCls}>Signs in with</th>
                        <th className={thCls}>Last sign-in</th>
                        <th className={thCls}>Status</th>
                        <th className={thCls}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((s) => (
                        <tr key={s.id} className={s.is_active ? "" : "opacity-60"}>
                          <td className={tdCls}>
                            {s.full_name || "—"}
                            {s.role === "rider" && (
                              <span className="block text-[0.6rem] text-neutral-400">
                                up to {s.max_stops} stops
                              </span>
                            )}
                          </td>
                          <td className={tdCls}>{ROLE_LABEL[s.role] ?? s.role}</td>
                          <td className={tdCls}>{s.phone || "—"}</td>
                          <td className={`${tdCls} break-all`}>{s.email || "—"}</td>
                          <td className={`${tdCls} whitespace-nowrap`}>
                            {s.last_sign_in_at ? new Date(s.last_sign_in_at).toLocaleDateString() : "Never"}
                          </td>
                          <td className={tdCls}>{s.is_active ? "Active" : "Switched off"}</td>
                          <td className={tdCls}>
                            {s.can_manage ? (
                              <div className="flex flex-wrap gap-1">
                                <button
                                  disabled={busyId === s.id}
                                  onClick={() => void setActive(s, !s.is_active)}
                                  className={smallBtnCls}
                                >
                                  {s.is_active ? "Switch off" : "Switch on"}
                                </button>
                                {s.is_active && (
                                  <button
                                    disabled={busyId === s.id}
                                    onClick={() => void resetPassword(s)}
                                    className={smallBtnCls}
                                  >
                                    New password
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-[0.6rem] text-neutral-400">Admin only</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {off.length > 0 && (
                <button onClick={() => setShowOff((v) => !v)} className={`mt-3 ${smallBtnCls}`}>
                  {showOff ? "Hide switched-off accounts" : `Show switched-off accounts (${off.length})`}
                </button>
              )}
            </>
          )}
        </Card>
      )}
    </>
  );
}
