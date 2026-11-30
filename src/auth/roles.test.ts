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
