begin;

-- S.O. 5109(E), read with the September 2026 EPS amendment, raised the
-- statutory/pensionable wage ceiling to INR 25,000 from 17 September 2026.
-- Close the superseded policy without modifying any payroll entry snapshot.
update public.payroll_statutory_settings
set effective_to = '2026-09-16'
where effective_from = '2026-09-01'
  and (effective_to is null or effective_to > '2026-09-16');

insert into public.payroll_statutory_settings (
  effective_from,
  effective_to,
  epf_enabled,
  employee_pf_rate,
  employer_pf_rate,
  epf_wage_ceiling,
  apply_epf_wage_ceiling,
  epf_wage_basis,
  rounding_method,
  eps_enabled,
  eps_contribution_rate,
  standard_eps_wage_ceiling,
  higher_wage_eps_support,
  additional_pohw_rate,
  require_eps_verification,
  eps_calculation_mode,
  edli_enabled,
  edli_exempted_establishment,
  standard_edli_wage_ceiling,
  edli_wage_mode,
  employer_edli_rate,
  epf_administration_rate,
  epf_administration_minimum,
  edli_administration_rate,
  filing_override_reason,
  change_reason,
  created_by
)
select
  '2026-09-17',
  null,
  previous.epf_enabled,
  previous.employee_pf_rate,
  previous.employer_pf_rate,
  25000,
  previous.apply_epf_wage_ceiling,
  previous.epf_wage_basis,
  previous.rounding_method,
  previous.eps_enabled,
  previous.eps_contribution_rate,
  25000,
  previous.higher_wage_eps_support,
  previous.additional_pohw_rate,
  previous.require_eps_verification,
  'standard',
  previous.edli_enabled,
  previous.edli_exempted_establishment,
  25000,
  'capped',
  previous.employer_edli_rate,
  previous.epf_administration_rate,
  previous.epf_administration_minimum,
  previous.edli_administration_rate,
  null,
  'S.O. 5109(E) and G.S.R. 847(E): EPF, standard EPS, and EDLI ceilings revised to INR 25,000 effective 17 September 2026.',
  null
from public.payroll_statutory_settings previous
where previous.effective_from = '2026-09-01'
on conflict (effective_from) do update
set epf_wage_ceiling = excluded.epf_wage_ceiling,
    standard_eps_wage_ceiling = excluded.standard_eps_wage_ceiling,
    standard_edli_wage_ceiling = excluded.standard_edli_wage_ceiling,
    eps_calculation_mode = 'standard',
    edli_wage_mode = 'capped',
    filing_override_reason = null,
    change_reason = excluded.change_reason;

insert into public.statutory_settings_history (
  setting_scope,
  setting_id,
  action,
  previous_value,
  new_value,
  effective_from,
  reason,
  changed_by
)
select
  'company',
  revised.id,
  'statutory_ceiling_revision_2026',
  to_jsonb(previous),
  to_jsonb(revised),
  revised.effective_from,
  revised.change_reason,
  null
from public.payroll_statutory_settings revised
join public.payroll_statutory_settings previous
  on previous.effective_from = '2026-09-01'
where revised.effective_from = '2026-09-17'
  and not exists (
    select 1
    from public.statutory_settings_history history
    where history.setting_scope = 'company'
      and history.setting_id = revised.id
      and history.action = 'statutory_ceiling_revision_2026'
  );

commit;
