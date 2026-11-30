import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { homeForRole, homeLabel, isStaffRole } from "../auth/roles";

const navLinks = [
  { label: "Menu", href: "#menu" },
  { label: "About", href: "#about" },
  { label: "Hours", href: "#hours" },
];

const linkCls =
  "cursor-pointer text-xs font-semibold uppercase tracking-[0.1em] text-neutral-500 no-underline transition-colors hover:text-neutral-900";

/**
 * The home page is public, but it must not look signed out to someone who is
 * signed in: the session survives a visit here. So the account corner follows
 * the session, and only shows "Sign in" once we know there is none.
 */
function AccountLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { user, role, loading, signOutEverywhere } = useAuth();

  // Still reading the saved session: show nothing rather than a wrong "Sign in".
  if (loading) return null;

  if (!user) {
    return (
      <Link to="/login" onClick={onNavigate} className={linkCls}>
        Sign in
      </Link>
    );
  }

  return (
    <>
      {role && (
        <Link to={homeForRole(role)} onClick={onNavigate} className={linkCls}>
          {homeLabel(role)}
        </Link>
      )}
      <button
        type="button"
        onClick={() => {
          onNavigate?.();
          void signOutEverywhere();
        }}
        className={`${linkCls} bg-transparent p-0 text-left`}
      >
        Sign out
      </button>
    </>
  );
}

export default function Navbar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  // Staff do not order from the shop, so they are not offered the button.
  const { role } = useAuth();
  const canOrder = !isStaffRole(role);

  return (
    <nav className="sticky top-0 z-50 border-b border-neutral-100 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
        {/* Logo */}
        <Link to="/" className="select-none no-underline">
          <span className="text-xl font-light tracking-tighter text-neutral-900">
            KWAMAIKO<span className="font-black">NYAMA</span>
          </span>
        </Link>

        {/* Desktop nav */}
        <div className="hidden items-center gap-6 md:flex">
          {navLinks.map((link) => (
            <a
              key={link.label}
              href={link.href}
              className="text-xs font-semibold uppercase tracking-[0.1em] text-neutral-500 no-underline transition-colors hover:text-neutral-900"
            >
              {link.label}
            </a>
          ))}
          <AccountLinks />
          {canOrder && (
            <Link
              to="/shop"
              className="cursor-pointer bg-[#ffe500] px-5 py-2 text-xs font-bold uppercase tracking-wider text-neutral-900 no-underline transition-all hover:bg-neutral-900 hover:text-white"
            >
              Order Now
            </Link>
          )}
        </div>

        {/* Mobile hamburger */}
        <button
          onClick={() => setMobileOpen(!mobileOpen)}
          className="flex flex-col gap-1 md:hidden"
          aria-label="Toggle menu"
        >
          <span
            className={`block h-[2px] w-5 bg-neutral-900 transition-transform ${
              mobileOpen ? "translate-y-[6px] rotate-45" : ""
            }`}
          />
          <span
            className={`block h-[2px] w-5 bg-neutral-900 transition-opacity ${
              mobileOpen ? "opacity-0" : ""
            }`}
          />
          <span
            className={`block h-[2px] w-5 bg-neutral-900 transition-transform ${
              mobileOpen ? "-translate-y-[6px] -rotate-45" : ""
            }`}
          />
        </button>
      </div>

      {/* Mobile menu */}
      {mobileOpen && (
        <div className="border-t border-neutral-100 bg-white px-4 pb-6 pt-4 md:hidden">
          <div className="flex flex-col gap-4">
            {navLinks.map((link) => (
              <a
                key={link.label}
                href={link.href}
                onClick={() => setMobileOpen(false)}
                className="text-xs font-semibold uppercase tracking-[0.1em] text-neutral-500 no-underline transition-colors hover:text-neutral-900"
              >
                {link.label}
              </a>
            ))}
            <AccountLinks onNavigate={() => setMobileOpen(false)} />
            {canOrder && (
              <Link
                to="/shop"
                onClick={() => setMobileOpen(false)}
                className="w-full cursor-pointer bg-[#ffe500] px-5 py-3 text-center text-xs font-bold uppercase tracking-wider text-neutral-900 no-underline transition-all hover:bg-neutral-900 hover:text-white"
              >
                Order Now
              </Link>
            )}
          </div>
        </div>
      )}
    </nav>
  );
}
