begin;

alter table public.payroll_statutory_settings
  add column if not exists epf_administration_rate numeric(7,4) not null default 0.5
    check (epf_administration_rate between 0 and 100),
  add column if not exists epf_administration_minimum numeric(14,2) not null default 500
    check (epf_administration_minimum >= 0),
  add column if not exists edli_administration_rate numeric(7,4) not null default 0
    check (edli_administration_rate between 0 and 100);

comment on column public.payroll_statutory_settings.epf_administration_rate is
  'Effective Account 02 EPF administration charge rate. Applied once to establishment-level EPF wages.';
comment on column public.payroll_statutory_settings.epf_administration_minimum is
  'Effective monthly Account 02 minimum for a contributory establishment.';
comment on column public.payroll_statutory_settings.edli_administration_rate is
  'Effective Account 22 EDLI administration charge rate; standard rate is zero.';

commit;
