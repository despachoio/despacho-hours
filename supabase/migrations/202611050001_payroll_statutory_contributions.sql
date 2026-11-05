begin;

create table if not exists public.payroll_statutory_settings (
  id uuid primary key default gen_random_uuid(),
  effective_from date not null,
  effective_to date,
  epf_enabled boolean not null default true,
  employee_pf_rate numeric(7,4) not null default 12 check (employee_pf_rate between 0 and 100),
  employer_pf_rate numeric(7,4) not null default 12 check (employer_pf_rate between 0 and 100),
  epf_wage_ceiling numeric(14,2) not null default 25000 check (epf_wage_ceiling >= 0),
  apply_epf_wage_ceiling boolean not null default true,
  epf_wage_basis text not null default 'eligible_pf_salary' check (epf_wage_basis = 'eligible_pf_salary'),
  rounding_method text not null default 'nearest_rupee' check (rounding_method = 'nearest_rupee'),
  eps_enabled boolean not null default true,
  eps_contribution_rate numeric(7,4) not null default 8.33 check (eps_contribution_rate between 0 and 100),
  standard_eps_wage_ceiling numeric(14,2) not null default 15000 check (standard_eps_wage_ceiling >= 0),
  higher_wage_eps_support boolean not null default false,
  additional_pohw_rate numeric(7,4) not null default 1.16 check (additional_pohw_rate between 0 and 100),
  require_eps_verification boolean not null default true,
  eps_calculation_mode text not null default 'standard' check (eps_calculation_mode in ('standard','filing_specific','approved_higher_wage')),
  edli_enabled boolean not null default true,
  edli_exempted_establishment boolean not null default false,
  standard_edli_wage_ceiling numeric(14,2) not null default 15000 check (standard_edli_wage_ceiling >= 0),
  edli_wage_mode text not null default 'capped' check (edli_wage_mode in ('capped','filing_specific')),
  employer_edli_rate numeric(7,4) not null default 0.5 check (employer_edli_rate between 0 and 100),
  filing_override_reason text,
  change_reason text not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  check (effective_to is null or effective_to >= effective_from),
  check ((eps_calculation_mode = 'standard' and edli_wage_mode = 'capped') or nullif(btrim(filing_override_reason),'') is not null)
);

create table if not exists public.employee_statutory_settings (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  effective_from date not null,
  effective_to date,
  epf_applicable boolean not null default true,
  eps_membership_status text not null default 'unverified' check (eps_membership_status in ('eligible','not_eligible','unverified')),
  pension_higher_wages text not null default 'pending_verification' check (pension_higher_wages in ('not_applicable','approved','pending_verification')),
  epf_wage_override numeric(14,2) check (epf_wage_override is null or epf_wage_override >= 0),
  eps_wage_treatment text not null default 'standard' check (eps_wage_treatment in ('standard','approved_higher_wage','filing_specific')),
  override_reason text not null,
  authorized_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from),
  check ((epf_wage_override is null and eps_wage_treatment = 'standard') or nullif(btrim(override_reason),'') is not null)
);

create table if not exists public.statutory_settings_history (
  id bigint generated always as identity primary key,
  setting_scope text not null check (setting_scope in ('company','employee')),
  setting_id uuid not null,
  employee_id uuid references public.employees(id) on delete set null,
  action text not null,
  previous_value jsonb,
  new_value jsonb,
  effective_from date,
  reason text,
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now()
);

alter table public.payroll_entries
  add column if not exists eps_wages numeric(14,2) not null default 0,
  add column if not exists edli_wages numeric(14,2) not null default 0,
  add column if not exists employer_edli numeric(14,2) not null default 0,
  add column if not exists ncp_days integer not null default 0 check (ncp_days between 0 and 31),
  add column if not exists statutory_snapshot jsonb not null default '{}'::jsonb;

