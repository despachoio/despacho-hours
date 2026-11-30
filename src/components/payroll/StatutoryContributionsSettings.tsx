"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import KairoButton from "@/components/ui/KairoButton";
import { payrollRequest, reconcileStatutoryWorkbook } from "@/lib/payroll/client";
import {
  calculateStatutoryContributions,
  DEFAULT_EMPLOYEE_STATUTORY_SETTINGS,
  DEFAULT_STATUTORY_SETTINGS,
  type CompanyStatutorySettings,
  type EmployeeStatutorySettings,
  type EpsCalculationMode,
  type EpsMembershipStatus,
} from "@/lib/payroll/statutory";

type Employee = { id: string; employee_code: string; name: string };
type EmployeeSettingRow = EmployeeStatutorySettings & { id: string; effective_from: string; effective_to: string | null; employees?: Employee | Employee[] | null };
type HistoryRow = { id: string | number; setting_scope: string; effective_from: string | null; reason: string | null; changed_at: string };
type Props = {
  settings: CompanyStatutorySettings[];
  employeeSettings: EmployeeSettingRow[];
  history: HistoryRow[];
  employees: Employee[];
  onSave: (payload: Record<string, unknown>) => Promise<boolean>;
  onSaveEmployee: (payload: Record<string, unknown>) => Promise<void>;
  initialEmployeeId?: string;
};

type ReconciliationRow = {
  referenceName: string; employeeId: string | null; employeeCode: string | null; kairoName: string | null;
  matchStatus: "matched" | "duplicate" | "unmatched"; historicalEps: "positive" | "zero";
  currentMembershipStatus: EpsMembershipStatus; currentTreatment: EmployeeStatutorySettings["eps_wage_treatment"];
  group: "standard" | "zero" | "higher_wage" | "conflict"; higherWageCandidate: boolean; amendedMembershipReview: boolean; proposal: string; discrepancies: string[];
  findings: Array<{ severity: "blocking" | "warning" | "information"; category: "configuration" | "calculation" | "historical_difference" | "statutory_ceiling"; message: string }>;
  reference: { grossWages: number; epfWages: number; epsWages: number; edliWages: number; employeePf: number; employerEps: number; employerPf: number; ncpDays: number };
  proposedSettings: { epsMembershipStatus: EpsMembershipStatus; pensionHigherWages: EmployeeStatutorySettings["pension_higher_wages"]; epsWageTreatment: EmployeeStatutorySettings["eps_wage_treatment"]; effectiveFrom: string; verificationSource: string; authorizationReason: string };
  currentSettings: { epfApplicable: boolean; epsMembershipStatus: EpsMembershipStatus; pensionHigherWages: EmployeeStatutorySettings["pension_higher_wages"]; epfWageOverride: number | null; epsWageTreatment: EmployeeStatutorySettings["eps_wage_treatment"]; verificationSource: string | null; verifiedOn: string | null } | null;
};
type ReconciliationResult = {
  dryRun: true; payrollMonth: string; sourceFileName: string;
  summary: { employees: number; positiveEpsEmployees: number; zeroEpsEmployees: number; matched: number; unmatched: number; duplicateReferenceCount: number; duplicateDatabaseCount: number; employeePf: number; employerEps: number; employerPf: number; combinedContribution: number; groups: { standard: number; zero: number; higherWage: number; conflict: number } };
  readiness: { verifiedMembers: number; verifiedNonMembers: number; unverified: number; higherWagePending: number; amendedMembershipReviews: number; blockingIssues: number; informationalDifferences: number; readyForReprocessing: boolean };
  report: ReconciliationRow[];
};

const fieldClass = "mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-medium text-slate-900 outline-none transition focus:border-[var(--kairo-primary)] focus:ring-2 focus:ring-blue-100";
const localDate = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const money = (value: number) => `₹${Math.round(value).toLocaleString("en-IN")}`;

const Card = ({ title, eyebrow, description, children, id }: { title: string; eyebrow: string; description: string; children: React.ReactNode; id?: string }) => (
  <section id={id} className="scroll-mt-6 rounded-3xl border border-slate-200 bg-white p-7 shadow-[0_18px_45px_-32px_rgba(15,23,42,.35)]">
    <p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">{eyebrow}</p>
    <h3 className="mt-2 text-xl font-bold text-slate-950">{title}</h3>
    <p className="mt-2 max-w-4xl text-sm leading-6 text-slate-500">{description}</p>
    <div className="mt-6">{children}</div>
  </section>
);

function Toggle({ label, checked, onChange, helper }: { label: string; checked: boolean; onChange: (value: boolean) => void; helper: string }) {
  return <label className={`flex cursor-pointer items-start justify-between gap-4 rounded-2xl border p-4 transition ${checked ? "border-[var(--kairo-primary)] bg-blue-50/60" : "border-slate-200 bg-slate-50"}`}><span><span className="block text-sm font-bold text-slate-900">{label}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{helper}</span></span><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-1 size-5 accent-[var(--kairo-primary)]" /></label>;
}

function NumberField({ label, value, onChange, suffix, helper }: { label: string; value: number; onChange: (value: number) => void; suffix: string; helper: string }) {
  return <label className="text-sm font-bold text-slate-700">{label}<span className="relative block"><input type="number" min="0" step="0.01" value={value} onChange={(event) => onChange(Number(event.target.value))} className={`${fieldClass} pr-12`} /><span className="absolute right-4 top-1/2 mt-1 -translate-y-1/2 text-sm font-bold text-slate-400">{suffix}</span></span><span className="mt-2 block text-xs font-medium leading-5 text-slate-500">{helper}</span></label>;
}

