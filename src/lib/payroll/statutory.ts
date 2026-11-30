export type EpsMembershipStatus = "eligible" | "not_eligible" | "unverified";
export type EpsCalculationMode = "standard" | "filing_specific" | "approved_higher_wage";
export type HigherWagePensionStatus = "not_applicable" | "approved" | "pending_verification";

export type CompanyStatutorySettings = {
  id?: string;
  effective_from: string;
  effective_to?: string | null;
  epf_enabled: boolean;
  employee_pf_rate: number;
  employer_pf_rate: number;
  epf_wage_ceiling: number;
  apply_epf_wage_ceiling: boolean;
  epf_wage_basis: "eligible_pf_salary";
  rounding_method: "nearest_rupee";
  eps_enabled: boolean;
  eps_contribution_rate: number;
  standard_eps_wage_ceiling: number;
  higher_wage_eps_support: boolean;
  additional_pohw_rate: number;
  require_eps_verification: boolean;
  eps_calculation_mode: EpsCalculationMode;
  edli_enabled: boolean;
  edli_exempted_establishment: boolean;
  standard_edli_wage_ceiling: number;
  edli_wage_mode: "capped" | "filing_specific";
  employer_edli_rate: number;
  epf_administration_rate: number;
  epf_administration_minimum: number;
  edli_administration_rate: number;
  filing_override_reason?: string | null;
};

export type EmployeeStatutorySettings = {
  id?: string;
  employee_id?: string;
  effective_from?: string;
  effective_to?: string | null;
  epf_applicable: boolean;
  eps_membership_status: EpsMembershipStatus;
  pension_higher_wages: HigherWagePensionStatus;
  epf_wage_override: number | null;
  eps_wage_treatment: "standard" | "approved_higher_wage" | "filing_specific";
  override_reason?: string | null;
  verification_source?: string | null;
  verified_on?: string | null;
  verified_by?: string | null;
};

export type StatutoryCalculationInput = {
  eligiblePfSalary: number;
  employeeStatutorySettings: EmployeeStatutorySettings;
  companyStatutorySettings: CompanyStatutorySettings;
  payrollPeriod: string;
  ncpDays?: number;
};

export type StatutoryContributionResult = {
  epfWages: number;
  epsWages: number;
  edliWages: number;
  employeePfContribution: number;
  dueEmployerPfContribution: number;
  employerEpsContribution: number;
  employerPfContribution: number;
  employerEdliContribution: number;
  totalEmployerStatutoryCost: number;
  ncpDays: number;
  validationWarnings: string[];
  validationErrors: string[];
};

export const DEFAULT_STATUTORY_SETTINGS: CompanyStatutorySettings = {
  effective_from: "2026-09-17",
  effective_to: null,
  epf_enabled: true,
  employee_pf_rate: 12,
  employer_pf_rate: 12,
  epf_wage_ceiling: 25_000,
  apply_epf_wage_ceiling: true,
  epf_wage_basis: "eligible_pf_salary",
  rounding_method: "nearest_rupee",
  eps_enabled: true,
  eps_contribution_rate: 8.33,
  standard_eps_wage_ceiling: 25_000,
  higher_wage_eps_support: false,
  additional_pohw_rate: 1.16,
  require_eps_verification: true,
  eps_calculation_mode: "standard",
  edli_enabled: true,
  edli_exempted_establishment: false,
  standard_edli_wage_ceiling: 25_000,
  edli_wage_mode: "capped",
  employer_edli_rate: 0.5,
  epf_administration_rate: 0.5,
  epf_administration_minimum: 500,
  edli_administration_rate: 0,
  filing_override_reason: null,
};

export const DEFAULT_EMPLOYEE_STATUTORY_SETTINGS: EmployeeStatutorySettings = {
  epf_applicable: true,
  eps_membership_status: "unverified",
  pension_higher_wages: "pending_verification",
  epf_wage_override: null,
  eps_wage_treatment: "standard",
  override_reason: null,
  verification_source: null,
  verified_on: null,
  verified_by: null,
};

const finiteNonNegative = (value: number) => Number.isFinite(value) && value >= 0;
const contribution = (wages: number, percentage: number) => Math.round((wages * percentage) / 100 + Number.EPSILON);

export function resolveEffectiveSetting<T extends { effective_from: string; effective_to?: string | null }>(rows: T[], payrollPeriod: string) {
  return [...rows]
    .filter((row) => row.effective_from <= payrollPeriod && (!row.effective_to || row.effective_to >= payrollPeriod))
    .sort((left, right) => right.effective_from.localeCompare(left.effective_from))[0] || null;
}

