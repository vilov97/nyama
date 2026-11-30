import { describe, expect, it } from "vitest";
import {
  ROLE_LABEL,
  canAccess,
  homeForRole,
  homeLabel,
  staffMfaRequired,
  isStaffRole,
  canPlaceStaffOrders,
  STAFF_ORDER_PATH,
  ROUTE_ACCESS,
  afterSignIn,
  guardedArea,
  loginPathFor,
  loginPathForRole,
} from "./roles";

describe("canAccess (route-guard logic, audit T-RBAC)", () => {
  it("allows a role present in the allow-list", () => {
    expect(canAccess("manager", ["manager", "admin"])).toBe(true);
  });

  it("denies a role absent from the allow-list", () => {
    expect(canAccess("customer", ["manager", "admin"])).toBe(false);
    expect(canAccess("rider", ["rider"])).toBe(true);
    expect(canAccess("rider", ["manager"])).toBe(false);
  });

  it("denies null/undefined roles (fail closed)", () => {
    expect(canAccess(null, ["customer", "rider", "manager", "admin"])).toBe(false);
    expect(canAccess(undefined, ["customer"])).toBe(false);
  });

  it("denies when the allow-list is empty", () => {
    expect(canAccess("admin", [])).toBe(false);
  });

  it("keeps the kitchen out of management routes and managers out of the cook queue", () => {
    expect(canAccess("kitchen", ["kitchen", "manager", "admin"])).toBe(true);
    expect(canAccess("rider", ["kitchen", "manager", "admin"])).toBe(false);
    expect(canAccess("customer", ["kitchen", "manager", "admin"])).toBe(false);
    // A cook has no business in the dispatch board or the admin console.
    expect(canAccess("kitchen", ["manager", "admin"])).toBe(false);
    expect(canAccess("kitchen", ["admin"])).toBe(false);
  });
});

describe("homeForRole (post-login routing)", () => {
  it("maps each role to its portal home", () => {
    expect(homeForRole("customer")).toBe("/app");
    expect(homeForRole("rider")).toBe("/ride");
    expect(homeForRole("kitchen")).toBe("/kitchen");
    expect(homeForRole("manager")).toBe("/manager");
    expect(homeForRole("assistant_manager")).toBe("/manager");
    expect(homeForRole("admin")).toBe("/admin");
  });

  it("falls back to login for unknown roles", () => {
    expect(homeForRole(null)).toBe("/login");
    expect(homeForRole(undefined)).toBe("/login");
  });
});

describe("assistant manager", () => {
  it("opens the manager and kitchen pages but not the admin console", () => {
    expect(canAccess("assistant_manager", ["assistant_manager", "manager", "admin"])).toBe(true);
    expect(canAccess("assistant_manager", ["kitchen", "assistant_manager", "manager", "admin"])).toBe(true);
    expect(canAccess("assistant_manager", ["admin"])).toBe(false);
    expect(canAccess("assistant_manager", ["rider"])).toBe(false);
  });

  it("owes no authenticator: it cannot touch staff accounts or record money", () => {
    expect(staffMfaRequired("assistant_manager", {})).toBe(false);
  });

  it("has a readable name, like every role", () => {
    expect(ROLE_LABEL.assistant_manager).toBe("Assistant manager");
    expect(Object.values(ROLE_LABEL).every((label) => !label.includes("_"))).toBe(true);
  });
});

describe("homeLabel (the way back from public pages)", () => {
  it("says My orders to a customer and Dashboard to staff", () => {
    expect(homeLabel("customer")).toBe("My orders");
    expect(homeLabel("rider")).toBe("Dashboard");
    expect(homeLabel("assistant_manager")).toBe("Dashboard");
  });
});

describe("staff do not order from the shop", () => {
  it("treats every role except customer as staff", () => {
    for (const role of ["rider", "kitchen", "assistant_manager", "manager", "admin"] as const) {
      expect(isStaffRole(role)).toBe(true);
    }
    expect(isStaffRole("customer")).toBe(false);
  });

  it("lets a visitor with no account keep ordering", () => {
    expect(isStaffRole(null)).toBe(false);
    expect(isStaffRole(undefined)).toBe(false);
  });

  it("lets the manager, the assistant manager and the admin order for staff, and nobody else", () => {
    expect(canPlaceStaffOrders("manager")).toBe(true);
    expect(canPlaceStaffOrders("assistant_manager")).toBe(true);
    expect(canPlaceStaffOrders("admin")).toBe(true);
    expect(canPlaceStaffOrders("rider")).toBe(false);
    expect(canPlaceStaffOrders("kitchen")).toBe(false);
    expect(canPlaceStaffOrders("customer")).toBe(false);
    expect(canPlaceStaffOrders(null)).toBe(false);
  });

  it("sends them to the staff order tab of the manager page", () => {
    expect(STAFF_ORDER_PATH).toBe("/manager?tab=staff-order");
  });
});

