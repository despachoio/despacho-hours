import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildEcrText,
  calculateStatutoryContributions,
  DEFAULT_EMPLOYEE_STATUTORY_SETTINGS,
  DEFAULT_STATUTORY_SETTINGS,
  resolveEffectiveSetting,
  type EmployeeStatutorySettings,
} from "../src/lib/payroll/statutory";

const employee = (overrides: Partial<EmployeeStatutorySettings> = {}): EmployeeStatutorySettings => ({
  ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS,
  eps_membership_status: "eligible",
  pension_higher_wages: "not_applicable",
  eps_wage_treatment: "standard",
  override_reason: null,
  ...overrides,
});

const octoberCompany = { ...DEFAULT_STATUTORY_SETTINGS, effective_from: "2026-10-01", eps_calculation_mode: "standard" as const, filing_override_reason: null };

function october(eligiblePfSalary: number, overrides: Partial<EmployeeStatutorySettings> = {}) {
  return calculateStatutoryContributions({ eligiblePfSalary, employeeStatutorySettings: employee(overrides), companyStatutorySettings: octoberCompany, payrollPeriod: "2026-10-01", ncpDays: 0 });
}

describe("centralized EPF, EPS and EDLI engine", () => {
  it.each([
    [15_000, 15_000, 1_800, 1_250, 550],
    [18_000, 18_000, 2_160, 1_499, 661],
    [22_500, 22_500, 2_700, 1_874, 826],
    [24_500, 24_500, 2_940, 2_041, 899],
  ])("matches accepted October 2026 regression for EPF wages %i", (wages, epsWages, employeePf, employerEps, employerPf) => {
    expect(october(wages)).toMatchObject({ epfWages: wages, epsWages, employeePfContribution: employeePf, employerEpsContribution: employerEps, employerPfContribution: employerPf, validationErrors: [] });
  });

  it("caps EPF wages above the approved company ceiling", () => {
    expect(october(35_000)).toMatchObject({ epfWages: 25_000, employeePfContribution: 3_000 });
  });

  it("allocates all due employer PF to EPF for a non-EPS member", () => {
    expect(october(25_000, { eps_membership_status: "not_eligible" })).toMatchObject({ epsWages: 0, employerEpsContribution: 0, employerPfContribution: 3_000 });
  });

  it("does not infer unverified membership and blocks when verification is required", () => {
    const result = october(15_000, { eps_membership_status: "unverified" });
    expect(result.epsWages).toBe(0);
    expect(result.validationWarnings).toHaveLength(1);
    expect(result.validationErrors).toHaveLength(1);
  });

  it("uses the revised standard EPS and EDLI ceiling from 17 September 2026", () => {
    const result = calculateStatutoryContributions({ eligiblePfSalary: 25_000, employeeStatutorySettings: employee({ eps_wage_treatment: "standard", override_reason: null }), companyStatutorySettings: { ...DEFAULT_STATUTORY_SETTINGS, eps_calculation_mode: "standard" }, payrollPeriod: "2026-10-01" });
    expect(result).toMatchObject({ epfWages: 25_000, epsWages: 25_000, edliWages: 25_000, employerEpsContribution: 2_083, employerPfContribution: 917, employerEdliContribution: 125 });
  });

  it("honours an authorized employee EPF wage override", () => {
    expect(october(25_000, { epf_wage_override: 18_000 })).toMatchObject({ epfWages: 18_000, employeePfContribution: 2_160 });
  });

  it("blocks unapproved pension-on-higher-wages treatment and never adds 1.16% automatically", () => {
    const result = calculateStatutoryContributions({ eligiblePfSalary: 25_000, employeeStatutorySettings: employee({ eps_wage_treatment: "approved_higher_wage", pension_higher_wages: "pending_verification" }), companyStatutorySettings: { ...DEFAULT_STATUTORY_SETTINGS, higher_wage_eps_support: true }, payrollPeriod: "2026-10-01" });
    expect(result.validationErrors.join(" ")).toMatch(/not approved/);
    expect(result.employeePfContribution).toBe(3_000);
  });

  it("accepts a prorated eligible wage without changing proration rules", () => {
    expect(october(12_500)).toMatchObject({ epfWages: 12_500, employeePfContribution: 1_500 });
  });

  it("resolves effective-dated settings deterministically", () => {
    const rows = [{ effective_from: "2026-04-01", effective_to: "2026-09-30", value: 15_000 }, { effective_from: "2026-10-01", effective_to: null, value: 25_000 }];
    expect(resolveEffectiveSetting(rows, "2026-09-01")?.value).toBe(15_000);
    expect(resolveEffectiveSetting(rows, "2026-10-01")?.value).toBe(25_000);
  });
});

