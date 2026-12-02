import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { ROLE_LABEL, loginPathForRole } from "./roles";
import { useTheme } from "../lib/theme";

/**
 * The admin may open three staff screens. Without these links the only way
 * from one to another, and back, is typing the address.
 */
const ADMIN_SCREENS: ReadonlyArray<{ to: string; label: string }> = [
  { to: "/admin", label: "Admin" },
  { to: "/manager", label: "Manager screen" },
  { to: "/kitchen", label: "Kitchen screen" },
];

/** Shared header + layout for the four role portals. */
export default function PortalShell({
  kicker,
  title,
  children,
}: {
  kicker: string;
  title: string;
  children: ReactNode;
}) {
  const { user, role, roleError, signOutEverywhere } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Dark mode is for the staff screens. A customer's pages stay light, like the shop they came from.
  const staff = Boolean(role) && role !== "customer";
  const { theme, toggle: toggleTheme } = useTheme(staff);

  const handleSignOut = async () => {
    // Staff go back to the staff door, customers to theirs. Read the role
    // first: it is gone once the session is.
    const door = loginPathForRole(role);
    await signOutEverywhere();
    navigate(door, { replace: true });
  };

  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5 sm:px-6 lg:px-8">
          <Link to="/" className="no-underline">
            <span className="text-lg font-light tracking-tighter text-neutral-900">
              KWAMAIKO<span className="font-black">NYAMA</span>
            </span>
          </Link>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {role && (
              <span className="rounded bg-neutral-900 px-2.5 py-1 text-[0.7rem] font-bold uppercase tracking-widest text-[#ffe500]">
                {ROLE_LABEL[role] ?? role}
              </span>
            )}
            <span className="hidden text-sm text-neutral-600 md:inline">
              {user?.email}
            </span>
            {staff && (
              <button
                type="button"
                onClick={toggleTheme}
                title={
                  theme === "dark"
                    ? "The staff screens are dark on this device. Tap for light."
                    : "Make the staff screens dark on this device."
                }
                className={headerBtnCls}
              >
                {theme === "dark" ? "Light mode" : "Dark mode"}
              </button>
            )}
            <button onClick={handleSignOut} className={headerBtnCls}>
              Sign out
            </button>
          </div>
        </div>
        {role === "admin" && (
          <nav aria-label="Admin screens" className="border-t border-neutral-100">
            <ul className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-1 px-4 py-2.5 sm:px-6 lg:px-8">
              {ADMIN_SCREENS.map((s) => {
                const here = pathname === s.to || pathname.startsWith(`${s.to}/`);
                return (
                  <li key={s.to}>
                    <Link
                      to={s.to}
                      aria-current={here ? "page" : undefined}
                      className={`text-xs font-bold uppercase tracking-widest no-underline transition-colors ${
                        here
                          ? "border-b-2 border-neutral-900 pb-0.5 text-neutral-900"
                          : "text-neutral-500 hover:text-neutral-900"
                      }`}
                    >
                      {s.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
        <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.15em] text-neutral-500">
          {kicker}
        </p>
        <h1 className="mb-7 text-3xl font-light tracking-tight text-neutral-900">
          {title}
        </h1>
        {roleError && (
          <div className="mb-6 border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-800">
            <strong>Limited mode.</strong> {roleError} Some panels may be empty until this is
            resolved — this is a backend permission problem, not an account problem.
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

export function Card({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={cardCls}>
      <h2 className={cardTitleCls}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="py-6 text-center text-sm text-neutral-500">{text}</p>;
}

/** A card: the white box every staff screen is built from. */
export const cardCls = "mb-6 rounded-lg border border-neutral-200 bg-white p-5 shadow-sm sm:p-6";

export const cardTitleCls = "mb-4 text-xs font-bold uppercase tracking-[0.14em] text-neutral-600";

const headerBtnCls =
  "cursor-pointer rounded border border-neutral-300 px-3 py-1.5 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-700 transition-colors hover:border-neutral-900 hover:text-neutral-900";

export const portalErrorCls =
  "mb-6 rounded border border-red-200 bg-red-50 px-3.5 py-3 text-sm leading-relaxed text-red-700";

export const thCls =
  "border-b border-neutral-300 px-3 py-2.5 text-left text-[0.7rem] font-bold uppercase tracking-widest text-neutral-500";

export const tdCls = "border-b border-neutral-100 px-3 py-3 text-sm text-neutral-800";

export const smallBtnCls =
  "cursor-pointer rounded border border-neutral-300 px-2.5 py-1.5 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-700 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50";

/** A text field, select or date field on a staff screen. */
export const fieldCls =
  "block w-full rounded border border-neutral-300 bg-white px-3 py-2 text-sm font-normal normal-case tracking-normal text-neutral-900 outline-none transition-colors placeholder:text-neutral-400 focus:border-neutral-900";

export const fieldLabelCls = "block text-[0.7rem] font-bold uppercase tracking-widest text-neutral-600";
