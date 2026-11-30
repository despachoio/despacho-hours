import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { calculatePayroll, calculateProvidentFund, payrollPeriod } from "./calculation";
import { toPayrollEntryDto } from "./entry";
import { calculateSalaryStructure, latestSalaryStructure, selectEffectiveSalaryStructures, type SalaryStructureComponents } from "./salaryStructures";
import type {
  CompanyPayrollBankDetails,
  EmployeeBankDetails,
  PayrollRun,
  PayrollSettings,
  RecurringAdjustmentComponent,
  RecurringAdjustmentType,
  RecurringPayrollAdjustment,
  SalaryStructure,
} from "./types";
import { isFinanceAdminRole } from "@/lib/roles";
import { businessDateKey } from "@/lib/metrics/date-ranges";
import { buildBankTransferFile, salaryRegisterGrossPay } from "./exports";
import { bankTransferFilename } from "./filenames";
import { applicableRecurringAdjustments, payrollMonthDate, recurringComponentTotal } from "./recurringAdjustments";
import { loadGratuityRegister } from "./gratuityRegister";
import { buildEcrText, calculateStatutoryContributions, type CompanyStatutorySettings, type EmployeeStatutorySettings, type StatutoryContributionResult } from "./statutory";
import { employeeStatutoryOrDefault, loadCompanyStatutorySettings, loadEmployeeStatutorySettings } from "./statutoryPersistence";

const payrollBankFields = "payroll_bank_customer_id,payroll_bank_account_number,payroll_bank_ifsc_code,payroll_bank_branch_code,payroll_bank_currency";

export function payrollAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Payroll service is not configured");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function payrollActor(request: Request) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Unauthorized");
  const admin = payrollAdmin();
  const user = await admin.auth.getUser(token);
  if (user.error || !user.data.user) throw new Error("Unauthorized");
  const profile = await admin.from("profiles").select("user_id,employee_id,role,full_name").eq("user_id", user.data.user.id).single();
  if (profile.error || !profile.data?.employee_id) throw new Error("Payroll profile is not configured");
  return { admin, userId: user.data.user.id, employeeId: profile.data.employee_id, role: String(profile.data.role || "").trim().toLowerCase(), name: profile.data.full_name || "User" };
}

const payrollAdminOnly = (role: string) => {
  if (!isFinanceAdminRole(role)) throw new Error("Finance Admin access required");
};

export const financePayrollOnly = (role: string) => {
  if (!isFinanceAdminRole(role)) throw new Error("Finance Admin access required");
};

async function settings(admin: SupabaseClient) {
  const result = await admin.from("payroll_settings").select("*").eq("singleton_key", true).single();
  if (result.error) throw new Error(result.error.message);
  return result.data as PayrollSettings;
}

function processingDate(value: string) {
  const normalized = String(value || "").trim();
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new Error("Select a valid payroll processing date");
  }
  return normalized;
}

async function audit(admin: SupabaseClient, actor: Awaited<ReturnType<typeof payrollActor>>, values: { action: string; runId?: string; entryId?: string; structureId?: string; reason?: string; previous?: unknown; next?: unknown }) {
  const result = await admin.from("payroll_audit_log").insert({ payroll_run_id: values.runId || null, payroll_entry_id: values.entryId || null, salary_structure_id: values.structureId || null, action: values.action, actor_user_id: actor.userId, actor_role: actor.role, reason: values.reason || null, previous_value: values.previous || null, new_value: values.next || null });
  if (result.error) throw new Error(result.error.message);
}

export async function loadPayroll(request: Request, month?: string | null) {
  const actor = await payrollActor(request);
  const asOfDate = businessDateKey();
  const [ownEntries, ownEmployee, ownSalaryStructure, ownForm16Documents] = await Promise.all([
    actor.admin.from("payroll_entries").select("*").eq("employee_id", actor.employeeId).eq("status", "published").not("published_at", "is", null).order("payroll_month", { ascending: false }),
    actor.admin.from("employees").select("date_of_joining,role").eq("id", actor.employeeId).maybeSingle(),
    actor.admin.from("salary_structures").select("basic_pay,gross_salary,effective_from,version").eq("employee_id", actor.employeeId).lte("effective_from", asOfDate).order("effective_from", { ascending: false }).order("version", { ascending: false }).limit(1).maybeSingle(),
    actor.admin.from("payroll_form16_documents").select("id,employee_id,financial_year,storage_path,file_name,file_size_bytes,issued_on,uploaded_at").eq("employee_id", actor.employeeId).order("financial_year", { ascending: false }),
  ]);
  const selfServiceFailure = ownEntries.error || ownEmployee.error || ownSalaryStructure.error || ownForm16Documents.error;
  if (selfServiceFailure) throw new Error(selfServiceFailure.message);
  const ownEntryDtos = (ownEntries.data || []).map(toPayrollEntryDto);
  const latestOwnEntry = ownEntryDtos[0];
  const base = {
    role: actor.role,
    employeeId: actor.employeeId,
    ownEntries: ownEntryDtos,
    ownForm16Documents: ownForm16Documents.data || [],
    gratuityProfile: {
      dateOfJoining: ownEmployee.data?.date_of_joining || null,
      employmentRole: ownEmployee.data?.role || null,
      basicPay: Number(ownSalaryStructure.data?.basic_pay ?? latestOwnEntry?.basic_pay ?? 0),
      grossSalary: Number(ownSalaryStructure.data?.gross_salary ?? latestOwnEntry?.gross_salary ?? 0),
      asOfDate,
    },
  };
  if (!isFinanceAdminRole(actor.role)) return base;
  const payrollMonth = month ? `${month.slice(0, 7)}-01` : null;
  const salaryStructures = isFinanceAdminRole(actor.role)
    ? actor.admin.from("salary_structures").select("*,employees(id,employee_code,name,title,department,status)").order("effective_from", { ascending: false }).order("version", { ascending: false })
    : Promise.resolve({ data: [], error: null });
  const [runs, structures, payrollSettings, employees, auditRows, companyBank, recurringAdjustments, form16Documents, form16Employees, gratuityRegister, statutorySettings, employeeStatutorySettings, statutoryHistory] = await Promise.all([
    actor.admin.from("payroll_runs").select("*").order("payroll_month", { ascending: false }).limit(120),
    salaryStructures,
    actor.admin.from("payroll_settings").select("*").eq("singleton_key", true).single(),
    actor.admin.from("employees").select("id,employee_code,name,title,department,status").eq("status", "active").order("employee_code"),
    actor.admin.from("payroll_audit_log").select("*").order("created_at", { ascending: false }).limit(100),
    actor.admin.from("company_settings").select(payrollBankFields).eq("singleton_key", true).maybeSingle(),
    actor.admin.from("recurring_payroll_adjustments").select("*,employees(id,employee_code,name,title,status)").order("from_month", { ascending: false }).order("created_at", { ascending: false }),
    actor.admin.from("payroll_form16_documents").select("id,employee_id,financial_year,storage_path,file_name,file_size_bytes,issued_on,uploaded_at,employees(id,employee_code,name)").order("financial_year", { ascending: false }),
    actor.admin.from("employees").select("id,employee_code,name,status,date_of_joining").order("employee_code"),
    loadGratuityRegister(actor.admin, asOfDate),
    actor.admin.from("payroll_statutory_settings").select("*").order("effective_from", { ascending: false }),
    actor.admin.from("employee_statutory_settings").select("*,employees(id,employee_code,name,status)").order("effective_from", { ascending: false }),
    actor.admin.from("statutory_settings_history").select("*").order("changed_at", { ascending: false }).limit(100),
  ]);
  const failure = runs.error || structures.error || payrollSettings.error || employees.error || auditRows.error || companyBank.error || recurringAdjustments.error || form16Documents.error || form16Employees.error || statutorySettings.error || employeeStatutorySettings.error || statutoryHistory.error;
  if (failure) throw new Error(failure.message);
  const runIds = (runs.data || []).map((run) => run.id);
  const runEntries = runIds.length
    ? await actor.admin.from("payroll_entries").select("*").in("payroll_run_id", runIds).order("employee_code")
    : { data: [], error: null };
  if (runEntries.error) throw new Error(runEntries.error.message);
  const distributionRows = runIds.length
    ? await actor.admin.from("payslip_distributions").select("*").in("payroll_run_id", runIds)
    : { data: [], error: null };
  if (distributionRows.error) throw new Error(distributionRows.error.message);
  const entryDtos = (runEntries.data || []).map(toPayrollEntryDto);
  const entriesByRun = new Map<string, typeof entryDtos>();
  for (const entry of entryDtos) {
    const entries = entriesByRun.get(entry.payroll_run_id) || [];
    entries.push(entry);
    entriesByRun.set(entry.payroll_run_id, entries);
  }
  const runDtos = (runs.data || []).map((run) => {
    const entries = entriesByRun.get(run.id) || [];
    return {
      ...run,
      gross_payroll: entries.reduce((sum, entry) => sum + salaryRegisterGrossPay(entry), 0),
      net_payroll: entries.reduce((sum, entry) => sum + entry.net_salary, 0),
      entries,
      distributions: (distributionRows.data || []).filter((item) => item.payroll_run_id === run.id),
    } as PayrollRun;
  });
  let selectedRun: PayrollRun | null = null;
  let bankDetails: EmployeeBankDetails[] = [];
  if (payrollMonth) {
    const run = runDtos.find((item) => item.payroll_month === payrollMonth);
    if (run) {
      const entries = run.entries || [];
      selectedRun = run;
      const bank = await actor.admin.from("employee_finance_details").select("employee_id,bank_account_number,bank_name,ifsc_code,branch_name").in("employee_id", entries.map((entry) => entry.employee_id));
      if (bank.error) throw new Error(bank.error.message);
      bankDetails = (bank.data || []) as EmployeeBankDetails[];
    }
  }
  return {
    ...base,
    runs: runDtos,
    structures: structures.data || [],
    settings: payrollSettings.data,
    employees: employees.data || [],
    audit: auditRows.data || [],
    recurringAdjustments: recurringAdjustments.data || [],
    form16Documents: form16Documents.data || [],
    form16Employees: form16Employees.data || [],
    gratuityRegister,
    statutorySettings: statutorySettings.data || [],
    employeeStatutorySettings: employeeStatutorySettings.data || [],
    statutoryHistory: statutoryHistory.data || [],
    selectedRun,
    bankDetails,
    companyBankDetails: (companyBank.data || {
      payroll_bank_customer_id: null,
      payroll_bank_account_number: null,
      payroll_bank_ifsc_code: null,
      payroll_bank_branch_code: null,
      payroll_bank_currency: "INR",
    }) as CompanyPayrollBankDetails,
  };
}

