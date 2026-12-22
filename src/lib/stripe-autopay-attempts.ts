import "server-only";

import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { userFriendlyStripeFailure } from "@/lib/autopay-retry-policy";
import { fromMinorUnits, getStripe } from "@/lib/stripe";

export type PaymentMethodSummary = {
  id: string;
  customerId: string | null;
  brand: string | null;
  last4: string | null;
  label: string;
};

export type AttemptFailure = {
  errorCode: string | null;
  declineCode: string | null;
  adviceCode: string | null;
  networkAdviceCode: string | null;
  message: string;
};

function stripeId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id || null;
}

export async function loadPaymentMethodSummary(paymentMethodId: string) {
  const method = await getStripe().paymentMethods.retrieve(paymentMethodId);
  if ("deleted" in method && method.deleted) return null;
  const brand = method.card?.brand || method.type || null;
  const last4 = method.card?.last4 || null;
  return {
    id: method.id,
    customerId: stripeId(method.customer),
    brand,
    last4,
    label: last4
      ? `${String(brand || "Card").replaceAll("_", " ")} •••• ${last4}`
      : String(brand || "Authorized payment method").replaceAll("_", " "),
  } satisfies PaymentMethodSummary;
}

export function paymentIntentFailure(intent: Stripe.PaymentIntent): AttemptFailure {
  const error = intent.last_payment_error;
  return {
    errorCode: error?.code || null,
    declineCode: error?.decline_code || null,
    adviceCode: error?.advice_code || null,
    networkAdviceCode: error?.network_advice_code || null,
    message: userFriendlyStripeFailure({
      code: error?.code,
      declineCode: error?.decline_code,
      adviceCode: error?.advice_code,
      message: error?.message,
    }),
  };
}

export function stripeFailure(error: unknown): AttemptFailure {
  const candidate = error as {
    code?: string;
    decline_code?: string;
    advice_code?: string;
    network_advice_code?: string;
    message?: string;
  };
  return {
    errorCode: candidate?.code || null,
    declineCode: candidate?.decline_code || null,
    adviceCode: candidate?.advice_code || null,
    networkAdviceCode: candidate?.network_advice_code || null,
    message: userFriendlyStripeFailure({
      code: candidate?.code,
      declineCode: candidate?.decline_code,
      adviceCode: candidate?.advice_code,
      message: candidate?.message,
    }),
  };
}

