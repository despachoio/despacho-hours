"use client";

import { useState, type ReactNode } from "react";

type PolicySection = {
  id: string;
  eyebrow: string;
  title: string;
  summary: string;
  tone: "blue" | "emerald" | "violet" | "amber" | "rose" | "cyan";
  content: ReactNode;
};

const toneClasses = {
  blue: "from-[var(--kairo-primary)] to-blue-500 bg-blue-50 text-[var(--kairo-primary)] border-blue-100",
  emerald: "from-emerald-600 to-teal-400 bg-emerald-50 text-emerald-800 border-emerald-100",
  violet: "from-violet-600 to-fuchsia-400 bg-violet-50 text-violet-800 border-violet-100",
  amber: "from-amber-500 to-orange-400 bg-amber-50 text-amber-800 border-amber-100",
  rose: "from-rose-600 to-pink-400 bg-rose-50 text-rose-800 border-rose-100",
  cyan: "from-cyan-600 to-sky-400 bg-cyan-50 text-cyan-800 border-cyan-100",
} as const;

function PolicyIcon({ name }: { name: "shield" | "calendar" | "wallet" | "calculator" | "flow" }) {
  const paths: Record<typeof name, ReactNode> = {
    shield: <><path d="M12 3 5 6v5c0 4.5 2.8 7.8 7 10 4.2-2.2 7-5.5 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
    wallet: <><path d="M4 6h14a2 2 0 0 1 2 2v11H4a2 2 0 0 1-2-2V7a3 3 0 0 1 3-3h12"/><path d="M15 12h5v4h-5a2 2 0 0 1 0-4Z"/></>,
    calculator: <><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h4"/></>,
    flow: <><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M9 6h5a4 4 0 0 1 4 4v5M15 18H9a3 3 0 0 1-3-3V9"/></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">{paths[name]}</svg>;
}

function BulletList({ children }: { children: ReactNode }) {
  return <ul className="space-y-2 text-sm leading-6 text-slate-600">{children}</ul>;
}

function Bullet({ children }: { children: ReactNode }) {
  return <li className="flex gap-3"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--kairo-primary)]"/><span>{children}</span></li>;
}

function RuleCard({ title, value, detail }: { title: string; value?: string; detail: string }) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_12px_30px_-26px_rgba(15,23,42,.5)]"><p className="text-xs font-bold uppercase tracking-[.14em] text-slate-400">{title}</p>{value ? <p className="mt-2 text-xl font-bold text-[var(--kairo-primary)]">{value}</p> : null}<p className="mt-2 text-sm leading-6 text-slate-600">{detail}</p></div>;
}