describe("statutory persistence and authorization contracts", () => {
  const migration = readFileSync("supabase/migrations/202611050001_payroll_statutory_contributions.sql", "utf8");
  const verificationMigration = readFileSync("supabase/migrations/202611300001_employee_eps_verification.sql", "utf8");
  const revisedCeilingMigration = readFileSync("supabase/migrations/202611300003_revised_eps_edli_ceiling.sql", "utf8");
  const server = readFileSync("src/lib/payroll/server.ts", "utf8");
  const settingsUi = readFileSync("src/components/payroll/StatutoryContributionsSettings.tsx", "utf8");
  const processingUi = readFileSync("src/components/payroll/PayrollAdministration.tsx", "utf8");
  const reconciliationRoute = readFileSync("src/app/api/payroll/statutory/reconciliation/route.ts", "utf8");
  const payrollRoute = readFileSync("src/app/api/payroll/route.ts", "utf8");
  const workspace = readFileSync("src/components/payroll/PayrollWorkspace.tsx", "utf8");

  it("enforces non-overlapping effective dates and admin-only RLS", () => {
    expect(migration).toContain("prevent_overlapping_statutory_settings");
    expect(migration).toContain("payroll_statutory_admin_all");
    expect(migration).toContain("employee_statutory_admin_all");
    expect(server).toContain("saveCompanyStatutorySettings");
    expect(server).toContain("payrollAdminOnly(actor.role)");
  });

  it("preserves the previous policy and applies the revised EPS and EDLI ceilings from 17 September 2026", () => {
    expect(revisedCeilingMigration).toContain("effective_to = '2026-09-16'");
    expect(revisedCeilingMigration).toContain("'2026-09-17'");
    expect(revisedCeilingMigration).toContain("standard_eps_wage_ceiling");
    expect(revisedCeilingMigration).toContain("standard_edli_wage_ceiling");
    expect(revisedCeilingMigration).toContain("statutory_ceiling_revision_2026");
  });

  it("stores immutable calculation snapshots and exports ECR from the snapshot", () => {
    expect(migration).toContain("statutory_snapshot jsonb");
    expect(server).toContain("statutory_snapshot: { companySettings");
    expect(server).toContain("finalized statutory calculation snapshot is missing");
  });

  it("uses the shared engine for the settings preview", () => {
    expect(settingsUi).toContain("calculateStatutoryContributions({");
  });

  it("requires auditable evidence before a membership status becomes verified", () => {
    expect(verificationMigration).toContain("verification_source");
    expect(verificationMigration).toContain("verified_on");
    expect(verificationMigration).toContain("verified_by");
    expect(verificationMigration).not.toMatch(/update\s+public\.employee_statutory_settings\s+set\s+eps_membership_status/i);
    expect(server).toContain("Verified EPS membership requires an official verification source and verification date.");
  });

  it("validates before submission and provides employee-level corrective actions", () => {
    expect(server).toContain("validatePayrollSubmission");
    expect(processingUi).toContain('action: "validate_submission"');
    expect(processingUi).toContain("Review Statutory Settings");
    expect(processingUi).toContain("No payroll status, payslip, email, or employee setting was changed");
  });

  it("protects submitted runs from cancellation and retains distribution retry", () => {
    expect(server).toContain('!["draft", "under_review", "approved"].includes(current.data.status)');
    expect(server).toContain("generated or queued payslip distribution records cannot be cancelled");
    expect(processingUi).toContain("Retry Failed Emails");
  });

  it("prepopulates individual reconciliation review without auto-saving it", () => {
    expect(settingsUi).toContain("Proposed draft — not verified or saved");
    expect(settingsUi).toContain("reviewReconciliationRow");
    expect(settingsUi).toContain('["EDLI Wages", reviewRow.reference.edliWages]');
    expect(settingsUi).toContain("Historical {label}");
    expect(settingsUi).toContain("Contribution-history pattern; official-record confirmation required");
  });

  it("guards bulk verification with Finance access, official-record confirmation, and audit-preserving saves", () => {
    expect(server).toContain("saveBulkEmployeeStatutorySettings");
    expect(server).toContain("financePayrollOnly(actor.role)");
    expect(server).toContain("official_records_reviewed");
    expect(server).toContain("await saveEmployeeStatutorySettings(request");
    expect(payrollRoute).toContain("bulk_verify_employee_statutory_settings");
    expect(settingsUi).toContain("I confirm that official EPS membership records");
    expect(settingsUi).toContain("Confirmation summary");
  });

  it("keeps higher-wage pension on individual review and explains ceiling-driven EDLI differences", () => {
    expect(server).toContain("Higher-wage EPS treatment requires an individually approved pension-on-higher-wages authorization.");
    expect(reconciliationRoute).toContain('group === "higher_wage"');
    expect(reconciliationRoute).toContain("This is not classified as an engine error");
    expect(reconciliationRoute).toContain('"statutory_ceiling"');
    expect(reconciliationRoute).toContain('epsWageTreatment: "standard"');
    expect(reconciliationRoute).toContain("amendedMembershipReview");
    expect(reconciliationRoute).toContain("G.S.R. 847(E)");
  });

  it("reports payroll readiness using verified, unresolved, blocking, and informational counts", () => {
    for (const field of ["verifiedMembers", "verifiedNonMembers", "unverified", "higherWagePending", "amendedMembershipReviews", "blockingIssues", "informationalDifferences", "readyForReprocessing"]) expect(reconciliationRoute).toContain(field);
    expect(settingsUi).toContain("Payroll is not ready for reprocessing");
  });

  it("never silently ignores an employee statutory save attempt", () => {
    expect(settingsUi).toContain("Saving Employee Settings...");
    expect(settingsUi).toContain("Employee statutory settings saved successfully.");
    expect(settingsUi).toContain("setEmployeeSaveError");
    expect(settingsUi).toContain("data-employee-error");
    expect(settingsUi).toContain("Back to Reconciliation");
    expect(workspace).toContain("onSaveEmployee={async (payload)");
  });

  it("permits audited same-effective-date corrections without creating an overlapping record", () => {
    expect(server).toContain('action: "updated"');
    expect(server).toContain('action: "employee_statutory_settings_corrected"');
    expect(server).toContain("No employee setting was changed.");
    expect(server).not.toContain('throw new Error("Employee statutory settings already begin on this effective date.")');
  });
});

describe("EPFO ECR text", () => {
  it("uses the required field order, delimiter, whole rupees and no header", () => {
    const content = buildEcrText([{ uan: "999999999999", memberName: "Example Employee", grossWages: 25_000, statutory: october(18_000) }]);
    expect(content).toBe("999999999999#~#Example Employee#~#25000#~#18000#~#18000#~#18000#~#2160#~#1499#~#661#~#0#~#0");
  });

  it("blocks invalid UANs and unresolved statutory validation errors", () => {
    expect(() => buildEcrText([{ uan: "123", memberName: "Employee", grossWages: 15_000, statutory: october(15_000) }])).toThrow(/12 digits/);
    expect(() => buildEcrText([{ uan: "999999999999", memberName: "Employee", grossWages: 15_000, statutory: october(15_000, { eps_membership_status: "unverified" }) }])).toThrow(/unverified/);
  });
});
