"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { Eye, EyeOff } from "lucide-react";
import KairoButton from "@/components/ui/KairoButton";
import { downloadForm16, downloadPayrollYtd, downloadPayslip, payrollRequest } from "@/lib/payroll/client";
import { currentFinancialYear, financialYearFromValue, financialYearOptions, isInFinancialYear } from "@/lib/payroll/financialYear";
import { payrollMonthLabel, payslipFilename } from "@/lib/payroll/filenames";
import { MANUAL_PAYROLL_FIELDS, type ManualPayrollField } from "@/lib/payroll/labels";
import { normalizePayrollNumber } from "@/lib/payroll/numbers";
import { salaryRegisterGrossPay, summarizePayroll } from "@/lib/payroll/exports";
import { calculateGratuityEstimate, GRATUITY_CEILING, REGULAR_GRATUITY_ELIGIBILITY_MONTHS, type GratuityProfile } from "@/lib/payroll/gratuity";
import type { GratuityRegisterRow } from "@/lib/payroll/gratuityRegister";
import { isFinanceAdminRole } from "@/lib/roles";
import type { CompanyPayrollBankDetails, EmployeeBankDetails, Form16Document, PayrollEntry, PayrollRun, PayrollSettings, RecurringPayrollAdjustment, SalaryStructure } from "@/lib/payroll/types";
import { PayrollProcessing, PayrollReports } from "@/components/payroll/PayrollAdministration";
import SalaryStructures from "@/components/payroll/SalaryStructures";
import RecurringAdjustments from "@/components/payroll/RecurringAdjustments";
import PayrollPolicy from "@/components/payroll/PayrollPolicy";
import TimeOffIcon, { type TimeOffIconName } from "@/components/time-off/TimeOffIcon";
import StatutoryContributionsSettings from "@/components/payroll/StatutoryContributionsSettings";
import type { CompanyStatutorySettings, EmployeeStatutorySettings } from "@/lib/payroll/statutory";
import { supabase } from "@/lib/supabase";

type Employee = { id: string; employee_code: string; name: string; title: string | null; department: string | null };
type PayrollData = { role: string; ownEntries: PayrollEntry[]; ownForm16Documents: Form16Document[]; gratuityProfile: GratuityProfile; gratuityRegister?: GratuityRegisterRow[]; form16Documents?: Form16Document[]; form16Employees?: Array<Employee & { status: string; date_of_joining: string | null }>; runs?: PayrollRun[]; structures?: SalaryStructure[]; recurringAdjustments?: RecurringPayrollAdjustment[]; settings?: PayrollSettings; employees?: Employee[]; selectedRun?: PayrollRun | null; bankDetails?: EmployeeBankDetails[]; companyBankDetails?: CompanyPayrollBankDetails; audit?: Array<Record<string, unknown>>; statutorySettings?: CompanyStatutorySettings[]; employeeStatutorySettings?: Array<EmployeeStatutorySettings & { id: string; effective_from: string; effective_to: string | null; employees?: Employee | Employee[] | null }>; statutoryHistory?: Array<{ id: string | number; setting_scope: string; effective_from: string | null; reason: string | null; changed_at: string }> };
type Tab = "overview" | "history" | "policy" | "administration";
type AdministrationTab = "dashboard" | "structures" | "recurring" | "process" | "reports" | "settings";
const employeeTabs: Array<[Exclude<Tab, "administration" | "policy">, string, TimeOffIconName]> = [["overview", "My Payroll", "wallet"], ["history", "Payroll History", "clock"]];
const administrationTabs: Array<[AdministrationTab, string, TimeOffIconName]> = [["dashboard", "Payroll Dashboard", "chart"], ["structures", "Salary Structures", "wallet"], ["recurring", "Recurring Adjustments", "repeat"], ["process", "Payroll Processing", "clock"], ["reports", "Reports", "document"], ["settings", "Settings", "settings"]];
const money = (value: number) => `₹${Math.round(Number(value || 0)).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const fieldClass = "mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-medium text-slate-900 outline-none transition focus:border-[var(--kairo-primary)] focus:ring-2 focus:ring-blue-100";
const monthValue = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`; };
const Card = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <section className={`relative overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-[0_18px_45px_-32px_rgba(15,23,42,.35)] ${className}`}>{children}</section>;