describe("which sign-in page", () => {
  it("is the customers' one for customer areas and the staff one for the rest", () => {
    expect(loginPathFor(ROUTE_ACCESS["/checkout"])).toBe("/login");
    expect(loginPathFor(ROUTE_ACCESS["/app"])).toBe("/login");
    for (const area of ["/ride", "/kitchen", "/manager", "/admin"] as const) {
      expect(loginPathFor(ROUTE_ACCESS[area])).toBe("/staff/login");
    }
  });

  it("follows the role after signing out", () => {
    expect(loginPathForRole("customer")).toBe("/login");
    expect(loginPathForRole(null)).toBe("/login");
    for (const role of ["rider", "kitchen", "assistant_manager", "manager", "admin"] as const) {
      expect(loginPathForRole(role)).toBe("/staff/login");
    }
  });
});

describe("guardedArea", () => {
  it("finds the area whatever follows the path", () => {
    expect(guardedArea("/manager")).toBe("/manager");
    expect(guardedArea("/manager?tab=inventory")).toBe("/manager");
    expect(guardedArea("/app/anything")).toBe("/app");
    expect(guardedArea("/checkout#pay")).toBe("/checkout");
  });

  it("does not mistake a longer name for an area", () => {
    expect(guardedArea("/administrator")).toBeNull();
    expect(guardedArea("/riders")).toBeNull();
  });

  it("knows no area for public pages or for addresses outside the site", () => {
    expect(guardedArea("/")).toBeNull();
    expect(guardedArea("/shop")).toBeNull();
    expect(guardedArea("//evil.example/admin")).toBeNull();
    expect(guardedArea("https://evil.example/admin")).toBeNull();
    expect(guardedArea("admin")).toBeNull();
  });
});

describe("afterSignIn", () => {
  it("goes back to the page that asked, when the role may open it", () => {
    expect(afterSignIn("manager", "/manager?tab=inventory", false)).toBe("/manager?tab=inventory");
    expect(afterSignIn("admin", "/kitchen", false)).toBe("/kitchen");
    expect(afterSignIn("rider", "/ride", false)).toBe("/ride");
    expect(afterSignIn("customer", "/app", true)).toBe("/app");
  });

  it("goes to the person's own page when the role may not open what was asked", () => {
    expect(afterSignIn("kitchen", "/manager", false)).toBe("/kitchen");
    expect(afterSignIn("customer", "/admin", false)).toBe("/app");
    expect(afterSignIn("rider", "/checkout", true)).toBe("/ride");
    expect(afterSignIn("assistant_manager", "/admin", false)).toBe("/manager");
  });

  it("takes a customer with a basket to checkout when nothing was asked for", () => {
    expect(afterSignIn("customer", null, true)).toBe("/checkout");
    expect(afterSignIn("customer", null, false)).toBe("/app");
  });

  it("never sends staff to checkout, whatever is left in the basket", () => {
    expect(afterSignIn("kitchen", null, true)).toBe("/kitchen");
    expect(afterSignIn("manager", "/checkout", true)).toBe("/manager");
  });

  it("ignores an address outside the site or outside the guarded areas", () => {
    expect(afterSignIn("admin", "https://evil.example/admin", false)).toBe("/admin");
    expect(afterSignIn("admin", "//evil.example", false)).toBe("/admin");
    expect(afterSignIn("customer", "/shop", false)).toBe("/app");
    expect(afterSignIn("customer", "/mfa-enroll", false)).toBe("/app");
  });

  it("sends an account whose role is unknown back to sign in", () => {
    expect(afterSignIn(null, "/admin", false)).toBe("/login");
  });
});

describe("ROUTE_ACCESS", () => {
  it("keeps every staff area closed to customers and the shop areas closed to staff", () => {
    for (const area of ["/ride", "/kitchen", "/manager", "/admin"] as const) {
      expect(canAccess("customer", ROUTE_ACCESS[area])).toBe(false);
    }
    for (const role of ["rider", "kitchen", "assistant_manager", "manager", "admin"] as const) {
      expect(canAccess(role, ROUTE_ACCESS["/checkout"])).toBe(false);
      expect(canAccess(role, ROUTE_ACCESS["/app"])).toBe(false);
    }
  });

  it("opens each staff area to the roles the database trusts with it", () => {
    expect([...ROUTE_ACCESS["/ride"]]).toEqual(["rider"]);
    expect([...ROUTE_ACCESS["/kitchen"]]).toEqual(["kitchen", "assistant_manager", "manager", "admin"]);
    expect([...ROUTE_ACCESS["/manager"]]).toEqual(["assistant_manager", "manager", "admin"]);
    expect([...ROUTE_ACCESS["/admin"]]).toEqual(["admin"]);
  });
});