type RecurringAdjustmentInput = {
  employeeId: string;
  adjustmentType: RecurringAdjustmentType;
  component: RecurringAdjustmentComponent;
  amount: number;
  fromMonth: string;
  toMonth?: string | null;
  enabled?: boolean;
  notes?: string;
};

function recurringAdjustmentValues(input: RecurringAdjustmentInput) {
  const adjustmentType = String(input.adjustmentType || "").trim().toLowerCase() as RecurringAdjustmentType;
  const component = String(input.component || "").trim().toLowerCase() as RecurringAdjustmentComponent;
  if (!((adjustmentType === "earning" && component === "bonus") || (adjustmentType === "deduction" && component === "tds"))) throw new Error("Select a supported recurring payroll component");
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter a valid non-negative recurring amount");
  const fromMonth = payrollMonthDate(input.fromMonth);
  const toMonth = input.toMonth ? payrollMonthDate(input.toMonth) : null;
  if (toMonth && toMonth < fromMonth) throw new Error("To Month cannot be before From Month");
  return { adjustment_type: adjustmentType, component, amount, from_month: fromMonth, to_month: toMonth, enabled: input.enabled ?? true, notes: String(input.notes || "").trim() || null };
}

export async function createRecurringAdjustment(request: Request, input: RecurringAdjustmentInput) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const employee = await activeEmployee(actor.admin, input.employeeId);
  const values = recurringAdjustmentValues(input);
  const inserted = await actor.admin.from("recurring_payroll_adjustments").insert({ employee_id: input.employeeId, ...values, created_by: actor.userId, updated_by: actor.userId }).select("*").single();
  if (inserted.error) throw new Error(inserted.error.message);
  await audit(actor.admin, actor, { action: "recurring_adjustment_created", next: { ...inserted.data, employee } });
  return inserted.data as RecurringPayrollAdjustment;
}

export async function updateRecurringAdjustment(request: Request, adjustmentId: string, input: RecurringAdjustmentInput) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const current = await actor.admin.from("recurring_payroll_adjustments").select("*").eq("id", adjustmentId).single();
  if (current.error) throw new Error(current.error.message);
  const values = recurringAdjustmentValues({ ...input, employeeId: current.data.employee_id });
  const updated = await actor.admin.from("recurring_payroll_adjustments").update({ ...values, updated_by: actor.userId, updated_at: new Date().toISOString() }).eq("id", adjustmentId).select("*").single();
  if (updated.error) throw new Error(updated.error.message);
  await audit(actor.admin, actor, { action: "recurring_adjustment_updated", previous: current.data, next: updated.data });
  return updated.data as RecurringPayrollAdjustment;
}

export async function duplicateRecurringAdjustment(request: Request, adjustmentId: string, fromMonth: string, toMonth?: string | null) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const source = await actor.admin.from("recurring_payroll_adjustments").select("*").eq("id", adjustmentId).single();
  if (source.error) throw new Error(source.error.message);
  await activeEmployee(actor.admin, source.data.employee_id);
  const values = recurringAdjustmentValues({ employeeId: source.data.employee_id, adjustmentType: source.data.adjustment_type, component: source.data.component, amount: Number(source.data.amount), fromMonth, toMonth, enabled: true, notes: source.data.notes || "" });
  const inserted = await actor.admin.from("recurring_payroll_adjustments").insert({ employee_id: source.data.employee_id, ...values, created_by: actor.userId, updated_by: actor.userId }).select("*").single();
  if (inserted.error) throw new Error(inserted.error.message);
  await audit(actor.admin, actor, { action: "recurring_adjustment_duplicated", previous: source.data, next: inserted.data });
  return inserted.data as RecurringPayrollAdjustment;
}

export async function toggleRecurringAdjustment(request: Request, adjustmentId: string, enabled: boolean) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const current = await actor.admin.from("recurring_payroll_adjustments").select("*").eq("id", adjustmentId).single();
  if (current.error) throw new Error(current.error.message);
  const updated = await actor.admin.from("recurring_payroll_adjustments").update({ enabled, updated_by: actor.userId, updated_at: new Date().toISOString() }).eq("id", adjustmentId).select("*").single();
  if (updated.error) throw new Error(updated.error.message);
  await audit(actor.admin, actor, { action: enabled ? "recurring_adjustment_enabled" : "recurring_adjustment_disabled", previous: current.data, next: updated.data });
  return updated.data as RecurringPayrollAdjustment;
}

const processedPayrollMessage = "Payroll has already been processed for a period affected by this effective date. Please choose a later effective date.";

