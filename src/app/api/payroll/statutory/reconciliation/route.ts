import * as XLSX from "xlsx";
import { financePayrollOnly, payrollActor } from "@/lib/payroll/server";
import { calculateStatutoryContributions } from "@/lib/payroll/statutory";
import { employeeStatutoryOrDefault, loadCompanyStatutorySettings, loadEmployeeStatutorySettings } from "@/lib/payroll/statutoryPersistence";

const REQUIRED_HEADERS = ["UAN", "Member Name", "Gross Wages", "EPF Wages", "EPS Wages", "EDLI Wages", "Employee EPF", "Employer EPS", "Employer EPF", "NCP Days"] as const;
type ReferenceRow = Record<(typeof REQUIRED_HEADERS)[number], string | number | null> & { "Refund of Advances"?: string | number | null };
const whole = (value: unknown) => Math.round(Number(value || 0));

export async function POST(request: Request) {
  try {
    const actor = await payrollActor(request);
    financePayrollOnly(actor.role);
    const form = await request.formData();
    const file = form.get("file");
    const payrollMonth = String(form.get("payrollMonth") || "");
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".xlsx")) return Response.json({ error: "Select the EPFO reconciliation workbook in XLSX format." }, { status: 400 });
    if (file.size > 5 * 1024 * 1024) return Response.json({ error: "The reconciliation workbook must be 5 MB or smaller." }, { status: 400 });
    if (!/^\d{4}-\d{2}$/.test(payrollMonth)) return Response.json({ error: "Select the payroll wage month." }, { status: 400 });
    const period = `${payrollMonth}-01`;
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", raw: true });
    const sheetName = workbook.SheetNames.find((name) => name.toLowerCase().includes("epf")) || workbook.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json<ReferenceRow>(workbook.Sheets[sheetName], { defval: null, raw: true });
    const headers = rows.length ? Object.keys(rows[0]) : [];
    const missingHeaders = REQUIRED_HEADERS.filter((header) => !headers.includes(header));
    if (!rows.length || missingHeaders.length) return Response.json({ error: `The workbook is missing required EPFO columns: ${missingHeaders.join(", ") || "employee rows"}.` }, { status: 400 });

    const normalized = rows.map((row) => ({ ...row, uan: String(row.UAN || "").trim(), memberName: String(row["Member Name"] || "").trim() }));
    const referenceCounts = new Map<string, number>();
    for (const row of normalized) referenceCounts.set(row.uan, (referenceCounts.get(row.uan) || 0) + 1);
    const duplicateReferenceCount = [...referenceCounts.values()].filter((count) => count > 1).length;

    const [employees, financeDetails, companySettings] = await Promise.all([
      actor.admin.from("employees").select("id,employee_code,name,status"),
      actor.admin.from("employee_finance_details").select("employee_id,uan_number"),
      loadCompanyStatutorySettings(actor.admin, period),
    ]);
    if (employees.error) throw new Error(employees.error.message);
    if (financeDetails.error) throw new Error(financeDetails.error.message);
    const employeeById = new Map((employees.data || []).map((employee) => [employee.id, employee]));
    const employeesByUan = new Map<string, Array<{ id: string; employee_code: string; name: string; status: string }>>();
    for (const detail of financeDetails.data || []) {
      const uan = String(detail.uan_number || "").trim();
      const employee = employeeById.get(detail.employee_id);
      if (!uan || !employee) continue;
      const values = employeesByUan.get(uan) || [];
      values.push(employee);
      employeesByUan.set(uan, values);
    }
    const duplicateDatabaseCount = [...employeesByUan.values()].filter((values) => values.length > 1).length;
    const matchedEmployeeIds = normalized.flatMap((row) => employeesByUan.get(row.uan) || []).map((employee) => employee.id);
    const employeeSettings = await loadEmployeeStatutorySettings(actor.admin, matchedEmployeeIds, period);

    const report = normalized.map((reference) => {
      const matches = employeesByUan.get(reference.uan) || [];
      const employee = matches.length === 1 ? matches[0] : null;
      const storedSettings = employee ? employeeStatutoryOrDefault(employeeSettings, employee.id) : null;
      const historicalPositiveEps = whole(reference["Employer EPS"]) > 0 || whole(reference["EPS Wages"]) > 0;
      const higherWageCandidate = historicalPositiveEps && whole(reference["EPS Wages"]) > companySettings.standard_eps_wage_ceiling;
      const conflictingMembership = historicalPositiveEps && storedSettings?.eps_membership_status === "not_eligible";
      const amendedMembershipReview = period >= "2026-09-01"
        && !historicalPositiveEps
        && storedSettings?.eps_membership_status === "not_eligible"
        && whole(reference["EPF Wages"]) > 0
        && whole(reference["EPF Wages"]) <= companySettings.standard_eps_wage_ceiling;
      const group = !employee || matches.length !== 1 || (referenceCounts.get(reference.uan) || 0) > 1 || conflictingMembership
        ? "conflict"
        : higherWageCandidate ? "higher_wage" : historicalPositiveEps ? "standard" : "zero";
      const proposal = higherWageCandidate
        ? "Historical EPS wages exceed the configured standard ceiling. Confirm membership and supporting higher-wage pension authorization individually."
        : amendedMembershipReview
          ? "Re-review EPS membership under G.S.R. 847(E). Historical zero EPS is not conclusive for an EPF member whose wages were within the revised ceiling on 17 September 2026."
        : historicalPositiveEps
          ? "Historical positive EPS is evidence of prior participation. Confirm current membership against official EPS records."
          : "Historical zero EPS is not proof of non-membership. Confirm the current status against official EPS records.";
      let calculation: ReturnType<typeof calculateStatutoryContributions> | null = null;
      if (storedSettings) calculation = calculateStatutoryContributions({ eligiblePfSalary: whole(reference["EPF Wages"]), employeeStatutorySettings: storedSettings, companyStatutorySettings: companySettings, payrollPeriod: period, ncpDays: whole(reference["NCP Days"]) });
      const discrepancies: string[] = [];
      const findings: Array<{ severity: "blocking" | "warning" | "information"; category: "configuration" | "calculation" | "historical_difference" | "statutory_ceiling"; message: string }> = [];
      const add = (severity: "blocking" | "warning" | "information", category: "configuration" | "calculation" | "historical_difference" | "statutory_ceiling", message: string) => { findings.push({ severity, category, message }); discrepancies.push(message); };
      if (!reference.uan || !/^\d{12}$/.test(reference.uan)) add("blocking", "configuration", "Invalid or missing 12-digit UAN in reference workbook");
      if (!matches.length) add("blocking", "configuration", "No Kairo employee matched this UAN");
      if (matches.length > 1) add("blocking", "configuration", "Duplicate UAN exists in Kairo");
      if ((referenceCounts.get(reference.uan) || 0) > 1) add("blocking", "configuration", "Duplicate UAN exists in reference workbook");
      if (!storedSettings || storedSettings.eps_membership_status === "unverified") add("blocking", "configuration", "EPS membership requires administrator verification against official records");
      if (conflictingMembership) add("blocking", "configuration", "Positive historical EPS conflicts with the current verified non-member status");
      if (!historicalPositiveEps && storedSettings?.eps_membership_status === "eligible") add("information", "historical_difference", "The workbook has zero historical EPS, but this alone does not invalidate the verified eligible status");
      if (amendedMembershipReview) add("information", "configuration", "Re-review the verified non-member status under the amended EPS membership rule effective 17 September 2026; no status was changed automatically.");
      if (higherWageCandidate && (storedSettings?.pension_higher_wages !== "approved" || storedSettings.eps_wage_treatment !== "approved_higher_wage")) add("blocking", "configuration", "Higher-wage pension authorization requires individual review and supporting evidence");
      if (calculation) {
        for (const error of calculation.validationErrors) add("blocking", "calculation", error);
        const comparisons: Array<[string, number, number]> = [
          ["EPF wages", calculation.epfWages, whole(reference["EPF Wages"])], ["EPS wages", calculation.epsWages, whole(reference["EPS Wages"])],
          ["Employee PF", calculation.employeePfContribution, whole(reference["Employee EPF"])], ["Employer EPS", calculation.employerEpsContribution, whole(reference["Employer EPS"])], ["Employer PF", calculation.employerPfContribution, whole(reference["Employer EPF"])],
        ];
        for (const [label, actual, expected] of comparisons) if (actual !== expected) add("warning", "historical_difference", `${label}: Kairo calculates ${actual}; the historical workbook reports ${expected}. Review the effective configuration rather than forcing a match.`);
        const referenceEdli = whole(reference["EDLI Wages"]);
        if (calculation.edliWages !== referenceEdli) {
          const ceilingDriven = companySettings.edli_wage_mode === "capped" && calculation.edliWages === Math.min(calculation.epfWages, companySettings.standard_edli_wage_ceiling);
          add("information", ceilingDriven ? "statutory_ceiling" : "historical_difference", ceilingDriven
            ? `EDLI wage difference is ceiling-driven: Kairo applies the configured ₹${companySettings.standard_edli_wage_ceiling} ceiling (₹${calculation.edliWages}); the historical workbook reports ₹${referenceEdli}. This is not classified as an engine error.`
            : `EDLI wages: Kairo calculates ${calculation.edliWages}; the historical workbook reports ${referenceEdli}. Review the effective filing configuration.`);
        }
      }
      return {
        referenceName: reference.memberName,
        employeeId: employee?.id || null,
        employeeCode: employee?.employee_code || null,
        kairoName: employee?.name || null,
        employeeStatus: employee?.status || null,
        matchStatus: matches.length === 1 ? "matched" : matches.length > 1 ? "duplicate" : "unmatched",
        historicalEps: historicalPositiveEps ? "positive" : "zero",
        currentMembershipStatus: storedSettings?.eps_membership_status || "unverified",
        currentTreatment: storedSettings?.eps_wage_treatment || "standard",
        group,
        higherWageCandidate,
        amendedMembershipReview,
        proposal,
        proposedSettings: { epsMembershipStatus: historicalPositiveEps ? "eligible" : "unverified", pensionHigherWages: higherWageCandidate ? "pending_verification" : "not_applicable", epsWageTreatment: "standard", effectiveFrom: period, verificationSource: `Contribution history: ${file.name} (requires confirmation against official membership records)`, authorizationReason: `Draft from ${payrollMonth} EPFO reconciliation; official EPS membership records reviewed and status confirmed.` },
        currentSettings: storedSettings ? { epfApplicable: storedSettings.epf_applicable, epsMembershipStatus: storedSettings.eps_membership_status, pensionHigherWages: storedSettings.pension_higher_wages, epfWageOverride: storedSettings.epf_wage_override, epsWageTreatment: storedSettings.eps_wage_treatment, verificationSource: storedSettings.verification_source || null, verifiedOn: storedSettings.verified_on || null } : null,
        findings,
        discrepancies,
        reference: { grossWages: whole(reference["Gross Wages"]), epfWages: whole(reference["EPF Wages"]), epsWages: whole(reference["EPS Wages"]), edliWages: whole(reference["EDLI Wages"]), employeePf: whole(reference["Employee EPF"]), employerEps: whole(reference["Employer EPS"]), employerPf: whole(reference["Employer EPF"]), ncpDays: whole(reference["NCP Days"]) },
      };
    });
    const totals = report.reduce((sum, row) => ({ employeePf: sum.employeePf + row.reference.employeePf, employerEps: sum.employerEps + row.reference.employerEps, employerPf: sum.employerPf + row.reference.employerPf, positiveEps: sum.positiveEps + (row.historicalEps === "positive" ? 1 : 0) }), { employeePf: 0, employerEps: 0, employerPf: 0, positiveEps: 0 });
    const readiness = { verifiedMembers: report.filter((row) => row.currentMembershipStatus === "eligible").length, verifiedNonMembers: report.filter((row) => row.currentMembershipStatus === "not_eligible").length, unverified: report.filter((row) => row.currentMembershipStatus === "unverified").length, higherWagePending: report.filter((row) => row.higherWageCandidate && row.findings.some((finding) => finding.message.includes("Higher-wage pension authorization"))).length, amendedMembershipReviews: report.filter((row) => row.amendedMembershipReview).length, blockingIssues: report.reduce((sum, row) => sum + row.findings.filter((finding) => finding.severity === "blocking").length, 0), informationalDifferences: report.reduce((sum, row) => sum + row.findings.filter((finding) => finding.severity !== "blocking").length, 0) };
    return Response.json({ dryRun: true, payrollMonth, sourceFileName: file.name, summary: { employees: report.length, positiveEpsEmployees: totals.positiveEps, zeroEpsEmployees: report.length - totals.positiveEps, employeePf: totals.employeePf, employerEps: totals.employerEps, employerPf: totals.employerPf, totalEmployerContribution: totals.employerEps + totals.employerPf, combinedContribution: totals.employeePf + totals.employerEps + totals.employerPf, matched: report.filter((row) => row.matchStatus === "matched").length, unmatched: report.filter((row) => row.matchStatus === "unmatched").length, duplicateReferenceCount, duplicateDatabaseCount, groups: { standard: report.filter((row) => row.group === "standard").length, zero: report.filter((row) => row.group === "zero").length, higherWage: report.filter((row) => row.group === "higher_wage").length, conflict: report.filter((row) => row.group === "conflict").length } }, readiness: { ...readiness, readyForReprocessing: readiness.blockingIssues === 0 }, report });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Unable to reconcile EPFO membership";
    return Response.json({ error: message }, { status: message === "Unauthorized" ? 401 : 400 });
  }
}