export async function beginInvoicePaymentAttempt(
  admin: SupabaseClient,
  input: {
    invoiceId: string;
    amount: number;
    currency: string;
    source: "automatic" | "manual";
    requestKey: string;
    initiatedBy?: string | null;
    initiatedRole?: string | null;
    paymentIntentId?: string | null;
    customerId?: string | null;
    paymentMethod?: PaymentMethodSummary | null;
  },
) {
  const existing = await admin
    .from("invoice_payment_attempts")
    .select("*")
    .eq("invoice_id", input.invoiceId)
    .eq("request_key", input.requestKey)
    .maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data) return { attempt: existing.data, reused: true };

  const attemptId = crypto.randomUUID();
  const idempotencyKey = `kairo-autopay-confirm:${input.invoiceId}:${attemptId}`;
  const inserted = await admin
    .from("invoice_payment_attempts")
    .insert({
      id: attemptId,
      invoice_id: input.invoiceId,
      stripe_payment_intent_id: input.paymentIntentId || null,
      stripe_customer_id: input.customerId || null,
      stripe_payment_method_id: input.paymentMethod?.id || null,
      payment_method_brand: input.paymentMethod?.brand || null,
      payment_method_last4: input.paymentMethod?.last4 || null,
      amount: input.amount,
      currency: input.currency.toUpperCase(),
      attempt_source: input.source,
      initiated_by: input.initiatedBy || null,
      initiated_role: input.initiatedRole || null,
      request_key: input.requestKey,
      idempotency_key: idempotencyKey,
      outcome: "processing",
      attempted_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (inserted.error?.code === "23505") {
    const active = await admin
      .from("invoice_payment_attempts")
      .select("*")
      .eq("invoice_id", input.invoiceId)
      .in("outcome", ["processing", "reconciliation_pending"])
      .order("attempted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (active.error) throw new Error(active.error.message);
    return { attempt: active.data, reused: false, concurrent: true };
  }
  if (inserted.error) throw new Error(inserted.error.message);
  return { attempt: inserted.data, reused: false };
}

export async function updateInvoicePaymentAttempt(
  admin: SupabaseClient,
  attemptId: string,
  values: Record<string, unknown>,
) {
  const updated = await admin
    .from("invoice_payment_attempts")
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq("id", attemptId);
  if (updated.error) throw new Error(updated.error.message);
}

export async function completeInvoicePaymentAttempt(
  admin: SupabaseClient,
  attemptId: string,
  input: {
    outcome:
      | "reconciliation_pending"
      | "succeeded"
      | "failed"
      | "action_required"
      | "canceled";
    paymentIntent?: Stripe.PaymentIntent | null;
    failure?: AttemptFailure | null;
  },
) {
  const intent = input.paymentIntent;
  const values: Record<string, unknown> = {
    outcome: input.outcome,
    completed_at:
      input.outcome === "reconciliation_pending" ? null : new Date().toISOString(),
  };
  if (intent) {
    values.stripe_payment_intent_id = intent.id;
    values.stripe_customer_id = stripeId(intent.customer);
    values.stripe_payment_method_id = stripeId(intent.payment_method);
    values.payment_intent_status = intent.status;
  }
  if (input.failure) {
    values.stripe_error_code = input.failure.errorCode;
    values.decline_code = input.failure.declineCode;
    values.issuer_advice_code = input.failure.adviceCode;
    values.network_advice_code = input.failure.networkAdviceCode;
    values.failure_message = input.failure.message;
  }
  await updateInvoicePaymentAttempt(admin, attemptId, values);
}

export async function recordPaymentIntentWebhookAttempt(
  admin: SupabaseClient,
  input: {
    eventId: string;
    eventType: string;
    invoiceId: string;
    paymentIntent: Stripe.PaymentIntent;
  },
) {
  const intent = input.paymentIntent;
  let current = await admin
    .from("invoice_payment_attempts")
    .select("id")
    .eq("invoice_id", input.invoiceId)
    .eq("stripe_payment_intent_id", intent.id)
    .order("attempted_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (current.error) throw new Error(current.error.message);

  if (!current.data) {
    let method: PaymentMethodSummary | null = null;
    const paymentMethodId = stripeId(intent.payment_method);
    if (paymentMethodId) {
      method = await loadPaymentMethodSummary(paymentMethodId).catch(() => null);
    }
    const created = await beginInvoicePaymentAttempt(admin, {
      invoiceId: input.invoiceId,
      amount: fromMinorUnits(intent.amount, intent.currency),
      currency: intent.currency,
      source: "automatic",
      requestKey: `stripe-webhook:${input.eventId}`,
      paymentIntentId: intent.id,
      customerId: stripeId(intent.customer),
      paymentMethod: method,
    });
    if (!created.attempt) return;
    current = { ...current, data: { id: created.attempt.id } };
  }
  const currentAttemptId = current.data?.id;
  if (!currentAttemptId) return;

  if (input.eventType === "payment_intent.succeeded") {
    await completeInvoicePaymentAttempt(admin, currentAttemptId, {
      outcome: "succeeded",
      paymentIntent: intent,
    });
  } else if (input.eventType === "payment_intent.processing") {
    await completeInvoicePaymentAttempt(admin, currentAttemptId, {
      outcome: "reconciliation_pending",
      paymentIntent: intent,
    });
  } else if (input.eventType === "payment_intent.canceled") {
    await completeInvoicePaymentAttempt(admin, currentAttemptId, {
      outcome: "canceled",
      paymentIntent: intent,
      failure: paymentIntentFailure(intent),
    });
  } else if (input.eventType === "payment_intent.payment_failed") {
    const failure = paymentIntentFailure(intent);
    await completeInvoicePaymentAttempt(admin, currentAttemptId, {
      outcome:
        failure.errorCode === "authentication_required"
          ? "action_required"
          : "failed",
      paymentIntent: intent,
      failure,
    });
  }
}