function validEffectiveDate(value: string) {
  const normalized = String(value || "").trim();
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new Error("Select a valid effective date.");
  }
  return normalized;
}

function validStructureComponents(input: SalaryStructureComponents) {
  const entries = Object.entries(input);
  if (entries.some(([, value]) => !Number.isFinite(Number(value)) || Number(value) < 0)) {
    throw new Error("Salary components must contain valid non-negative values.");
  }
  const composition = Number(input.basic_pay) + Number(input.hra) + Number(input.conveyance_allowance) + Number(input.other_allowance);
  if (Math.abs(composition - Number(input.gross_salary)) > 0.01) {
    throw new Error("Basic Pay, HRA, Conveyance Allowance, and Other Allowance must equal Monthly Gross Salary.");
  }
  return Object.fromEntries(entries.map(([key, value]) => [key, Number(value)])) as unknown as SalaryStructureComponents;
}

async function activeEmployee(admin: SupabaseClient, employeeId: string) {
  const employee = await admin.from("employees").select("id,employee_code,name,status").eq("id", employeeId).maybeSingle();
  if (employee.error) throw new Error(employee.error.message);
  if (!employee.data) throw new Error("Employee could not be found.");
  if (employee.data.status !== "active") throw new Error("Payroll administration can be managed only for active employees.");
  return employee.data;
}

async function employeeStructures(admin: SupabaseClient, employeeId: string) {
  const result = await admin.from("salary_structures").select("*").eq("employee_id", employeeId).order("effective_from", { ascending: false }).order("version", { ascending: false });
  if (result.error) throw new Error(result.error.message);
  return (result.data || []) as SalaryStructure[];
}

async function ensureUniqueEffectiveDate(admin: SupabaseClient, employeeId: string, effectiveFrom: string, excludedId?: string) {
  let query = admin.from("salary_structures").select("id").eq("employee_id", employeeId).eq("effective_from", effectiveFrom);
  if (excludedId) query = query.neq("id", excludedId);
  const duplicate = await query.limit(1).maybeSingle();
  if (duplicate.error) throw new Error(duplicate.error.message);
  if (duplicate.data) throw new Error("A salary structure already exists for this employee with this effective date.");
}

async function ensureNoAffectedPayroll(admin: SupabaseClient, effectiveFrom: string, structureId?: string) {
  if (structureId) {
    const used = await admin.from("payroll_entries").select("id").eq("salary_structure_id", structureId).limit(1).maybeSingle();
    if (used.error) throw new Error(used.error.message);
    if (used.data) throw new Error(processedPayrollMessage);
  }
  const affectedMonth = `${effectiveFrom.slice(0, 7)}-01`;
  const processed = await admin.from("payroll_runs").select("id").gte("payroll_month", affectedMonth).limit(1).maybeSingle();
  if (processed.error) throw new Error(processed.error.message);
  if (processed.data) throw new Error(processedPayrollMessage);
}

async function nextStructureVersion(admin: SupabaseClient, employeeId: string) {
  const versions = await admin.from("salary_structures").select("version").eq("employee_id", employeeId).order("version", { ascending: false }).limit(1);
  if (versions.error) throw new Error(versions.error.message);
  return Number(versions.data?.[0]?.version || 0) + 1;
}

export async function createSalaryStructure(request: Request, input: { employeeId: string; grossSalary: number; effectiveFrom: string; notes?: string }) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const effectiveFrom = validEffectiveDate(input.effectiveFrom);
  await activeEmployee(actor.admin, input.employeeId);
  await ensureUniqueEffectiveDate(actor.admin, input.employeeId, effectiveFrom);
  await ensureNoAffectedPayroll(actor.admin, effectiveFrom);
  const config = await settings(actor.admin);
  const components = validStructureComponents(calculateSalaryStructure(input.grossSalary, config.conveyance_allowance, effectiveFrom));
  const version = await nextStructureVersion(actor.admin, input.employeeId);
  const insert = await actor.admin.from("salary_structures").insert({ employee_id: input.employeeId, version, ...components, effective_from: effectiveFrom, effective_to: null, is_active: false, notes: input.notes || null, created_by: actor.userId, updated_by: actor.userId }).select("*").single();
  if (insert.error) throw new Error(insert.error.code === "23505" ? "A salary structure already exists for this employee with this effective date." : insert.error.message);
  await audit(actor.admin, actor, { action: "salary_structure_created", structureId: insert.data.id, next: { ...insert.data, employee_id: input.employeeId, effective_from: effectiveFrom } });
  return insert.data;
}

export async function updateSalaryStructure(request: Request, structureId: string, input: SalaryStructureComponents & { effectiveFrom: string; notes?: string }) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const current = await actor.admin.from("salary_structures").select("*").eq("id", structureId).single();
  if (current.error) throw new Error(current.error.message);
  await activeEmployee(actor.admin, current.data.employee_id);
  const structures = await employeeStructures(actor.admin, current.data.employee_id);
  if (latestSalaryStructure(structures)?.id !== structureId) throw new Error("Only the latest salary structure version can be edited.");
  const effectiveFrom = validEffectiveDate(input.effectiveFrom);
  const previousVersion = structures.filter((structure) => structure.id !== structureId).sort((left, right) => right.effective_from.localeCompare(left.effective_from))[0];
  if (previousVersion && effectiveFrom <= previousVersion.effective_from) throw new Error("The latest salary structure must have an effective date after the previous version.");
  await ensureUniqueEffectiveDate(actor.admin, current.data.employee_id, effectiveFrom, structureId);
  await ensureNoAffectedPayroll(actor.admin, effectiveFrom < current.data.effective_from ? effectiveFrom : current.data.effective_from, structureId);
  const components = validStructureComponents({
    gross_salary: input.gross_salary,
    basic_pay: input.basic_pay,
    hra: input.hra,
    conveyance_allowance: input.conveyance_allowance,
    other_allowance: input.other_allowance,
    epf_salary: input.epf_salary,
    employee_pf: input.employee_pf,
    employer_pf: input.employer_pf,
    employer_eps: input.employer_eps,
  });
  const updated = await actor.admin.from("salary_structures").update({ ...components, effective_from: effectiveFrom, notes: input.notes ?? current.data.notes, updated_at: new Date().toISOString(), updated_by: actor.userId }).eq("id", structureId).select("*").single();
  if (updated.error) throw new Error(updated.error.code === "23505" ? "A salary structure already exists for this employee with this effective date." : updated.error.message);
  await audit(actor.admin, actor, { action: "salary_structure_edited", structureId, previous: current.data, next: updated.data });
  return updated.data;
}

export async function duplicateSalaryStructure(request: Request, structureId: string, effectiveDate: string) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const source = await actor.admin.from("salary_structures").select("*").eq("id", structureId).single();
  if (source.error) throw new Error(source.error.message);
  await activeEmployee(actor.admin, source.data.employee_id);
  const structures = await employeeStructures(actor.admin, source.data.employee_id);
  const active = selectEffectiveSalaryStructures(structures, businessDateKey())[0];
  if (active?.id !== structureId) throw new Error("Only the active salary structure can be duplicated.");
  const effectiveFrom = validEffectiveDate(effectiveDate);
  await ensureUniqueEffectiveDate(actor.admin, source.data.employee_id, effectiveFrom);
  await ensureNoAffectedPayroll(actor.admin, effectiveFrom);
  const version = await nextStructureVersion(actor.admin, source.data.employee_id);
  const providentFund = calculateProvidentFund(Number(source.data.basic_pay), effectiveFrom);
  const components = validStructureComponents({ gross_salary: source.data.gross_salary, basic_pay: source.data.basic_pay, hra: source.data.hra, conveyance_allowance: source.data.conveyance_allowance, other_allowance: source.data.other_allowance, epf_salary: providentFund.epfSalary, employee_pf: providentFund.employeePf, employer_pf: providentFund.employerPf, employer_eps: providentFund.employerEps });
  const inserted = await actor.admin.from("salary_structures").insert({ employee_id: source.data.employee_id, version, ...components, effective_from: effectiveFrom, effective_to: null, is_active: false, notes: source.data.notes, created_by: actor.userId, updated_by: actor.userId }).select("*").single();
  if (inserted.error) throw new Error(inserted.error.code === "23505" ? "A salary structure already exists for this employee with this effective date." : inserted.error.message);
  await audit(actor.admin, actor, { action: "salary_structure_duplicated", structureId: inserted.data.id, previous: source.data, next: inserted.data });
  return inserted.data;
}

