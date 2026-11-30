import { describe, expect, it } from "vitest";
import {
  EMPTY_STAFF_FORM,
  compactPhone,
  ksh,
  qtyText,
  registrableRoles,
  reportRange,
  staffFormProblem,
  staffRegisterArgs,
  stockState,
  welcomeText,
  type StaffForm,
} from "./staff";

const good: StaffForm = {
  full_name: "Peter Kamau",
  email: "peter@example.com",
  phone: "0712 345 678",
  role: "rider",
  max_stops: "6",
};

describe("who may register whom", () => {
  it("lets a manager register riders and assistant managers only", () => {
    expect(registrableRoles("manager")).toEqual(["rider", "assistant_manager"]);
  });

  it("lets an admin also register kitchen staff and managers, never another admin", () => {
    expect(registrableRoles("admin")).toEqual(["rider", "assistant_manager", "kitchen", "manager"]);
  });

  it("lets nobody else register anyone", () => {
    for (const role of ["assistant_manager", "rider", "kitchen", "customer", null, undefined] as const) {
      expect(registrableRoles(role)).toEqual([]);
    }
  });
});

describe("staffFormProblem", () => {
  it("accepts a complete form", () => {
    expect(staffFormProblem(good, "manager")).toBeNull();
  });

  it("starts empty and asks for the name first", () => {
    expect(staffFormProblem(EMPTY_STAFF_FORM, "manager")?.field).toBe("full_name");
  });

  it("points at the email when it is not one", () => {
    expect(staffFormProblem({ ...good, email: "peter at example" }, "manager")?.field).toBe("email");
    expect(staffFormProblem({ ...good, email: "peter@example" }, "manager")?.field).toBe("email");
  });

  it("points at the phone when it is too short or has letters", () => {
    expect(staffFormProblem({ ...good, phone: "0712" }, "manager")?.field).toBe("phone");
    expect(staffFormProblem({ ...good, phone: "07x2345678" }, "manager")?.field).toBe("phone");
    expect(staffFormProblem({ ...good, phone: "+254 712-345-678" }, "manager")).toBeNull();
  });

  it("refuses a role the signed-in person may not register", () => {
    expect(staffFormProblem({ ...good, role: "kitchen" }, "manager")?.field).toBe("role");
    expect(staffFormProblem({ ...good, role: "kitchen" }, "admin")).toBeNull();
    expect(staffFormProblem(good, "assistant_manager")?.field).toBe("role");
  });

  it("checks stops per run for riders only", () => {
    expect(staffFormProblem({ ...good, max_stops: "0" }, "manager")?.field).toBe("max_stops");
    expect(staffFormProblem({ ...good, max_stops: "2.5" }, "manager")?.field).toBe("max_stops");
    expect(staffFormProblem({ ...good, max_stops: "51" }, "manager")?.field).toBe("max_stops");
    expect(staffFormProblem({ ...good, role: "assistant_manager", max_stops: "" }, "manager")).toBeNull();
  });
});

describe("staffRegisterArgs", () => {
  it("sends trimmed, lower-cased, compact values", () => {
    expect(
      staffRegisterArgs({ ...good, full_name: "  Peter Kamau ", email: " Peter@Example.COM ", phone: " 0712 345-678 " })
    ).toEqual({
      p_full_name: "Peter Kamau",
      p_email: "peter@example.com",
      p_phone: "0712345678",
      p_role: "rider",
      p_max_stops: 6,
    });
  });

  it("does not send a rider's stop limit for other roles", () => {
    expect(staffRegisterArgs({ ...good, role: "assistant_manager", max_stops: "40" }).p_max_stops).toBe(5);
  });

  it("keeps a leading plus on the phone", () => {
    expect(compactPhone("+254 712 345 678")).toBe("+254712345678");
  });
});

describe("welcomeText", () => {
  it("carries everything the new member of staff needs to sign in", () => {
    const text = welcomeText({
      name: "Peter",
      email: "peter@example.com",
      password: "abc-DEF_123x",
      siteUrl: "https://shop.example",
    });
    expect(text).toContain("https://shop.example/staff/login");
    expect(text).toContain("Email: peter@example.com");
    expect(text).toContain("Password: abc-DEF_123x");
  });
});

describe("reportRange", () => {
  const today = "2026-12-01";

  it("covers one day for today and yesterday, across a month boundary", () => {
    expect(reportRange("today", today)).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(reportRange("yesterday", today)).toEqual({ from: "2026-11-30", to: "2026-11-30" });
  });

  it("covers seven days ending today for the week", () => {
    expect(reportRange("week", today)).toEqual({ from: "2026-11-25", to: "2026-12-01" });
  });

  it("starts the month on the first", () => {
    expect(reportRange("month", "2026-11-24")).toEqual({ from: "2026-11-01", to: "2026-11-24" });
  });
});

describe("money and quantities", () => {
  it("writes shillings with thousands separators and no cents", () => {
    expect(ksh(12340)).toBe("KSh 12,340");
    expect(ksh(719.6)).toBe("KSh 720");
    expect(ksh(0)).toBe("KSh 0");
  });

  it("writes whole quantities plainly and halves without a trailing zero", () => {
    expect(qtyText(25)).toBe("25");
    expect(qtyText(25.5)).toBe("25.5");
    expect(qtyText(0.25)).toBe("0.25");
    expect(qtyText(-2)).toBe("-2");
  });
});

describe("stockState", () => {
  it("is untracked until the item has been counted or received", () => {
    expect(stockState(null)).toBe("untracked");
    expect(stockState(undefined)).toBe("untracked");
  });

  it("is out at zero or below, low at the warning level, otherwise fine", () => {
    expect(stockState({ qty: 0, low_at: 5 })).toBe("out");
    expect(stockState({ qty: -1, low_at: 5 })).toBe("out");
    expect(stockState({ qty: 5, low_at: 5 })).toBe("low");
    expect(stockState({ qty: 5.5, low_at: 5 })).toBe("ok");
  });
});
