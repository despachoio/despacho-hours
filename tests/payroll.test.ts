import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calculatePayroll, calculateProvidentFund, payrollPeriod, pfWageCeilingForDate } from "../src/lib/payroll/calculation";
import { toPayrollEntryDto } from "../src/lib/payroll/entry";
import { currentFinancialYear, financialYearForPayrollMonth, financialYearFromValue, financialYearOptions, isInFinancialYear } from "../src/lib/payroll/financialYear";
import { bankTransferFilename, payslipFilename, ytdFilename } from "../src/lib/payroll/filenames";
import { MANUAL_PAYROLL_FIELDS, PAYROLL_LABELS } from "../src/lib/payroll/labels";
import { normalizePayrollNumber } from "../src/lib/payroll/numbers";
import { canApprovePayroll, canEditPayroll, canExportPayroll, canSubmitPayroll, payrollLifecycleStatus } from "../src/lib/payroll/lifecycle";
import { buildBankTransferFile, payrollPfAmounts, salaryRegisterGrossPay, salaryRegisterHeaders, salaryRegisterRows, stripEmployeeTitle, summarizePayroll, summarizePayrollByMonth } from "../src/lib/payroll/exports";
import { calculateSalaryStructure, latestSalaryStructure, salaryStructureDisplayStatus, selectEffectiveSalaryStructures } from "../src/lib/payroll/salaryStructures";
import { applicableRecurringAdjustments, payrollMonthDate, recurringAdjustmentStatus, recurringComponentTotal } from "../src/lib/payroll/recurringAdjustments";
import { DEFAULT_STATUTORY_SETTINGS } from "../src/lib/payroll/statutory";
import type { PayrollRun, RecurringPayrollAdjustment, SalaryStructure } from "../src/lib/payroll/types";

const source = (path: string) => readFileSync(path, "utf8");

describe("Payroll calculation engine", () => {
  it("calculates automatic earnings and statutory contributions", () => {
    const value = calculatePayroll({ grossSalary: 50_000, periodDays: 30 });
    expect(value.basicPay).toBe(25_000);
    expect(value.hra).toBe(10_000);
    expect(value.conveyanceAllowance).toBe(1_600);
    expect(value.otherAllowance).toBe(13_400);
    expect(value.epfSalary).toBe(15_000);
    expect(value.employeePf).toBe(1_800);
    expect(value.employerEps).toBe(1_250);
    expect(value.employerPf).toBe(550);
    expect(value.employerTotalContribution).toBe(1_800);
    expect(value.professionalTax).toBe(200);
    expect(value.netSalary).toBe(48_000);
  });

  it("keeps LOP based only on gross salary", () => {
    const value = calculatePayroll({ grossSalary: 30_000, periodDays: 30, lopDays: 1.5, bonus: 10_000, leaveEncashment: 5_000 });
    expect(value.lopRecommended).toBe(1_500);
    expect(value.totalEarnings).toBe(45_000);
  });

  it("excludes the legacy reimbursement value from historical DTO totals", () => {
    const entry = toPayrollEntryDto({
      gross_salary: 30_000,
      bonus: 1_000,
      leave_encashment: 500,
      reimbursements: 2_000,
      total_earnings: 33_500,
      total_deductions: 2_500,
      net_salary: 31_000,
    });

    expect(entry).not.toHaveProperty("reimbursements");
    expect(entry.total_earnings).toBe(31_500);
    expect(entry.net_salary).toBe(29_000);
  });

  it("normalizes blank payroll drafts only at calculation boundaries", () => {
    expect(normalizePayrollNumber("")).toBe(0);
    expect(normalizePayrollNumber(null)).toBe(0);
    expect(normalizePayrollNumber(undefined)).toBe(0);
    expect(normalizePayrollNumber("0")).toBe(0);
    expect(normalizePayrollNumber("1250")).toBe(1_250);
    expect(normalizePayrollNumber(1_250)).toBe(1_250);
    expect(normalizePayrollNumber("not-a-number")).toBe(0);
    expect(normalizePayrollNumber(-250)).toBe(-250);
  });

  it("uses the configurable 26th to 25th payroll period", () => {
    expect(payrollPeriod("2026-07-01", 26, 25)).toEqual({ start: "2026-06-26", end: "2026-07-25", days: 30 });
  });

  it("auto-calculates complete salary structure components with existing payroll rules", () => {
    expect(calculateSalaryStructure(16_800)).toEqual({ gross_salary: 16_800, basic_pay: 15_000, hra: 0, conveyance_allowance: 1_600, other_allowance: 200, epf_salary: 15_000, employee_pf: 1_800, employer_pf: 550, employer_eps: 1_250 });
    expect(calculateSalaryStructure(30_000)).toEqual({ gross_salary: 30_000, basic_pay: 15_000, hra: 6_000, conveyance_allowance: 1_600, other_allowance: 7_400, epf_salary: 15_000, employee_pf: 1_800, employer_pf: 550, employer_eps: 1_250 });
  });

  it("uses the effective-dated PF wage ceiling from September 2026", () => {
    expect(pfWageCeilingForDate("2026-08-31")).toBe(15_000);
    expect(pfWageCeilingForDate("2026-09-01")).toBe(25_000);
    expect(calculateSalaryStructure(50_000, 1_600, "2026-08-31")).toMatchObject({ epf_salary: 15_000, employee_pf: 1_800, employer_pf: 550, employer_eps: 1_250 });
    expect(calculateSalaryStructure(50_000, 1_600, "2026-09-01")).toMatchObject({ epf_salary: 25_000, employee_pf: 3_000, employer_pf: 917, employer_eps: 2_083 });
    expect(calculateProvidentFund(20_000, "2026-09-01")).toMatchObject({ epfSalary: 20_000, employeePf: 2_400, employerPf: 734, employerEps: 1_666 });
  });

  it("honours manually overridden salary components without changing deduction rules", () => {
    const value = calculatePayroll({ grossSalary: 30_000, basicPay: 14_000, hra: 5_000, conveyanceAllowance: 2_000, otherAllowance: 9_000, epfSalary: 14_000, employeePf: 1_680, employerEps: 1_166, employerPf: 514, periodDays: 30 });
    expect(value.basicPay).toBe(14_000);
    expect(value.otherAllowance).toBe(9_000);
    expect(value.employeePf).toBe(1_680);
    expect(value.employerPf).toBe(514);
  });
});