export async function deleteSalaryStructure(request: Request, structureId: string) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const current = await actor.admin.from("salary_structures").select("*").eq("id", structureId).single();
  if (current.error) throw new Error(current.error.message);
  const structures = await employeeStructures(actor.admin, current.data.employee_id);
  if (latestSalaryStructure(structures)?.id !== structureId) throw new Error("Only the latest salary structure version can be deleted.");
  if (structures.length <= 1) throw new Error("At least one salary structure must remain for this employee.");
  const used = await actor.admin.from("payroll_entries").select("id").eq("salary_structure_id", structureId).limit(1).maybeSingle();
  if (used.error) throw new Error(used.error.message);
  if (used.data) throw new Error("This salary structure is used by processed payroll. Cancel the affected payroll before deleting it.");
  const removed = await actor.admin.from("salary_structures").delete().eq("id", structureId);
  if (removed.error) throw new Error(removed.error.message);
  await audit(actor.admin, actor, { action: "salary_structure_deleted", previous: current.data, next: { employee_id: current.data.employee_id, deleted_structure_id: structureId, reactivated_structure_id: structures[1]?.id || null } });
  return { deleted: true, structureId, reactivatedStructureId: structures[1]?.id || null };
}

async function buildPayroll(request: Request, payrollMonth: string, preserveManualAdjustments: boolean, requestedProcessingDate?: string) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const config = await settings(actor.admin);
  const month = `${payrollMonth.slice(0, 7)}-01`;
  const period = payrollPeriod(month, config.period_start_day, config.period_end_day);
  const existing = await actor.admin.from("payroll_runs").select("*").eq("payroll_month", month).maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data && !preserveManualAdjustments) throw new Error("Payroll has already been generated for this month");
  if (existing.data && !["draft", "under_review"].includes(existing.data.status)) throw new Error("Only Generated payroll can be reprocessed");
  let run = existing.data;
  const existingEntries = run
    ? await actor.admin.from("payroll_entries").select("*").eq("payroll_run_id", run.id)
    : { data: [], error: null };
  if (existingEntries.error) throw new Error(existingEntries.error.message);
  const manualByEmployee = new Map(
    (preserveManualAdjustments ? existingEntries.data || [] : []).map((entry) => [entry.employee_id, entry]),
  );
  if (!run) {
    const created = await actor.admin.from("payroll_runs").insert({ payroll_month: month, processing_date: processingDate(requestedProcessingDate || ""), period_start: period.start, period_end: period.end, generated_by: actor.userId, updated_by: actor.userId }).select("*").single();
    if (created.error) throw new Error(created.error.message); run = created.data;
  } else {
    const clear = await actor.admin.from("payroll_entries").delete().eq("payroll_run_id", run.id);
    if (clear.error) throw new Error(clear.error.message);
  }
  const structureCandidates = await actor.admin.from("salary_structures").select("*,employees!inner(id,employee_code,name,title,department,status)").eq("employees.status", "active").lte("effective_from", month).order("effective_from", { ascending: false }).order("version", { ascending: false });
  if (structureCandidates.error) throw new Error(structureCandidates.error.message);
  const structures = selectEffectiveSalaryStructures(structureCandidates.data || [], month);
  const companyStatutorySettings = await loadCompanyStatutorySettings(actor.admin, month);
  const employeeStatutorySettings = await loadEmployeeStatutorySettings(actor.admin, structures.map((structure) => structure.employee_id), month);
  const recurringResult = await actor.admin.from("recurring_payroll_adjustments").select("*").eq("enabled", true).lte("from_month", month).or(`to_month.is.null,to_month.gte.${month}`);
  if (recurringResult.error) throw new Error(recurringResult.error.message);
  const recurringAdjustments = (recurringResult.data || []) as RecurringPayrollAdjustment[];
  const lop = await actor.admin.from("leave_requests").select("employee_id,lop_salary_deduction_days,leave_types!inner(code)").in("status", ["approved", "cancellation_rejected"]).eq("leave_types.code", "LOP").lte("start_date", period.end).gte("end_date", period.start);
  if (lop.error) throw new Error(lop.error.message);
  const lopByEmployee = new Map<string, number>();
  for (const item of lop.data || []) lopByEmployee.set(item.employee_id, (lopByEmployee.get(item.employee_id) || 0) + Number(item.lop_salary_deduction_days || 0));
  const rows = structures.map((structure) => {
    const employee = Array.isArray(structure.employees) ? structure.employees[0] : structure.employees;
    const manual = manualByEmployee.get(structure.employee_id);
    const applicable = applicableRecurringAdjustments(recurringAdjustments, structure.employee_id, month);
    const overrideFields = Array.isArray(manual?.manual_override_fields) ? manual.manual_override_fields.map(String) : [];
    const recurringBonus = recurringComponentTotal(applicable, "bonus");
    const recurringTds = recurringComponentTotal(applicable, "tds");
    const bonus = manual && overrideFields.includes("bonus") ? Number(manual.bonus || 0) : recurringBonus;
    const tds = manual && overrideFields.includes("tds") ? Number(manual.tds || 0) : recurringTds;
    const employeeStatutory = employeeStatutoryOrDefault(employeeStatutorySettings, structure.employee_id);
    const ncpDays = Math.round(lopByEmployee.get(structure.employee_id) || 0);
    const statutory = calculateStatutoryContributions({ eligiblePfSalary: Number(structure.basic_pay), employeeStatutorySettings: employeeStatutory, companyStatutorySettings, payrollPeriod: month, ncpDays });
    const calculated = calculatePayroll({ grossSalary: Number(structure.gross_salary), basicPay: Number(structure.basic_pay), hra: Number(structure.hra), conveyanceAllowance: Number(structure.conveyance_allowance), otherAllowance: Number(structure.other_allowance), epfSalary: statutory.epfWages, employeePf: statutory.employeePfContribution, employerPf: statutory.employerPfContribution, employerEps: statutory.employerEpsContribution, bonus, leaveEncashment: Number(manual?.leave_encashment || 0), lopDays: lopByEmployee.get(structure.employee_id) || 0, periodDays: period.days, confirmedLopDeduction: manual ? Number(manual.lop_deduction || 0) : undefined, previousMonthAdjustment: Number(manual?.previous_month_adjustment || 0), tds, professionalTaxThreshold: config.professional_tax_threshold, professionalTaxAmount: config.professional_tax_amount });
    const recurringSnapshot = applicable.map(({ id, adjustment_type, component, amount, from_month, to_month }) => ({ id, adjustment_type, component, amount: Number(amount), from_month, to_month }));
    return { payroll_run_id: run.id, employee_id: structure.employee_id, salary_structure_id: structure.id, salary_structure_version: structure.version, employee_code: employee.employee_code, employee_name: [employee.title, employee.name].filter(Boolean).join(" "), department: employee.department, payroll_month: month, period_start: period.start, period_end: period.end, gross_salary: calculated.grossSalary, basic_pay: calculated.basicPay, hra: calculated.hra, conveyance_allowance: calculated.conveyanceAllowance, other_allowance: calculated.otherAllowance, bonus: calculated.bonus, leave_encashment: calculated.leaveEncashment, epf_salary: calculated.epfSalary, eps_wages: statutory.epsWages, edli_wages: statutory.edliWages, employee_pf: calculated.employeePf, employer_pf: calculated.employerPf, employer_eps: calculated.employerEps, employer_edli: statutory.employerEdliContribution, ncp_days: statutory.ncpDays, employer_total_contribution: statutory.totalEmployerStatutoryCost, statutory_snapshot: { companySettings: companyStatutorySettings, employeeSettings: employeeStatutory, result: statutory, payrollPeriod: month, resolvedAt: new Date().toISOString() }, professional_tax: calculated.professionalTax, lop_days: calculated.lopDays, lop_recommended: calculated.lopRecommended, lop_deduction: calculated.lopDeduction, previous_month_adjustment: calculated.previousMonthAdjustment, tds: calculated.tds, total_earnings: calculated.totalEarnings, total_deductions: calculated.totalDeductions, net_salary: calculated.netSalary, recurring_adjustment_snapshot: recurringSnapshot, manual_override_fields: overrideFields, status: "draft" };
  });
  if (rows.length) { const inserted = await actor.admin.from("payroll_entries").insert(rows); if (inserted.error) throw new Error(inserted.error.message); }
  const totals = rows.reduce((sum, row) => ({ gross: sum.gross + salaryRegisterGrossPay(row), net: sum.net + row.net_salary, pf: sum.pf + row.employer_pf, eps: sum.eps + row.employer_eps }), { gross: 0, net: 0, pf: 0, eps: 0 });
  const update = await actor.admin.from("payroll_runs").update({ employee_count: rows.length, gross_payroll: totals.gross, net_payroll: totals.net, employer_pf_total: totals.pf, employer_eps_total: totals.eps, generated_at: new Date().toISOString(), generated_by: actor.userId, updated_at: new Date().toISOString(), updated_by: actor.userId }).eq("id", run.id).select("*").single();
  if (update.error) throw new Error(update.error.message);
  await audit(actor.admin, actor, { action: preserveManualAdjustments ? "payroll_reprocessed" : "payroll_generated", runId: run.id, next: update.data });
  return update.data;
}