export function calculateStatutoryContributions(input: StatutoryCalculationInput): StatutoryContributionResult {
  const company = input.companyStatutorySettings;
  const employee = input.employeeStatutorySettings;
  const validationWarnings: string[] = [];
  const validationErrors: string[] = [];
  const eligiblePfSalary = Number(input.eligiblePfSalary);
  const ncpDays = Number(input.ncpDays || 0);

  if (!finiteNonNegative(eligiblePfSalary)) validationErrors.push("Eligible PF salary must be a non-negative amount.");
  if (!Number.isInteger(ncpDays) || ncpDays < 0 || ncpDays > 31) validationErrors.push("NCP days must be a whole number between 0 and 31.");
  for (const [label, value] of [["Employee PF", company.employee_pf_rate], ["Employer PF", company.employer_pf_rate], ["EPS", company.eps_contribution_rate], ["EDLI", company.employer_edli_rate], ["EPF administration", company.epf_administration_rate], ["EDLI administration", company.edli_administration_rate]] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 100) validationErrors.push(`${label} contribution rate must be between 0% and 100%.`);
  }
  if (!finiteNonNegative(company.epf_administration_minimum)) validationErrors.push("EPF administration minimum must be a non-negative amount.");
  for (const [label, value] of [["EPF", company.epf_wage_ceiling], ["EPS", company.standard_eps_wage_ceiling], ["EDLI", company.standard_edli_wage_ceiling]] as const) {
    if (!finiteNonNegative(value)) validationErrors.push(`${label} wage ceiling must be a non-negative amount.`);
  }

  if (!company.epf_enabled || !employee.epf_applicable) {
    return { epfWages: 0, epsWages: 0, edliWages: 0, employeePfContribution: 0, dueEmployerPfContribution: 0, employerEpsContribution: 0, employerPfContribution: 0, employerEdliContribution: 0, totalEmployerStatutoryCost: 0, ncpDays, validationWarnings, validationErrors };
  }

  const approvedEmployeeCeiling = employee.epf_wage_override;
  if (approvedEmployeeCeiling != null && (!finiteNonNegative(approvedEmployeeCeiling) || !employee.override_reason?.trim())) {
    validationErrors.push("A custom EPF wage ceiling requires a valid amount and an authorization reason.");
  }
  const configuredCeiling = approvedEmployeeCeiling ?? company.epf_wage_ceiling;
  const epfWages = Math.round(Math.max(0, company.apply_epf_wage_ceiling ? Math.min(eligiblePfSalary, configuredCeiling) : eligiblePfSalary));
  const employeePfContribution = contribution(epfWages, company.employee_pf_rate);
  const dueEmployerPfContribution = contribution(epfWages, company.employer_pf_rate);

  let epsWages = 0;
  let employerEpsContribution = 0;
  if (company.eps_enabled) {
    if (employee.eps_membership_status === "unverified") {
      const message = "EPS membership is unverified; EPS was not inferred from salary or joining date.";
      validationWarnings.push(message);
      if (company.require_eps_verification) validationErrors.push(message);
    } else if (employee.eps_membership_status === "eligible") {
      const treatment = employee.eps_wage_treatment === "standard" ? company.eps_calculation_mode : employee.eps_wage_treatment;
      if (treatment === "standard") {
        epsWages = Math.min(epfWages, Math.round(company.standard_eps_wage_ceiling));
      } else if (treatment === "filing_specific") {
        if (!employee.override_reason?.trim() && !company.filing_override_reason?.trim()) validationErrors.push("Filing-specific EPS treatment requires an administrator authorization reason.");
        epsWages = epfWages;
      } else if (treatment === "approved_higher_wage") {
        if (!company.higher_wage_eps_support || employee.pension_higher_wages !== "approved") {
          validationErrors.push("Higher-wage EPS treatment is not approved for this employee and company configuration.");
        } else {
          epsWages = epfWages;
          validationWarnings.push("The configured 1.16% POHW rate is not automatically deducted; apply it only through the separately approved filing process.");
        }
      }
      employerEpsContribution = contribution(epsWages, company.eps_contribution_rate);
    }
  }

  if (employerEpsContribution > dueEmployerPfContribution) {
    validationErrors.push("Employer EPS exceeds the due employer PF contribution.");
  }
  const employerPfContribution = Math.max(0, dueEmployerPfContribution - employerEpsContribution);

  let edliWages = 0;
  let employerEdliContribution = 0;
  if (company.edli_enabled && !company.edli_exempted_establishment) {
    if (company.edli_wage_mode === "filing_specific") {
      if (!company.filing_override_reason?.trim()) validationErrors.push("Filing-specific EDLI treatment requires an administrator authorization reason.");
      edliWages = epfWages;
    } else {
      edliWages = Math.min(epfWages, Math.round(company.standard_edli_wage_ceiling));
    }
    employerEdliContribution = contribution(edliWages, company.employer_edli_rate);
  }

  return {
    epfWages,
    epsWages,
    edliWages,
    employeePfContribution,
    dueEmployerPfContribution,
    employerEpsContribution,
    employerPfContribution,
    employerEdliContribution,
    totalEmployerStatutoryCost: employerPfContribution + employerEpsContribution + employerEdliContribution,
    ncpDays,
    validationWarnings,
    validationErrors,
  };
}

export type EcrRow = {
  uan: string;
  memberName: string;
  grossWages: number;
  statutory: StatutoryContributionResult;
  refundOfAdvances?: number;
};

export function validateUan(value: string) {
  return /^\d{12}$/.test(String(value || "").trim());
}

export function buildEcrText(rows: EcrRow[]) {
  const lines = rows.map((row, index) => {
    const errors = [...row.statutory.validationErrors];
    if (!validateUan(row.uan)) errors.push("UAN must contain exactly 12 digits.");
    if (!row.memberName.trim()) errors.push("Member name is required.");
    if (row.statutory.employerPfContribution + row.statutory.employerEpsContribution !== row.statutory.dueEmployerPfContribution) errors.push("Employer PF and EPS do not balance to the due employer contribution.");
    if (errors.length) throw new Error(`ECR row ${index + 1}: ${errors.join(" ")}`);
    return [
      String(row.uan).trim(),
      row.memberName.trim(),
      Math.round(row.grossWages),
      row.statutory.epfWages,
      row.statutory.epsWages,
      row.statutory.edliWages,
      row.statutory.employeePfContribution,
      row.statutory.employerEpsContribution,
      row.statutory.employerPfContribution,
      row.statutory.ncpDays,
      Math.round(row.refundOfAdvances || 0),
    ].join("#~#");
  });
  return lines.join("\n");
}