describe("Effective-dated salary structure selection", () => {
  const structures: Array<{ id: string; employee_id: string; version: number; effective_from: string }> = [
    { id: "april", employee_id: "employee-1", version: 1, effective_from: "2026-04-01" },
    { id: "june", employee_id: "employee-1", version: 2, effective_from: "2026-06-01" },
    { id: "future", employee_id: "employee-2", version: 1, effective_from: "2026-09-01" },
  ];

  it("uses the 01 April structure for May payroll", () => {
    expect(selectEffectiveSalaryStructures(structures, "2026-05-01").find((item) => item.employee_id === "employee-1")?.id).toBe("april");
  });

  it("uses the 01 June structure for June and later payroll", () => {
    expect(selectEffectiveSalaryStructures(structures, "2026-06-01").find((item) => item.employee_id === "employee-1")?.id).toBe("june");
  });

  it("derives active, scheduled, and historical status from effective dates", () => {
    const allStructures = structures as unknown as SalaryStructure[];
    const employeeStructures = allStructures.filter((item) => item.employee_id === "employee-1");
    expect(salaryStructureDisplayStatus(allStructures[1], employeeStructures, "2026-07-01")).toBe("active");
    expect(salaryStructureDisplayStatus(allStructures[0], employeeStructures, "2026-07-01")).toBe("historical");
    expect(salaryStructureDisplayStatus(allStructures[2], allStructures, "2026-07-01")).toBe("scheduled");
    expect(latestSalaryStructure(employeeStructures)?.id).toBe("june");
  });
});

describe("Recurring payroll adjustments", () => {
  const tds = { id: "tds-1", employee_id: "employee-1", adjustment_type: "deduction", component: "tds", amount: 82_000, from_month: "2026-04-01", to_month: "2027-03-01", enabled: true } as RecurringPayrollAdjustment;

  it("normalizes stable payroll months and derives scheduled, active, expired, and disabled status", () => {
    expect(payrollMonthDate("2026-04")).toBe("2026-04-01");
    expect(recurringAdjustmentStatus(tds, "2026-03")).toBe("scheduled");
    expect(recurringAdjustmentStatus(tds, "2026-07")).toBe("active");
    expect(recurringAdjustmentStatus(tds, "2027-04")).toBe("expired");
    expect(recurringAdjustmentStatus({ ...tds, enabled: false }, "2026-07")).toBe("disabled");
  });

  it("applies TDS inside its range and excludes it after March 2027", () => {
    const july = applicableRecurringAdjustments([tds], "employee-1", "2026-07");
    expect(recurringComponentTotal(july, "tds")).toBe(82_000);
    expect(applicableRecurringAdjustments([tds], "employee-1", "2027-04")).toEqual([]);
    expect(calculatePayroll({ grossSalary: 384_000, employeePf: 1_800, tds: recurringComponentTotal(july, "tds") }).tds).toBe(82_000);
  });

  it("supports indefinite ranges while disabled and future rules never apply", () => {
    const indefinite = { ...tds, to_month: null };
    expect(applicableRecurringAdjustments([indefinite], "employee-1", "2030-08")).toHaveLength(1);
    expect(applicableRecurringAdjustments([{ ...indefinite, enabled: false }], "employee-1", "2026-07")).toEqual([]);
    expect(applicableRecurringAdjustments([{ ...tds, from_month: "2026-09-01" }], "employee-1", "2026-07")).toEqual([]);
  });

  it("snapshots recurring sources and preserves only deliberate month overrides during reprocessing", () => {
    const server = source("src/lib/payroll/server.ts");
    expect(server).toContain('recurring_adjustment_snapshot: recurringSnapshot');
    expect(server).toContain('overrideFields.includes("tds")');
    expect(server).toContain('overrideFields.includes("bonus")');
    expect(server).toContain('manual_override_fields: [...manualOverrideFields]');
    expect(server).toContain('if (existing.data && !["draft", "under_review"].includes(existing.data.status))');
    expect(server).toContain('const recurringTds = recurringComponentTotal(applicable, "tds")');
  });
});

describe("Payroll financial year", () => {
  it("uses April through March without changing monthly payroll values", () => {
    const financialYear = currentFinancialYear(new Date(2026, 7, 2));
    expect(financialYear.value).toBe("2026-27");
    expect(financialYear.label).toBe("2026\u201327");
    expect(financialYear.months[0]).toBe("2026-04");
    expect(financialYear.months[11]).toBe("2027-03");
    expect(financialYearForPayrollMonth("2027-03-01").value).toBe("2026-27");
    expect(financialYearForPayrollMonth("2027-04-01").value).toBe("2027-28");
    expect(isInFinancialYear("2026-07-01", financialYear.value)).toBe(true);
    expect(isInFinancialYear("2027-04-01", financialYear.value)).toBe(false);
    expect(financialYearFromValue("2026-28")).toBeNull();
  });

  it("uses employee-friendly payroll download filenames", () => {
    expect(payslipFilename("90001", "2026-07")).toBe("Payslip_90001_July 2026.pdf");
    expect(ytdFilename("90001", "2026-27")).toBe("YTD_90001_FY 2026-27.pdf");
  });

  it("lists financial years continuously from the current year to the oldest payroll year", () => {
    const current = currentFinancialYear(new Date(2026, 7, 2));
    expect(financialYearOptions(["2024-07"], current).map((year) => year.value)).toEqual(["2026-27", "2025-26", "2024-25"]);
  });
});