export function generatePayroll(request: Request, payrollMonth: string, requestedProcessingDate: string) {
  return buildPayroll(request, payrollMonth, false, requestedProcessingDate);
}

export function reprocessPayroll(request: Request, payrollMonth: string) {
  return buildPayroll(request, payrollMonth, true);
}

export async function updatePayrollEntry(request: Request, entryId: string, values: { bonus?: number; leaveEncashment?: number; lopDeduction?: number; previousMonthAdjustment?: number; tds?: number; notes?: string }) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const current = await actor.admin.from("payroll_entries").select("*").eq("id", entryId).single();
  if (current.error) throw new Error(current.error.message);
  if (!['draft','under_review'].includes(current.data.status)) throw new Error("Manual fields are locked for this payroll");
  const config = await settings(actor.admin);
  const periodDays = Math.round((new Date(current.data.period_end).getTime() - new Date(current.data.period_start).getTime()) / 86_400_000) + 1;
  const calculated = calculatePayroll({ grossSalary: current.data.gross_salary, basicPay: current.data.basic_pay, hra: current.data.hra, conveyanceAllowance: current.data.conveyance_allowance, otherAllowance: current.data.other_allowance, epfSalary: current.data.epf_salary, employeePf: current.data.employee_pf, employerPf: current.data.employer_pf, employerEps: current.data.employer_eps, bonus: values.bonus ?? current.data.bonus, leaveEncashment: values.leaveEncashment ?? current.data.leave_encashment, lopDays: current.data.lop_days, periodDays, confirmedLopDeduction: values.lopDeduction ?? current.data.lop_deduction, previousMonthAdjustment: values.previousMonthAdjustment ?? current.data.previous_month_adjustment, tds: values.tds ?? current.data.tds, professionalTaxThreshold: config.professional_tax_threshold, professionalTaxAmount: config.professional_tax_amount });
  const manualOverrideFields = new Set<string>(Array.isArray(current.data.manual_override_fields) ? current.data.manual_override_fields.map(String) : []);
  const changedFields: Array<[string, number | undefined, unknown]> = [["bonus", values.bonus, current.data.bonus], ["leave_encashment", values.leaveEncashment, current.data.leave_encashment], ["lop_deduction", values.lopDeduction, current.data.lop_deduction], ["previous_month_adjustment", values.previousMonthAdjustment, current.data.previous_month_adjustment], ["tds", values.tds, current.data.tds]];
  for (const [field, next, previous] of changedFields) if (next !== undefined && Number(next) !== Number(previous)) manualOverrideFields.add(field);
  const updateValues = { bonus: calculated.bonus, leave_encashment: calculated.leaveEncashment, professional_tax: calculated.professionalTax, lop_deduction: calculated.lopDeduction, previous_month_adjustment: calculated.previousMonthAdjustment, tds: calculated.tds, total_earnings: calculated.totalEarnings, total_deductions: calculated.totalDeductions, net_salary: calculated.netSalary, manual_override_fields: [...manualOverrideFields], manual_notes: values.notes ?? current.data.manual_notes, updated_at: new Date().toISOString() };
  const update = await actor.admin.from("payroll_entries").update(updateValues).eq("id", entryId).select("*").single();
  if (update.error) throw new Error(update.error.message);
  await refreshRunTotals(actor.admin, current.data.payroll_run_id);
  await audit(actor.admin, actor, { action: "manual_adjustment", runId: current.data.payroll_run_id, entryId, previous: current.data, next: update.data });
  return update.data;
}

export type PayrollSubmissionIssue = {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  membershipStatus: string;
  category: "statutory_configuration" | "statutory_calculation";
  issue: string;
  requiredAction: string;
};

export async function validatePayrollSubmission(admin: SupabaseClient, runId: string) {
  const entries = await admin.from("payroll_entries").select("employee_id,employee_code,employee_name,statutory_snapshot").eq("payroll_run_id", runId).order("employee_code");
  if (entries.error) throw new Error(entries.error.message);
  const issues: PayrollSubmissionIssue[] = [];
  for (const entry of entries.data || []) {
    const snapshot = entry.statutory_snapshot as { employeeSettings?: { eps_membership_status?: string }; result?: { validationErrors?: string[] } } | null;
    const membershipStatus = snapshot?.employeeSettings?.eps_membership_status || "unverified";
    const errors = snapshot?.result?.validationErrors || ["Statutory calculation snapshot is missing."];
    for (const issue of errors) {
      const membershipIssue = /EPS membership is unverified/i.test(issue);
      const higherWageIssue = /Higher-wage EPS treatment is not approved/i.test(issue);
      issues.push({
        employeeId: entry.employee_id,
        employeeCode: entry.employee_code,
        employeeName: entry.employee_name,
        membershipStatus,
        category: membershipIssue || higherWageIssue ? "statutory_configuration" : "statutory_calculation",
        issue,
        requiredAction: membershipIssue
          ? "Review official EPS membership records, then verify the employee's status in Statutory Contributions."
          : higherWageIssue
            ? "Confirm the approved higher-wage pension authorization and effective employee treatment."
            : "Review the employee statutory settings and regenerate payroll after correcting the calculation input.",
      });
    }
  }
  return { valid: issues.length === 0, issues };
}

