import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_EMPLOYEE_STATUTORY_SETTINGS,
  DEFAULT_STATUTORY_SETTINGS,
  type CompanyStatutorySettings,
  type EmployeeStatutorySettings,
} from "./statutory";

export async function loadCompanyStatutorySettings(admin: SupabaseClient, payrollPeriod: string) {
  const result = await admin
    .from("payroll_statutory_settings")
    .select("*")
    .lte("effective_from", payrollPeriod)
    .or(`effective_to.is.null,effective_to.gte.${payrollPeriod}`)
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return (result.data || { ...DEFAULT_STATUTORY_SETTINGS }) as CompanyStatutorySettings;
}

export async function loadEmployeeStatutorySettings(admin: SupabaseClient, employeeIds: string[], payrollPeriod: string) {
  if (!employeeIds.length) return new Map<string, EmployeeStatutorySettings>();
  const result = await admin
    .from("employee_statutory_settings")
    .select("*")
    .in("employee_id", employeeIds)
    .lte("effective_from", payrollPeriod)
    .or(`effective_to.is.null,effective_to.gte.${payrollPeriod}`)
    .order("effective_from", { ascending: false });
  if (result.error) throw new Error(result.error.message);
  const settings = new Map<string, EmployeeStatutorySettings>();
  for (const row of result.data || []) if (!settings.has(row.employee_id)) settings.set(row.employee_id, row as EmployeeStatutorySettings);
  return settings;
}

export function employeeStatutoryOrDefault(settings: Map<string, EmployeeStatutorySettings>, employeeId: string) {
  return settings.get(employeeId) || { ...DEFAULT_EMPLOYEE_STATUTORY_SETTINGS, employee_id: employeeId };
}