describe("Payroll security and snapshot contracts", () => {
  const migration = source("supabase/migrations/202608020001_payroll_module.sql");
  const lifecycleMigration = source("supabase/migrations/202608090001_payroll_admin_lifecycle.sql");
  const bankTransferMigration = source("supabase/migrations/202608090002_payroll_bank_transfer_details.sql");
  const salaryVersionMigration = source("supabase/migrations/202608090003_salary_structure_effective_versions.sql");
  const bankFormatMigration = source("supabase/migrations/202608090004_payroll_bank_export_format.sql");
  const recurringMigration = source("supabase/migrations/202608090005_recurring_payroll_adjustments.sql");
  it("restricts administration to Finance Admin while employees retain published snapshots", () => {
    expect(migration).toContain("public.get_my_actual_role() = 'finance admin'");
    expect(migration).toContain("employee_id = public.get_my_employee_id() and published_at is not null and status = 'published'");
    expect(lifecycleMigration).toContain("payroll_runs_admin_all");
    expect(lifecycleMigration).toContain("payroll_entries_admin_all");
    expect(recurringMigration).toContain("drop policy if exists payroll_runs_admin_all");
    expect(recurringMigration).toContain("create policy payroll_runs_finance_all");
  });
  it("stores every required payslip snapshot component", () => {
    for (const column of ["gross_salary","basic_pay","hra","conveyance_allowance","other_allowance","bonus","leave_encashment","employee_pf","employer_pf","employer_eps","professional_tax","lop_deduction","previous_month_adjustment","tds","net_salary","salary_structure_version"]) expect(migration).toContain(column);
    expect(migration).toContain("reimbursements numeric(14,2) not null default 0");
  });

  it("implements submitted payroll payslip distribution with resumable audit history", () => {
    const migration = source("supabase/migrations/202608130001_payslip_distribution.sql");
    const distribution = source("src/lib/payroll/distribution.ts");
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    for (const field of ["payslip_distribution_method", "payslip_password_protection", "payslip_password_rule", "payslip_email_subject", "payslip_email_template"]) expect(migration).toContain(field);
    expect(migration).toContain("create table if not exists public.payslip_distributions");
    expect(migration).toContain("'payroll-payslips', false");
    expect(distribution).toContain("protectEmployeePdf");
    expect(distribution).toContain('documentType: "payslip"');
    expect(distribution).toContain("sendEmail");
    expect(distribution).toContain('email_status: "failed"');
    expect(distribution).not.toMatch(/password\s*:/i);
    expect(administration).toContain("Retry Failed Emails");
    expect(administration).toContain("Resend Email");
    expect(administration).toContain("Regenerate Payslip");
  });
  it("provides employee PDF and payroll administration workflow surfaces", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    expect(workspace).toContain("Download Payslip");
    expect(workspace).toContain('["administration", "Administration", "settings"]');
    expect(workspace).toContain("onClick={() => setTab(value)}");
    expect(workspace).toContain('aria-label="Payroll administration sections"');
    for (const section of ["Payroll Dashboard", "Salary Structures", "Recurring Adjustments", "Payroll Processing", "Reports", "Settings"]) expect(workspace).toContain(section);
    expect(workspace).not.toContain('["register", "Salary Register"]');
    expect(source("src/app/api/payroll/payslip/[id]/route.ts")).toContain("entry.employee_id !== actor.employeeId");
  });

  it("protects recurring payroll administration for Finance Admin only", () => {
    const server = source("src/lib/payroll/server.ts");
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const recurringUi = source("src/components/payroll/RecurringAdjustments.tsx");
    expect(recurringMigration).toContain("create table if not exists public.recurring_payroll_adjustments");
    expect(recurringMigration).toContain("public.get_my_actual_role() = 'finance admin'");
    expect(recurringMigration).toContain("recurring_adjustment_snapshot jsonb");
    expect(recurringMigration).toContain("manual_override_fields text[]");
    for (const action of ["recurring_adjustment_created", "recurring_adjustment_updated", "recurring_adjustment_duplicated", "recurring_adjustment_enabled", "recurring_adjustment_disabled"]) expect(server).toContain(action);
    expect(workspace).toContain("const administrationAccess = isFinanceAdminRole(data?.role)");
    expect(recurringUi).toContain('role !== "finance admin"');
  });

  it("places the organization-wide active structures action in the compensation header", () => {
    const structures = source("src/components/payroll/SalaryStructures.tsx");
    expect(structures.indexOf("View Active Salary Structures")).toBeLessThan(structures.indexOf('Employee<select'));
    expect(structures.indexOf("Add Salary Structure")).toBeGreaterThan(structures.indexOf('Employee<select'));
  });

  it("does not modify the approved Payslip or YTD PDF components", () => {
    expect(source("src/components/payroll/PayslipPdfDocument.tsx")).toContain("PAYSLIP");
    expect(source("src/components/payroll/YtdPayrollPdfDocument.tsx")).toContain("YTD Summary");
  });

  it("implements the Generated, Approved, Submitted lifecycle", () => {
    expect(payrollLifecycleStatus("draft")).toBe("generated");
    expect(payrollLifecycleStatus("under_review")).toBe("generated");
    expect(payrollLifecycleStatus("approved")).toBe("approved");
    expect(payrollLifecycleStatus("locked")).toBe("approved");
    expect(payrollLifecycleStatus("published")).toBe("submitted");
    expect(canEditPayroll("draft")).toBe(true);
    expect(canApprovePayroll("draft")).toBe(true);
    expect(canExportPayroll("draft")).toBe(false);
    expect(canSubmitPayroll("approved")).toBe(true);
    expect(canEditPayroll("published")).toBe(false);
  });

  it("keeps the register inside Payroll Processing and removes standalone register exports", () => {
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    expect(administration).toContain("Generate Payroll");
    expect(administration).toContain("Reprocess Payroll");
    expect(administration).toContain("Approve Payroll");
    expect(administration).toContain("Submit Payroll");
    expect(administration).toContain("Cancel Payroll");
    expect(administration).toContain("Salary Register");
    expect(administration).toContain("Download Salary Register");
    expect(administration).toContain("Export Bank Transfer File");
    expect(administration).toContain("editable={canEditPayroll(run.status)}");
  });

  it("captures a processing date before payroll generation", () => {
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    const route = source("src/app/api/payroll/route.ts");
    const server = source("src/lib/payroll/server.ts");
    expect(administration).toContain("Payroll Processing Date");
    expect(administration).toContain("payrollMonth: month, processingDate");
    expect(route).toContain('String(body.processingDate || "")');
    expect(server).toContain("processing_date: processingDate(requestedProcessingDate");
    expect(bankTransferMigration).toContain("add column if not exists processing_date date");
    expect(bankTransferMigration).toContain("alter column processing_date set not null");
  });

  it("adds protected company payroll bank settings", () => {
    const settingsPage = source("src/app/(app)/settings/page.tsx");
    const settingsRoute = source("src/app/api/settings/company/route.ts");
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const payrollRoute = source("src/app/api/payroll/route.ts");
    const server = source("src/lib/payroll/server.ts");
    for (const field of ["payroll_bank_customer_id", "payroll_bank_account_number", "payroll_bank_ifsc_code"]) {
      expect(settingsRoute).toContain(field);
      expect(bankTransferMigration).toContain(field);
      expect(workspace).toContain(field);
    }
    expect(settingsPage).not.toContain("Payroll bank account");
    expect(workspace).toContain("Payroll Bank Account");
    expect(workspace).toContain('action:"save_payroll_bank_settings"');
    expect(payrollRoute).toContain('action === "save_payroll_bank_settings"');
    expect(server).toContain("savePayrollBankSettings");
    expect(server).toContain("financePayrollOnly(actor.role)");
    expect(bankFormatMigration).toContain("payroll_bank_branch_code text");
    expect(bankFormatMigration).toContain("payroll_bank_currency text");
    expect(workspace).toContain("Branch Code");
    expect(workspace).toContain("Debit Account Number");
    expect(workspace).toContain("Debit IFSC");
  });

  it("shows the latest payroll first as executive cards followed by financial-year performance", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    for (const label of ["Recently Processed Payroll", "Summary of the latest payroll processed.", "View Payroll Processing", "Payroll Month", "Status", "Salary Processing Date", "Employees Processed", "Total PF Amount", "Total TDS Amount", "Net Payroll", "Total Professional Tax Amount", "Financial Year Performance", "Payroll Runs", "Latest Payroll Period", "Total Professional Tax", "Total TDS", "Employee PF", "Employer PF", "Employer EPS", "Professional Tax", "TDS"]) expect(workspace).toContain(label);
    const recentSection = workspace.slice(workspace.indexOf("Latest payroll snapshot"), workspace.indexOf("Executive performance"));
    const performanceSection = workspace.slice(workspace.indexOf("Executive performance"), workspace.indexOf("Statutory overview"));
    expect(recentSection).not.toContain('label="Total Deductions"');
    expect(recentSection).not.toContain("Average Net Salary");
    expect(recentSection).not.toContain('label="Gross Payroll"');
    expect(performanceSection).not.toContain("Employees Paid");
    expect(performanceSection).not.toContain('label="Gross Payroll"');
    expect(performanceSection).not.toContain('label="Total Deductions"');
    expect(performanceSection).not.toContain("Average Monthly Payroll");
    expect(performanceSection).toContain("Latest Payroll Period");
    expect(performanceSection).toContain("money(totals.totalPf)");
    expect(performanceSection).toContain("Administration Charges, and EDLI Charges");
    expect(workspace.indexOf("Recently Processed Payroll")).toBeLessThan(workspace.indexOf("Financial Year Performance"));
    expect(workspace).toContain('onViewProcessing={() => setAdministrationTab("process")}');
    expect(workspace).toContain("grid grid-cols-1 gap-4 p-6 sm:grid-cols-2 xl:grid-cols-4");
    expect(workspace).toContain("payrollStatusPresentation");
    expect(workspace).toContain("payrollDateLabel");
    expect(workspace).toContain("currentFinancialYear()");
    expect(workspace).toContain("isInFinancialYear(run.payroll_month, selectedYear)");
    expect(workspace).toContain("payrollRunBreakdown");
  });

  it("uses pill register actions and greys the payroll breakdown while recalculating", () => {
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    expect(administration).toContain("inline-flex rounded-full");
    expect(workspace).toContain("aria-busy={busy}");
    expect(workspace).toContain("pointer-events-none select-none grayscale opacity-60");
    expect(workspace).toContain("Recalculating payroll…");
    expect(workspace).toContain('busy ? "Recalculating..." : "Recalculate & Save"');
  });

  it("exports the bank-enriched salary register without titles or department", () => {
    expect(salaryRegisterHeaders).toEqual([
      "Employee Code", "Employee Name", "Bank Name", "IFSC Code", "Bank Account Number",
      "Bonus", "Leave Encashment", "Gross Pay", "PT", "LOP", "Adjustment", "TDS", "Net Pay",
    ]);
    expect(stripEmployeeTitle("Mrs. Riya Kumar")).toBe("Riya Kumar");
    const entry = { employee_id: "employee-1", employee_code: "90001", employee_name: "Mr. Ajay Kumar", bonus: 5_000, leave_encashment: 2_500, gross_salary: 50_000, professional_tax: 200, lop_deduction: 0, previous_month_adjustment: 0, tds: 0, net_salary: 55_500 } as never;
    const run = {
      payroll_month: "2026-08-01",
      processing_date: "2026-08-25",
      net_payroll: 48_000,
      entries: [entry],
    } as never;
    const bankDetails = [{ employee_id: "employee-1", bank_name: "ICICI Bank", ifsc_code: "ICIC0001234", bank_account_number: "1234567890" }];
    expect(salaryRegisterRows(run, bankDetails)[0].slice(0, 5)).toEqual(["90001", "Ajay Kumar", "ICICI Bank", "ICIC0001234", "1234567890"]);
    expect(salaryRegisterGrossPay(entry)).toBe(57_500);
    expect(salaryRegisterRows(run, bankDetails)[0][7]).toBe(57_500);
    expect(salaryRegisterHeaders).not.toContain("Department");
    expect(salaryRegisterHeaders).not.toContain("Previous Month Adjustment");
  });

  it("builds the authoritative FHR, MDR, MCW, and MCO bank records", () => {
    const content = buildBankTransferFile({
      status: "approved",
      payroll_month: "2026-06-01",
      processing_date: "2026-06-29",
      net_payroll: 319_275,
      entries: [
        { employee_id: "employee-1", employee_code: "90001", employee_name: "Mr. Rajeeth Dhasthagir", net_salary: 300_000 },
        { employee_id: "employee-2", employee_code: "90002", employee_name: "Ms. Subhasree B", net_salary: 19_275.2 },
      ],
    } as never, [
      { employee_id: "employee-1", bank_name: "ICICI", ifsc_code: " icic0000011 ", bank_account_number: "00142801506669" },
      { employee_id: "employee-2", bank_name: "Union", ifsc_code: "ubin0552852", bank_account_number: "528502010011682" },
    ], {
      payroll_bank_customer_id: "578052540",
      payroll_bank_account_number: "000205032630",
      payroll_bank_ifsc_code: "ICIC0000011",
      payroll_bank_branch_code: "0011",
      payroll_bank_currency: "INR",
    });
    expect(content.split("\n")).toEqual([
      "FHR|3|06/29/2026|Cut-off|319275|INR|000205032630|0011^",
      "MDR|000205032630|0011|578052540|319275|INR|Despacho Salary June 2026|ICIC0000011|WIB^",
      "MCW|00142801506669|0011|Rajeeth Dhasthagir|300000|INR|Despacho Salary June 2026|ICIC0000011|WIB^",
      "MCO|528502010011682|0011|Subhasree B|19275|INR|Despacho Salary June 2026|NFT|UBIN0552852^",
    ]);
    expect(content.split("\n").every((line) => line.endsWith("^"))).toBe(true);
    expect(bankTransferFilename("2026-06-01")).toBe("OBSalaryFile_Jun 2026.txt");
  });

  it("uses employee count plus MDR in the FHR record count", () => {
    const entries = Array.from({ length: 24 }, (_, index) => ({ employee_id: `employee-${index}`, employee_code: String(90000 + index), employee_name: `Employee ${index}`, net_salary: 1_000 }));
    const banks = entries.map((entry) => ({ employee_id: entry.employee_id, bank_name: "Bank", ifsc_code: "HDFC0001234", bank_account_number: `000${entry.employee_code}` }));
    const content = buildBankTransferFile({ status: "published", payroll_month: "2026-07-01", processing_date: "2026-07-29", entries } as never, banks, { payroll_bank_customer_id: "578052540", payroll_bank_account_number: "000205032630", payroll_bank_ifsc_code: "ICIC0000011", payroll_bank_branch_code: "0011", payroll_bank_currency: "INR" });
    expect(content.split("\n")[0]).toBe("FHR|25|07/29/2026|Cut-off|24000|INR|000205032630|0011^");
    expect(content.split("\n")[1]).toContain("|24000|INR|Despacho Salary July 2026|");
  });

  it("blocks incomplete, unsafe, and unapproved bank exports", () => {
    const run = { status: "approved", payroll_month: "2026-07-01", processing_date: "2026-07-29", entries: [{ employee_id: "employee-1", employee_code: "90001", employee_name: "Riya Kumar", net_salary: 19_275 }] } as unknown as PayrollRun;
    const bank = [{ employee_id: "employee-1", bank_name: "Bank", ifsc_code: "HDFC0001234", bank_account_number: "001234" }];
    const settings = { payroll_bank_customer_id: "578052540", payroll_bank_account_number: "000205032630", payroll_bank_ifsc_code: "ICIC0000011", payroll_bank_branch_code: "0011", payroll_bank_currency: "INR" };
    expect(() => buildBankTransferFile(run, bank, { ...settings, payroll_bank_branch_code: null })).toThrow("Payroll Bank Account Branch Code is missing");
    expect(() => buildBankTransferFile(run, bank, { ...settings, payroll_bank_customer_id: null })).toThrow("Payroll Bank Account Customer ID is missing");
    expect(() => buildBankTransferFile(run, bank, { ...settings, payroll_bank_account_number: null })).toThrow("Payroll Bank Account Debit Account Number is missing");
    expect(() => buildBankTransferFile({ ...run, processing_date: "" }, bank, settings)).toThrow("Salary Processing Date is missing for this payroll");
    expect(() => buildBankTransferFile(run, [{ ...bank[0], bank_account_number: null }], settings)).toThrow("90001 – Riya Kumar – Bank Account Number missing");
    expect(() => buildBankTransferFile(run, [{ ...bank[0], ifsc_code: null }], settings)).toThrow("90001 – Riya Kumar – IFSC missing");
    expect(() => buildBankTransferFile({ ...run, status: "draft" }, bank, settings)).toThrow("Payroll must be Approved or Submitted");
    expect(() => buildBankTransferFile({ ...run, entries: [{ ...run.entries![0], employee_name: "Riya|Kumar" }] }, bank, settings)).toThrow("unsupported character");
  });

  it("keeps bank generation server-authoritative and audit-safe", () => {
    const server = source("src/lib/payroll/server.ts");
    const route = source("src/app/api/payroll/bank-transfer/[runId]/route.ts");
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    expect(server).toContain('action: "bank_transfer_file_exported"');
    expect(server).toContain("salary_processing_date: run.processing_date");
    expect(server).not.toContain("content,\n      payroll_month");
    expect(route).toContain('"Content-Type": "text/plain; charset=utf-8"');
    expect(administration).toContain("Generate Bank Transfer TXT");
    expect(administration).toContain("Generate TXT File");
    expect(administration).toContain('data.role === "finance admin"');
  });

  it("reprocesses with manual adjustments and cancellation deletes only the payroll run", () => {
    const server = source("src/lib/payroll/server.ts");
    expect(server).toContain("preserveManualAdjustments");
    expect(server).toContain("manualByEmployee");
    expect(server).toContain('"payroll_reprocessed" : "payroll_generated"');
    expect(server).toContain('.from("payroll_runs").delete().eq("id", runId)');
    expect(server).not.toContain('to: "draft" } }');
  });

  it("provides the Finance-only salary structure search and history workflow", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const structures = source("src/components/payroll/SalaryStructures.tsx");
    expect(workspace).toContain('value !== "structures" || salaryStructureAccess');
    expect(workspace).toContain("isFinanceAdminRole");
    for (const label of ["Add Salary Structure", "Select active employee", "View Active Salary Structures", "Active Salary Structures", "Search", "Reset", "Salary Structure History", "Effective Date", "Monthly Gross Salary", "Basic Pay", "HRA", "Conveyance Allowance", "Other Allowance", "EPF Salary", "Employee PF", "Employer PF", "Employer EPS", "Created At"]) expect(structures).toContain(label);
    expect(structures).toContain("setAppliedEmployeeId(selectedEmployeeId)");
    expect(structures).toContain("appliedEmployeeId !== selectedEmployeeId || viewingAllActive");
    expect(structures).toContain("inline-flex rounded-full border border-blue-200");
    expect(structures).toContain('status === "active"');
    expect(structures).toContain("No salary structure exists for this employee.");
  });

  it("supports create, latest-only edit/delete, duplicate, and recalculate dialogs", () => {
    const structures = source("src/components/payroll/SalaryStructures.tsx");
    const route = source("src/app/api/payroll/route.ts");
    const server = source("src/lib/payroll/server.ts");
    for (const action of ["create_structure", "update_structure", "duplicate_structure", "delete_structure"]) {
      expect(structures).toContain(action);
      expect(route).toContain(action);
    }
    expect(structures).toContain("Recalculate from Gross Salary");
    expect(structures).toContain('state.mode === "duplicate" ? ""');
    expect(structures).toContain("Deleting this version will reactivate the previous salary structure.");
    expect(server).toContain("Only the latest salary structure version can be edited.");
    expect(server).toContain("Only the latest salary structure version can be deleted.");
    expect(server).toContain("Only the active salary structure can be duplicated.");
    expect(server).toContain("At least one salary structure must remain for this employee.");
  });

  it("enforces duplicate-date and processed-payroll protection on the server", () => {
    const server = source("src/lib/payroll/server.ts");
    expect(server).toContain("financePayrollOnly(actor.role)");
    expect(server).toContain("A salary structure already exists for this employee with this effective date.");
    expect(server).toContain("Payroll has already been processed for a period affected by this effective date. Please choose a later effective date.");
    expect(server).toContain('.from("payroll_runs").select("id").gte("payroll_month", affectedMonth)');
    expect(server).toContain('.eq("salary_structure_id", structureId)');
    expect(server).toContain("Salary components must contain valid non-negative values.");
  });

  it("stores full component versions, refreshes timelines, and restores Finance-only RLS", () => {
    for (const column of ["basic_pay", "hra", "conveyance_allowance", "other_allowance", "epf_salary", "employee_pf", "employer_pf", "employer_eps"]) expect(salaryVersionMigration).toContain(column);
    expect(salaryVersionMigration).toContain("salary_structures_employee_effective_unique_idx");
    expect(salaryVersionMigration).toContain("salary_structures_employee_effective_lookup_idx");
    expect(salaryVersionMigration).toContain("refresh_salary_structure_timeline");
    expect(salaryVersionMigration).toContain("lead(effective_from)");
    expect(salaryVersionMigration).toContain("effective_from <= current_date");
    expect(salaryVersionMigration).toContain("salary_structures_finance_all");
    expect(salaryVersionMigration).toContain("public.get_my_actual_role() = 'finance admin'");
  });

  it("selects structures by payroll-month applicability and preserves generated snapshots", () => {
    const server = source("src/lib/payroll/server.ts");
    expect(server).toContain('.lte("effective_from", month)');
    expect(server).toContain("selectEffectiveSalaryStructures(structureCandidates.data || [], month)");
    expect(server).not.toContain('.eq("is_active", true).eq("employees.status", "active")');
    expect(server).toContain("salary_structure_id: structure.id");
    expect(server).toContain("salary_structure_version: structure.version");
    expect(server).toContain("basicPay: Number(structure.basic_pay)");
    expect(source("supabase/migrations/202608020001_payroll_module.sql")).toContain("Immutable payroll-month snapshots");
  });

  it("audits every salary structure mutation through the existing payroll audit log", () => {
    const server = source("src/lib/payroll/server.ts");
    for (const action of ["salary_structure_created", "salary_structure_edited", "salary_structure_duplicated", "salary_structure_deleted"]) expect(server).toContain(action);
    expect(server).toContain('admin.from("payroll_audit_log").insert');
  });

  it("builds employee and Finance payroll reporting surfaces", () => {
    const administration = source("src/components/payroll/PayrollAdministration.tsx");
    const ytdRoute = source("src/app/api/payroll/ytd/route.ts");
    const summaryRoute = source("src/app/api/payroll/reports/summary/route.ts");
    for (const label of ["Employee Payroll", "Financial Year", "From Month", "To Month", "All Employees", "Download Payslip", "Download YTD", "Payroll Summary", "Download Excel", "Download PDF"]) expect(administration).toContain(label);
    expect(ytdRoute).toContain("includedMonths");
    expect(ytdRoute).toContain("requestedEmployeeId");
    expect(summaryRoute).toContain("financePayrollOnly(actor.role)");
    expect(summaryRoute).toContain('format === "xlsx"');
    expect(summaryRoute).toContain("PayrollSummaryPdfDocument");
  });

  it("publishes payroll policies to every payroll user", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const policy = source("src/components/payroll/PayrollPolicy.tsx");
    expect(workspace).toContain('["policy", "Policies", "shield"]');
    expect(workspace).toContain('tab === "policy" ? <PayrollPolicy />');
    expect(workspace.indexOf('["policy", "Policies", "shield"]')).toBeGreaterThan(workspace.indexOf('["administration", "Administration", "settings"]'));
    for (const section of ["Payroll Access and Records", "Processing Period and Financial Year", "Salary Structure Policy", "Payroll Calculation Rules", "Payroll Processing and Adjustments"]) expect(policy).toContain(section);
    expect(policy).not.toContain('id: "rewards"');
  });

  it("aggregates Finance payroll statutory accounts with establishment-level rounding", () => {
    const summary = summarizePayroll([{ employee_id: "one", basic_pay: 10, hra: 5, conveyance_allowance: 2, other_allowance: 3, bonus: 1, leave_encashment: 4, gross_salary: 20, epf_salary: 100, employee_pf: 2, employer_pf: 1, employer_eps: 1, professional_tax: 1, lop_deduction: 2, previous_month_adjustment: 3, tds: 4, net_salary: 14 } as never]);
    expect(summary.employeesProcessed).toBe(1);
    expect(summary.grossPayroll).toBe(25);
    expect(summary.grossSalary).toBe(25);
    expect(summary.administrationCharges).toBe(1);
    expect(summary.edliCharges).toBe(1);
    expect(summary.account01).toBe(3);
    expect(summary.account10).toBe(1);
    expect(summary.account22).toBe(0);
    expect(summary.totalPf).toBe(6);
    expect(summary.netPayroll).toBe(14);
    expect(summary.lop).toBe(2);
    expect(summary.tds).toBe(4);
  });

  it("reconciles the November 2026 capped and filing-reference PF account totals", () => {
    const companySettings = { ...DEFAULT_STATUTORY_SETTINGS, epf_administration_rate: 0.5, epf_administration_minimum: 500, edli_administration_rate: 0 };
    const base = { employee_id: "november", basic_pay: 0, hra: 0, conveyance_allowance: 0, other_allowance: 0, bonus: 0, leave_encashment: 0, gross_salary: 0, professional_tax: 0, lop_deduction: 0, previous_month_adjustment: 0, tds: 0, net_salary: 0, epf_salary: 465_000, employee_pf: 55_800, statutory_snapshot: { companySettings } };
    const capped = summarizePayroll([{ ...base, eps_wages: 172_500, edli_wages: 352_500, employer_pf: 41_425, employer_eps: 14_375 } as never]);
    expect(capped).toMatchObject({ account01: 97_225, account02: 2_325, account10: 14_375, account21: 1_763, account22: 0, totalPf: 115_688 });

    const filingReference = summarizePayroll([{ ...base, eps_wages: 192_500, edli_wages: 465_000, employer_pf: 39_761, employer_eps: 16_039 } as never]);
    expect(filingReference).toMatchObject({ account01: 95_561, account02: 2_325, account10: 16_039, account21: 2_325, account22: 0, totalPf: 116_250 });
  });

  it("keeps Finance payroll summary exports separated by selected month", () => {
    const entries = [
      { employee_id: "one", payroll_month: "2026-04-01", gross_salary: 20, bonus: 1, leave_encashment: 0, net_salary: 18 },
      { employee_id: "two", payroll_month: "2026-05-01", gross_salary: 30, bonus: 2, leave_encashment: 3, net_salary: 28 },
    ] as never[];
    const monthly = summarizePayrollByMonth(entries, ["2026-04", "2026-05", "2026-06"]);
    expect(monthly.map((item) => item.payrollMonth)).toEqual(["2026-04", "2026-05", "2026-06"]);
    expect(monthly.map((item) => item.summary.grossSalary)).toEqual([21, 35, 0]);

    const route = source("src/app/api/payroll/reports/summary/route.ts");
    const pdf = source("src/components/payroll/PayrollSummaryPdfDocument.tsx");
    expect(route).toContain("summarizePayrollByMonth(entries, reportMonths)");
    expect(route).toContain('"Grand Total": summary[key]');
    expect(pdf).toContain("monthlySummaries.map");
    expect(pdf).toContain("GRAND TOTAL");
    expect(route).toContain("loadCompanyLogo");
    expect(route).toContain('invoice_logo_url: "/despacho-logo-full.png"');
    expect(route).toContain("logoSrc: logo.dataUrl");
    expect(pdf).toContain("<Image src={logoSrc}");
  });

  it("includes PF administration and EDLI charges in Total PF Amount", () => {
    expect(payrollPfAmounts({ epf_salary: 15_000, employee_pf: 1_800, employer_pf: 550, employer_eps: 1_250 })).toEqual({
      employeePf: 1_800,
      employerPf: 550,
      employerEps: 1_250,
      administrationCharges: 75,
      edliCharges: 75,
      totalPf: 3_750,
    });
    expect(payrollPfAmounts({ epf_salary: 25_000, employee_pf: 3_000, employer_pf: 917, employer_eps: 2_083 })).toEqual({
      employeePf: 3_000,
      employerPf: 917,
      employerEps: 2_083,
      administrationCharges: 125,
      edliCharges: 125,
      totalPf: 6_250,
    });
  });

  it("requires a financial year search before showing payroll history", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const history = workspace.slice(workspace.indexOf("function PayrollHistory"), workspace.indexOf("function Empty"));
    expect(history).toContain('const [searched, setSearched] = useState(false)');
    expect(history).toContain("Select a financial year and click Search");
    expect(history).toContain("Financial Year");
    expect(history).toContain("isInFinancialYear");
    expect(history).toContain("Month &amp; Year");
    expect(history).toContain("Gross Pay");
    expect(history).toContain("salaryRegisterGrossPay(entry)");
    expect(history).toContain("Deductions");
    expect(history).toContain("Net Salary");
    expect(history).toContain("Download PDF");
    expect(history).toContain("Download YTD");
    expect(history).toContain("Select Year");
    expect(history).toContain("Downloading...");
    expect(history).toContain("downloadingPayslipId");
    expect(history).toContain("downloadPayrollYtd");
    expect(history).toContain("table-fixed");
    expect(history).not.toContain("period_start");
    expect(history).not.toContain("period_end");
    expect(history).not.toContain("viewPayslip");
  });

  it("removes reimbursements and uses string-backed manual payroll inputs", () => {
    const workspace = source("src/components/payroll/PayrollWorkspace.tsx");
    const server = source("src/lib/payroll/server.ts");
    const route = source("src/app/api/payroll/route.ts");
    expect(workspace).not.toMatch(/reimbursements?/i);
    expect(server).not.toMatch(/reimbursements?/i);
    expect(route).not.toMatch(/reimbursements?/i);
    expect(workspace).toContain("value={form[key]}");
    expect(workspace).toContain("e.target.value");
    expect(workspace).not.toContain("Number(e.target.value)");
    expect(route).toContain("normalizePayrollNumber(body.bonus");
    expect(route).toContain("normalizePayrollNumber(body.lopDeduction");
    expect(MANUAL_PAYROLL_FIELDS.map((field) => field.label)).toEqual([
      "Bonus",
      "Leave Encashment",
      "LOP",
      "Previous Month Adjustment",
      "TDS",
    ]);
    expect(PAYROLL_LABELS).toEqual({ lop: "LOP", tds: "TDS" });
  });

  it("renders a premium employee payslip without internal payroll details", () => {
    const payslip = source("src/components/payroll/PayslipPdfDocument.tsx");
    expect(payslip).toContain("PAYSLIP");
    expect(payslip).toContain("EMPLOYEE INFORMATION");
    expect(payslip).toContain("EARNINGS &amp; DEDUCTIONS");
    expect(payslip).toContain("Effective Working Days");
    expect(payslip).toContain("System-generated payslip. No signature is required.");
    expect(payslip).not.toContain("SALARY SLIP");
    expect(payslip).not.toContain("Employer contribution");
    expect(payslip).not.toContain("Employer PF");
    expect(payslip).not.toContain("Employer EPS");
    expect(payslip).not.toContain("INR ");
    expect(payslip).not.toContain("period_start} to {entry.period_end");
    expect(payslip).toContain('logo: { width: 138, height: 39');
    expect(payslip).toContain("fontSize: 12");
    expect(payslip).toContain('backgroundColor: "#153E90"');
    expect(payslip).not.toMatch(/reimbursements?/i);
    expect(payslip).not.toContain("LOP Deduction");
  });

  it("uses the bundled Despacho logo and restores the INR currency footer", () => {
    const route = source("src/app/api/payroll/payslip/[id]/route.ts");
    const generator = source("src/lib/payroll/payslipPdf.ts");
    const payslip = source("src/components/payroll/PayslipPdfDocument.tsx");
    expect(route).toContain("generatePayslipPdf");
    expect(generator).toContain('invoice_logo_url: "/despacho-logo-full.png"');
    expect(route).not.toContain("kairo-logo");
    expect(payslip).toContain("All amounts are in Indian Rupees (INR)");
    expect(payslip).not.toContain("kairo-logo");
  });

  it("matches the approved corporate payslip structure", () => {
    const payslip = source("src/components/payroll/PayslipPdfDocument.tsx");
    for (const content of ["EMPLOYEE INFORMATION", "EARNINGS &amp; DEDUCTIONS", "GROSS SALARY", "TOTAL DEDUCTIONS", "NET SALARY"]) {
      expect(payslip).toContain(content);
    }
    expect(payslip).toContain("styles.payrollHeaderCellRight");
    expect(payslip).toContain("styles.summaryDivider");
  });

  it("generates a protected PDF YTD payroll statement", () => {
    const route = source("src/app/api/payroll/ytd/route.ts");
    const document = source("src/components/payroll/YtdPayrollPdfDocument.tsx");
    expect(route).toContain("payrollActor(request)");
    expect(route).toContain('Content-Type": "application/pdf"');
    expect(route).toContain('invoice_logo_url: "/despacho-logo-full.png"');
    expect(document).toContain('orientation="landscape"');
    expect(document).toContain("DESPACHO INDIA PRIVATE LIMITED");
    expect(document).toContain("YTD Summary for the Financial Year");
    expect(document).toContain("reportMonths.map");
    expect(document).toContain("ExecutiveInfoRow");
    expect(document).toContain("RupeeNotice");
    expect(document).toContain("All amounts are in Indian Rupees (INR)");
    expect(document).not.toContain("styles.infoCircle");
    expect(document).not.toContain("currencyRow");
    expect(document).toContain("styles.footerCurrency");
    expect(document).toContain("System-generated YTD payroll statement. No signature is required.");
    expect(document).toContain("styles.alternateRow");
    expect(document).toContain("GRAND TOTAL");
    expect(document).toContain("styles.itemHeaderText");
    expect(document).toContain("styles.grandHeaderText");
    expect(document).not.toContain('label="UAN"');
    expect(document).toContain('logo: { width: 130.5, height: 33.75');
    expect(document).toContain('earningsTotalRow: { minHeight: 19, backgroundColor: PRIMARY }');
    expect(document).toContain('deductionsTotalRow: { minHeight: 19, backgroundColor: "#FFF1F2" }');
    expect(document).not.toMatch(/reimbursements?/i);
    expect(document).not.toContain("LOP Deduction");
    expect(route).toContain("includedMonths[0]");
    expect(route).toContain("includedMonths.at(-1)");
    expect(route).toContain("ytdFilename");
    expect(source("src/app/api/payroll/payslip/[id]/route.ts")).toContain("payslipFilename");
  });
});