export default function PayrollWorkspace() {
  const [data, setData] = useState<PayrollData | null>(null); const [month, setMonth] = useState(monthValue()); const [tab, setTab] = useState<Tab>("overview"); const [administrationTab, setAdministrationTab] = useState<AdministrationTab>("dashboard"); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [editing, setEditing] = useState<PayrollEntry | null>(null); const [statutoryEmployeeId, setStatutoryEmployeeId] = useState<string>();
  const load = useCallback(async () => { setLoading(true); setError(""); try { setData(await payrollRequest<PayrollData>(`/api/payroll?month=${month}`)); } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load Payroll"); } finally { setLoading(false); } }, [month]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);
  const administrationAccess = isFinanceAdminRole(data?.role);
  const salaryStructureAccess = isFinanceAdminRole(data?.role);
  const mainTabs: Array<[Tab, string, TimeOffIconName]> = [
    ...employeeTabs,
    ...(administrationAccess ? [["administration", "Administration", "settings"] as [Tab, string, TimeOffIconName]] : []),
    ["policy", "Policies", "shield"],
  ];
  async function action(payload: Record<string, unknown>, refresh = true) { setMessage(""); setError(""); try { await payrollRequest("/api/payroll", { method: "POST", body: JSON.stringify(payload) }); setMessage("Payroll updated successfully."); if (refresh) await load(); return true; } catch (cause) { setError(cause instanceof Error ? cause.message : "Payroll action failed"); return false; } }
  const latest = data?.ownEntries?.[0];
  return (
  <div>
    <header className="kairo-hero relative min-h-[250px] overflow-hidden rounded-[2rem] bg-gradient-to-r from-[#0F172A] via-[#172554] to-[var(--kairo-primary)] px-8 py-10 text-white shadow-xl shadow-slate-300/50 lg:px-12">
      <div className="absolute -right-12 -top-20 h-64 w-64 rounded-full bg-cyan-400/15 blur-3xl" />

      <div className="relative flex min-h-[170px] flex-col justify-between gap-8 sm:flex-row sm:items-end"><div><p className="text-xs font-bold uppercase tracking-[.24em] text-cyan-200">
        Finance &amp; compensation
      </p>

      <h1 className="mt-2 text-4xl font-bold tracking-tight lg:text-5xl">
        Payroll
      </h1>

      <p className="mt-3 max-w-2xl text-sm leading-6 text-blue-100">
        Secure salary slips, payroll snapshots, statutory deductions, and
        controlled month-end processing.
      </p>

      </div><span className="inline-flex w-fit rounded-2xl border border-white/10 bg-white/10 px-5 py-3 text-[10px] font-bold uppercase tracking-[0.18em] text-cyan-200 backdrop-blur">
        {administrationAccess
          ? "Payroll administration workspace"
          : "Employee self-service"}
      </span></div>
    </header>

    <nav
      aria-label="Payroll sections"
      className="relative z-10 mx-3 -mt-4 flex min-h-[64px] items-center gap-2 overflow-x-auto rounded-2xl border border-white/80 bg-white/95 p-2 shadow-[0_18px_45px_-28px_rgba(15,23,42,.7)] backdrop-blur sm:mx-6"
    >
      {mainTabs.map(([value, label, icon]) => (
        <button
          key={value}
          type="button"
          onClick={() => setTab(value)}
          className={`group flex h-12 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-bold transition duration-200 ${
            tab === value
              ? "kairo-primary-tab-active"
              : "kairo-primary-tab-inactive"
          }`}
        >
          <TimeOffIcon name={icon} className="h-4 w-4" />
          <span>{label}</span>
        </button>
      ))}
    </nav>

    <div className="mt-7 space-y-7">
      {error ? (
        <p
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-5 py-4 font-semibold text-red-700"
        >
          {error}
        </p>
      ) : null}

      {message ? (
        <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 font-semibold text-emerald-700">
          {message}
        </p>
      ) : null}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-3">
          {[1, 2, 3].map((item) => (
            <div
              key={item}
              className="h-36 animate-pulse rounded-3xl bg-slate-200"
            />
          ))}
        </div>
      ) : !data ? null : (
        <>
          {tab === "overview" ? (
            <EmployeeOverview
              entry={latest}
              entries={data.ownEntries}
              gratuityProfile={data.gratuityProfile}
              form16Documents={data.ownForm16Documents}
            />
          ) : null}

          {tab === "history" ? (
            <PayrollHistory entries={data.ownEntries} />
          ) : null}

          {tab === "policy" ? <PayrollPolicy /> : null}

          {tab === "administration" && administrationAccess ? (
            <div className="space-y-5">
              <nav
                aria-label="Payroll administration sections"
                className="kairo-subtab-bar flex min-h-[64px] items-center gap-2 overflow-x-auto rounded-2xl border p-2.5 shadow-[0_22px_52px_-30px_rgba(15,23,42,.9)]"
              >
                {administrationTabs
                  .filter(
                    ([value]) =>
                      value !== "structures" || salaryStructureAccess,
                  )
                  .map(([value, label, icon]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setAdministrationTab(value)}
                      className={`flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
                        administrationTab === value
                          ? "bg-white text-[var(--kairo-primary)] shadow-lg shadow-slate-950/20"
                          : "text-white/80 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <TimeOffIcon name={icon} className="h-4 w-4 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
              </nav>

              {administrationTab === "dashboard" ? (
                <FinanceDashboard
                  data={data}
                  onViewProcessing={() => setAdministrationTab("process")}
                />
              ) : null}

              {administrationTab === "structures" &&
              salaryStructureAccess ? (
                <SalaryStructures data={data} onRefresh={load} />
              ) : null}

              {administrationTab === "recurring" &&
              salaryStructureAccess ? (
                <RecurringAdjustments
                  role={data.role}
                  employees={data.employees || []}
                  adjustments={data.recurringAdjustments || []}
                  onRefresh={load}
                />
              ) : null}

              {administrationTab === "process" ? (
                <PayrollProcessing
                  key={`${month}:${data.selectedRun?.id || "new"}`}
                  data={data}
                  month={month}
                  setMonth={setMonth}
                  onAction={action}
                  onRefresh={load}
                  onEdit={setEditing}
                  onReviewStatutoryEmployee={(employeeId) => { setStatutoryEmployeeId(employeeId); setAdministrationTab("settings"); }}
                />
              ) : null}

              {administrationTab === "reports" ? (
                <PayrollReports data={data} onRefresh={load} />
              ) : null}

              {administrationTab === "settings" && data.settings ? (
                <Settings
                  value={data.settings}
                  bankDetails={data.companyBankDetails}
                  financeAccess={salaryStructureAccess}
                  statutorySettings={data.statutorySettings || []}
                  employeeStatutorySettings={data.employeeStatutorySettings || []}
                  statutoryHistory={data.statutoryHistory || []}
                  employees={data.employees || []}
                  onSave={action}
                  onSaveEmployee={async (payload) => { setError(""); setMessage(""); await payrollRequest("/api/payroll", { method: "POST", body: JSON.stringify(payload) }); await load(); }}
                  initialStatutoryEmployeeId={statutoryEmployeeId}
                />
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>

    {editing ? (
      <EntryDialog
        key={editing.id}
        entry={editing}
        onClose={() => setEditing(null)}
        onSave={async (payload) => {
          await action(payload);
          setEditing(null);
        }}
      />
    ) : null}
  </div>
);
}

type PayrollAmountId = "earnings" | "deductions" | "netPay" | "latestPayslip" | "gratuity" | "basicSalary" | "gratuityCeiling";
type PayrollAmountToggle = { visible: boolean; onToggle: () => void };

function EmployeeOverview({
  entry,
  entries,
  gratuityProfile,
  form16Documents,
}: {
  entry?: PayrollEntry;
  entries: PayrollEntry[];
  gratuityProfile: GratuityProfile;
  form16Documents: Form16Document[];
}) {
  const [visibleAmounts, setVisibleAmounts] = useState<Partial<Record<PayrollAmountId, boolean>>>({});
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  useEffect(() => {
    let userId: string | null | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user.id ?? null;
      if (event === "SIGNED_OUT" || (userId !== undefined && nextUserId !== userId)) {
        setVisibleAmounts({});
      }
      userId = nextUserId;
    });
    // Mask before the browser takes a back/forward cache snapshot.
    const maskBeforeLeaving = () => flushSync(() => setVisibleAmounts({}));
    window.addEventListener("pagehide", maskBeforeLeaving);
    return () => {
      subscription.unsubscribe();
      window.removeEventListener("pagehide", maskBeforeLeaving);
    };
  }, []);

  const financialYear = currentFinancialYear();
  function amountToggle(id: PayrollAmountId): PayrollAmountToggle {
    return {
      visible: visibleAmounts[id] === true,
      onToggle: () => setVisibleAmounts((current) => ({ ...current, [id]: !current[id] })),
    };
  }

  const ytd = entries
    .filter((item) =>
      isInFinancialYear(item.payroll_month, financialYear.value),
    )
    .reduce(
      (sum, item) => ({
        earnings: sum.earnings + Number(item.total_earnings),
        deductions: sum.deductions + Number(item.total_deductions),
        net: sum.net + Number(item.net_salary),
      }),
      {
        earnings: 0,
        deductions: 0,
        net: 0,
      },
    );

  async function downloadLatestPayslip() {
    if (!entry || downloading) return;

    setDownloadError("");
    setDownloading(true);

    try {
      await downloadPayslip(
        entry.id,
        payslipFilename(entry.employee_code, entry.payroll_month),
      );
    } catch (cause) {
      setDownloadError(
        cause instanceof Error
          ? cause.message
          : "Unable to download payslip",
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-3">
        <Metric
          label={`${financialYear.label} Earnings`}
          value={<PrivatePayrollAmount value={ytd.earnings} label="YTD earnings" {...amountToggle("earnings")} />}
          colour="text-emerald-700"
          tone="emerald"
        />

        <Metric
          label={`${financialYear.label} Deductions`}
          value={<PrivatePayrollAmount value={ytd.deductions} label="YTD deductions" {...amountToggle("deductions")} />}
          colour="text-rose-700"
          tone="rose"
        />

        <Metric
          label={`${financialYear.label} Net Pay`}
          value={<PrivatePayrollAmount value={ytd.net} label="YTD net pay" {...amountToggle("netPay")} />}
          colour="text-[var(--kairo-primary)]"
          tone="blue"
        />
      </div>

      <Card className="border-blue-100 bg-gradient-to-br from-white via-white to-blue-50/75 p-7 shadow-lg shadow-blue-100/45">
        <span aria-hidden="true" className="absolute inset-x-7 top-0 h-1 rounded-b-full bg-gradient-to-r from-[var(--kairo-primary)] to-cyan-400" />
        {entry ? (
          <div className="flex flex-wrap items-center justify-between gap-5">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Latest published salary slip
              </p>

              <h2 className="mt-2 text-2xl font-bold">
                {payrollMonthLabel(entry.payroll_month)}
              </h2>

              <p className="mt-2 text-sm text-slate-500">
                Net salary{" "}
                <strong className="text-[var(--kairo-primary)]">
                  <PrivatePayrollAmount value={entry.net_salary} label="latest net salary" {...amountToggle("latestPayslip")} />
                </strong>
              </p>
            </div>

            <KairoButton
  type="button"
  disabled={downloading}
  className="!bg-[var(--kairo-primary)] !text-white hover:!bg-[var(--kairo-primary-hover)] disabled:!bg-slate-300 disabled:!text-slate-600 disabled:opacity-100"
  onClick={() => void downloadLatestPayslip()}
>
  {downloading ? "Downloading..." : "Download Payslip"}
</KairoButton>
          </div>
        ) : (
          <p className="py-14 text-center text-slate-400">
            No published salary slip is available yet.
          </p>
        )}

        {downloadError ? (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700"
          >
            {downloadError}
          </p>
        ) : null}
      </Card>

      <GratuityCard profile={gratuityProfile} amountToggle={amountToggle} />

      <Form16Card documents={form16Documents} entries={entries} />
    </div>
  );
}

function Form16Card({ documents, entries }: { documents: Form16Document[]; entries: PayrollEntry[] }) {
  const availableYears = useMemo(() => {
    const years = financialYearOptions(entries.map((entry) => entry.payroll_month));
    const values = new Set(years.map((year) => year.value));
    for (const document of documents) values.add(document.financial_year);
    return [...values]
      .map((value) => financialYearFromValue(value))
      .filter((year): year is NonNullable<typeof year> => Boolean(year))
      .sort((left, right) => right.startYear - left.startYear);
  }, [documents, entries]);
  const [selectedYear, setSelectedYear] = useState(documents[0]?.financial_year || currentFinancialYear().value);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const document = documents.find((item) => item.financial_year === selectedYear);
  const year = financialYearFromValue(selectedYear);

  async function download() {
    if (!document || downloading) return;
    setError("");
    setDownloading(true);
    try { await downloadForm16(document.id, document.financial_year); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to download Form 16"); }
    finally { setDownloading(false); }
  }

  return (
    <Card className="border-violet-100 bg-gradient-to-br from-white via-white to-violet-50/70 p-7 shadow-lg shadow-violet-100/40">
      <span aria-hidden="true" className="absolute inset-x-7 top-0 h-1 rounded-b-full bg-gradient-to-r from-violet-700 via-indigo-500 to-fuchsia-300" />
      <div className="grid gap-7 lg:grid-cols-[1fr_auto] lg:items-center">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.2em] text-violet-700">Income tax document</p>
          <h2 className="mt-2 text-2xl font-bold text-slate-950">Form 16</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            Download the original annual TDS certificate issued by Despacho through the Income Tax Department&apos;s TRACES system.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <GratuityDetail label="Financial year" value={year?.label || selectedYear} />
            <GratuityDetail label="Document status" value={document ? "Issued" : "Awaiting issuance"} />
            <GratuityDetail label="Issue date" value={document ? gratuityDate(document.issued_on) : "—"} />
          </div>
        </div>
        <div className="w-full rounded-2xl border border-violet-100 bg-white/90 p-5 shadow-sm lg:w-72">
          <label className="text-xs font-bold uppercase tracking-[.14em] text-slate-500">
            Financial Year
            <select value={selectedYear} onChange={(event) => { setSelectedYear(event.target.value); setError(""); }} className={fieldClass}>
              {availableYears.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <KairoButton type="button" disabled={!document || downloading} className="mt-4 w-full !bg-[var(--kairo-primary)] !text-white hover:!bg-[var(--kairo-primary-hover)] disabled:!bg-slate-300 disabled:!text-slate-600 disabled:opacity-100" onClick={() => void download()}>
            {downloading ? "Downloading..." : document ? "Download Form 16" : "Not Available Yet"}
          </KairoButton>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            {document ? "The PDF is delivered unchanged from the finance-issued document." : "Finance will publish Form 16 here after the certificate is issued for this financial year."}
          </p>
        </div>
      </div>
      {error ? <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{error}</p> : null}
    </Card>
  );
}

function gratuityDate(value: string | null) {
  if (!value) return "—";
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
}

function tenureLabel(years: number, months: number) {
  const parts = [];
  if (years) parts.push(`${years} ${years === 1 ? "year" : "years"}`);
  if (months || !parts.length) parts.push(`${months} ${months === 1 ? "month" : "months"}`);
  return parts.join(" ");
}

function PrivatePayrollAmount({ value, label, visible, onToggle }: PayrollAmountToggle & { value: number; label: string }) {
  const VisibilityIcon = visible ? Eye : EyeOff;
  const actionLabel = `${visible ? "Hide" : "Show"} ${label}`;
  return (
    <span className="inline-flex min-w-[12ch] items-center gap-2 align-middle tabular-nums">
      <span className="whitespace-nowrap">
        {visible ? money(value) : (
          <>
            <span aria-hidden="true">₹ ******</span>
            <span className="sr-only">Amount hidden</span>
          </>
        )}
      </span>
      <button
        type="button"
        aria-label={actionLabel}
        title={actionLabel}
        onClick={onToggle}
        className="inline-grid size-11 shrink-0 place-items-center rounded-md text-[var(--kairo-primary)] opacity-75 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[var(--kairo-primary)]"
      >
        <VisibilityIcon size={18} aria-hidden="true" />
      </button>
    </span>
  );
}

function GratuityCard({ profile, amountToggle }: { profile: GratuityProfile; amountToggle: (id: PayrollAmountId) => PayrollAmountToggle }) {
  const estimate = calculateGratuityEstimate(profile);
  const gratuityToggle = amountToggle("gratuity");
  const eligibilityProgress = Math.min(100, Math.round((estimate.completedMonths / REGULAR_GRATUITY_ELIGIBILITY_MONTHS) * 100));

  return (
    <Card className="border-indigo-100 bg-gradient-to-br from-white via-indigo-50/30 to-cyan-50/70 p-7 shadow-lg shadow-indigo-100/40">
      <span aria-hidden="true" className="absolute inset-x-7 top-0 h-1 rounded-b-full bg-gradient-to-r from-[var(--kairo-primary)] via-blue-600 to-cyan-400" />
      <div className="flex flex-wrap items-start justify-between gap-5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.2em] text-[var(--kairo-primary)]">Long-service benefit</p>
          <h2 className="mt-2 text-2xl font-bold text-slate-950">Estimated Gratuity</h2>
          <p className="mt-2 text-xs leading-6 text-slate-500 lg:whitespace-nowrap">
            An indicative gratuity estimate based on your service tenure and current salary structure as of {gratuityDate(profile.asOfDate)}.
          </p>
        </div>
        {estimate.available && estimate.coveredEmployment ? (
          <div className="text-left sm:text-right">
            <p className={`text-xs font-bold uppercase tracking-[.16em] ${estimate.eligible ? "text-emerald-700" : "text-amber-700"}`}>
              {estimate.eligible ? "Regular-service eligibility met" : "Regular-service eligibility pending"}
            </p>
            <p className="mt-2 text-3xl font-bold tabular-nums text-[var(--kairo-primary)]">
              <PrivatePayrollAmount value={estimate.eligible ? estimate.payableEstimate : estimate.accruedEstimate} label="estimated gratuity" {...gratuityToggle} />
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {estimate.eligible ? "Estimated payable if employment ended today" : "Indicative accrued amount; not currently payable"}
            </p>
          </div>
        ) : null}
      </div>

      {!estimate.coveredEmployment ? (
        <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm leading-6 text-amber-900">
          A regular-employee gratuity estimate is not shown for contractor records. Contract terms and applicable employment classification determine any separation benefit.
        </div>
      ) : !estimate.available ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white/80 px-5 py-4 text-sm leading-6 text-slate-600">
          The estimate will appear when both your date of joining and an effective salary structure are available.
        </div>
      ) : (
        <>
          <div className="mt-7 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <GratuityDetail label="Completed tenure" value={tenureLabel(estimate.completedYears, estimate.remainingMonths)} labelClassName="text-[var(--kairo-primary)]" />
            <GratuityDetail label="Counted service" value={`${estimate.countedServiceYears} ${estimate.countedServiceYears === 1 ? "year" : "years"}`} labelClassName="text-[var(--kairo-primary)]" />
            <GratuityDetail label="Basic Salary" value={<PrivatePayrollAmount value={estimate.wageBasis} label="basic salary" {...amountToggle("basicSalary")} />} labelClassName="text-[var(--kairo-primary)]" />
            <GratuityDetail label="Statutory ceiling" value={<PrivatePayrollAmount value={GRATUITY_CEILING} label="gratuity statutory ceiling" {...amountToggle("gratuityCeiling")} />} labelClassName="text-[var(--kairo-primary)]" />
          </div>

          {!estimate.eligible ? (
            <div className="mt-6 rounded-2xl border border-amber-100 bg-white/80 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-bold text-slate-800">Progress toward regular five-year eligibility</span>
                <span className="font-semibold text-amber-700">{tenureLabel(Math.floor(estimate.monthsUntilEligibility / 12), estimate.monthsUntilEligibility % 12)} remaining · {gratuityDate(estimate.eligibilityDate)}</span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
                <div className="h-full rounded-full bg-gradient-to-r from-amber-500 to-orange-400" style={{ width: `${eligibilityProgress}%` }} />
              </div>
            </div>
          ) : null}

          <div className="mt-6 border-t border-indigo-100 pt-5 text-xs leading-5 text-slate-500">
            <p className="font-semibold text-slate-700">Estimate: (basic salary × 15 ÷ 26) × counted service years{gratuityToggle.visible && estimate.capped ? ", limited to the statutory ceiling" : ""}.</p>
            <p className="mt-1">For completed service beyond a full year, only a part exceeding six months is counted as another year. This is an informational estimate—not a guaranteed settlement. Actual gratuity depends on applicable wage components, continuous service, employment classification, the reason and date of separation, and the law and ceiling in force at settlement. Special rules may apply to fixed-term employment, death, or disablement.</p>
          </div>
        </>
      )}
    </Card>
  );
}

function GratuityDetail({ label, value, labelClassName = "text-slate-400" }: { label: string; value: React.ReactNode; labelClassName?: string }) {
  return (
    <div className="rounded-2xl border border-white bg-white/85 px-4 py-4 shadow-sm">
      <p className={`text-[10px] font-bold uppercase tracking-[.14em] ${labelClassName}`}>{label}</p>
      <p className="mt-2 font-bold tabular-nums text-slate-900">{value}</p>
    </div>
  );
}

function Metric({ label,value,colour,tone }: { label:string;value:React.ReactNode;colour:string;tone:"blue"|"emerald"|"rose" }) {
  const styles = {
    blue: { surface: "from-white via-white to-blue-50/80", accent: "from-[var(--kairo-primary)] to-cyan-400" },
    emerald: { surface: "from-white via-white to-emerald-50/80", accent: "from-emerald-600 to-teal-300" },
    rose: { surface: "from-white via-white to-rose-50/75", accent: "from-rose-600 to-pink-300" },
  }[tone];
  return <Card className={`group border-slate-200/80 bg-gradient-to-br ${styles.surface} p-6 shadow-lg shadow-slate-200/55 transition duration-300 hover:-translate-y-1 hover:border-blue-200 hover:shadow-xl hover:shadow-blue-100/70`}>
    <span aria-hidden="true" className={`absolute inset-x-6 top-0 h-1 rounded-b-full bg-gradient-to-r ${styles.accent}`} />
    <p className="text-[10px] font-bold uppercase tracking-[.18em] text-slate-400">{label}</p>
    <p className={`mt-4 text-2xl font-bold ${colour}`}>{value}</p>
  </Card>;
}
function PayrollHistory({ entries }: { entries: PayrollEntry[] }) {
  const defaultFinancialYear = useMemo(() => currentFinancialYear(), []);
  const [selectedYear, setSelectedYear] = useState("");
  const [appliedYear, setAppliedYear] = useState("");
  const [searched, setSearched] = useState(false);
  const [downloadingYtd, setDownloadingYtd] = useState(false);
  const [downloadingPayslipId, setDownloadingPayslipId] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const years = useMemo(() => financialYearOptions(entries.map((entry) => entry.payroll_month), defaultFinancialYear), [defaultFinancialYear, entries]);
  const results = useMemo(
    () => searched ? entries.filter((entry) => isInFinancialYear(entry.payroll_month, appliedYear)).sort((left, right) => left.payroll_month.localeCompare(right.payroll_month)) : [],
    [appliedYear, entries, searched],
  );

  function search() {
    if (!selectedYear) return;
    setDownloadError("");
    setAppliedYear(selectedYear);
    setSearched(true);
  }

  function reset() {
    setDownloadError("");
    setSelectedYear("");
    setAppliedYear("");
    setSearched(false);
  }

  async function downloadYtd() {
    if (!searched || !appliedYear || !results.length || downloadingYtd) return;
    setDownloadError("");
    setDownloadingYtd(true);
    try { await downloadPayrollYtd(appliedYear); }
    catch (cause) { setDownloadError(cause instanceof Error ? cause.message : "Unable to download YTD payroll report"); }
    finally { setDownloadingYtd(false); }
  }

  async function downloadHistoryPayslip(entry: PayrollEntry) {
    if (downloadingPayslipId) return;
    setDownloadError("");
    setDownloadingPayslipId(entry.id);
    try { await downloadPayslip(entry.id, payslipFilename(entry.employee_code, entry.payroll_month)); }
    catch (cause) { setDownloadError(cause instanceof Error ? cause.message : "Unable to download payslip"); }
    finally { setDownloadingPayslipId(""); }
  }

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-blue-100 bg-gradient-to-r from-blue-50/90 via-white to-cyan-50/70 px-6 py-5">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[.2em] text-[var(--kairo-primary)]">Payroll archive</p>
            <h2 className="mt-1 text-xl font-bold text-slate-950">Find salary slips</h2>
            <p className="mt-1 text-sm text-slate-500">Choose a financial year, then search to view or export published payroll.</p>
          </div>
          <span className="rounded-full border border-blue-100 bg-white px-3 py-1 text-xs font-bold text-[var(--kairo-primary)] shadow-sm">{searched ? `${results.length} slips` : "Awaiting search"}</span>
        </div>
        <div className="flex flex-wrap items-end gap-3 px-6 py-5">
          <label className="w-44 text-sm font-bold text-slate-700">
            Financial Year
            <select value={selectedYear} onChange={(event) => setSelectedYear(event.target.value)} className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-medium text-slate-900 outline-none transition focus:border-[var(--kairo-primary)] focus:ring-2 focus:ring-blue-100">
              <option value="" disabled>Select Year</option>
              {years.map((year) => <option key={year.value} value={year.value}>{year.label}</option>)}
            </select>
          </label>
          <KairoButton type="button" disabled={!selectedYear} onClick={search}>Search</KairoButton>
          <KairoButton type="button" variant="secondary" onClick={reset}>Reset</KairoButton>
          <div className="ml-auto">
            <KairoButton type="button" disabled={!searched || !results.length || downloadingYtd} className="!bg-[var(--kairo-primary)] !text-white hover:!bg-[var(--kairo-primary-hover)] disabled:!bg-slate-300 disabled:!text-slate-600 disabled:opacity-100" onClick={() => void downloadYtd()}>{downloadingYtd ? "Downloading..." : "Download YTD"}</KairoButton>
          </div>
        </div>
        {downloadError ? <p role="alert" className="mx-6 mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{downloadError}</p> : null}
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-blue-50/70 via-white to-cyan-50/50 px-6 py-5">
          <div><h2 className="text-xl font-bold">Published Salary Slips</h2><p className="mt-1 text-sm text-slate-500">Search by financial year to view published salary slips.</p></div>
          {searched ? <span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-[var(--kairo-primary)]">{financialYearFromValue(appliedYear)?.label || appliedYear} · {results.length} records</span> : null}
        </div>
        {!searched ? <Empty text="Select a financial year and click Search to view published salary slips." /> : results.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] table-fixed text-sm">
              <colgroup><col className="w-[24%]" /><col className="w-[18%]" /><col className="w-[18%]" /><col className="w-[18%]" /><col className="w-[22%]" /></colgroup>
              <thead className="bg-[var(--kairo-primary)] text-xs uppercase tracking-wide text-white">
                <tr>
                  <th className="px-6 py-4">Month &amp; Year</th>
                  <th className="px-4 py-4 text-center">Gross Pay</th>
                  <th className="px-4 py-4 text-center">Deductions</th>
                  <th className="px-4 py-4 text-center">Net Salary</th>
                  <th className="px-6 py-4 text-center">Payslip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {results.map((entry) => (
                  <tr key={entry.id} className="bg-white transition hover:bg-blue-50/50">
                    <td className="whitespace-nowrap px-6 py-5 text-center font-bold text-slate-900">
  {payrollMonthLabel(entry.payroll_month)}
</td>
                    <td className="whitespace-nowrap px-4 py-5 text-center font-semibold text-slate-700">{money(salaryRegisterGrossPay(entry))}</td>
                    <td className="whitespace-nowrap px-4 py-5 text-center font-semibold text-rose-700">{money(entry.total_deductions)}</td>
                    <td className="whitespace-nowrap px-4 py-5 text-center font-bold text-[var(--kairo-primary)]">{money(entry.net_salary)}</td>
                    <td className="whitespace-nowrap px-6 py-5 text-center"><KairoButton type="button" disabled={Boolean(downloadingPayslipId)} className="!bg-[var(--kairo-primary)] !text-white hover:!bg-[var(--kairo-primary-hover)] disabled:!bg-slate-300 disabled:!text-slate-600 disabled:opacity-100" onClick={() => void downloadHistoryPayslip(entry)}>{downloadingPayslipId === entry.id ? "Downloading..." : "Download PDF"}</KairoButton></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty text={`No published salary slips are available for ${financialYearFromValue(appliedYear)?.label || appliedYear}.`} />}
      </Card>
    </div>
  );
}
function Empty({text}:{text:string}) { return <p className="px-6 py-14 text-center text-sm text-slate-400">{text}</p>; }

function payrollRunBreakdown(run: PayrollRun) {
  return summarizePayroll(run.entries || []);
}

type PayrollDashboardIconName = "calendar" | "status" | "processing-date" | "employees" | "gross" | "deductions" | "net";
type PayrollDashboardTone = "blue" | "cyan" | "emerald" | "violet" | "rose" | "amber" | "slate";

const dashboardToneClasses: Record<PayrollDashboardTone, { icon: string; value: string; accent: string }> = {
  blue: { icon: "bg-blue-50 text-[var(--kairo-primary)] ring-blue-100", value: "text-[var(--kairo-primary)]", accent: "from-[var(--kairo-primary)] to-blue-500" },
  cyan: { icon: "bg-cyan-50 text-cyan-700 ring-cyan-100", value: "text-cyan-800", accent: "from-cyan-600 to-sky-400" },
  emerald: { icon: "bg-emerald-50 text-emerald-700 ring-emerald-100", value: "text-emerald-800", accent: "from-emerald-600 to-teal-400" },
  violet: { icon: "bg-violet-50 text-violet-700 ring-violet-100", value: "text-violet-800", accent: "from-violet-600 to-fuchsia-400" },
  rose: { icon: "bg-rose-50 text-rose-700 ring-rose-100", value: "text-rose-800", accent: "from-rose-600 to-pink-400" },
  amber: { icon: "bg-amber-50 text-amber-700 ring-amber-100", value: "text-amber-800", accent: "from-amber-500 to-orange-400" },
  slate: { icon: "bg-slate-100 text-slate-700 ring-slate-200", value: "text-slate-900", accent: "from-slate-600 to-slate-400" },
};

function PayrollDashboardIcon({ name }: { name: PayrollDashboardIconName }) {
  const paths: Record<PayrollDashboardIconName, React.ReactNode> = {
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></>,
    status: <><circle cx="12" cy="12" r="9"/><path d="m8 12 2.7 2.7L16.5 9"/></>,
    "processing-date": <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18M9 16l2 2 4-4"/></>,
    employees: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
    gross: <><path d="M3 7h18v12H3zM3 10h18"/><path d="M7 15h4"/></>,
    deductions: <><path d="M4 7h16v12H4zM7 4h10v3"/><path d="M8 13h8M12 10v6"/></>,
    net: <><path d="M3 6h18v13H3zM3 10h18"/><path d="M7 15h2M15 15h2"/></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">{paths[name]}</svg>;
}

function ExecutiveMetricCard({ label, value, helper, icon, tone = "blue", badge }: { label: string; value: string; helper: string; icon: PayrollDashboardIconName; tone?: PayrollDashboardTone; badge?: { label: string; className: string } }) {
  const classes = dashboardToneClasses[tone];
  return <article className="group relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-[0_16px_35px_-28px_rgba(15,23,42,.55)] transition duration-300 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-[0_20px_45px_-28px_rgba(21,62,144,.35)]">
    <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${classes.accent}`} />
    <span className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ring-1 ${classes.icon}`}><PayrollDashboardIcon name={icon}/></span>
    <p className="mt-5 text-[10px] font-bold uppercase tracking-[.17em] text-slate-400">{label}</p>
    {badge ? <span className={`mt-2 inline-flex rounded-full border px-3 py-1.5 text-sm font-bold ${badge.className}`}>{badge.label}</span> : <p className={`mt-2 break-words text-2xl font-bold tracking-tight ${classes.value}`}>{value}</p>}
    <p className="mt-2 text-xs leading-5 text-slate-500">{helper}</p>
  </article>;
}

function payrollStatusPresentation(status: PayrollRun["status"]) {
  if (status === "published") return { label: "Submitted", className: "border-emerald-200 bg-emerald-50 text-emerald-700", tone: "emerald" as const };
  if (status === "approved" || status === "locked") return { label: "Approved", className: "border-blue-200 bg-blue-50 text-[var(--kairo-primary)]", tone: "blue" as const };
  if (status === "under_review") return { label: "Processing", className: "border-amber-200 bg-amber-50 text-amber-700", tone: "amber" as const };
  return { label: "Generated", className: "border-slate-200 bg-slate-100 text-slate-700", tone: "slate" as const };
}

function payrollDateLabel(value: string) {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function FinanceDashboard({ data, onViewProcessing }: { data: PayrollData; onViewProcessing: () => void }) {
  const currentYear = useMemo(() => currentFinancialYear(), []);
  const years = useMemo(() => financialYearOptions((data.runs || []).map((run) => run.payroll_month), currentYear), [currentYear, data.runs]);
  const [selectedYear, setSelectedYear] = useState(currentYear.value);
  const runs = useMemo(() => (data.runs || []).filter((run) => isInFinancialYear(run.payroll_month, selectedYear)), [data.runs, selectedYear]);
  const latestRun = data.runs?.[0] || null;
  const latestBreakdown = useMemo(() => latestRun ? payrollRunBreakdown(latestRun) : null, [latestRun]);
  const totals = useMemo(() => runs.reduce((sum, run) => {
    const deductions = payrollRunBreakdown(run);
    return {
      processed: sum.processed + 1,
      net: sum.net + Number(run.net_payroll || 0),
      employeePf: sum.employeePf + deductions.employeePf,
      employerPf: sum.employerPf + deductions.employerPf,
      employerEps: sum.employerEps + deductions.employerEps,
      administrationCharges: sum.administrationCharges + deductions.administrationCharges,
      edliCharges: sum.edliCharges + deductions.edliCharges,
      edliAdministrationCharges: sum.edliAdministrationCharges + deductions.edliAdministrationCharges,
      totalPf: sum.totalPf + deductions.totalPf,
      professionalTax: sum.professionalTax + deductions.professionalTax,
      tds: sum.tds + deductions.tds,
    };
  }, { processed: 0, net: 0, employeePf: 0, employerPf: 0, employerEps: 0, administrationCharges: 0, edliCharges: 0, edliAdministrationCharges: 0, totalPf: 0, professionalTax: 0, tds: 0 }), [runs]);
  const latestStatus = latestRun ? payrollStatusPresentation(latestRun.status) : null;

  return <div className="space-y-8">
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 bg-gradient-to-r from-blue-50/80 via-white to-cyan-50/60 px-6 py-6">
        <div><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">Latest payroll snapshot</p><h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950">Recently Processed Payroll</h2><p className="mt-1 text-sm text-slate-500">Summary of the latest payroll processed.</p></div>
        <KairoButton type="button" className="!bg-[var(--kairo-primary)] !text-white hover:!bg-[var(--kairo-primary-hover)]" onClick={onViewProcessing}>View Payroll Processing</KairoButton>
      </div>
      {latestRun && latestBreakdown && latestStatus ? <div className="grid grid-cols-1 gap-4 p-6 sm:grid-cols-2 xl:grid-cols-4">
        <ExecutiveMetricCard label="Payroll Month" value={payrollMonthLabel(latestRun.payroll_month)} helper="Latest payroll period" icon="calendar" tone="blue"/>
        <ExecutiveMetricCard label="Status" value={latestStatus.label} helper="Current payroll lifecycle status" icon="status" tone={latestStatus.tone} badge={{ label: latestStatus.label, className: latestStatus.className }}/>
        <ExecutiveMetricCard label="Salary Processing Date" value={payrollDateLabel(latestRun.processing_date)} helper="Scheduled bank processing date" icon="processing-date" tone="cyan"/>
        <ExecutiveMetricCard label="Employees Processed" value={String(latestRun.employee_count)} helper="Employees included in this run" icon="employees" tone="violet"/>
        <ExecutiveMetricCard label="Net Payroll" value={money(latestRun.net_payroll)} helper="Total amount payable to employees" icon="net" tone="blue"/>
        <ExecutiveMetricCard label="Total PF Amount" value={money(latestBreakdown.totalPf)} helper="Employee PF, Employer PF, Employer EPS, Administration Charges, and EDLI Charges" icon="gross" tone="emerald"/>
        <ExecutiveMetricCard label="Total TDS Amount" value={money(latestBreakdown.tds)} helper="Tax deducted at source for this run" icon="deductions" tone="rose"/>
        <ExecutiveMetricCard label="Total Professional Tax Amount" value={money(latestBreakdown.professionalTax)} helper="Professional tax for this run" icon="deductions" tone="amber"/>
      </div> : <Empty text="No payroll has been processed yet." />}
    </Card>

    <Card>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-100 bg-gradient-to-r from-slate-50 via-white to-blue-50/60 px-6 py-6">
        <div><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">Executive performance</p><h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-950">Financial Year Performance</h2><p className="mt-1 text-sm text-slate-500">Consolidated payroll performance for the selected financial year.</p></div>
        <label className="w-48 text-sm font-bold text-slate-700">Financial Year<select value={selectedYear} onChange={(event) => setSelectedYear(event.target.value)} className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-medium outline-none focus:border-[var(--kairo-primary)] focus:ring-2 focus:ring-blue-100">{years.map((year) => <option key={year.value} value={year.value}>{year.label}</option>)}</select></label>
      </div>
      <div className="px-6 pt-6"><div className="inline-flex rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-bold text-[var(--kairo-primary)]">{selectedYear === currentYear.value ? "Current" : "Selected"} Financial Year · {financialYearFromValue(selectedYear)?.label || selectedYear}</div></div>
      <div className="grid grid-cols-1 gap-4 p-6 sm:grid-cols-2 xl:grid-cols-3">
        <ExecutiveMetricCard label="Payroll Runs" value={String(totals.processed)} helper="Payroll months processed" icon="calendar" tone="blue"/>
        <ExecutiveMetricCard label="Latest Payroll Period" value={runs[0] ? payrollMonthLabel(runs[0].payroll_month) : "—"} helper="Most recent payroll in this financial year" icon="calendar" tone="emerald"/>
        <ExecutiveMetricCard label="Net Payroll" value={money(totals.net)} helper="Financial-year employee payouts" icon="net" tone="blue"/>
        <ExecutiveMetricCard label="Total PF Amount" value={money(totals.totalPf)} helper="Employee PF, Employer PF, Employer EPS, Administration Charges, and EDLI Charges" icon="gross" tone="cyan"/>
        <ExecutiveMetricCard label="Total Professional Tax" value={money(totals.professionalTax)} helper="Financial-year professional tax" icon="deductions" tone="violet"/>
        <ExecutiveMetricCard label="Total TDS" value={money(totals.tds)} helper="Financial-year tax deducted at source" icon="deductions" tone="rose"/>
      </div>
    </Card>

    <Card>
      <div className="border-b border-slate-100 px-6 py-5"><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">Statutory overview</p><h3 className="mt-2 text-xl font-bold text-slate-950">Financial Year Contributions &amp; Taxes</h3><p className="mt-1 text-sm text-slate-500">Supporting statutory totals for {financialYearFromValue(selectedYear)?.label || selectedYear}.</p></div>
      <div className="grid grid-cols-1 gap-px bg-slate-200 sm:grid-cols-2 xl:grid-cols-8">
        {[["Employee PF", totals.employeePf, "text-cyan-700"], ["Employer PF", totals.employerPf, "text-violet-700"], ["Employer EPS", totals.employerEps, "text-indigo-700"], ["Admin Charges", totals.administrationCharges, "text-sky-700"], ["EDLI Charges", totals.edliCharges, "text-blue-700"], ["EDLI Admin", totals.edliAdministrationCharges, "text-slate-700"], ["Professional Tax", totals.professionalTax, "text-rose-700"], ["TDS", totals.tds, "text-amber-700"]].map(([label, value, colour]) => <div key={String(label)} className="bg-white px-6 py-5"><p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-400">{label}</p><p className={`mt-2 text-xl font-bold ${colour}`}>{money(Number(value))}</p></div>)}
      </div>
    </Card>
  </div>;
}

type SettingsDraft = Record<"period_start_day" | "period_end_day" | "conveyance_allowance" | "professional_tax_threshold" | "professional_tax_amount", string> & { distributionMethod: PayrollSettings["payslip_distribution_method"]; payslipProtection: boolean; ytdProtection: boolean; performanceProtection: boolean; passwordRule: PayrollSettings["payslip_password_rule"]; emailSubject: string; emailTemplate: string };
const settingsDraft = (value: PayrollSettings): SettingsDraft => ({ period_start_day: String(value.period_start_day), period_end_day: String(value.period_end_day), conveyance_allowance: String(value.conveyance_allowance), professional_tax_threshold: String(value.professional_tax_threshold), professional_tax_amount: String(value.professional_tax_amount), distributionMethod: value.payslip_distribution_method || "notify_and_attach", payslipProtection: value.payslip_password_protection !== false, ytdProtection: value.ytd_password_protection !== false, performanceProtection: value.performance_password_protection !== false, passwordRule: value.payslip_password_rule || "employee_code_dob", emailSubject: value.payslip_email_subject || "Salary Slip - {{Month}} {{Year}}", emailTemplate: value.payslip_email_template || "" });
type BankSettingsDraft = { customerId: string; bankAccountNumber: string; ifscCode: string; branchCode: string; currency: string };
function SecurityToggle({label,checked,onChange}:{label:string;checked:boolean;onChange:(checked:boolean)=>void}) {
  return <label className={`flex cursor-pointer items-center justify-between gap-4 rounded-2xl border p-4 text-sm font-bold transition ${checked?"border-[var(--kairo-primary)] bg-blue-50 text-[var(--kairo-primary)]":"border-slate-200 bg-slate-50 text-slate-600"}`}><span>{label}<span className="mt-1 block text-xs font-medium">{checked?"Enabled":"Disabled"}</span></span><input aria-label={label} type="checkbox" checked={checked} onChange={(event)=>onChange(event.target.checked)} className="h-5 w-5 accent-[var(--kairo-primary)]"/></label>;
}
function Settings({value,bankDetails,financeAccess,statutorySettings,employeeStatutorySettings,statutoryHistory,employees,onSave,onSaveEmployee,initialStatutoryEmployeeId}:{value:PayrollSettings;bankDetails?:CompanyPayrollBankDetails;financeAccess:boolean;statutorySettings:CompanyStatutorySettings[];employeeStatutorySettings:Array<EmployeeStatutorySettings & {id:string;effective_from:string;effective_to:string|null;employees?:Employee|Employee[]|null}>;statutoryHistory:Array<{id:string|number;setting_scope:string;effective_from:string|null;reason:string|null;changed_at:string}>;employees:Employee[];onSave:(p:Record<string,unknown>)=>Promise<boolean>;onSaveEmployee:(p:Record<string,unknown>)=>Promise<void>;initialStatutoryEmployeeId?:string}) {
  const [form,setForm]=useState<SettingsDraft>(()=>settingsDraft(value));
  const [bank,setBank]=useState<BankSettingsDraft>(()=>({ customerId: bankDetails?.payroll_bank_customer_id || "", bankAccountNumber: bankDetails?.payroll_bank_account_number || "", ifscCode: bankDetails?.payroll_bank_ifsc_code || "", branchCode: bankDetails?.payroll_bank_branch_code || "", currency: bankDetails?.payroll_bank_currency || "INR" }));
  const saveSettings = () => onSave({ action:"save_settings", periodStartDay:normalizePayrollNumber(form.period_start_day), periodEndDay:normalizePayrollNumber(form.period_end_day), conveyanceAllowance:normalizePayrollNumber(form.conveyance_allowance), professionalTaxThreshold:normalizePayrollNumber(form.professional_tax_threshold), professionalTaxAmount:normalizePayrollNumber(form.professional_tax_amount), payslipDistributionMethod:form.distributionMethod, payslipPasswordProtection:form.payslipProtection, ytdPasswordProtection:form.ytdProtection, performancePasswordProtection:form.performanceProtection, payslipPasswordRule:form.passwordRule, payslipEmailSubject:form.emailSubject, payslipEmailTemplate:form.emailTemplate });
  return <div className="space-y-5"><Card className="p-7"><h2 className="text-xl font-bold">Payroll Settings</h2><p className="mt-2 text-slate-500">Configure the payroll period and statutory defaults.</p><div className="mt-6 grid gap-4 md:grid-cols-3">{[["Period start day","period_start_day"],["Period end day","period_end_day"],["Conveyance allowance","conveyance_allowance"],["PT threshold","professional_tax_threshold"],["PT amount","professional_tax_amount"]].map(([label,key])=><label key={key} className="text-sm font-bold">{label}<input type="number" value={form[key as "period_start_day" | "period_end_day" | "conveyance_allowance" | "professional_tax_threshold" | "professional_tax_amount"]} onChange={e=>setForm({...form,[key]:e.target.value})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3" /></label>)}</div></Card>
  <Card className="p-7"><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">Secure employee delivery</p><h2 className="mt-2 text-xl font-bold">Payslip Distribution</h2><p className="mt-2 text-slate-500">Control secure email delivery immediately after payroll submission.</p><fieldset className="mt-6 grid gap-3 lg:grid-cols-3"><legend className="mb-3 text-sm font-bold">Distribution Method</legend>{[["notify_only","Notify employee by email only"],["protected_pdf_only","Send password-protected PDF only"],["notify_and_attach","Notify employee + Attach password-protected PDF"]].map(([key,label])=><label key={key} className={`flex cursor-pointer items-center gap-3 rounded-2xl border p-4 text-sm font-bold ${form.distributionMethod === key ? "border-[var(--kairo-primary)] bg-blue-50 text-[var(--kairo-primary)]" : "border-slate-200"}`}><input type="radio" checked={form.distributionMethod === key} onChange={()=>setForm({...form,distributionMethod:key as PayrollSettings["payslip_distribution_method"]})}/>{label}</label>)}</fieldset><label className="mt-5 block text-sm font-bold">Email Subject<input value={form.emailSubject} onChange={e=>setForm({...form,emailSubject:e.target.value})} className={fieldClass}/></label><label className="mt-5 block text-sm font-bold">Email Template<textarea value={form.emailTemplate} onChange={e=>setForm({...form,emailTemplate:e.target.value})} className={`${fieldClass} min-h-56 leading-6`}/><span className="mt-2 block text-xs font-medium text-slate-500">Variables: {"{{EmployeeName}} {{PayrollMonth}} {{CompanyName}} {{PortalUrl}} {{PasswordRuleDescription}}"}</span></label></Card>
  <Card className="p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">PDF Security</p><h2 className="mt-2 text-xl font-bold">Sensitive Employee Documents</h2><p className="mt-2 max-w-3xl text-slate-500">Apply one server-side password rule to portal downloads, historical documents, email attachments, YTD statements, and Performance reports.</p></div><span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">Finance Admin only</span></div><div className="mt-6 grid gap-4 lg:grid-cols-3"><SecurityToggle label="Password Protect Payslips" checked={form.payslipProtection} onChange={(checked)=>setForm({...form,payslipProtection:checked})}/><SecurityToggle label="Password Protect YTD Statements" checked={form.ytdProtection} onChange={(checked)=>setForm({...form,ytdProtection:checked})}/><SecurityToggle label="Password Protect Performance Reports" checked={form.performanceProtection} onChange={(checked)=>setForm({...form,performanceProtection:checked})}/></div><label className="mt-5 block max-w-xl text-sm font-bold">Password Rule<select value={form.passwordRule} onChange={e=>setForm({...form,passwordRule:e.target.value as PayrollSettings["payslip_password_rule"]})} className={fieldClass}><option value="employee_code_dob">Employee Code + DOB (DDMMYYYY)</option></select></label><div className="mt-5 rounded-2xl border border-blue-100 bg-gradient-to-r from-blue-50 to-cyan-50 p-5"><p className="text-xs font-bold uppercase tracking-wider text-[var(--kairo-primary)]">Example</p><p className="mt-2 text-sm text-slate-700">Employee Code: <strong>90001</strong> · DOB: <strong>18 June 1988</strong> · Result: <strong className="text-[var(--kairo-primary)]">9000118061988</strong></p><p className="mt-2 text-xs text-slate-500">Passwords are derived only when a document is generated. They are never stored or returned by an API.</p></div><KairoButton type="button" className="mt-6" onClick={()=>void saveSettings()}>Save PDF Security</KairoButton></Card>
  {financeAccess ? <Card className="p-7"><p className="text-xs font-bold uppercase tracking-[.18em] text-[var(--kairo-primary)]">Bank transfer configuration</p><h2 className="mt-2 text-xl font-bold">Payroll Bank Account</h2><p className="mt-2 text-slate-500">Bank-upload master data used only for Finance payroll transfer exports.</p><div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-5"><label className="text-sm font-bold">Debit Account Number<input value={bank.bankAccountNumber} onChange={(event)=>setBank({...bank,bankAccountNumber:event.target.value})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3" /></label><label className="text-sm font-bold">Branch Code<input value={bank.branchCode} onChange={(event)=>setBank({...bank,branchCode:event.target.value})} inputMode="text" className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3" /></label><label className="text-sm font-bold">Customer ID<input value={bank.customerId} onChange={(event)=>setBank({...bank,customerId:event.target.value})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3" /></label><label className="text-sm font-bold">Debit IFSC<input value={bank.ifscCode} onChange={(event)=>setBank({...bank,ifscCode:event.target.value.toUpperCase()})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 uppercase" /></label><label className="text-sm font-bold">Currency<input value={bank.currency} maxLength={3} onChange={(event)=>setBank({...bank,currency:event.target.value.toUpperCase()})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 uppercase" /></label></div><KairoButton type="button" className="mt-6" onClick={()=>onSave({action:"save_payroll_bank_settings",customerId:bank.customerId,bankAccountNumber:bank.bankAccountNumber,ifscCode:bank.ifscCode,branchCode:bank.branchCode,currency:bank.currency})}>Save Bank Account</KairoButton></Card> : null}
  <StatutoryContributionsSettings settings={statutorySettings} employeeSettings={employeeStatutorySettings} history={statutoryHistory} employees={employees} onSave={onSave} onSaveEmployee={onSaveEmployee} initialEmployeeId={initialStatutoryEmployeeId}/></div>;
}

type EntryDraft = Record<ManualPayrollField, string> & { notes: string };
const entryDraft = (entry: PayrollEntry): EntryDraft => ({ bonus:String(entry.bonus),leaveEncashment:String(entry.leave_encashment),lopDeduction:String(entry.lop_deduction),previousMonthAdjustment:String(entry.previous_month_adjustment),tds:String(entry.tds),notes:entry.manual_notes||"" });
function EntryDialog({entry,onClose,onSave}:{entry:PayrollEntry;onClose:()=>void;onSave:(p:Record<string,unknown>)=>Promise<void>}) {
  const [form,setForm]=useState<EntryDraft>(()=>entryDraft(entry)); const [busy,setBusy]=useState(false);
  async function save() { if (busy) return; setBusy(true); try { await onSave({action:"update_entry",entryId:entry.id,bonus:normalizePayrollNumber(form.bonus),leaveEncashment:normalizePayrollNumber(form.leaveEncashment),lopDeduction:normalizePayrollNumber(form.lopDeduction),previousMonthAdjustment:normalizePayrollNumber(form.previousMonthAdjustment),tds:normalizePayrollNumber(form.tds),notes:form.notes}); } finally { setBusy(false); } }
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-5"><div aria-busy={busy} className={`relative max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl bg-white p-7 shadow-2xl transition ${busy ? "pointer-events-none select-none grayscale opacity-60" : ""}`}><div className="flex justify-between"><div><h2 className="text-2xl font-bold">Payroll Breakdown</h2><p className="mt-1 text-slate-500">{entry.employee_name} · Recommended LOP {money(entry.lop_recommended)}</p></div><button disabled={busy} onClick={onClose} className="h-10 w-10 rounded-xl bg-slate-100 text-xl">×</button></div><div className="mt-6 grid gap-4 md:grid-cols-2">{MANUAL_PAYROLL_FIELDS.map(({key,label})=>{ const component = key === "bonus" || key === "tds" ? key : null; const sources = (entry.recurring_adjustment_snapshot || []).filter((item) => item.component === component); const overridden = (entry.manual_override_fields || []).includes(key === "previousMonthAdjustment" ? "previous_month_adjustment" : key === "leaveEncashment" ? "leave_encashment" : key === "lopDeduction" ? "lop_deduction" : key); return <label key={key} className="text-sm font-bold">{label}<input disabled={busy} type="number" value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3" />{sources.length ? <span className="mt-2 block rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-medium text-[var(--kairo-primary)]">Source: Recurring Adjustment{overridden ? " · Month-specific override" : ""}<br/>Period: {sources.map((item) => `${payrollMonthLabel(item.from_month)} – ${item.to_month ? payrollMonthLabel(item.to_month) : "Until disabled"}`).join(", ")}</span> : null}</label>; })}</div><textarea disabled={busy} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})} placeholder="Adjustment notes" className="mt-4 min-h-24 w-full rounded-xl border border-slate-300 p-4"/><div className="mt-6 flex justify-end gap-3"><KairoButton type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</KairoButton><KairoButton type="button" disabled={busy} onClick={()=>void save()}>{busy ? "Recalculating..." : "Recalculate & Save"}</KairoButton></div>{busy ? <div className="absolute inset-0 flex items-center justify-center bg-slate-200/45"><span className="rounded-full bg-slate-800 px-5 py-2 text-sm font-bold text-white shadow-lg">Recalculating payroll…</span></div> : null}</div></div>;
}
