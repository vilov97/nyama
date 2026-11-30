import type { AppRole } from "../lib/supabase";

/**
 * Pure role check used by RequireRole route guards.
 * UX-ONLY: every query is re-authorized server-side by Postgres RLS
 * (audit §5.5). Covered by roles.test.ts.
 */
export function canAccess(
  role: AppRole | null | undefined,
  allow: readonly AppRole[]
): boolean {
  if (!role) return false;
  return allow.includes(role);
}

/**
 * Does this account owe a second factor before it may open a staff dashboard?
 *
 * Managers and admins do. The single exception is a manager whose account
 * carries `app_metadata.mfa_exempt === true`: a shared test login nobody can
 * hold an authenticator for. Three limits keep that exception narrow:
 *   - app_metadata is written server-side only and signed into the JWT, so a
 *     user cannot grant the flag to themselves;
 *   - the value must be the boolean `true`, not anything truthy;
 *   - an admin is never exempt, whatever the flag says.
 */
export function staffMfaRequired(
  role: AppRole | null | undefined,
  appMetadata?: Record<string, unknown> | null
): boolean {
  if (role === "admin") return true;
  if (role === "manager") return appMetadata?.mfa_exempt !== true;
  return false;
}

/** Post-login landing page per role (audit §6.2). */
export function homeForRole(role: AppRole | null | undefined): string {
  switch (role) {
    case "customer":
      return "/app";
    case "rider":
      return "/ride";
    case "kitchen":
      return "/kitchen";
    case "assistant_manager":
    case "manager":
      return "/manager";
    case "admin":
      return "/admin";
    default:
      return "/login";
  }
}

/** How a role is written for people. */
export const ROLE_LABEL: Record<AppRole, string> = {
  customer: "Customer",
  rider: "Rider",
  kitchen: "Kitchen",
  assistant_manager: "Assistant manager",
  manager: "Manager",
  admin: "Admin",
};

/** Label for the link that takes a signed-in person back to their own page. */
export function homeLabel(role: AppRole | null | undefined): string {
  return role === "customer" ? "My orders" : "Dashboard";
}

/**
 * Staff do not order from the shop. A manager or an assistant manager places
 * the order for them (place_order_for_staff). The database enforces this in
 * place_order(); here it decides which buttons are worth showing.
 */
export function isStaffRole(role: AppRole | null | undefined): boolean {
  return role != null && role !== "customer";
}

/** Who can place an order on behalf of a member of staff. */
export function canPlaceStaffOrders(role: AppRole | null | undefined): boolean {
  return role === "assistant_manager" || role === "manager" || role === "admin";
}

/** Where a manager or assistant manager places an order for a member of staff. */
export const STAFF_ORDER_PATH = "/manager?tab=staff-order";

/** The two sign-in pages. Customers are never shown the staff one. */
export const CUSTOMER_LOGIN = "/login";
export const STAFF_LOGIN = "/staff/login";

const STAFF_FLOOR: readonly AppRole[] = ["kitchen", "assistant_manager", "manager", "admin"];

/**
 * Who may open each signed-in area. One list for the router's guards and for
 * the sign-in pages, so "where do I send this person" and "may they be there"
 * cannot drift apart. UX only: the database decides what each role can read
 * and change (RLS and the *_actor_role checks in the functions).
 */
export const ROUTE_ACCESS = {
  "/checkout": ["customer"],
  "/app": ["customer"],
  "/ride": ["rider"],
  "/kitchen": STAFF_FLOOR,
  "/manager": ["assistant_manager", "manager", "admin"],
  "/admin": ["admin"],
} as const satisfies Record<string, readonly AppRole[]>;

export type GuardedPath = keyof typeof ROUTE_ACCESS;

/** The guarded area a path belongs to ("/manager?tab=inventory" → "/manager"), if any. */
export function guardedArea(path: string): GuardedPath | null {
  // Only paths inside this site: never "//other.example" or a full address.
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const pathname = path.split(/[?#]/)[0] ?? "";
  const areas = Object.keys(ROUTE_ACCESS) as GuardedPath[];
  return areas.find((area) => pathname === area || pathname.startsWith(`${area}/`)) ?? null;
}

/** Which sign-in page a signed-out visitor to an area is sent to. */
export function loginPathFor(allow: readonly AppRole[]): string {
  return allow.includes("customer") ? CUSTOMER_LOGIN : STAFF_LOGIN;
}

/** Where someone goes after signing out: staff back to the staff door, customers to theirs. */
export function loginPathForRole(role: AppRole | null | undefined): string {
  return isStaffRole(role) ? STAFF_LOGIN : CUSTOMER_LOGIN;
}

/**
 * Where to send someone who has just signed in.
 *
 * `from` is the page a guard turned them away from. It is honoured only when
 * it is one of this site's guarded areas and their role may open it; a
 * customer who signed in on the way to paying goes back to checkout; everyone
 * else lands on their own page. Nobody is sent to a page that would refuse them.
 */
export function afterSignIn(
  role: AppRole | null | undefined,
  from: string | null | undefined,
  hasBasket: boolean
): string {
  const area = from ? guardedArea(from) : null;
  if (from && area && canAccess(role, ROUTE_ACCESS[area])) return from;
  if (role === "customer" && hasBasket) return "/checkout";
  return homeForRole(role);
}
