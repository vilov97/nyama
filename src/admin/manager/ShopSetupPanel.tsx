import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getSupabase } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls } from "../../auth/PortalShell";
import { errorText } from "../../lib/errors";
import {
  SETTING_FIELDS,
  bookedText,
  checkSettings,
  checkSlot,
  dailyCapacity,
  overlapping,
  settingText,
  settingsChanges,
  settingsForm,
  slotChangeWarning,
  slotLabel,
  sortedWindows,
  type SettingForm,
  type SettingKey,
  type SetupWindow,
  type ShopSetup,
  type SlotForm,
} from "../../lib/shopSetup";
import { fieldCls, fieldLabelCls, noticeCls, primarySmallBtnCls } from "./ui";

const warnCls = "border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900";
const inlineErrorCls = "border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-relaxed text-red-700";
const NEW_SLOT: SlotForm = { start: "", end: "", capacity: "12" };

/**
 * Shop setup: the delivery fee, the two "as soon as possible" times, how far
 * ahead customers can book, and the time slots they book into.
 *
 * Every change goes through a database function that checks the caller and
 * writes the audit trail (shop_settings_set, delivery_window_save,
 * delivery_window_remove). The four settings are the admin's; the slots are
 * the manager's and the admin's. A change applies to orders placed after it:
 * an order already placed keeps its fee and its times.
 */
