import { calculateStatutoryContributions, DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, DEFAULT_STATUTORY_SETTINGS } from "./statutory";

export type PayrollCalculationInput = {
  grossSalary: number;
  basicPay?: number;
  hra?: number;
  conveyanceAllowance?: number;
  otherAllowance?: number;
  epfSalary?: number;
  employeePf?: number;
  employerPf?: number;
  employerEps?: number;
  bonus?: number;
  leaveEncashment?: number;
  lopDays?: number;
  periodDays?: number;
  confirmedLopDeduction?: number | null;
  previousMonthAdjustment?: number;
  tds?: number;
  professionalTaxThreshold?: number;
  professionalTaxAmount?: number;
  pfWageCeiling?: number;
};

export const PF_WAGE_CEILING_CHANGE_DATE = "2026-09-17";
export const LEGACY_PF_WAGE_CEILING = 15_000;
export const CURRENT_PF_WAGE_CEILING = 25_000;

const money = (value: number) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const safe = (value: number | undefined) => Math.max(Number(value || 0), 0);

export function pfWageCeilingForDate(effectiveDate?: string) {
  return effectiveDate && effectiveDate >= PF_WAGE_CEILING_CHANGE_DATE
    ? CURRENT_PF_WAGE_CEILING
    : LEGACY_PF_WAGE_CEILING;
}

export function calculateProvidentFund(
  basicPay: number,
  effectiveDate?: string,
) {
  const wageCeiling = pfWageCeilingForDate(effectiveDate);
  const statutory = calculateStatutoryContributions({
    eligiblePfSalary: safe(basicPay),
    companyStatutorySettings: { ...DEFAULT_STATUTORY_SETTINGS, epf_wage_ceiling: wageCeiling, eps_calculation_mode: "filing_specific", filing_override_reason: "Legacy salary-structure estimate" },
    employeeStatutorySettings: { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, eps_membership_status: "eligible", pension_higher_wages: "not_applicable", eps_wage_treatment: "filing_specific", override_reason: "Legacy salary-structure estimate" },
    payrollPeriod: effectiveDate || "1970-01-01",
  });
  const epfSalary = statutory.epfWages;
  const employeePf = statutory.employeePfContribution;
  const employerEps = statutory.employerEpsContribution;
  const employerPf = statutory.employerPfContribution;

  return { wageCeiling, epfSalary, employeePf, employerPf, employerEps };
}

export function calculatePayroll(input: PayrollCalculationInput) {
  const grossSalary = safe(input.grossSalary);
  const basicPay = money(input.basicPay == null ? (grossSalary <= 16_800 ? 15_000 : grossSalary * 0.5) : input.basicPay);
  const hra = money(input.hra == null ? (grossSalary <= 16_800 ? 0 : basicPay * 0.4) : input.hra);
  const conveyanceAllowance = money(safe(input.conveyanceAllowance ?? 1_600));
  const otherAllowance = money(input.otherAllowance == null ? grossSalary - basicPay - hra - conveyanceAllowance : input.otherAllowance);
  const pfWageCeiling = safe(
    input.pfWageCeiling ?? LEGACY_PF_WAGE_CEILING,
  );
  const statutory = calculateStatutoryContributions({ eligiblePfSalary: basicPay, companyStatutorySettings: { ...DEFAULT_STATUTORY_SETTINGS, epf_wage_ceiling: pfWageCeiling, eps_calculation_mode: "filing_specific", filing_override_reason: "Payroll calculation compatibility" }, employeeStatutorySettings: { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, eps_membership_status: "eligible", pension_higher_wages: "not_applicable", eps_wage_treatment: "filing_specific", override_reason: "Payroll calculation compatibility" }, payrollPeriod: "1970-01-01" });
  const epfSalary = money(input.epfSalary == null ? statutory.epfWages : input.epfSalary);
  const employeePf = money(input.employeePf == null ? statutory.employeePfContribution : input.employeePf);
  const employerEps = money(input.employerEps == null ? statutory.employerEpsContribution : input.employerEps);
  const employerPf = money(input.employerPf == null ? employeePf - employerEps : input.employerPf);
  const employerTotalContribution = money(employerPf + employerEps);
  const bonus = money(safe(input.bonus));
  const leaveEncashment = money(safe(input.leaveEncashment));
  const lopDays = safe(input.lopDays);
  const periodDays = Math.max(Number(input.periodDays || 30), 1);
  const lopRecommended = money((grossSalary / periodDays) * lopDays);
  const lopDeduction = money(input.confirmedLopDeduction == null ? lopRecommended : safe(input.confirmedLopDeduction));
  const previousMonthAdjustment = money(Number(input.previousMonthAdjustment || 0));
  const tds = money(safe(input.tds));
  const totalEarnings = money(grossSalary + bonus + leaveEncashment);
  const beforeProfessionalTax = money(totalEarnings - employeePf - lopDeduction - previousMonthAdjustment - tds);
  const professionalTax = beforeProfessionalTax >= Number(input.professionalTaxThreshold ?? 25_000)
    ? money(Number(input.professionalTaxAmount ?? 200))
    : 0;
  const totalDeductions = money(employeePf + professionalTax + lopDeduction + previousMonthAdjustment + tds);
  const netSalary = money(Math.max(totalEarnings - totalDeductions, 0));

  return { grossSalary, basicPay, hra, conveyanceAllowance, otherAllowance, bonus, leaveEncashment, epfSalary, employeePf, employerPf, employerEps, employerTotalContribution, professionalTax, lopDays, lopRecommended, lopDeduction, previousMonthAdjustment, tds, totalEarnings, totalDeductions, netSalary };
}

export function payrollPeriod(payrollMonth: string, startDay = 26, endDay = 25) {
  const month = new Date(`${payrollMonth.slice(0, 7)}-01T00:00:00Z`);
  const start = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() - 1, startDay));
  const end = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), endDay));
  const iso = (value: Date) => value.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end), days: Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1 };
}
