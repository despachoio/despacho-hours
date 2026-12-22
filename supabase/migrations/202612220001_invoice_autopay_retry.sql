begin;

create table if not exists public.invoice_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  stripe_payment_intent_id text,
  stripe_customer_id text,
  stripe_payment_method_id text,
  payment_method_brand text,
  payment_method_last4 text,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null,
  payment_intent_status text,
  stripe_error_code text,
  decline_code text,
  issuer_advice_code text,
  network_advice_code text,
  failure_message text,
  attempt_source text not null check (attempt_source in ('automatic', 'manual')),
  initiated_by uuid references auth.users(id) on delete set null,
  initiated_role text,
  request_key text not null,
  idempotency_key text not null,
  outcome text not null check (
    outcome in (
      'processing',
      'reconciliation_pending',
      'succeeded',
      'failed',
      'action_required',
      'canceled'
    )
  ),
  attempted_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (invoice_id, request_key),
  unique (idempotency_key)
);

create index if not exists invoice_payment_attempts_invoice_time_idx
  on public.invoice_payment_attempts(invoice_id, attempted_at desc);

create index if not exists invoice_payment_attempts_intent_idx
  on public.invoice_payment_attempts(stripe_payment_intent_id, attempted_at desc)
  where stripe_payment_intent_id is not null;

create unique index if not exists invoice_payment_attempts_one_active_idx
  on public.invoice_payment_attempts(invoice_id)
  where outcome in ('processing', 'reconciliation_pending');

alter table public.invoice_payment_attempts enable row level security;

-- Payment attempts contain Stripe identifiers and decline diagnostics. They are
-- deliberately service-role only and are exposed to authorised staff through a
-- sanitising server endpoint rather than direct browser queries.
revoke all on public.invoice_payment_attempts from public, anon, authenticated;
grant all on public.invoice_payment_attempts to service_role;

commit;
