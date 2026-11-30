"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import KairoButton from "@/components/ui/KairoButton";
import { reconcileStatutoryWorkbook } from "@/lib/payroll/client";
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
  initialEmployeeId?: string;
};

type ReconciliationRow = {
  referenceName: string; employeeId: string | null; employeeCode: string | null; kairoName: string | null;
  matchStatus: "matched" | "duplicate" | "unmatched"; historicalEps: "positive" | "zero";
  currentMembershipStatus: EpsMembershipStatus; proposal: string; discrepancies: string[];
};
type ReconciliationResult = {
  dryRun: true; payrollMonth: string;
  summary: { employees: number; positiveEpsEmployees: number; zeroEpsEmployees: number; matched: number; unmatched: number; duplicateReferenceCount: number; duplicateDatabaseCount: number; employeePf: number; employerEps: number; employerPf: number; combinedContribution: number };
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

export default function StatutoryContributionsSettings({ settings, employeeSettings, history, employees, onSave, initialEmployeeId }: Props) {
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
  const reconciliationInput = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => calculateStatutoryContributions({
    eligiblePfSalary: previewSalary,
    companyStatutorySettings: { ...company, eps_calculation_mode: previewMode, filing_override_reason: previewMode === "standard" ? null : "Preview authorization" },
    employeeStatutorySettings: { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, eps_membership_status: previewMembership, pension_higher_wages: previewMode === "approved_higher_wage" ? "approved" : "not_applicable", eps_wage_treatment: previewMode, override_reason: previewMode === "standard" ? null : "Preview authorization" },
    payrollPeriod: company.effective_from,
    ncpDays: 0,
  }), [company, previewMembership, previewMode, previewSalary]);

  const chooseEmployee = useCallback((id: string) => {
    setEmployeeId(id);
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
    if (!employeeId) return;
    if (employee.eps_membership_status !== "unverified" && (!employee.verification_source?.trim() || !employee.verified_on)) {
      window.alert("Enter the official verification source and verification date before confirming EPS membership.");
      return;
    }
    if (!window.confirm("Save this effective-dated employee statutory authorization?")) return;
    await onSave({ action: "save_employee_statutory_settings", ...employee, employeeId, effectiveFrom: employeeEffectiveFrom, overrideReason: employeeReason, verificationSource: employee.verification_source || null, verifiedOn: employee.verified_on || null });
  }

  async function runReconciliation() {
    if (!reconciliationFile) { setReconciliationError("Select the official EPFO XLSX workbook."); return; }
    setReconciliationBusy(true); setReconciliationError(""); setReconciliation(null);
    try { setReconciliation(await reconcileStatutoryWorkbook<ReconciliationResult>(reconciliationFile, reconciliationMonth)); }
    catch (cause) { setReconciliationError(cause instanceof Error ? cause.message : "Unable to reconcile the workbook"); }
    finally { setReconciliationBusy(false); }
  }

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
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><Toggle label="EDLI Enabled" checked={company.edli_enabled} onChange={(value) => setCompany({ ...company, edli_enabled: value })} helper="Calculate the employer EDLI charge."/><Toggle label="Exempted Establishment" checked={company.edli_exempted_establishment} onChange={(value) => setCompany({ ...company, edli_exempted_establishment: value })} helper="Sets EDLI wages and contribution to zero."/><NumberField label="Standard EDLI Wage Ceiling" value={company.standard_edli_wage_ceiling} onChange={(value) => setCompany({ ...company, standard_edli_wage_ceiling: value })} suffix="₹" helper="Applied in capped EDLI mode."/><NumberField label="Employer EDLI Rate" value={company.employer_edli_rate} onChange={(value) => setCompany({ ...company, employer_edli_rate: value })} suffix="%" helper="Separate employer-only charge."/><label className="text-sm font-bold text-slate-700">EDLI Wage Calculation<select value={company.edli_wage_mode} onChange={(event) => setCompany({ ...company, edli_wage_mode: event.target.value as "capped" | "filing_specific" })} className={fieldClass}><option value="capped">Minimum of EPF wages and EDLI ceiling</option><option value="filing_specific">Filing-specific override</option></select></label></div>
      {(company.eps_calculation_mode !== "standard" || company.edli_wage_mode !== "capped") ? <label className="mt-5 block text-sm font-bold text-slate-700">Filing Authorization Reason<textarea value={company.filing_override_reason || ""} onChange={(event) => setCompany({ ...company, filing_override_reason: event.target.value })} className={`${fieldClass} min-h-24`} /></label> : null}
      <div className="mt-6 grid gap-4 md:grid-cols-2"><label className="text-sm font-bold text-slate-700">Effective From<input type="date" value={company.effective_from} onChange={(event) => setCompany({ ...company, effective_from: event.target.value })} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Change Reason<input value={changeReason} onChange={(event) => setChangeReason(event.target.value)} className={fieldClass} placeholder="Approval or policy reference"/></label></div><div className="mt-5 flex gap-3"><KairoButton type="button" onClick={() => void saveCompany()}>Save New Effective Version</KairoButton><KairoButton type="button" variant="secondary" onClick={() => { setCompany({ ...DEFAULT_STATUTORY_SETTINGS, ...current, effective_from: localDate(), effective_to: null }); setChangeReason(""); }}>Cancel</KairoButton></div>
    </Card>

    <Card id="employee-statutory-settings" eyebrow="Employee authorizations" title="Employee Eligibility and Overrides" description="Every change requires an effective date and reason. Existing unknown membership remains unverified until Finance confirms it.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><label className="text-sm font-bold text-slate-700">Employee<select value={employeeId} onChange={(event) => chooseEmployee(event.target.value)} className={fieldClass}><option value="">Select employee</option>{employees.map((item) => <option key={item.id} value={item.id}>{item.employee_code} · {item.name}</option>)}</select></label><label className="text-sm font-bold text-slate-700">EPS Membership<select value={employee.eps_membership_status} onChange={(event) => setEmployee({ ...employee, eps_membership_status: event.target.value as EpsMembershipStatus, verification_source: event.target.value === "unverified" ? null : employee.verification_source, verified_on: event.target.value === "unverified" ? null : employee.verified_on })} className={fieldClass}><option value="unverified">Unverified</option><option value="eligible">Eligible</option><option value="not_eligible">Not Eligible</option></select></label><label className="text-sm font-bold text-slate-700">Pension on Higher Wages<select value={employee.pension_higher_wages} onChange={(event) => setEmployee({ ...employee, pension_higher_wages: event.target.value as EmployeeStatutorySettings["pension_higher_wages"] })} className={fieldClass}><option value="pending_verification">Pending Verification</option><option value="approved">Approved</option><option value="not_applicable">Not Applicable</option></select></label><Toggle label="EPF Applicable" checked={employee.epf_applicable} onChange={(value) => setEmployee({ ...employee, epf_applicable: value })} helper="Employee-specific EPF applicability."/><NumberField label="Custom Approved EPF Ceiling" value={employee.epf_wage_override || 0} onChange={(value) => setEmployee({ ...employee, epf_wage_override: value || null })} suffix="₹" helper="Enter zero to use company default."/><label className="text-sm font-bold text-slate-700">EPS Wage Treatment<select value={employee.eps_wage_treatment} onChange={(event) => setEmployee({ ...employee, eps_wage_treatment: event.target.value as EmployeeStatutorySettings["eps_wage_treatment"] })} className={fieldClass}><option value="standard">Standard</option><option value="approved_higher_wage">Approved Higher Wage</option><option value="filing_specific">Filing-Specific Override</option></select></label><label className="text-sm font-bold text-slate-700">Effective From<input type="date" value={employeeEffectiveFrom} onChange={(event) => setEmployeeEffectiveFrom(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Verification Source<input value={employee.verification_source || ""} disabled={employee.eps_membership_status === "unverified"} onChange={(event) => setEmployee({ ...employee, verification_source: event.target.value })} className={fieldClass} placeholder="EPFO member record / approved filing"/></label><label className="text-sm font-bold text-slate-700">Verified On<input type="date" value={employee.verified_on || ""} disabled={employee.eps_membership_status === "unverified"} onChange={(event) => setEmployee({ ...employee, verified_on: event.target.value })} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700 md:col-span-2 xl:col-span-3">Authorization Reason<input value={employeeReason} onChange={(event) => setEmployeeReason(event.target.value)} className={fieldClass}/></label></div><div className="mt-5"><KairoButton type="button" disabled={!employeeId} onClick={() => void saveEmployee()}>Save Employee Settings</KairoButton></div>
    </Card>

    <Card eyebrow="Secure dry run" title="EPFO Workbook Reconciliation" description="Compare an official monthly EPFO XLSX with Kairo by UAN. The file is processed in memory, is not stored, never changes employee settings, and the report does not expose UANs.">
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)_auto]"><label className="text-sm font-bold text-slate-700">Payroll Wage Month<input type="month" value={reconciliationMonth} onChange={(event) => setReconciliationMonth(event.target.value)} className={fieldClass}/></label><label className="text-sm font-bold text-slate-700">Official EPFO XLSX<input ref={reconciliationInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setReconciliationFile(event.target.files?.[0] || null)} className={`${fieldClass} file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:font-bold file:text-[var(--kairo-primary)]`}/></label><div className="flex items-end"><KairoButton type="button" disabled={reconciliationBusy || !reconciliationMonth} onClick={() => void runReconciliation()}>{reconciliationBusy ? "Reconciling…" : "Run Dry-Run Reconciliation"}</KairoButton></div></div>
      {reconciliationError ? <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">{reconciliationError}</p> : null}
      {reconciliation ? <div className="mt-6 space-y-5"><div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">Dry run only — no employee classification or payroll data was changed. Positive historical EPS is a review candidate, not automatic proof of current membership.</div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{[["Employees", reconciliation.summary.employees], ["Matched", reconciliation.summary.matched], ["Positive EPS", reconciliation.summary.positiveEpsEmployees], ["Zero EPS", reconciliation.summary.zeroEpsEmployees], ["Combined", money(reconciliation.summary.combinedContribution)]].map(([label, value]) => <div key={String(label)} className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-bold uppercase tracking-[.14em] text-slate-500">{label}</p><p className="mt-2 text-xl font-bold text-[var(--kairo-primary)]">{value}</p></div>)}</div><div className="overflow-x-auto rounded-2xl border border-slate-200"><table className="min-w-full text-sm"><thead className="bg-slate-950 text-left text-xs uppercase text-slate-300"><tr><th className="px-4 py-3">Reference / Kairo employee</th><th className="px-4 py-3">Match</th><th className="px-4 py-3">Historical EPS</th><th className="px-4 py-3">Current status</th><th className="px-4 py-3">Proposal / discrepancies</th><th className="px-4 py-3">Action</th></tr></thead><tbody className="divide-y divide-slate-100">{reconciliation.report.map((row, index) => <tr key={`${row.employeeId || row.referenceName}-${index}`} className={row.discrepancies.length ? "bg-amber-50/40" : "bg-white"}><td className="px-4 py-3"><p className="font-bold text-slate-900">{row.employeeCode ? `${row.employeeCode} · ${row.kairoName}` : row.referenceName}</p>{row.employeeCode && row.referenceName !== row.kairoName ? <p className="mt-1 text-xs text-slate-500">Reference: {row.referenceName}</p> : null}</td><td className="px-4 py-3 capitalize">{row.matchStatus}</td><td className="px-4 py-3 capitalize">{row.historicalEps}</td><td className="px-4 py-3 capitalize">{row.currentMembershipStatus.replaceAll("_", " ")}</td><td className="max-w-xl px-4 py-3"><p className="font-semibold text-slate-800">{row.proposal}</p>{row.discrepancies.length ? <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-amber-900">{row.discrepancies.map((issue) => <li key={issue}>{issue}</li>)}</ul> : <p className="mt-1 text-xs text-emerald-700">No calculation discrepancy detected.</p>}</td><td className="px-4 py-3">{row.employeeId ? <KairoButton type="button" variant="secondary" onClick={() => { chooseEmployee(row.employeeId!); document.getElementById("employee-statutory-settings")?.scrollIntoView({ behavior: "smooth" }); }}>Review</KairoButton> : "—"}</td></tr>)}</tbody></table></div></div> : null}
    </Card>

    <Card eyebrow="What-if analysis" title="Calculation Preview" description="This preview calls the same shared calculation engine as monthly payroll and does not modify payroll records.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><NumberField label="Eligible PF Salary" value={previewSalary} onChange={setPreviewSalary} suffix="₹" helper="PF-eligible wage before the configured ceiling."/><label className="text-sm font-bold text-slate-700">EPS Membership<select value={previewMembership} onChange={(event) => setPreviewMembership(event.target.value as EpsMembershipStatus)} className={fieldClass}><option value="eligible">Eligible</option><option value="not_eligible">Not Eligible</option><option value="unverified">Unverified</option></select></label><label className="text-sm font-bold text-slate-700">EPS Mode<select value={previewMode} onChange={(event) => setPreviewMode(event.target.value as EpsCalculationMode)} className={fieldClass}><option value="standard">Standard capped</option><option value="filing_specific">Filing-specific</option><option value="approved_higher_wage">Approved higher wage</option></select></label></div><div className="mt-6 grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-2 xl:grid-cols-4">{[["EPF Wages", preview.epfWages], ["EPS Wages", preview.epsWages], ["EDLI Wages", preview.edliWages], ["Employee PF", preview.employeePfContribution], ["Employer EPS", preview.employerEpsContribution], ["Employer PF", preview.employerPfContribution], ["Employer EDLI", preview.employerEdliContribution], ["Total Employer Cost", preview.totalEmployerStatutoryCost]].map(([label, value]) => <div key={String(label)} className="bg-white p-4"><p className="text-[10px] font-bold uppercase tracking-[.15em] text-slate-400">{label}</p><p className="mt-2 text-xl font-bold text-[var(--kairo-primary)]">{money(Number(value))}</p></div>)}</div>{[...preview.validationWarnings, ...preview.validationErrors].length ? <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{[...preview.validationWarnings, ...preview.validationErrors].join(" ")}</div> : null}
    </Card>

    <Card eyebrow="Audit trail" title="Effective Dates and Change History" description="Previous versions remain available for historical reproduction; finalized payroll uses its stored snapshot.">
      <div className="overflow-x-auto"><table className="min-w-full text-sm"><thead className="bg-slate-950 text-left text-xs uppercase text-slate-300"><tr><th className="px-4 py-3">Scope</th><th className="px-4 py-3">Effective From</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Recorded</th></tr></thead><tbody className="divide-y divide-slate-100">{history.length ? history.map((row) => <tr key={row.id}><td className="px-4 py-3 font-bold capitalize">{row.setting_scope}</td><td className="px-4 py-3">{row.effective_from || "—"}</td><td className="px-4 py-3">{row.reason || "—"}</td><td className="px-4 py-3">{new Date(row.changed_at).toLocaleString("en-IN")}</td></tr>) : <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No statutory setting changes have been recorded yet.</td></tr>}</tbody></table></div>
    </Card>
  </div>;
}