async function refreshRunTotals(admin: SupabaseClient, runId: string) {
  const entries = await admin.from("payroll_entries").select("*").eq("payroll_run_id", runId);
  if (entries.error) throw new Error(entries.error.message);
  const totals = (entries.data || []).map(toPayrollEntryDto).reduce((sum, row) => ({ gross: sum.gross + salaryRegisterGrossPay(row), net: sum.net + Number(row.net_salary), pf: sum.pf + Number(row.employer_pf), eps: sum.eps + Number(row.employer_eps) }), { gross: 0, net: 0, pf: 0, eps: 0 });
  const update = await admin.from("payroll_runs").update({ gross_payroll: totals.gross, net_payroll: totals.net, employer_pf_total: totals.pf, employer_eps_total: totals.eps, updated_at: new Date().toISOString() }).eq("id", runId);
  if (update.error) throw new Error(update.error.message);
}

export async function transitionPayroll(request: Request, runId: string, action: string, reason?: string) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const current = await actor.admin.from("payroll_runs").select("*").eq("id", runId).single();
  if (current.error) throw new Error(current.error.message);
  const nextByAction: Record<string, { from: string[]; to: string }> = {
    approve: { from: ["draft", "under_review"], to: "approved" },
    submit: { from: ["approved", "locked"], to: "published" },
  };
  const transition = nextByAction[action];
  if (!transition || !transition.from.includes(current.data.status)) throw new Error(`Cannot ${action} payroll in ${current.data.status} status`);
  if (action === "submit") {
    const validation = await validatePayrollSubmission(actor.admin, runId);
    if (!validation.valid) throw new Error(`Resolve ${validation.issues.length} statutory validation ${validation.issues.length === 1 ? "issue" : "issues"} before finalizing payroll.`);
  }
  const now = new Date().toISOString();
  const fields: Record<string, unknown> = { status: transition.to, updated_at: now, updated_by: actor.userId };
  if (action === "approve") Object.assign(fields, { approved_at: now, approved_by: actor.userId });
  if (action === "submit") Object.assign(fields, { locked_at: now, locked_by: actor.userId, published_at: now, published_by: actor.userId });
  const update = await actor.admin.from("payroll_runs").update(fields).eq("id", runId).select("*").single();
  if (update.error) throw new Error(update.error.message);
  const entries = await actor.admin.from("payroll_entries").update({ status: transition.to, published_at: action === "submit" ? now : null, updated_at: now }).eq("payroll_run_id", runId);
  if (entries.error) throw new Error(entries.error.message);
  const auditAction: Record<string, string> = { approve: "payroll_approved", submit: "payroll_submitted" };
  await audit(actor.admin, actor, { action: auditAction[action], runId, reason, previous: current.data, next: update.data });
  return update.data;
}

export async function cancelPayroll(request: Request, runId: string, reason: string) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  if (!reason.trim()) throw new Error("A cancellation reason is required");
  const current = await actor.admin.from("payroll_runs").select("*").eq("id", runId).single();
  if (current.error) throw new Error(current.error.message);
  if (!["draft", "under_review", "approved"].includes(current.data.status)) throw new Error("Submitted or published payroll cannot be cancelled. Use the controlled correction workflow instead.");
  const distributions = await actor.admin.from("payslip_distributions").select("id,payslip_status,email_status").eq("payroll_run_id", runId).limit(1);
  if (distributions.error) throw new Error(distributions.error.message);
  if ((distributions.data || []).length) throw new Error("Payroll with generated or queued payslip distribution records cannot be cancelled.");
  await audit(actor.admin, actor, { action: "payroll_cancelled", runId, reason, previous: current.data });
  const removed = await actor.admin.from("payroll_runs").delete().eq("id", runId);
  if (removed.error) throw new Error(removed.error.message);
  return { cancelled: true, runId };
}

export async function savePayrollSettings(request: Request, input: Partial<PayrollSettings>) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const previous = await settings(actor.admin);
  const update = await actor.admin.from("payroll_settings").update({ period_start_day: input.period_start_day, period_end_day: input.period_end_day, professional_tax_threshold: input.professional_tax_threshold, professional_tax_amount: input.professional_tax_amount, conveyance_allowance: input.conveyance_allowance, payslip_distribution_method: input.payslip_distribution_method, payslip_password_protection: input.payslip_password_protection, ytd_password_protection: input.ytd_password_protection, performance_password_protection: input.performance_password_protection, payslip_password_rule: input.payslip_password_rule, payslip_email_subject: input.payslip_email_subject, payslip_email_template: input.payslip_email_template, updated_at: new Date().toISOString(), updated_by: actor.userId }).eq("singleton_key", true).select("*").single();
  if (update.error) throw new Error(update.error.message);
  await audit(actor.admin, actor, { action: "payroll_settings_changed", previous, next: update.data });
  return update.data;
}