export default function StatutoryContributionsSettings({ settings, employeeSettings, history, employees, onSave, onSaveEmployee, initialEmployeeId }: Props) {
  const current = settings.find((item) => item.effective_from <= localDate() && (!item.effective_to || item.effective_to >= localDate())) || settings[0] || DEFAULT_STATUTORY_SETTINGS;
  const [company, setCompany] = useState<CompanyStatutorySettings>(() => ({ ...DEFAULT_STATUTORY_SETTINGS, ...current, effective_from: localDate(), effective_to: null }));
  const [changeReason, setChangeReason] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [employee, setEmployee] = useState<EmployeeStatutorySettings>(() => ({ ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS }));
  const [employeeEffectiveFrom, setEmployeeEffectiveFrom] = useState(localDate());
  const [employeeReason, setEmployeeReason] = useState("");
  const [previewSalary, setPreviewSalary] = useState(25_000);
  const [previewMembership, setPreviewMembership] = useState<EpsMembershipStatus>("eligible");
  const [previewMode, setPreviewMode] = useState<EpsCalculationMode>("filing_specific");
  const [reconciliationMonth, setReconciliationMonth] = useState(() => localDate().slice(0, 7));
  const [reconciliationFile, setReconciliationFile] = useState<File | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationResult | null>(null);
  const [reconciliationBusy, setReconciliationBusy] = useState(false);
  const [reconciliationError, setReconciliationError] = useState("");
  const [reviewRow, setReviewRow] = useState<ReconciliationRow | null>(null);
  const [individualOfficialConfirmed, setIndividualOfficialConfirmed] = useState(false);
  const [employeeSaveBusy, setEmployeeSaveBusy] = useState(false);
  const [employeeSaveError, setEmployeeSaveError] = useState("");
  const [employeeSaveMessage, setEmployeeSaveMessage] = useState("");
  const [employeeFieldErrors, setEmployeeFieldErrors] = useState<Record<string, string>>({});
  const [bulkGroup, setBulkGroup] = useState<"standard" | "zero">("standard");
  const [bulkSelected, setBulkSelected] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState<"eligible" | "not_eligible">("eligible");
  const [bulkSource, setBulkSource] = useState("");
  const [bulkVerifiedOn, setBulkVerifiedOn] = useState(localDate());
  const [bulkEffectiveFrom, setBulkEffectiveFrom] = useState("");
  const [bulkReason, setBulkReason] = useState("");
  const [bulkOfficialConfirmed, setBulkOfficialConfirmed] = useState(false);
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const reconciliationInput = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => calculateStatutoryContributions({
    eligiblePfSalary: previewSalary,
    companyStatutorySettings: { ...company, eps_calculation_mode: previewMode, filing_override_reason: previewMode === "standard" ? null : "Preview authorization" },
    employeeStatutorySettings: { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, eps_membership_status: previewMembership, pension_higher_wages: previewMode === "approved_higher_wage" ? "approved" : "not_applicable", eps_wage_treatment: previewMode, override_reason: previewMode === "standard" ? null : "Preview authorization" },
    payrollPeriod: company.effective_from,
    ncpDays: 0,
  }), [company, previewMembership, previewMode, previewSalary]);
  const bulkCandidates = useMemo(() => reconciliation?.report.filter((row) => row.group === bulkGroup && row.employeeId && row.matchStatus === "matched") || [], [bulkGroup, reconciliation]);

  const chooseEmployee = useCallback((id: string) => {
    setEmployeeId(id);
    setReviewRow(null);
    setIndividualOfficialConfirmed(false);
    setEmployeeSaveError(""); setEmployeeSaveMessage(""); setEmployeeFieldErrors({});
    const existing = employeeSettings.find((item) => item.employee_id === id && (!item.effective_to || item.effective_to >= localDate()));
    setEmployee(existing ? { ...existing } : { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, employee_id: id });
  }, [employeeSettings]);

  useEffect(() => {
    if (!initialEmployeeId) return;
    const timer = window.setTimeout(() => {
      chooseEmployee(initialEmployeeId);
      document.getElementById("employee-statutory-settings")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [chooseEmployee, initialEmployeeId]);

  async function saveCompany() {
    if (!window.confirm(`Create a new statutory configuration effective ${company.effective_from}? Finalized payroll will remain unchanged.`)) return;
    await onSave({ action: "save_statutory_settings", ...company, changeReason });
  }

  async function saveEmployee() {
    if (employeeSaveBusy) return;
    const errors: Record<string, string> = {};
    if (!employeeId) errors.employeeId = "Select an employee.";
    if (reviewRow && employee.eps_membership_status === "unverified") errors.membership = "Select Eligible or Not Eligible after reviewing official records.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(employeeEffectiveFrom)) errors.effectiveFrom = "Select a valid effective date.";
    if (!employeeReason.trim()) errors.authorizationReason = "Enter an authorization reason.";
    if (employee.eps_membership_status !== "unverified") {
      if (!employee.verification_source?.trim()) errors.verificationSource = "Enter the official verification source.";
      if (!employee.verified_on || !/^\d{4}-\d{2}-\d{2}$/.test(employee.verified_on)) errors.verifiedOn = "Select a valid verification date.";
      else if (employee.verified_on > localDate()) errors.verifiedOn = "Verification date cannot be in the future.";
      if (reviewRow && !individualOfficialConfirmed) errors.officialConfirmation = "Confirm that official EPS membership records were reviewed.";
    }
    if (employee.eps_wage_treatment === "approved_higher_wage" && employee.pension_higher_wages !== "approved") errors.higherWage = "Higher-wage pension authorization must be verified before applying this wage treatment.";
    setEmployeeFieldErrors(errors); setEmployeeSaveMessage("");
    if (Object.keys(errors).length) {
      setEmployeeSaveError(Object.values(errors)[0]);
      window.setTimeout(() => document.querySelector<HTMLElement>("[data-employee-error='true']")?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
      return;
    }
    setEmployeeSaveBusy(true); setEmployeeSaveError("");
    try {
      await onSaveEmployee({ action: "save_employee_statutory_settings", ...employee, employeeId, effectiveFrom: employeeEffectiveFrom, overrideReason: employeeReason, verificationSource: employee.verification_source || null, verifiedOn: employee.verified_on || null });
      setEmployeeSaveMessage("Employee statutory settings saved successfully.");
      setEmployeeFieldErrors({});
      if (reconciliationFile) {
        const refreshed = await runReconciliation();
        const updated = refreshed?.report.find((row) => row.employeeId === employeeId) || null;
        if (updated) setReviewRow(updated);
      }
    } catch (cause) {
      setEmployeeSaveError(cause instanceof Error ? cause.message : "Unable to save employee settings. Please try again.");
    } finally { setEmployeeSaveBusy(false); }
  }

  async function runReconciliation(): Promise<ReconciliationResult | null> {
    if (!reconciliationFile) { setReconciliationError("Select the official EPFO XLSX workbook."); return null; }
    setReconciliationBusy(true); setReconciliationError(""); setReconciliation(null);
    try {
      const result = await reconcileStatutoryWorkbook<ReconciliationResult>(reconciliationFile, reconciliationMonth);
      setReconciliation(result);
      setBulkSource(`Official membership records reviewed with contribution-history cross-check: ${result.sourceFileName}`);
      setBulkEffectiveFrom(`${result.payrollMonth}-01`);
      setBulkReason(`EPS membership confirmed after official-record review and ${result.payrollMonth} EPFO contribution-history reconciliation.`);
      setBulkSelected([]); setBulkOfficialConfirmed(false); setBulkConfirming(false);
      return result;
    }
    catch (cause) { setReconciliationError(cause instanceof Error ? cause.message : "Unable to reconcile the workbook"); return null; }
    finally { setReconciliationBusy(false); }
  }

  function reviewReconciliationRow(row: ReconciliationRow) {
    if (!row.employeeId) return;
    const existing = employeeSettings.find((item) => item.employee_id === row.employeeId && (!item.effective_to || item.effective_to >= localDate()));
    setEmployeeId(row.employeeId);
    setReviewRow(row);
    setIndividualOfficialConfirmed(false);
    setEmployee({ ...(existing || DEFAULT_EMPLOYEE_STATUTORY_SETTINGS), employee_id: row.employeeId, eps_membership_status: row.proposedSettings.epsMembershipStatus, pension_higher_wages: row.proposedSettings.pensionHigherWages, eps_wage_treatment: row.proposedSettings.epsWageTreatment, verification_source: row.proposedSettings.verificationSource, verified_on: localDate() });
    setEmployeeEffectiveFrom(row.proposedSettings.effectiveFrom);
    setEmployeeReason(row.proposedSettings.authorizationReason);
    document.getElementById("employee-statutory-settings")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function applyBulkVerification() {
    if (!bulkSelected.length || !bulkOfficialConfirmed || bulkBusy) return;
    setBulkBusy(true); setReconciliationError(""); setBulkMessage("");
    try {
      const result = await payrollRequest<{ saved: number }>("/api/payroll", { method: "POST", body: JSON.stringify({ action: "bulk_verify_employee_statutory_settings", employeeIds: bulkSelected, epsMembershipStatus: bulkStatus, verificationSource: bulkSource, verifiedOn: bulkVerifiedOn, effectiveFrom: bulkEffectiveFrom, authorizationReason: bulkReason, officialRecordsReviewed: bulkOfficialConfirmed }) });
      setBulkConfirming(false); setBulkSelected([]); setBulkOfficialConfirmed(false);
      await runReconciliation();
      setBulkMessage(`${result.saved} employee statutory ${result.saved === 1 ? "record was" : "records were"} verified successfully.`);
    } catch (cause) { setReconciliationError(cause instanceof Error ? cause.message : "Unable to apply bulk verification"); }
    finally { setBulkBusy(false); }
  }

  const employeeFieldClass = (key: string) => `${fieldClass} ${employeeFieldErrors[key] ? "border-red-500 focus:border-red-500 focus:ring-red-100" : ""}`;
  const employeeError = (key: string) => employeeFieldErrors[key] ? <span className="mt-1 block text-xs font-semibold text-red-700">{employeeFieldErrors[key]}</span> : null;

  return <div className="space-y-5">
    <section className="rounded-3xl bg-gradient-to-r from-[#0F172A] via-[#172554] to-[var(--kairo-primary)] p-7 text-white shadow-xl">
      <p className="text-xs font-bold uppercase tracking-[.2em] text-cyan-200">Payroll Settings</p><h2 className="mt-2 text-2xl font-bold">Statutory Contributions</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-blue-100">Effective-dated EPF, EPS and EDLI controls. Payroll stores the resolved settings and result with every employee snapshot.</p>
    </section>

    <Card eyebrow="Provident Fund" title="Provident Fund (EPF)" description="The ₹25,000 default is Despacho's approved higher EPF arrangement, not a universal statutory ceiling.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><Toggle label="EPF Enabled" checked={company.epf_enabled} onChange={(value) => setCompany({ ...company, epf_enabled: value })} helper="Apply EPF to employees marked EPF applicable."/><Toggle label="Apply EPF Wage Ceiling" checked={company.apply_epf_wage_ceiling} onChange={(value) => setCompany({ ...company, apply_epf_wage_ceiling: value })} helper="Limit eligible PF salary to the configured ceiling."/><NumberField label="EPF Wage Ceiling" value={company.epf_wage_ceiling} onChange={(value) => setCompany({ ...company, epf_wage_ceiling: value })} suffix="₹" helper="Current company-approved ceiling."/><NumberField label="Employee PF Rate" value={company.employee_pf_rate} onChange={(value) => setCompany({ ...company, employee_pf_rate: value })} suffix="%" helper="Employee deduction rate."/><NumberField label="Employer PF Rate" value={company.employer_pf_rate} onChange={(value) => setCompany({ ...company, employer_pf_rate: value })} suffix="%" helper="Total employer PF due before EPS allocation."/><label className="text-sm font-bold text-slate-700">Rounding<select className={fieldClass} value={company.rounding_method} disabled><option value="nearest_rupee">Nearest Rupee</option></select><span className="mt-2 block text-xs font-medium text-slate-500">Used for every contribution independently.</span></label></div>
    </Card>

    <Card eyebrow="Pension" title="Employees' Pension Scheme (EPS)" description="Membership is employee-specific. Kairo never infers EPS eligibility from salary, joining date or missing data.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><Toggle label="EPS Enabled" checked={company.eps_enabled} onChange={(value) => setCompany({ ...company, eps_enabled: value })} helper="Enable employer EPS allocation."/><Toggle label="Higher-Wage EPS Support" checked={company.higher_wage_eps_support} onChange={(value) => setCompany({ ...company, higher_wage_eps_support: value })} helper="Still requires employee-level approval."/><Toggle label="Require Membership Verification" checked={company.require_eps_verification} onChange={(value) => setCompany({ ...company, require_eps_verification: value })} helper="Block finalization while status is unverified."/><NumberField label="EPS Contribution Rate" value={company.eps_contribution_rate} onChange={(value) => setCompany({ ...company, eps_contribution_rate: value })} suffix="%" helper="Employer pension allocation rate."/><NumberField label="Standard EPS Wage Ceiling" value={company.standard_eps_wage_ceiling} onChange={(value) => setCompany({ ...company, standard_eps_wage_ceiling: value })} suffix="₹" helper="Used only in standard capped mode."/><NumberField label="Additional POHW Rate" value={company.additional_pohw_rate} onChange={(value) => setCompany({ ...company, additional_pohw_rate: value })} suffix="%" helper="Recorded for approved filing; never applied automatically."/><label className="text-sm font-bold text-slate-700">EPS Calculation Mode<select value={company.eps_calculation_mode} onChange={(event) => setCompany({ ...company, eps_calculation_mode: event.target.value as EpsCalculationMode })} className={fieldClass}><option value="standard">Standard statutory capped EPS</option><option value="filing_specific">Validated filing-specific configuration</option><option value="approved_higher_wage">Approved pension on higher wages</option></select></label></div>
    </Card>

    <Card eyebrow="Insurance" title="Employees' Deposit Linked Insurance (EDLI)" description="EDLI is an employer cost and is never included in employee PF deductions.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><Toggle label="EDLI Enabled" checked={company.edli_enabled} onChange={(value) => setCompany({ ...company, edli_enabled: value })} helper="Calculate the employer EDLI charge."/><Toggle label="Exempted Establishment" checked={company.edli_exempted_establishment} onChange={(value) => setCompany({ ...company, edli_exempted_establishment: value })} helper="Sets EDLI wages and contribution to zero."/><NumberField label="Standard EDLI Wage Ceiling" value={company.standard_edli_wage_ceiling} onChange={(value) => setCompany({ ...company, standard_edli_wage_ceiling: value })} suffix="₹" helper="Applied in capped EDLI mode."/><NumberField label="Employer EDLI Rate" value={company.employer_edli_rate} onChange={(value) => setCompany({ ...company, employer_edli_rate: value })} suffix="%" helper="Account 21 establishment charge."/><NumberField label="EPF Administration Rate" value={company.epf_administration_rate} onChange={(value) => setCompany({ ...company, epf_administration_rate: value })} suffix="%" helper="Account 02 rate applied to total EPF wages."/><NumberField label="EPF Administration Minimum" value={company.epf_administration_minimum} onChange={(value) => setCompany({ ...company, epf_administration_minimum: value })} suffix="₹" helper="Monthly establishment minimum for Account 02."/><NumberField label="EDLI Administration Rate" value={company.edli_administration_rate} onChange={(value) => setCompany({ ...company, edli_administration_rate: value })} suffix="%" helper="Account 22; currently zero under the standard policy."/><label className="text-sm font-bold text-slate-700">EDLI Wage Calculation<select value={company.edli_wage_mode} onChange={(event) => setCompany({ ...company, edli_wage_mode: event.target.value as "capped" | "filing_specific" })} className={fieldClass}><option value="capped">Minimum of EPF wages and EDLI ceiling</option><option value="filing_specific">Filing-specific override</option></select></label></div>
      {(company.eps_calculation_mode !== "standard" || company.edli_wage_mode !== "capped") ? <label className="mt-5 block text-sm font-bold text-slate-700">Filing Authorization Reason<textarea value={company.filing_override_reason || ""} onChange={(event) => setCompany({ ...company, filing_override_reason: event.target.value })} className={`${fieldClass} min-h-24`} /></label> : null}
      <div className="mt-6 grid gap-4 md:grid-cols-2"><label className="text-sm font-bold text-slate-700">Effective From<input type="date" value={company.effective_from} onChange={(event) => setCompany({ ...company, effective_from: event.target.value })} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Change Reason<input value={changeReason} onChange={(event) => setChangeReason(event.target.value)} className={fieldClass} placeholder="Approval or policy reference"/></label></div><div className="mt-5 flex gap-3"><KairoButton type="button" onClick={() => void saveCompany()}>Save New Effective Version</KairoButton><KairoButton type="button" variant="secondary" onClick={() => { setCompany({ ...DEFAULT_STATUTORY_SETTINGS, ...current, effective_from: localDate(), effective_to: null }); setChangeReason(""); }}>Cancel</KairoButton></div>
    </Card>

    <Card id="employee-statutory-settings" eyebrow="Employee authorizations" title="Employee Eligibility and Overrides" description="Every change requires an effective date and reason. Existing unknown membership remains unverified until Finance confirms it.">
      {reviewRow ? <div className="mb-6 space-y-4 rounded-2xl border border-blue-200 bg-blue-50/40 p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[.16em] text-[var(--kairo-primary)]">Reconciliation-assisted review</p><h4 className="mt-1 text-lg font-bold text-slate-950">{reviewRow.employeeCode} · {reviewRow.kairoName}</h4><p className="mt-1 text-sm text-slate-600">{reviewRow.proposal}</p></div>{reviewRow.higherWageCandidate ? <span className="rounded-full border border-amber-300 bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">Individual authorization required</span> : null}</div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">{[["EPF Wages", reviewRow.reference.epfWages], ["EPS Wages", reviewRow.reference.epsWages], ["EDLI Wages", reviewRow.reference.edliWages], ["Employee EPF", reviewRow.reference.employeePf], ["Employer EPS", reviewRow.reference.employerEps], ["Employer EPF", reviewRow.reference.employerPf]].map(([label, value]) => <div key={String(label)} className="rounded-xl border border-blue-100 bg-white p-3"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Historical {label}</p><p className="mt-1 font-bold text-[var(--kairo-primary)]">{money(Number(value))}</p></div>)}</div><div className="grid gap-4 lg:grid-cols-2"><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Current verified Kairo settings</p><dl className="mt-3 grid grid-cols-2 gap-2 text-sm"><dt className="text-slate-500">EPF applicable</dt><dd className="font-bold">{reviewRow.currentSettings ? reviewRow.currentSettings.epfApplicable ? "Yes" : "No" : "No saved setting"}</dd><dt className="text-slate-500">Membership</dt><dd className="font-bold capitalize">{reviewRow.currentSettings?.epsMembershipStatus.replaceAll("_", " ") || "No saved setting"}</dd><dt className="text-slate-500">EPS treatment</dt><dd className="font-bold capitalize">{reviewRow.currentSettings?.epsWageTreatment.replaceAll("_", " ") || "—"}</dd><dt className="text-slate-500">Higher wage</dt><dd className="font-bold capitalize">{reviewRow.currentSettings?.pensionHigherWages.replaceAll("_", " ") || "—"}</dd><dt className="text-slate-500">EPF wage override</dt><dd className="font-bold">{reviewRow.currentSettings?.epfWageOverride ? money(reviewRow.currentSettings.epfWageOverride) : "Company default"}</dd><dt className="text-slate-500">Verification</dt><dd className="font-bold">{reviewRow.currentSettings?.verificationSource || "Not recorded"}{reviewRow.currentSettings?.verifiedOn ? ` · ${reviewRow.currentSettings.verifiedOn}` : ""}</dd></dl></div><div className="rounded-xl border border-violet-200 bg-violet-50 p-4"><p className="text-xs font-bold uppercase tracking-wide text-violet-700">Proposed draft — not verified or saved</p><dl className="mt-3 grid grid-cols-2 gap-2 text-sm"><dt className="text-slate-500">Membership</dt><dd className="font-bold capitalize">{reviewRow.proposedSettings.epsMembershipStatus.replaceAll("_", " ")}</dd><dt className="text-slate-500">EPS treatment</dt><dd className="font-bold capitalize">{reviewRow.proposedSettings.epsWageTreatment.replaceAll("_", " ")}</dd><dt className="text-slate-500">Higher wage</dt><dd className="font-bold capitalize">{reviewRow.proposedSettings.pensionHigherWages.replaceAll("_", " ")}</dd><dt className="text-slate-500">Suggested effective date</dt><dd className="font-bold">{reviewRow.proposedSettings.effectiveFrom}</dd><dt className="text-slate-500">Source draft</dt><dd className="font-bold">{reviewRow.proposedSettings.verificationSource}</dd><dt className="text-slate-500">Why proposed</dt><dd className="font-bold">Contribution-history pattern; official-record confirmation required</dd></dl></div></div></div> : null}
      {employeeSaveError ? <p role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">{employeeSaveError}</p> : null}
      {employeeSaveMessage ? <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"><span>{employeeSaveMessage}</span>{reconciliation ? <button type="button" onClick={() => document.getElementById("epfo-reconciliation")?.scrollIntoView({ behavior: "smooth", block: "start" })} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white">Back to Reconciliation</button> : null}</div> : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <label data-employee-error={employeeFieldErrors.employeeId ? "true" : undefined} className="text-sm font-bold text-slate-700">Employee<select value={employeeId} onChange={(event) => chooseEmployee(event.target.value)} className={employeeFieldClass("employeeId")}><option value="">Select employee</option>{employees.map((item) => <option key={item.id} value={item.id}>{item.employee_code} · {item.name}</option>)}</select>{employeeError("employeeId")}</label>
        <label data-employee-error={employeeFieldErrors.membership ? "true" : undefined} className="text-sm font-bold text-slate-700">EPS Membership<select value={employee.eps_membership_status} onChange={(event) => { setEmployee({ ...employee, eps_membership_status: event.target.value as EpsMembershipStatus, verification_source: event.target.value === "unverified" ? null : employee.verification_source, verified_on: event.target.value === "unverified" ? null : employee.verified_on }); setEmployeeFieldErrors((current) => ({ ...current, membership: "" })); }} className={employeeFieldClass("membership")}><option value="unverified">Unverified</option><option value="eligible">Eligible</option><option value="not_eligible">Not Eligible</option></select>{employeeError("membership")}</label>
        <label data-employee-error={employeeFieldErrors.higherWage ? "true" : undefined} className="text-sm font-bold text-slate-700">Pension on Higher Wages<select value={employee.pension_higher_wages} onChange={(event) => setEmployee({ ...employee, pension_higher_wages: event.target.value as EmployeeStatutorySettings["pension_higher_wages"] })} className={employeeFieldClass("higherWage")}><option value="pending_verification">Pending Verification</option><option value="approved">Approved</option><option value="not_applicable">Not Applicable</option></select>{employeeError("higherWage")}</label>
        <Toggle label="EPF Applicable" checked={employee.epf_applicable} onChange={(value) => setEmployee({ ...employee, epf_applicable: value })} helper="Employee-specific EPF applicability."/>
        <NumberField label="Custom Approved EPF Ceiling" value={employee.epf_wage_override || 0} onChange={(value) => setEmployee({ ...employee, epf_wage_override: value || null })} suffix="₹" helper="Enter zero to use company default."/>
        <label data-employee-error={employeeFieldErrors.higherWage ? "true" : undefined} className="text-sm font-bold text-slate-700">EPS Wage Treatment<select value={employee.eps_wage_treatment} onChange={(event) => setEmployee({ ...employee, eps_wage_treatment: event.target.value as EmployeeStatutorySettings["eps_wage_treatment"] })} className={employeeFieldClass("higherWage")}><option value="standard">Standard</option><option value="approved_higher_wage">Approved Higher Wage</option><option value="filing_specific">Filing-Specific Override</option></select><span className="mt-1 block text-xs font-medium text-slate-500">Approved Higher Wage requires individual pension authorization.</span></label>
        <label data-employee-error={employeeFieldErrors.effectiveFrom ? "true" : undefined} className="text-sm font-bold text-slate-700">Effective From<input type="date" value={employeeEffectiveFrom} onChange={(event) => setEmployeeEffectiveFrom(event.target.value)} className={employeeFieldClass("effectiveFrom")}/>{employeeError("effectiveFrom")}</label>
        <label data-employee-error={employeeFieldErrors.verificationSource ? "true" : undefined} className="text-sm font-bold text-slate-700">Verification Source<input value={employee.verification_source || ""} disabled={employee.eps_membership_status === "unverified"} onChange={(event) => setEmployee({ ...employee, verification_source: event.target.value })} className={employeeFieldClass("verificationSource")} placeholder="Official EPS member record / authorization"/>{employeeError("verificationSource")}</label>
        <label data-employee-error={employeeFieldErrors.verifiedOn ? "true" : undefined} className="text-sm font-bold text-slate-700">Verified On<input type="date" value={employee.verified_on || ""} disabled={employee.eps_membership_status === "unverified"} onChange={(event) => setEmployee({ ...employee, verified_on: event.target.value })} className={employeeFieldClass("verifiedOn")}/>{employeeError("verifiedOn")}</label>
        <label data-employee-error={employeeFieldErrors.authorizationReason ? "true" : undefined} className="text-sm font-bold text-slate-700 md:col-span-2 xl:col-span-3">Authorization Reason<input value={employeeReason} onChange={(event) => setEmployeeReason(event.target.value)} className={employeeFieldClass("authorizationReason")}/>{employeeError("authorizationReason")}</label>
      </div>
      {reviewRow && employee.eps_membership_status !== "unverified" ? <label data-employee-error={employeeFieldErrors.officialConfirmation ? "true" : undefined} className={`mt-5 flex items-start gap-3 rounded-xl border p-4 text-sm font-semibold ${employeeFieldErrors.officialConfirmation ? "border-red-400 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}><input type="checkbox" checked={individualOfficialConfirmed} onChange={(event) => { setIndividualOfficialConfirmed(event.target.checked); setEmployeeFieldErrors((current) => ({ ...current, officialConfirmation: "" })); }} className="mt-0.5 size-5 accent-amber-700"/><span>I confirm that official EPS membership records were reviewed for this employee; the workbook is contribution history only.{employeeError("officialConfirmation")}</span></label> : null}
      <div className="mt-5 flex items-center gap-3"><KairoButton type="button" disabled={employeeSaveBusy} onClick={() => void saveEmployee()}>{employeeSaveBusy ? <span className="inline-flex items-center gap-2"><span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white"/>Saving Employee Settings...</span> : "Save Employee Settings"}</KairoButton>{reviewRow && !individualOfficialConfirmed ? <span className="text-xs font-semibold text-amber-800">Official-record confirmation is required before a verified status can be saved.</span> : null}</div>
    </Card>

    <Card id="epfo-reconciliation" eyebrow="Secure dry run" title="EPFO Workbook Reconciliation" description="Compare an official monthly EPFO XLSX with Kairo by UAN. The file is processed in memory, is not stored, never changes employee settings, and the report does not expose UANs.">
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)_auto]"><label className="text-sm font-bold text-slate-700">Payroll Wage Month<input type="month" value={reconciliationMonth} onChange={(event) => setReconciliationMonth(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Official EPFO XLSX<input ref={reconciliationInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setReconciliationFile(event.target.files?.[0] || null)} className={`${fieldClass} file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:font-bold file:text-[var(--kairo-primary)]`}/></label><div className="flex items-end"><KairoButton type="button" disabled={reconciliationBusy || !reconciliationMonth} onClick={() => void runReconciliation()}>{reconciliationBusy ? "Reconciling…" : "Run Dry-Run Reconciliation"}</KairoButton></div></div>
      {reconciliationError ? <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">{reconciliationError}</p> : null}
      {reconciliation ? <div className="mt-6 space-y-5">
        <div className={`rounded-2xl border px-5 py-4 ${reconciliation.readiness.readyForReprocessing ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}><p className="font-bold">{reconciliation.readiness.readyForReprocessing ? "Payroll statutory configuration is ready for reprocessing" : "Payroll is not ready for reprocessing"}</p><p className="mt-1 text-sm">No payroll was cancelled or submitted. Historical contribution data remains evidence for review, not automatic membership verification.</p></div>
        {bulkMessage ? <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{bulkMessage}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-8">{[["Matched", reconciliation.summary.matched], ["Verified Members", reconciliation.readiness.verifiedMembers], ["Verified Non-members", reconciliation.readiness.verifiedNonMembers], ["Unverified", reconciliation.readiness.unverified], ["Higher-wage Pending", reconciliation.readiness.higherWagePending], ["Amended-rule Review", reconciliation.readiness.amendedMembershipReviews], ["Blocking", reconciliation.readiness.blockingIssues], ["Information", reconciliation.readiness.informationalDifferences]].map(([label, value]) => <div key={String(label)} className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-bold uppercase tracking-[.12em] text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-[var(--kairo-primary)]">{value}</p></div>)}</div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[["Standard EPS candidates", reconciliation.summary.groups.standard, "border-blue-200 bg-blue-50 text-blue-900"], ["Zero EPS candidates", reconciliation.summary.groups.zero, "border-slate-200 bg-slate-50 text-slate-900"], ["Higher-wage candidates", reconciliation.summary.groups.higherWage, "border-amber-200 bg-amber-50 text-amber-900"], ["Unmatched / conflicts", reconciliation.summary.groups.conflict, "border-red-200 bg-red-50 text-red-900"]].map(([label, value, colour]) => <div key={String(label)} className={`rounded-2xl border p-4 ${colour}`}><p className="text-xs font-bold uppercase tracking-wide">{label}</p><p className="mt-2 text-2xl font-bold">{value}</p></div>)}</div>

        <section className="rounded-2xl border border-violet-200 bg-violet-50/50 p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[.16em] text-violet-700">Bulk review</p><h4 className="mt-1 text-lg font-bold">Verify selected standard or zero-EPS candidates</h4><p className="mt-1 text-sm text-slate-600">Higher-wage and conflicting records are excluded and must be reviewed individually.</p></div><div className="flex rounded-xl border border-violet-200 bg-white p-1">{(["standard", "zero"] as const).map((value) => <button type="button" key={value} onClick={() => { setBulkGroup(value); setBulkSelected([]); setBulkStatus(value === "standard" ? "eligible" : "not_eligible"); setBulkConfirming(false); }} className={`rounded-lg px-4 py-2 text-xs font-bold ${bulkGroup === value ? "bg-violet-700 text-white" : "text-slate-600"}`}>{value === "standard" ? "Standard EPS" : "Zero EPS"}</button>)}</div></div>
          <div className="mt-4 rounded-xl border border-slate-200 bg-white"><div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><p className="text-sm font-bold">{bulkCandidates.length} candidates</p><button type="button" className="text-xs font-bold text-[var(--kairo-primary)]" onClick={() => setBulkSelected(bulkSelected.length === bulkCandidates.length ? [] : bulkCandidates.flatMap((row) => row.employeeId ? [row.employeeId] : []))}>{bulkSelected.length === bulkCandidates.length ? "Clear all" : "Select all"}</button></div><div className="grid max-h-52 gap-2 overflow-y-auto p-3 sm:grid-cols-2 xl:grid-cols-3">{bulkCandidates.map((row) => <label key={row.employeeId} className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold"><input type="checkbox" checked={bulkSelected.includes(row.employeeId!)} onChange={(event) => setBulkSelected((current) => event.target.checked ? [...current, row.employeeId!] : current.filter((id) => id !== row.employeeId))} className="size-4 accent-violet-700"/><span>{row.employeeCode} · {row.kairoName}</span></label>)}</div></div>
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3"><label className="text-sm font-bold text-slate-700">Confirmed EPS Membership<select value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value as "eligible" | "not_eligible")} className={fieldClass}><option value="eligible">Eligible</option><option value="not_eligible">Not Eligible</option></select></label><label className="text-sm font-bold text-slate-700">Verification Date<input type="date" value={bulkVerifiedOn} onChange={(event) => setBulkVerifiedOn(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Effective Date<input type="date" value={bulkEffectiveFrom} onChange={(event) => setBulkEffectiveFrom(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700 md:col-span-2 xl:col-span-3">Verification Source<input value={bulkSource} onChange={(event) => setBulkSource(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700 md:col-span-2 xl:col-span-3">Authorization Reason<textarea value={bulkReason} onChange={(event) => setBulkReason(event.target.value)} className={`${fieldClass} min-h-20`}/></label></div>
          <label className="mt-4 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-950"><input type="checkbox" checked={bulkOfficialConfirmed} onChange={(event) => setBulkOfficialConfirmed(event.target.checked)} className="mt-0.5 size-5 accent-amber-700"/><span>I confirm that official EPS membership records—not contribution history alone—have been reviewed for every selected employee.</span></label>
          <div className="mt-4"><KairoButton type="button" disabled={!bulkSelected.length || !bulkOfficialConfirmed || !bulkSource.trim() || !bulkReason.trim() || !bulkVerifiedOn || !bulkEffectiveFrom || bulkBusy} onClick={() => setBulkConfirming(true)}>Review Bulk Confirmation ({bulkSelected.length})</KairoButton></div>
          {bulkConfirming ? <div className="mt-4 rounded-2xl border-2 border-violet-300 bg-white p-5"><h5 className="font-bold text-slate-950">Confirmation summary</h5><div className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><p><span className="text-slate-500">Employees:</span> <strong>{bulkSelected.length}</strong></p><p><span className="text-slate-500">Confirmed status:</span> <strong className="capitalize">{bulkStatus.replaceAll("_", " ")}</strong></p><p><span className="text-slate-500">Effective:</span> <strong>{bulkEffectiveFrom}</strong></p><p><span className="text-slate-500">Verified:</span> <strong>{bulkVerifiedOn}</strong></p></div><p className="mt-3 text-xs leading-5 text-slate-600">Each employee receives an effective-dated statutory record and individual audit-history entry. Existing verified records not selected remain unchanged.</p><div className="mt-4 flex gap-3"><KairoButton type="button" disabled={bulkBusy} onClick={() => void applyBulkVerification()}>{bulkBusy ? "Applying…" : "Confirm & Apply"}</KairoButton><KairoButton type="button" variant="secondary" disabled={bulkBusy} onClick={() => setBulkConfirming(false)}>Back</KairoButton></div></div> : null}
        </section>

        <div className="overflow-x-auto rounded-2xl border border-slate-200"><table className="min-w-full text-sm"><thead className="bg-slate-950 text-left text-xs uppercase text-slate-300"><tr><th className="px-4 py-3">Employee</th><th className="px-4 py-3">Group</th><th className="px-4 py-3">Historical EPS</th><th className="px-4 py-3">Current status</th><th className="px-4 py-3">Proposal / findings</th><th className="px-4 py-3">Action</th></tr></thead><tbody className="divide-y divide-slate-100">{reconciliation.report.map((row, index) => <tr key={`${row.employeeId || row.referenceName}-${index}`} className={row.findings.some((finding) => finding.severity === "blocking") ? "bg-amber-50/40" : "bg-white"}><td className="px-4 py-3"><p className="font-bold text-slate-900">{row.employeeCode ? `${row.employeeCode} · ${row.kairoName}` : row.referenceName}</p>{row.employeeCode && row.referenceName !== row.kairoName ? <p className="mt-1 text-xs text-slate-500">Reference: {row.referenceName}</p> : null}</td><td className="px-4 py-3 capitalize">{row.group.replaceAll("_", " ")}</td><td className="px-4 py-3 capitalize">{row.historicalEps}</td><td className="px-4 py-3 capitalize">{row.currentMembershipStatus.replaceAll("_", " ")}</td><td className="max-w-xl px-4 py-3"><p className="font-semibold text-slate-800">{row.proposal}</p>{row.findings.length ? <ul className="mt-2 space-y-1">{row.findings.map((finding, findingIndex) => <li key={`${finding.category}-${findingIndex}`} className={`rounded-lg px-2 py-1 text-xs ${finding.severity === "blocking" ? "bg-red-50 text-red-800" : finding.category === "statutory_ceiling" ? "bg-blue-50 text-blue-800" : "bg-slate-100 text-slate-700"}`}><strong className="capitalize">{finding.category.replaceAll("_", " ")}:</strong> {finding.message}</li>)}</ul> : <p className="mt-1 text-xs text-emerald-700">No unresolved finding.</p>}</td><td className="px-4 py-3">{row.employeeId ? <KairoButton type="button" variant="secondary" onClick={() => reviewReconciliationRow(row)}>Review</KairoButton> : "—"}</td></tr>)}</tbody></table></div>
      </div> : null}
    </Card>

    <Card eyebrow="What-if analysis" title="Calculation Preview" description="This preview calls the same shared calculation engine as monthly payroll and does not modify payroll records.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><NumberField label="Eligible PF Salary" value={previewSalary} onChange={setPreviewSalary} suffix="₹" helper="PF-eligible wage before the configured ceiling."/><label className="text-sm font-bold text-slate-700">EPS Membership<select value={previewMembership} onChange={(event) => setPreviewMembership(event.target.value as EpsMembershipStatus)} className={fieldClass}><option value="eligible">Eligible</option><option value="not_eligible">Not Eligible</option><option value="unverified">Unverified</option></select></label><label className="text-sm font-bold text-slate-700">EPS Mode<select value={previewMode} onChange={(event) => setPreviewMode(event.target.value as EpsCalculationMode)} className={fieldClass}><option value="standard">Standard capped</option><option value="filing_specific">Filing-specific</option><option value="approved_higher_wage">Approved higher wage</option></select></label></div><div className="mt-6 grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-2 xl:grid-cols-4">{[["EPF Wages", preview.epfWages], ["EPS Wages", preview.epsWages], ["EDLI Wages", preview.edliWages], ["Employee PF", preview.employeePfContribution], ["Employer EPS", preview.employerEpsContribution], ["Employer PF", preview.employerPfContribution], ["Employer EDLI", preview.employerEdliContribution], ["Total Employer Cost", preview.totalEmployerStatutoryCost]].map(([label, value]) => <div key={String(label)} className="bg-white p-4"><p className="text-[10px] font-bold uppercase tracking-[.15em] text-slate-400">{label}</p><p className="mt-2 text-xl font-bold text-[var(--kairo-primary)]">{money(Number(value))}</p></div>)}</div>{[...preview.validationWarnings, ...preview.validationErrors].length ? <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{[...preview.validationWarnings, ...preview.validationErrors].join(" ")}</div> : null}
    </Card>

    <Card eyebrow="Audit trail" title="Effective Dates and Change History" description="Previous versions remain available for historical reproduction; finalized payroll uses its stored snapshot.">
      <div className="overflow-x-auto"><table className="min-w-full text-sm"><thead className="bg-slate-950 text-left text-xs uppercase text-slate-300"><tr><th className="px-4 py-3">Scope</th><th className="px-4 py-3">Effective From</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Recorded</th></tr></thead><tbody className="divide-y divide-slate-100">{history.length ? history.map((row) => <tr key={row.id}><td className="px-4 py-3 font-bold capitalize">{row.setting_scope}</td><td className="px-4 py-3">{row.effective_from || "—"}</td><td className="px-4 py-3">{row.reason || "—"}</td><td className="px-4 py-3">{new Date(row.changed_at).toLocaleString("en-IN")}</td></tr>) : <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No statutory setting changes have been recorded yet.</td></tr>}</tbody></table></div>
    </Card>
  </div>;
}
