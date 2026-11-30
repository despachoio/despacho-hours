begin;

alter table public.employee_statutory_settings
  add column if not exists verification_source text,
  add column if not exists verified_on date,
  add column if not exists verified_by uuid references auth.users(id);

alter table public.employee_statutory_settings
  drop constraint if exists employee_statutory_settings_eps_verification_check;

alter table public.employee_statutory_settings
  add constraint employee_statutory_settings_eps_verification_check
  check (
    (eps_membership_status = 'unverified' and verified_on is null and verified_by is null)
    or
    (eps_membership_status in ('eligible','not_eligible')
      and nullif(btrim(verification_source),'') is not null
      and verified_on is not null
      and verified_by is not null)
  ) not valid;

-- Existing verified rows are intentionally preserved without fabricating evidence.
-- PostgreSQL enforces this constraint for new/changed rows; Finance can backfill
-- historical verification evidence through the application before a later VALIDATE.

comment on column public.employee_statutory_settings.verification_source is
  'Official source reviewed by an authorized payroll administrator. Contribution history alone is not sufficient verification.';
comment on column public.employee_statutory_settings.verified_on is
  'Date on which the EPS membership source was reviewed.';
comment on column public.employee_statutory_settings.verified_by is
  'Authorized user who confirmed the EPS membership status.';

commit;