function dateBefore(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function statutoryCompanyValues(input: CompanyStatutorySettings & { change_reason?: string }) {
  const effectiveFrom = validEffectiveDate(input.effective_from);
  const reason = String(input.change_reason || "").trim();
  if (!reason) throw new Error("A reason is required for a statutory settings change.");
  const numeric = [input.employee_pf_rate, input.employer_pf_rate, input.eps_contribution_rate, input.additional_pohw_rate, input.employer_edli_rate, input.epf_administration_rate, input.edli_administration_rate];
  if (numeric.some((value) => !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 100)) throw new Error("Contribution rates must be between 0% and 100%.");
  if ([input.epf_wage_ceiling, input.standard_eps_wage_ceiling, input.standard_edli_wage_ceiling].some((value) => !Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error("Statutory wage ceilings must be non-negative amounts.");
  if (!Number.isFinite(Number(input.epf_administration_minimum)) || Number(input.epf_administration_minimum) < 0) throw new Error("EPF administration minimum must be a non-negative amount.");
  if ((input.eps_calculation_mode !== "standard" || input.edli_wage_mode !== "capped") && !String(input.filing_override_reason || "").trim()) throw new Error("A filing-specific configuration requires an authorization reason.");
  return { ...input, effective_from: effectiveFrom, effective_to: null, change_reason: reason, filing_override_reason: String(input.filing_override_reason || "").trim() || null };
}

export async function saveCompanyStatutorySettings(request: Request, input: CompanyStatutorySettings & { change_reason?: string }) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const values = statutoryCompanyValues(input);
  const finalized = await actor.admin.from("payroll_runs").select("id,payroll_month").in("status", ["approved", "locked", "published"]).gte("payroll_month", values.effective_from).limit(1).maybeSingle();
  if (finalized.error) throw new Error("Unable to validate finalized payroll for this effective date. Please try again.");
  if (finalized.data) throw new Error("Choose an effective date after finalized payroll. Historical payroll will not be recalculated.");
  const future = await actor.admin.from("payroll_statutory_settings").select("id").gt("effective_from", values.effective_from).limit(1).maybeSingle();
  if (future.error) throw new Error("Unable to validate future statutory authorizations. Please try again.");
  if (future.data) throw new Error("A later statutory configuration already exists. Choose an effective date after it.");
  const previous = await actor.admin.from("payroll_statutory_settings").select("*").lte("effective_from", values.effective_from).order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (previous.error) throw new Error("Unable to load the current company statutory configuration. Please try again.");
  if (previous.data?.effective_from === values.effective_from) throw new Error("A statutory configuration already begins on this effective date.");
  if (previous.data) {
    const closed = await actor.admin.from("payroll_statutory_settings").update({ effective_to: dateBefore(values.effective_from) }).eq("id", previous.data.id);
    if (closed.error) throw new Error(closed.error.message);
  }
  const inserted = await actor.admin.from("payroll_statutory_settings").insert({ ...values, created_by: actor.userId }).select("*").single();
  if (inserted.error) throw new Error(inserted.error.message);
  const history = await actor.admin.from("statutory_settings_history").insert({ setting_scope: "company", setting_id: inserted.data.id, action: "created", previous_value: previous.data || null, new_value: inserted.data, effective_from: values.effective_from, reason: values.change_reason, changed_by: actor.userId });
  if (history.error) throw new Error(history.error.message);
  await audit(actor.admin, actor, { action: "statutory_settings_changed", reason: values.change_reason, previous: previous.data, next: inserted.data });
  return inserted.data;
}

export async function saveEmployeeStatutorySettings(request: Request, input: EmployeeStatutorySettings & { effective_from: string; override_reason?: string }) {
  const actor = await payrollActor(request); payrollAdminOnly(actor.role);
  const employeeId = String(input.employee_id || "");
  await activeEmployee(actor.admin, employeeId);
  const effectiveFrom = validEffectiveDate(input.effective_from);
  const reason = String(input.override_reason || "").trim();
  if (!reason) throw new Error("An authorization reason is required for employee statutory settings.");
  const verificationSource = String(input.verification_source || "").trim();
  const verifiedOn = input.verified_on ? validEffectiveDate(input.verified_on) : null;
  if (input.eps_membership_status !== "unverified" && (!verificationSource || !verifiedOn)) throw new Error("Verified EPS membership requires an official verification source and verification date.");
  if (input.eps_wage_treatment === "approved_higher_wage" && input.pension_higher_wages !== "approved") throw new Error("Higher-wage EPS treatment requires an individually approved pension-on-higher-wages authorization.");
  if (input.epf_wage_override != null && (!Number.isFinite(Number(input.epf_wage_override)) || Number(input.epf_wage_override) < 0)) throw new Error("Enter a valid custom EPF wage ceiling.");
  const finalized = await actor.admin.from("payroll_entries").select("id").eq("employee_id", employeeId).in("status", ["locked", "published"]).gte("payroll_month", effectiveFrom).limit(1).maybeSingle();
  if (finalized.error) throw new Error("Unable to validate finalized payroll for this effective date. Please try again.");
  if (finalized.data) throw new Error("Choose an effective date after this employee's finalized payroll.");
  const future = await actor.admin.from("employee_statutory_settings").select("id").eq("employee_id", employeeId).gt("effective_from", effectiveFrom).limit(1).maybeSingle();
  if (future.error) throw new Error("Unable to validate future statutory authorizations. Please try again.");
  const previous = await actor.admin.from("employee_statutory_settings").select("*").eq("employee_id", employeeId).lte("effective_from", effectiveFrom).order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (previous.error) throw new Error("Unable to load the employee's current statutory authorization. Please try again.");
  const values = { epf_applicable: input.epf_applicable, eps_membership_status: input.eps_membership_status, pension_higher_wages: input.pension_higher_wages, epf_wage_override: input.epf_wage_override, eps_wage_treatment: input.eps_wage_treatment, override_reason: reason, verification_source: input.eps_membership_status === "unverified" ? null : verificationSource, verified_on: input.eps_membership_status === "unverified" ? null : verifiedOn, verified_by: input.eps_membership_status === "unverified" ? null : actor.userId, authorized_by: actor.userId };
  if (previous.data?.effective_from === effectiveFrom) {
    const corrected = await actor.admin.from("employee_statutory_settings").update(values).eq("id", previous.data.id).select("*").single();
    if (corrected.error) {
      if (["23P01", "23505"].includes(corrected.error.code || "")) throw new Error("An authorization record already exists or overlaps this effective date. Review the employee's statutory history.");
      throw new Error("Unable to save employee settings. Please try again.");
    }
    const history = await actor.admin.from("statutory_settings_history").insert({ setting_scope: "employee", setting_id: corrected.data.id, employee_id: employeeId, action: "updated", previous_value: previous.data, new_value: corrected.data, effective_from: effectiveFrom, reason, changed_by: actor.userId });
    if (history.error) {
      const rollback = await actor.admin.from("employee_statutory_settings").update({ epf_applicable: previous.data.epf_applicable, eps_membership_status: previous.data.eps_membership_status, pension_higher_wages: previous.data.pension_higher_wages, epf_wage_override: previous.data.epf_wage_override, eps_wage_treatment: previous.data.eps_wage_treatment, override_reason: previous.data.override_reason, verification_source: previous.data.verification_source, verified_on: previous.data.verified_on, verified_by: previous.data.verified_by, authorized_by: previous.data.authorized_by }).eq("id", previous.data.id);
      if (rollback.error) throw new Error("The statutory correction could not be audited or safely rolled back. Stop payroll processing and contact an administrator.");
      throw new Error("Unable to record the statutory audit history. No employee setting was changed.");
    }
    // statutory_settings_history is the authoritative audit record for this setting.
    await audit(actor.admin, actor, { action: "employee_statutory_settings_corrected", reason, previous: previous.data, next: corrected.data }).catch(() => undefined);
    return corrected.data;
  }
  if (future.data) throw new Error("A later employee statutory configuration already exists. Review the effective dates before adding a new authorization.");
  if (previous.data) {
    const closed = await actor.admin.from("employee_statutory_settings").update({ effective_to: dateBefore(effectiveFrom) }).eq("id", previous.data.id);
    if (closed.error) throw new Error("Unable to close the previous statutory authorization period. Please review its effective dates.");
  }
  const inserted = await actor.admin.from("employee_statutory_settings").insert({ employee_id: employeeId, effective_from: effectiveFrom, effective_to: null, ...values }).select("*").single();
  if (inserted.error) {
    if (previous.data) await actor.admin.from("employee_statutory_settings").update({ effective_to: previous.data.effective_to }).eq("id", previous.data.id);
    if (["23P01", "23505"].includes(inserted.error.code || "")) throw new Error("An authorization record already exists or overlaps this effective date. Review the employee's statutory history.");
    throw new Error("Unable to save employee settings. Please try again.");
  }
  const history = await actor.admin.from("statutory_settings_history").insert({ setting_scope: "employee", setting_id: inserted.data.id, employee_id: employeeId, action: "created", previous_value: previous.data || null, new_value: inserted.data, effective_from: effectiveFrom, reason, changed_by: actor.userId });
  if (history.error) {
    const removed = await actor.admin.from("employee_statutory_settings").delete().eq("id", inserted.data.id);
    const reopened = previous.data ? await actor.admin.from("employee_statutory_settings").update({ effective_to: previous.data.effective_to }).eq("id", previous.data.id) : { error: null };
    if (removed.error || reopened.error) throw new Error("The statutory authorization could not be audited or safely rolled back. Stop payroll processing and contact an administrator.");
    throw new Error("Unable to record the statutory audit history. No employee setting was changed.");
  }
  await audit(actor.admin, actor, { action: "employee_statutory_settings_changed", reason, previous: previous.data, next: inserted.data }).catch(() => undefined);
  return inserted.data;
}

export async function saveBulkEmployeeStatutorySettings(request: Request, input: {
  employee_ids: string[];
  eps_membership_status: "eligible" | "not_eligible";
  verification_source: string;
  verified_on: string;
  effective_from: string;
  override_reason: string;
  official_records_reviewed: boolean;
}) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const employeeIds = [...new Set(input.employee_ids.map(String).filter(Boolean))];
  if (!input.official_records_reviewed) throw new Error("Confirm that official EPS membership records were reviewed before bulk verification.");
  if (!["eligible", "not_eligible"].includes(input.eps_membership_status)) throw new Error("Select a valid confirmed EPS membership status.");
  if (!employeeIds.length || employeeIds.length > 100) throw new Error("Select between 1 and 100 employees for bulk verification.");
  const effectiveFrom = validEffectiveDate(input.effective_from);
  const verifiedOn = validEffectiveDate(input.verified_on);
  const verificationSource = String(input.verification_source || "").trim();
  const reason = String(input.override_reason || "").trim();
  if (!verificationSource || !reason) throw new Error("Verification source and authorization reason are required.");

  // Preflight the complete selection before the first effective-dated write.
  const [employeeRows, finalizedRows, futureRows, sameDateRows] = await Promise.all([
    actor.admin.from("employees").select("id,status").in("id", employeeIds),
    actor.admin.from("payroll_entries").select("employee_id").in("employee_id", employeeIds).in("status", ["locked", "published"]).gte("payroll_month", effectiveFrom),
    actor.admin.from("employee_statutory_settings").select("employee_id").in("employee_id", employeeIds).gt("effective_from", effectiveFrom),
    actor.admin.from("employee_statutory_settings").select("employee_id").in("employee_id", employeeIds).eq("effective_from", effectiveFrom),
  ]);
  const failure = employeeRows.error || finalizedRows.error || futureRows.error || sameDateRows.error;
  if (failure) throw new Error(failure.message);
  const activeIds = new Set((employeeRows.data || []).filter((row) => row.status === "active").map((row) => row.id));
  const blockedIds = new Set([...(finalizedRows.data || []), ...(futureRows.data || []), ...(sameDateRows.data || [])].map((row) => row.employee_id));
  if (employeeIds.some((id) => !activeIds.has(id))) throw new Error("Bulk verification includes an employee who is not active or no longer available.");
  if (blockedIds.size) throw new Error(`${blockedIds.size} selected employee${blockedIds.size === 1 ? " has" : "s have"} finalized payroll or a conflicting effective-dated setting. Review individually.`);

  for (const employeeId of employeeIds) {
    await saveEmployeeStatutorySettings(request, {
      employee_id: employeeId,
      effective_from: effectiveFrom,
      effective_to: null,
      epf_applicable: true,
      eps_membership_status: input.eps_membership_status,
      pension_higher_wages: "not_applicable",
      epf_wage_override: null,
      eps_wage_treatment: "standard",
      override_reason: reason,
      verification_source: verificationSource,
      verified_on: verifiedOn,
      verified_by: actor.userId,
    });
  }
  return { saved: employeeIds.length, employeeIds };
}

export async function savePayrollBankSettings(request: Request, input: CompanyPayrollBankDetails) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const normalize = (value: string | null | undefined) => String(value || "").trim() || null;
  const branchCode = normalize(input.payroll_bank_branch_code);
  const currency = normalize(input.payroll_bank_currency)?.toUpperCase() || "INR";
  if (branchCode && /[|^\r\n]/.test(branchCode)) throw new Error("Branch Code contains an unsupported character");
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Currency must be a three-letter code such as INR");
  const previous = await actor.admin.from("company_settings").select(payrollBankFields).eq("singleton_key", true).maybeSingle();
  if (previous.error) throw new Error(previous.error.message);
  const payload = {
    singleton_key: true,
    payroll_bank_customer_id: normalize(input.payroll_bank_customer_id),
    payroll_bank_account_number: normalize(input.payroll_bank_account_number),
    payroll_bank_ifsc_code: normalize(input.payroll_bank_ifsc_code)?.toUpperCase() || null,
    payroll_bank_branch_code: branchCode,
    payroll_bank_currency: currency,
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  };
  const saved = await actor.admin.from("company_settings").upsert(payload, { onConflict: "singleton_key" }).select(payrollBankFields).single();
  if (saved.error) throw new Error(saved.error.message);
  await audit(actor.admin, actor, { action: "payroll_bank_settings_changed", previous: previous.data, next: saved.data });
  return saved.data as CompanyPayrollBankDetails;
}

