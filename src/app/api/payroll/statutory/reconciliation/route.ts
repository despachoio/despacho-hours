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
      const proposal = historicalPositiveEps
        ? "Eligible candidate - confirm against official EPS membership records"
        : "Unresolved - zero historical EPS is not proof of non-membership";
      let calculation: ReturnType<typeof calculateStatutoryContributions> | null = null;
      if (storedSettings) calculation = calculateStatutoryContributions({ eligiblePfSalary: whole(reference["EPF Wages"]), employeeStatutorySettings: storedSettings, companyStatutorySettings: companySettings, payrollPeriod: period, ncpDays: whole(reference["NCP Days"]) });
      const discrepancies: string[] = [];
      if (!reference.uan || !/^\d{12}$/.test(reference.uan)) discrepancies.push("Invalid or missing 12-digit UAN in reference workbook");
      if (!matches.length) discrepancies.push("No Kairo employee matched this UAN");
      if (matches.length > 1) discrepancies.push("Duplicate UAN exists in Kairo");
      if ((referenceCounts.get(reference.uan) || 0) > 1) discrepancies.push("Duplicate UAN exists in reference workbook");
      if (!storedSettings || storedSettings.eps_membership_status === "unverified") discrepancies.push("EPS membership requires administrator verification");
      if (historicalPositiveEps && storedSettings && storedSettings.eps_membership_status !== "eligible") discrepancies.push("Positive historical EPS conflicts with current membership status");
      if (!historicalPositiveEps && storedSettings?.eps_membership_status === "eligible") discrepancies.push("Zero historical EPS requires review against the verified eligible status");
      if (calculation) {
        const comparisons: Array<[string, number, number]> = [
          ["EPF wages", calculation.epfWages, whole(reference["EPF Wages"])], ["EPS wages", calculation.epsWages, whole(reference["EPS Wages"])], ["EDLI wages", calculation.edliWages, whole(reference["EDLI Wages"])],
          ["Employee PF", calculation.employeePfContribution, whole(reference["Employee EPF"])], ["Employer EPS", calculation.employerEpsContribution, whole(reference["Employer EPS"])], ["Employer PF", calculation.employerPfContribution, whole(reference["Employer EPF"])],
        ];
        for (const [label, actual, expected] of comparisons) if (actual !== expected) discrepancies.push(`${label}: Kairo ${actual}, reference ${expected}`);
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
        proposal,
        discrepancies,
        reference: { grossWages: whole(reference["Gross Wages"]), epfWages: whole(reference["EPF Wages"]), epsWages: whole(reference["EPS Wages"]), edliWages: whole(reference["EDLI Wages"]), employeePf: whole(reference["Employee EPF"]), employerEps: whole(reference["Employer EPS"]), employerPf: whole(reference["Employer EPF"]), ncpDays: whole(reference["NCP Days"]) },
      };
    });
    const totals = report.reduce((sum, row) => ({ employeePf: sum.employeePf + row.reference.employeePf, employerEps: sum.employerEps + row.reference.employerEps, employerPf: sum.employerPf + row.reference.employerPf, positiveEps: sum.positiveEps + (row.historicalEps === "positive" ? 1 : 0) }), { employeePf: 0, employerEps: 0, employerPf: 0, positiveEps: 0 });
    return Response.json({ dryRun: true, payrollMonth, summary: { employees: report.length, positiveEpsEmployees: totals.positiveEps, zeroEpsEmployees: report.length - totals.positiveEps, employeePf: totals.employeePf, employerEps: totals.employerEps, employerPf: totals.employerPf, totalEmployerContribution: totals.employerEps + totals.employerPf, combinedContribution: totals.employeePf + totals.employerEps + totals.employerPf, matched: report.filter((row) => row.matchStatus === "matched").length, unmatched: report.filter((row) => row.matchStatus === "unmatched").length, duplicateReferenceCount, duplicateDatabaseCount }, report });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Unable to reconcile EPFO membership";
    return Response.json({ error: message }, { status: message === "Unauthorized" ? 401 : 400 });
  }
}