create or replace function public.prevent_overlapping_statutory_settings()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'payroll_statutory_settings' then
    if exists (
      select 1 from public.payroll_statutory_settings existing
      where existing.id <> new.id
        and daterange(existing.effective_from, coalesce(existing.effective_to, 'infinity'::date), '[]')
          && daterange(new.effective_from, coalesce(new.effective_to, 'infinity'::date), '[]')
    ) then raise exception 'Statutory company settings cannot have overlapping effective dates'; end if;
  else
    if exists (
      select 1 from public.employee_statutory_settings existing
      where existing.id <> new.id and existing.employee_id = new.employee_id
        and daterange(existing.effective_from, coalesce(existing.effective_to, 'infinity'::date), '[]')
          && daterange(new.effective_from, coalesce(new.effective_to, 'infinity'::date), '[]')
    ) then raise exception 'Employee statutory settings cannot have overlapping effective dates'; end if;
  end if;
  return new;
end $$;

drop trigger if exists payroll_statutory_no_overlap on public.payroll_statutory_settings;
create trigger payroll_statutory_no_overlap before insert or update on public.payroll_statutory_settings
for each row execute function public.prevent_overlapping_statutory_settings();
drop trigger if exists employee_statutory_no_overlap on public.employee_statutory_settings;
create trigger employee_statutory_no_overlap before insert or update on public.employee_statutory_settings
for each row execute function public.prevent_overlapping_statutory_settings();

create index if not exists payroll_statutory_effective_idx on public.payroll_statutory_settings(effective_from desc, effective_to);
create unique index if not exists payroll_statutory_effective_from_uidx on public.payroll_statutory_settings(effective_from);
create index if not exists employee_statutory_effective_idx on public.employee_statutory_settings(employee_id, effective_from desc, effective_to);
create index if not exists statutory_settings_history_scope_idx on public.statutory_settings_history(setting_scope, setting_id, changed_at desc);

insert into public.payroll_statutory_settings (
  effective_from, effective_to, epf_wage_ceiling, standard_eps_wage_ceiling,
  standard_edli_wage_ceiling, eps_calculation_mode, change_reason
) values
  ('1900-01-01', '2026-08-31', 15000, 15000, 15000, 'standard', 'Legacy configuration retained for historical reproduction before the approved higher EPF arrangement.'),
  ('2026-09-01', null, 25000, 15000, 15000, 'standard', 'Initial effective-dated current configuration; existing finalized payroll remains unchanged.')
on conflict (effective_from) do nothing;

alter table public.payroll_statutory_settings enable row level security;
alter table public.employee_statutory_settings enable row level security;
alter table public.statutory_settings_history enable row level security;

create policy payroll_statutory_admin_all on public.payroll_statutory_settings for all to authenticated
using (public.get_my_actual_role() in ('finance admin','super admin','admin'))
with check (public.get_my_actual_role() in ('finance admin','super admin','admin'));
create policy employee_statutory_admin_all on public.employee_statutory_settings for all to authenticated
using (public.get_my_actual_role() in ('finance admin','super admin','admin'))
with check (public.get_my_actual_role() in ('finance admin','super admin','admin'));
create policy statutory_settings_history_admin_read on public.statutory_settings_history for select to authenticated
using (public.get_my_actual_role() in ('finance admin','super admin','admin'));

revoke all on public.payroll_statutory_settings, public.employee_statutory_settings, public.statutory_settings_history from anon;
grant select, insert, update on public.payroll_statutory_settings, public.employee_statutory_settings to authenticated;
grant select, insert on public.statutory_settings_history to authenticated;
grant usage, select on sequence public.statutory_settings_history_id_seq to authenticated;

comment on column public.payroll_entries.statutory_snapshot is 'Immutable company settings, employee settings, calculation result, warnings, and errors resolved for this payroll month.';
comment on table public.payroll_statutory_settings is 'Effective-dated EPF, EPS, and EDLI configuration. Never use current settings to recreate finalized payroll.';

commit;