const sections: PolicySection[] = [
  {
    id: "governance",
    eyebrow: "Governance & confidentiality",
    title: "Payroll Access and Records",
    summary: "Payroll administration is restricted, auditable, and separated from employee self-service.",
    tone: "blue",
    content: <BulletList><Bullet>Finance Admin controls salary structures, payroll processing, recurring adjustments, payroll reports, and payroll settings.</Bullet><Bullet>Employees can access only their own published salary slips, payroll history, YTD statements, and this policy.</Bullet><Bullet>Payroll mutations are recorded in the payroll audit log with the acting user, role, timestamp, and before/after values where applicable.</Bullet><Bullet>Published payroll is treated as an immutable payroll-month snapshot.</Bullet></BulletList>,
  },
  {
    id: "period",
    eyebrow: "Payroll calendar",
    title: "Processing Period and Financial Year",
    summary: "Payroll periods and reports follow the configured company cycle and Indian financial year.",
    tone: "cyan",
    content: <div className="grid gap-3 sm:grid-cols-2"><RuleCard title="Default payroll period" value="26th – 25th" detail="The default payroll period starts on the 26th of the previous month and ends on the 25th of the payroll month. Finance settings may define the configured start and end days."/><RuleCard title="Financial year" value="April – March" detail="Payroll history, reporting, salary slips, and YTD statements follow the selected Indian financial year."/></div>,
  },
  {
    id: "structure",
    eyebrow: "Compensation foundation",
    title: "Salary Structure Policy",
    summary: "Every payroll calculation uses the salary structure effective for that payroll month.",
    tone: "violet",
    content: <BulletList><Bullet>Salary structures are effective-dated and version controlled; only one structure may begin for an employee on the same effective date.</Bullet><Bullet>Basic Pay defaults to 50% of gross salary. For gross salary up to ₹16,800, Basic Pay defaults to ₹15,000.</Bullet><Bullet>HRA defaults to 40% of Basic Pay when gross salary is above ₹16,800; otherwise it defaults to zero.</Bullet><Bullet>Conveyance Allowance follows the configured payroll value, with ₹1,600 as the system default.</Bullet><Bullet>Other Allowance is the balancing component: Gross Salary − Basic Pay − HRA − Conveyance Allowance.</Bullet><Bullet>Editing a salary structure never rewrites payroll snapshots that have already been generated.</Bullet></BulletList>,
  },
  {
    id: "calculation",
    eyebrow: "Earnings & deductions",
    title: "Payroll Calculation Rules",
    summary: "Gross pay, statutory amounts, adjustments, and net salary use consistent payroll formulas.",
    tone: "emerald",
    content: <div className="grid gap-3 sm:grid-cols-2"><RuleCard title="Gross Pay" detail="Gross Salary + Bonus + Leave Encashment."/><RuleCard title="Total Deductions" detail="Employee PF + Professional Tax + LOP + Adjustment + TDS."/><RuleCard title="Net Salary" detail="Gross Pay − Total Deductions, with the result never falling below zero."/><RuleCard title="EPF wages" detail="The lower of eligible PF salary and the effective statutory ceiling. The EPF ceiling is ₹25,000 from 17 September 2026; historical payroll retains its original settings snapshot."/><RuleCard title="Employee PF" detail="12% of EPF wages by default, rounded to the nearest rupee. The effective rate is configurable."/><RuleCard title="Employer EPS and PF" detail="For a verified EPS member, standard EPS is 8.33% of EPS wages up to the effective ₹25,000 ceiling from 17 September 2026. Employer PF is the total 12% employer contribution less EPS."/><RuleCard title="EPS verification" detail="EPS membership is recorded as Eligible, Not Eligible, or Unverified. Kairo highlights EPF-only members requiring review under the amended September 2026 membership rule without changing their status automatically."/><RuleCard title="PF Administration Charges" detail="0.5% of total establishment EPF wages, subject to the effective monthly minimum."/><RuleCard title="EDLI Charges" detail="0.5% of EDLI wages up to the effective ₹25,000 ceiling from 17 September 2026; it is never an employee deduction."/><RuleCard title="Total PF Amount" detail="Employee PF + Employer PF + Employer EPS + Administration Charges + EDLI Charges."/><RuleCard title="Professional Tax" detail="Applied using the threshold and amount configured in Payroll Settings. The system defaults are ₹25,000 and ₹200."/><RuleCard title="LOP" detail="Recommended LOP is Gross Salary ÷ payroll-period days × approved LOP days. Finance confirms the deduction during payroll processing."/></div>,
  },
  {
    id: "gratuity",
    eyebrow: "Long-service benefit",
    title: "Gratuity Policy",
    summary: "Eligibility and indicative gratuity values follow service tenure, the applicable salary basis, and statutory limits.",
    tone: "amber",
    content: <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2"><RuleCard title="Regular-service eligibility" value="5 years" detail="A regular employee ordinarily becomes eligible after completing five years of continuous service when employment ends through superannuation, retirement, resignation, or another qualifying separation."/><RuleCard title="Death or disablement" value="No five-year minimum" detail="The five-year continuous-service requirement does not apply where employment ends because of death or disablement, subject to the applicable law and settlement review."/><RuleCard title="Fixed-term employment" value="1 year" detail="A fixed-term employee may qualify after completing the statutory service period applicable to the fixed-term contract. Employment classification and contract terms are verified at settlement."/><RuleCard title="Statutory ceiling" value="₹20,00,000" detail="The estimate is capped at the statutory ceiling currently configured in Kairo. The law and ceiling in force on the settlement date will govern the final amount."/></div><div className="rounded-2xl border border-amber-200 bg-amber-50 p-4"><p className="text-xs font-bold uppercase tracking-[.14em] text-amber-800">Indicative calculation</p><p className="mt-2 text-lg font-bold text-[var(--kairo-primary)]">(Basic salary × 15 ÷ 26) × counted service years</p><p className="mt-2 text-sm leading-6 text-slate-600">Kairo uses the applicable salary basis from the employee&apos;s current effective salary structure and statutory wage rules. Every completed year is counted; a remaining service period exceeding six months is counted as one additional year.</p></div><BulletList><Bullet>The amount shown in My Payroll is an informational estimate, not a guaranteed settlement or an accounting entry.</Bullet><Bullet>Exactly six additional months does not count as another service year; the remaining period must exceed six months.</Bullet><Bullet>Final eligibility and payment depend on continuous service, employment classification, the reason and date of separation, applicable wage components, and the law in force at settlement.</Bullet><Bullet>Independent-contractor records are not presented as regular-employee gratuity entitlements; the relevant contract, classification, and applicable law determine any separation benefit.</Bullet></BulletList></div>,
  },
  {
    id: "processing",
    eyebrow: "Controlled month end",
    title: "Payroll Processing and Adjustments",
    summary: "Payroll progresses through controlled stages and preserves approved month-specific decisions.",
    tone: "rose",
    content: <BulletList><Bullet>Payroll is generated from the applicable salary structure, approved leave/LOP records, recurring adjustments, and month-specific inputs.</Bullet><Bullet>Finance may edit Bonus, Leave Encashment, LOP, Adjustment, and TDS only while payroll remains generated or under review.</Bullet><Bullet>Recurring Bonus and TDS rules apply only within their enabled effective period. A month-specific override is preserved if that month is reprocessed.</Bullet><Bullet>Lifecycle: Generated → Approved → Submitted. Submitted payroll is published to employee self-service and is no longer editable.</Bullet><Bullet>Bank-transfer export is available only after payroll approval and uses the configured payroll bank account and employee bank details.</Bullet></BulletList>,
  },
];