export async function exportPayrollBankTransfer(request: Request, runId: string) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const runResult = await actor.admin.from("payroll_runs").select("*").eq("id", runId).single();
  if (runResult.error) throw new Error(runResult.error.message);
  const entriesResult = await actor.admin.from("payroll_entries").select("*").eq("payroll_run_id", runId).order("employee_code");
  if (entriesResult.error) throw new Error(entriesResult.error.message);
  const entries = (entriesResult.data || []).map(toPayrollEntryDto);
  const employeeIds = entries.map((entry) => entry.employee_id);
  const [bankResult, companyResult] = await Promise.all([
    employeeIds.length
      ? actor.admin.from("employee_finance_details").select("employee_id,bank_account_number,bank_name,ifsc_code,branch_name").in("employee_id", employeeIds)
      : Promise.resolve({ data: [], error: null }),
    actor.admin.from("company_settings").select(payrollBankFields).eq("singleton_key", true).maybeSingle(),
  ]);
  const failure = bankResult.error || companyResult.error;
  if (failure) throw new Error(failure.message);
  const run = { ...runResult.data, entries } as PayrollRun;
  const content = buildBankTransferFile(run, (bankResult.data || []) as EmployeeBankDetails[], (companyResult.data || {}) as CompanyPayrollBankDetails);
  const total = entries.reduce((sum, entry) => sum + Math.round(Number(entry.net_salary || 0)), 0);
  await audit(actor.admin, actor, {
    action: "bank_transfer_file_exported",
    runId,
    next: {
      payroll_month: run.payroll_month,
      employee_count: entries.length,
      total_amount: total,
      salary_processing_date: run.processing_date,
    },
  });
  return { content, filename: bankTransferFilename(run.payroll_month) };
}

export async function exportPayrollEcr(request: Request, runId: string) {
  const actor = await payrollActor(request); financePayrollOnly(actor.role);
  const run = await actor.admin.from("payroll_runs").select("id,payroll_month,status").eq("id", runId).single();
  if (run.error) throw new Error(run.error.message);
  if (!['approved', 'locked', 'published'].includes(run.data.status)) throw new Error("Approve payroll before generating the EPFO ECR file.");
  const entries = await actor.admin.from("payroll_entries").select("employee_id,employee_code,employee_name,gross_salary,statutory_snapshot").eq("payroll_run_id", runId).order("employee_code");
  if (entries.error) throw new Error(entries.error.message);
  const employeeIds = (entries.data || []).map((entry) => entry.employee_id);
  const finance = employeeIds.length ? await actor.admin.from("employee_finance_details").select("employee_id,uan_number").in("employee_id", employeeIds) : { data: [], error: null };
  if (finance.error) throw new Error(finance.error.message);
  const uanByEmployee = new Map((finance.data || []).map((row) => [row.employee_id, String(row.uan_number || "")]));
  const content = buildEcrText((entries.data || []).map((entry) => {
    const snapshot = entry.statutory_snapshot as { result?: StatutoryContributionResult } | null;
    if (!snapshot?.result) throw new Error(`${entry.employee_code}: finalized statutory calculation snapshot is missing.`);
    return { uan: uanByEmployee.get(entry.employee_id) || "", memberName: entry.employee_name, grossWages: Number(entry.gross_salary), statutory: snapshot.result };
  }));
  await audit(actor.admin, actor, { action: "epfo_ecr_exported", runId, next: { payroll_month: run.data.payroll_month, employee_count: entries.data?.length || 0 } });
  return { content, filename: `EPFO_ECR_${String(run.data.payroll_month).slice(0, 7)}.txt` };
}
