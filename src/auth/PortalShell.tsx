import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { ROLE_LABEL, loginPathForRole } from "./roles";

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
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <Link to="/" className="no-underline">
            <span className="text-lg font-light tracking-tighter text-neutral-900">
              KWAMAIKO<span className="font-black">NYAMA</span>
            </span>
          </Link>
          <div className="flex items-center gap-3">
            {role && (
              <span className="bg-neutral-900 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-[#ffe500]">
                {ROLE_LABEL[role] ?? role}
              </span>
            )}
            <span className="hidden text-xs text-neutral-500 sm:inline">
              {user?.email}
            </span>
            <button
              onClick={handleSignOut}
              className="cursor-pointer border border-neutral-300 px-3 py-1.5 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900"
            >
              Sign out
            </button>
          </div>
        </div>
        {role === "admin" && (
          <nav aria-label="Admin screens" className="border-t border-neutral-100">
            <ul className="mx-auto flex max-w-5xl flex-wrap gap-x-5 gap-y-1 px-4 py-2">
              {ADMIN_SCREENS.map((s) => {
                const here = pathname === s.to || pathname.startsWith(`${s.to}/`);
                return (
                  <li key={s.to}>
                    <Link
                      to={s.to}
                      aria-current={here ? "page" : undefined}
                      className={`text-[0.65rem] font-bold uppercase tracking-widest no-underline transition-colors ${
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
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="mb-1 text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-400">
          {kicker}
        </p>
        <h1 className="mb-6 text-2xl font-light tracking-tighter text-neutral-900">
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
    <section className="mb-6 border border-neutral-200 bg-white p-5">
      <h2 className="mb-4 text-[0.65rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="py-4 text-center text-xs text-neutral-400">{text}</p>;
}

export const portalErrorCls =
  "mb-6 border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-relaxed text-red-700";

export const thCls =
  "border-b border-neutral-200 px-2 py-2 text-left text-[0.6rem] font-bold uppercase tracking-widest text-neutral-400";

export const tdCls = "border-b border-neutral-100 px-2 py-2 text-xs text-neutral-700";

export const smallBtnCls =
  "cursor-pointer border border-neutral-300 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50";