const sectionIcons: Record<string, Parameters<typeof PolicyIcon>[0]["name"]> = { governance: "shield", period: "calendar", structure: "wallet", calculation: "calculator", gratuity: "wallet", processing: "flow" };

export default function PayrollPolicy() {
  const [openSections, setOpenSections] = useState(() => new Set(["governance"]));

  function toggle(id: string) {
    setOpenSections((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return <div className="space-y-6">
    <section className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-[#0F172A] via-[#172554] to-[var(--kairo-primary)] px-7 py-8 text-white shadow-xl"><div className="absolute -right-10 -top-20 h-64 w-64 rounded-full bg-cyan-400/15 blur-3xl"/><div className="relative max-w-3xl"><p className="text-xs font-bold uppercase tracking-[.22em] text-cyan-200">Payroll knowledge centre</p><h2 className="mt-3 text-3xl font-bold tracking-tight">Payroll Policy</h2><p className="mt-3 text-sm leading-7 text-blue-100">A clear guide to payroll periods, salary calculations, statutory deductions, gratuity, processing controls, and employee access.</p><div className="mt-5 flex flex-wrap gap-2"><span className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold">Visible to everyone</span><span className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold">April–March financial year</span><span className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold">Last reviewed November 2026</span></div></div></section>
    <div className="grid gap-4 xl:grid-cols-2">{sections.map((section) => { const open = openSections.has(section.id); const tone = toneClasses[section.tone]; return <section key={section.id} className={`relative overflow-hidden rounded-3xl border bg-white shadow-[0_18px_45px_-34px_rgba(15,23,42,.4)] ${tone.split(" ").at(-1)}`}><div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${tone.split(" ").slice(0, 2).join(" ")}`}/><button type="button" aria-expanded={open} aria-controls={`payroll-policy-${section.id}`} onClick={() => toggle(section.id)} className="flex w-full items-start justify-between gap-4 p-6 text-left transition hover:bg-slate-50/70"><div className="flex min-w-0 gap-4"><span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${tone.split(" ").slice(2, 4).join(" ")}`}><PolicyIcon name={sectionIcons[section.id]}/></span><span><span className="block text-[10px] font-bold uppercase tracking-[.18em] text-slate-400">{section.eyebrow}</span><span className="mt-2 block text-xl font-bold text-slate-950">{section.title}</span><span className="mt-2 block text-sm leading-6 text-slate-500">{section.summary}</span></span></div><span className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-lg font-bold text-slate-500 transition ${open ? "rotate-180" : ""}`}>⌄</span></button>{open ? <div id={`payroll-policy-${section.id}`} className="border-t border-slate-100 bg-slate-50/45 p-6">{section.content}</div> : null}</section>; })}</div>
    <section className="rounded-2xl border border-slate-200 bg-white px-6 py-5 text-sm leading-6 text-slate-500"><strong className="text-slate-800">Policy administration:</strong> Payroll calculations follow approved salary structures and payroll settings recorded in Kairo. Any formally approved policy amendment must be configured by Finance Admin before it affects payroll processing.</section>
  </div>;
}