export default function ShopSetupPanel() {
  const [data, setData] = useState<ShopSetup | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [form, setForm] = useState<SettingForm | null>(null);
  const [settingsError, setSettingsError] = useState<{ field: SettingKey | null; text: string } | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [editing, setEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<SlotForm>(NEW_SLOT);
  const [newForm, setNewForm] = useState<SlotForm>(NEW_SLOT);
  const [slotError, setSlotError] = useState<{ where: string; text: string } | null>(null);
  const [slotNotice, setSlotNotice] = useState<string | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);

  const load = useCallback(async (resetForm: boolean) => {
    try {
      const { data: res, error: qErr } = await getSupabase().rpc("shop_setup");
      if (qErr) throw qErr;
      const setup = res as ShopSetup;
      setData(setup);
      setLoadError(null);
      setForm((f) => (resetForm || f === null ? settingsForm(setup.settings) : f));
    } catch (e) {
      setLoadError(errorText(e, "Could not load the shop setup."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
  }, [load]);

  if (loading) {
    return (
      <Card title="Shop settings">
        <Empty text="Loading…" />
      </Card>
    );
  }
  if (!data || !form) {
    return (
      <Card title="Shop settings">
        <div className={portalErrorCls}>{loadError ?? "Could not load the shop setup."}</div>
      </Card>
    );
  }

  const { settings, hours } = data;
  const windows = sortedWindows(data.windows);
  const checked = checkSettings(form);
  const pending = checked.ok ? settingsChanges(settings, checked.values) : [];
  const touched = SETTING_FIELDS.some((f) => form[f.key].trim() !== String(settings[f.key]));

  const saveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSettingsNotice(null);
    if (!checked.ok) {
      setSettingsError({ field: checked.field, text: checked.error });
      return;
    }
    if (pending.length === 0) {
      setSettingsError(null);
      setForm(settingsForm(settings));
      setSettingsNotice("Nothing to save: these are the current settings.");
      return;
    }
    setSavingSettings(true);
    setSettingsError(null);
    try {
      const { error: rErr } = await getSupabase().rpc("shop_settings_set", {
        p_delivery_fee_ksh: checked.values.delivery_fee_ksh,
        p_asap_minutes: checked.values.asap_minutes,
        p_pickup_minutes: checked.values.pickup_minutes,
        p_days_ahead: checked.values.days_ahead,
      });
      if (rErr) throw rErr;
      await load(true);
      setSettingsNotice(`Saved. ${pending.join(". ")}. Orders already placed keep their fee and times.`);
    } catch (err) {
      setSettingsError({ field: null, text: errorText(err, "Could not save the settings. Nothing was changed.") });
    } finally {
      setSavingSettings(false);
    }
  };

  /** One call for add, change and on/off. Returns true when it was saved. */
  const saveSlot = async (
    where: string,
    code: string | null,
    values: { start: string; end: string; capacity: number },
    active: boolean,
    done: string
  ): Promise<boolean> => {
    setBusySlot(where);
    setSlotError(null);
    setSlotNotice(null);
    try {
      const { error: rErr } = await getSupabase().rpc("delivery_window_save", {
        p_code: code,
        p_start: values.start,
        p_end: values.end,
        p_capacity: values.capacity,
        p_active: active,
      });
      if (rErr) throw rErr;
      await load(false);
      setSlotNotice(done);
      return true;
    } catch (err) {
      setSlotError({ where, text: errorText(err, "Could not save the slot. Nothing was changed.") });
      return false;
    } finally {
      setBusySlot(null);
    }
  };

  const startEdit = (w: SetupWindow) => {
    setEditing(w.code);
    setEditForm({ start: w.start_time.slice(0, 5), end: w.end_time.slice(0, 5), capacity: String(w.capacity) });
    setSlotError(null);
    setSlotNotice(null);
  };

  const submitEdit = async (e: FormEvent, w: SetupWindow) => {
    e.preventDefault();
    const res = checkSlot(editForm, hours, windows, w.code);
    if (!res.ok) {
      setSlotError({ where: w.code, text: res.error });
      return;
    }
    const v = res.values;
    if (v.start === w.start_time.slice(0, 5) && v.end === w.end_time.slice(0, 5) && v.capacity === w.capacity) {
      setEditing(null);
      setSlotError(null);
      return;
    }
    const label = slotLabel({ start_time: v.start, end_time: v.end });
    if (await saveSlot(w.code, w.code, v, w.is_active, `Saved. ${label} takes ${v.capacity} a day.`)) {
      setEditing(null);
    }
  };

  const toggle = async (w: SetupWindow) => {
    const turnOn = !w.is_active;
    const values = { start: w.start_time.slice(0, 5), end: w.end_time.slice(0, 5), capacity: w.capacity };
    const warning = slotChangeWarning(w, { ...values, is_active: turnOn });
    if (warning && !window.confirm(`Switch off ${slotLabel(w)}? ${warning}`)) return;
    await saveSlot(
      w.code,
      w.code,
      values,
      turnOn,
      turnOn
        ? `${slotLabel(w)} is on. Customers can book it again.`
        : `${slotLabel(w)} is off. Customers are no longer offered it.`
    );
  };

  const remove = async (w: SetupWindow) => {
    if (!window.confirm(`Remove the ${slotLabel(w)} slot? This cannot be undone.`)) return;
    setBusySlot(w.code);
    setSlotError(null);
    setSlotNotice(null);
    try {
      const { error: rErr } = await getSupabase().rpc("delivery_window_remove", { p_code: w.code });
      if (rErr) throw rErr;
      if (editing === w.code) setEditing(null);
      await load(false);
      setSlotNotice(`The ${slotLabel(w)} slot was removed.`);
    } catch (err) {
      setSlotError({ where: w.code, text: errorText(err, "Could not remove the slot. Nothing was changed.") });
    } finally {
      setBusySlot(null);
    }
  };

  const submitNew = async (e: FormEvent) => {
    e.preventDefault();
    const res = checkSlot(newForm, hours, windows, null);
    if (!res.ok) {
      setSlotError({ where: "new", text: res.error });
      return;
    }
    const label = slotLabel({ start_time: res.values.start, end_time: res.values.end });
    if (await saveSlot("new", null, res.values, true, `Added ${label}, ${res.values.capacity} a day. Customers can book it now.`)) {
      setNewForm(NEW_SLOT);
    }
  };

  const activeCount = windows.filter((w) => w.is_active).length;
  const editCheck = editing ? checkSlot(editForm, hours, windows, editing) : null;
  const newCheck = checkSlot(newForm, hours, windows, null);
  const newOverlap = newCheck.ok ? overlapping(newCheck.values, windows, null) : [];

  return (
    <>
      <Card title="Shop settings">
        <p className="mb-4 text-xs leading-relaxed text-neutral-600">
          What a customer is charged for delivery, how soon an order is promised, and how far ahead
          they can book. A change applies to orders placed from then on; an order already placed
          keeps its fee and its times.
        </p>

        {settingsError && (
          <div role="alert" className={portalErrorCls}>
            {settingsError.text}
          </div>
        )}
        {settingsNotice && (
          <div role="status" className={noticeCls}>
            {settingsNotice}
          </div>
        )}

        {data.can_edit_settings ? (
          <form onSubmit={(e) => void saveSettings(e)} noValidate>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {SETTING_FIELDS.map((f) => {
                const id = `setting-${f.key}`;
                const wrong = settingsError?.field === f.key;
                return (
                  <div key={f.key}>
                    <label htmlFor={id} className={fieldLabelCls}>
                      {f.label} ({f.unit})
                    </label>
                    <input
                      id={id}
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={form[f.key]}
                      aria-invalid={wrong || undefined}
                      aria-describedby={`${id}-help`}
                      disabled={savingSettings}
                      onChange={(e) => {
                        setForm({ ...form, [f.key]: e.target.value });
                        setSettingsError(null);
                        setSettingsNotice(null);
                      }}
                      className={`${fieldCls} ${wrong ? "border-red-500" : ""}`}
                    />
                    <p id={`${id}-help`} className="mt-1 text-[0.65rem] leading-relaxed text-neutral-500">
                      {f.help}
                    </p>
                  </div>
                );
              })}
            </div>

            {pending.length > 0 && (
              <div className={`mt-4 ${warnCls}`}>
                <p className="font-bold">Not saved yet. You are changing:</p>
                <ul className="mt-1 list-disc pl-4">
                  {pending.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button type="submit" disabled={savingSettings || !touched} className={primarySmallBtnCls}>
                {savingSettings ? "Saving…" : "Save settings"}
              </button>
              {touched && !savingSettings && (
                <button
                  type="button"
                  className={smallBtnCls}
                  onClick={() => {
                    setForm(settingsForm(settings));
                    setSettingsError(null);
                    setSettingsNotice(null);
                  }}
                >
                  Undo changes
                </button>
              )}
            </div>
          </form>
        ) : (
          <>
            <dl className="grid gap-px border border-neutral-200 bg-neutral-200 sm:grid-cols-2 lg:grid-cols-4">
              {SETTING_FIELDS.map((f) => (
                <div key={f.key} className="bg-white p-3">
                  <dt className="text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-400">{f.label}</dt>
                  <dd className="mt-1 text-sm font-bold text-neutral-900">{settingText(f.key, settings[f.key])}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-neutral-500">Only the admin can change these.</p>
          </>
        )}

        <p className="mt-4 border-t border-neutral-100 pt-3 text-xs leading-relaxed text-neutral-500">
          Opening hours: {hours.opens} to {hours.closes}. They follow the shifts and are not changed here.
        </p>
      </Card>

      <Card title="Time slots">
        <p className="mb-2 text-xs leading-relaxed text-neutral-600">
          A customer who orders for later picks one of these slots, for delivery or for pickup. Each
          slot takes up to its number of orders a day, delivery and pickup together, then shows as full.
        </p>
        <p className="mb-4 text-xs font-bold text-neutral-900">
          {activeCount === 0
            ? "No slot is on: customers can only order as soon as possible."
            : `${activeCount} of ${windows.length} ${windows.length === 1 ? "slot" : "slots"} on, up to ${dailyCapacity(windows)} booked orders a day.`}
        </p>

        {slotNotice && (
          <div role="status" className={noticeCls}>
            {slotNotice}
          </div>
        )}

        {windows.length === 0 ? (
          <Empty text="No slots yet. Add the first one below." />
        ) : (
          <ul className="mb-6 divide-y divide-neutral-200 border border-neutral-200">
            {windows.map((w) => {
              const label = slotLabel(w);
              const isBusy = busySlot === w.code;
              const isEditing = editing === w.code;
              const editWarning =
                isEditing && editCheck?.ok
                  ? slotChangeWarning(w, { ...editCheck.values, is_active: w.is_active })
                  : null;
              const editOverlap = isEditing && editCheck?.ok ? overlapping(editCheck.values, windows, w.code) : [];
              return (
                <li key={w.code} aria-label={`Slot ${label}`} className={`p-3 ${w.is_active ? "bg-white" : "bg-neutral-50"}`}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-[8.5rem]">
                      <p className={`text-sm font-bold ${w.is_active ? "text-neutral-900" : "text-neutral-500"}`}>{label}</p>
                      <p
                        className={`text-[0.6rem] font-bold uppercase tracking-[0.15em] ${
                          w.is_active ? "text-green-700" : "text-neutral-500"
                        }`}
                      >
                        {w.is_active ? "On" : "Off"}
                      </p>
                    </div>
                    <div className="min-w-[9rem] flex-1 text-xs leading-relaxed text-neutral-600">
                      <p>
                        <span className="font-bold text-neutral-900">{w.capacity}</span> orders a day
                      </p>
                      <p>{bookedText(w)}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {!isEditing && (
                        <button
                          type="button"
                          className={smallBtnCls}
                          disabled={isBusy}
                          aria-label={`Change ${label}`}
                          onClick={() => startEdit(w)}
                        >
                          Change
                        </button>
                      )}
                      <button
                        type="button"
                        className={smallBtnCls}
                        disabled={isBusy || isEditing}
                        aria-label={`${w.is_active ? "Switch off" : "Switch on"} ${label}`}
                        onClick={() => void toggle(w)}
                      >
                        {isBusy && !isEditing ? "Saving…" : w.is_active ? "Switch off" : "Switch on"}
                      </button>
                      {!w.used && (
                        <button
                          type="button"
                          className={smallBtnCls}
                          disabled={isBusy || isEditing}
                          aria-label={`Remove ${label}`}
                          onClick={() => void remove(w)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  {slotError?.where === w.code && (
                    <div role="alert" className={`mt-3 ${inlineErrorCls}`}>
                      {slotError.text}
                    </div>
                  )}

                  {isEditing && (
                    <form
                      onSubmit={(e) => void submitEdit(e, w)}
                      noValidate
                      aria-label={`Change ${label}`}
                      className="mt-3 border-t border-neutral-100 pt-3"
                    >
                      <SlotFields
                        idPrefix={`slot-${w.code}`}
                        form={editForm}
                        disabled={isBusy}
                        onChange={(next) => {
                          setEditForm(next);
                          setSlotError(null);
                        }}
                      />
                      {editWarning && <p className={`mt-3 ${warnCls}`}>{editWarning}</p>}
                      {editOverlap.length > 0 && (
                        <p className="mt-2 text-[0.65rem] leading-relaxed text-neutral-500">
                          Overlaps {editOverlap.join(" and ")}. That is allowed; a customer sees both.
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="submit" disabled={isBusy} className={primarySmallBtnCls}>
                          {isBusy ? "Saving…" : "Save slot"}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          className={smallBtnCls}
                          onClick={() => {
                            setEditing(null);
                            setSlotError(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <form onSubmit={(e) => void submitNew(e)} noValidate aria-label="Add a slot">
          <h3 className="mb-2 text-[0.65rem] font-bold uppercase tracking-[0.15em] text-neutral-900">Add a slot</h3>
          {slotError?.where === "new" && (
            <div role="alert" className={portalErrorCls}>
              {slotError.text}
            </div>
          )}
          <SlotFields
            idPrefix="slot-new"
            form={newForm}
            disabled={busySlot === "new"}
            onChange={(next) => {
              setNewForm(next);
              setSlotError(null);
            }}
          />
          {newOverlap.length > 0 && (
            <p className="mt-2 text-[0.65rem] leading-relaxed text-neutral-500">
              Overlaps {newOverlap.join(" and ")}. That is allowed; a customer sees both.
            </p>
          )}
          <button type="submit" disabled={busySlot === "new"} className={`mt-3 ${primarySmallBtnCls}`}>
            {busySlot === "new" ? "Adding…" : "Add slot"}
          </button>
        </form>

        <p className="mt-4 border-t border-neutral-100 pt-3 text-xs leading-relaxed text-neutral-500">
          Slots must be inside opening hours, {hours.opens} to {hours.closes}, and at least 30 minutes
          long. A slot that has had an order can be switched off but not removed. Changing a slot
          never moves or cancels an order already booked in it.
        </p>
      </Card>
    </>
  );
}

function SlotFields({
  idPrefix,
  form,
  disabled,
  onChange,
}: {
  idPrefix: string;
  form: SlotForm;
  disabled: boolean;
  onChange: (next: SlotForm) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:max-w-xl">
      <div>
        <label htmlFor={`${idPrefix}-start`} className={fieldLabelCls}>
          Starts
        </label>
        <input
          id={`${idPrefix}-start`}
          type="time"
          step={300}
          value={form.start}
          disabled={disabled}
          onChange={(e) => onChange({ ...form, start: e.target.value })}
          className={fieldCls}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-end`} className={fieldLabelCls}>
          Ends
        </label>
        <input
          id={`${idPrefix}-end`}
          type="time"
          step={300}
          value={form.end}
          disabled={disabled}
          onChange={(e) => onChange({ ...form, end: e.target.value })}
          className={fieldCls}
        />
      </div>
      <div className="col-span-2 sm:col-span-1">
        <label htmlFor={`${idPrefix}-capacity`} className={fieldLabelCls}>
          Orders a day
        </label>
        <input
          id={`${idPrefix}-capacity`}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={form.capacity}
          disabled={disabled}
          onChange={(e) => onChange({ ...form, capacity: e.target.value })}
          className={fieldCls}
        />
      </div>
    </div>
  );
}
