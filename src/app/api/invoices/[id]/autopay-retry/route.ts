import type Stripe from "stripe";
import {
  AUTOPAY_RETRY_WINDOW_MS,
  evaluateAutopayRetry,
} from "@/lib/autopay-retry-policy";
import { loadPublicInvoice } from "@/lib/public-invoice-payment";
import { hasSuperAdminAccess, normalizeRole } from "@/lib/roles";
import { getProfileApiContext } from "@/lib/server/profile-auth";
import {
  beginInvoicePaymentAttempt,
  completeInvoicePaymentAttempt,
  loadPaymentMethodSummary,
  paymentIntentFailure,
  stripeFailure,
  updateInvoicePaymentAttempt,
} from "@/lib/stripe-autopay-attempts";
import { reconcileStripePaymentIntent } from "@/lib/stripe-reconciliation";
import { getStripe, supportedCurrency, toMinorUnits } from "@/lib/stripe";

type Actor = Exclude<Awaited<ReturnType<typeof getProfileApiContext>>, { error: string }>;

function stripeId(value: string | { id: string } | null) {
  return typeof value === "string" ? value : value?.id || null;
}

function forbiddenStatus(message: string) {
  if (message === "Unauthorized") return 401;
  if (message === "Forbidden") return 403;
  if (message === "Invoice not found") return 404;
  return 500;
}

async function authorizedActor(request: Request) {
  const context = await getProfileApiContext(request);
  if ("error" in context) throw new Error(context.error);
  if (!hasSuperAdminAccess(context.profile.role)) throw new Error("Forbidden");
  return context;
}

async function loadRetryState(
  actor: Actor,
  invoiceId: string,
  ignoredAttemptId?: string | null,
) {
  const invoiceResult = await actor.admin
    .from("invoices")
    .select(
      "id,invoice_number,client_id,status,currency,total_amount,paid_amount,public_payment_token,generated_from_recurring,recurring_schedule_id,stripe_payment_intent_id,stripe_checkout_status,payment_failed_at,payment_failure_message,clients(id,name,stripe_customer_id,autopay_enabled,stripe_default_payment_method_id,autopay_consent_at)",
    )
    .eq("id", invoiceId)
    .single();
  if (invoiceResult.error || !invoiceResult.data) throw new Error("Invoice not found");
  const invoice = invoiceResult.data;
  const client = Array.isArray(invoice.clients) ? invoice.clients[0] : invoice.clients;

  const [scheduleResult, attemptsResult, paymentResult] = await Promise.all([
    invoice.recurring_schedule_id
      ? actor.admin
          .from("recurring_invoice_schedules")
          .select("id,status,autopay_enabled,client_id")
          .eq("id", invoice.recurring_schedule_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    actor.admin
      .from("invoice_payment_attempts")
      .select("*")
      .eq("invoice_id", invoiceId)
      .order("attempted_at", { ascending: false }),
    actor.admin
      .from("payments")
      .select("id,status")
      .eq("invoice_id", invoiceId)
      .eq("status", "completed")
      .limit(1)
      .maybeSingle(),
  ]);
  if (scheduleResult.error) throw new Error(scheduleResult.error.message);
  if (attemptsResult.error) throw new Error(attemptsResult.error.message);
  if (paymentResult.error) throw new Error(paymentResult.error.message);

  const schedule = scheduleResult.data;
  const attempts = attemptsResult.data || [];
  const initiatingUserIds = Array.from(
    new Set(attempts.map((attempt) => attempt.initiated_by).filter(Boolean)),
  );
  const initiatorResult = initiatingUserIds.length
    ? await actor.admin
        .from("profiles")
        .select("user_id,full_name")
        .in("user_id", initiatingUserIds)
    : { data: [], error: null };
  if (initiatorResult.error) throw new Error(initiatorResult.error.message);
  const initiatorNames = new Map(
    (initiatorResult.data || []).map((profile) => [profile.user_id, profile.full_name]),
  );
  const paymentIntentId = invoice.stripe_payment_intent_id;
  const stripe = getStripe();
  let intent: Stripe.PaymentIntent | null = null;
  if (paymentIntentId) intent = await stripe.paymentIntents.retrieve(paymentIntentId);

  const authorizedPaymentMethodId = client?.stripe_default_payment_method_id || null;
  const method = authorizedPaymentMethodId
    ? await loadPaymentMethodSummary(authorizedPaymentMethodId).catch(() => null)
    : null;
  const currency = supportedCurrency(invoice.currency);
  const paidAmount = Number(invoice.paid_amount || 0);
  const outstandingAmount = Math.max(0, Number(invoice.total_amount || 0) - paidAmount);
  const outstandingMinor = outstandingAmount
    ? toMinorUnits(outstandingAmount, currency)
    : 0;
  const recentCutoff = new Date(Date.now() - AUTOPAY_RETRY_WINDOW_MS).toISOString();
  const recentManualAttempts = attempts.filter(
    (attempt) =>
      attempt.id !== ignoredAttemptId &&
      attempt.attempt_source === "manual" && attempt.attempted_at >= recentCutoff,
  ).length;
  const activeAttemptExists = attempts.some((attempt) =>
    attempt.id !== ignoredAttemptId &&
    ["processing", "reconciliation_pending"].includes(attempt.outcome),
  );
  const lastAttempt = attempts[0] || null;
  const lastFailure = intent ? paymentIntentFailure(intent) : null;
  const adviceCode =
    lastFailure?.adviceCode || lastAttempt?.issuer_advice_code || null;

  const decision = evaluateAutopayRetry({
    invoiceStatus: invoice.status,
    outstandingMinor,
    autopayAuthorized: Boolean(
      client?.autopay_enabled &&
        client?.autopay_consent_at &&
        client?.stripe_customer_id &&
        authorizedPaymentMethodId,
    ),
    scheduleAuthorized: Boolean(
      invoice.generated_from_recurring &&
        schedule?.status === "active" &&
        schedule?.autopay_enabled === true &&
        schedule?.client_id === invoice.client_id,
    ),
    paymentMethodOwnedByCustomer: Boolean(
      method && method.customerId === client?.stripe_customer_id,
    ),
    intentMatchesInvoice: Boolean(
      intent &&
        intent.id === paymentIntentId &&
        intent.metadata.kairo_invoice_id === invoice.id &&
        intent.metadata.kairo_client_id === invoice.client_id,
    ),
    intentMatchesCustomer: Boolean(
      intent && stripeId(intent.customer) === client?.stripe_customer_id,
    ),
    intentMatchesAmount: Boolean(intent && intent.amount === outstandingMinor),
    intentMatchesCurrency: Boolean(
      intent && intent.currency.toUpperCase() === currency,
    ),
    intentStatus: intent?.status || "missing",
    adviceCode,
    lastAttemptAt: lastAttempt?.attempted_at || invoice.payment_failed_at,
    recentManualAttempts,
    successfulPaymentExists: Boolean(paymentResult.data),
    activePaymentExists: activeAttemptExists,
  });

  return {
    invoice,
    client,
    schedule,
    attempts,
    initiatorNames,
    intent,
    method,
    currency,
    outstandingAmount,
    outstandingMinor,
    decision,
    lastFailure,
  };
}

function stripeDashboardUrl(intent: Stripe.PaymentIntent | null) {
  if (!intent) return null;
  return `https://dashboard.stripe.com/${intent.livemode ? "" : "test/"}payments/${intent.id}`;
}

function safeAttempt(
  attempt: Record<string, unknown>,
  livemode: boolean | null,
  initiatorName?: string | null,
) {
  const intentId = String(attempt.stripe_payment_intent_id || "");
  const brand = String(attempt.payment_method_brand || "Card").replaceAll("_", " ");
  const last4 = String(attempt.payment_method_last4 || "");
  return {
    id: attempt.id,
    attemptedAt: attempt.attempted_at,
    source: attempt.attempt_source,
    amount: Number(attempt.amount || 0),
    currency: attempt.currency,
    paymentMethod: last4 ? `${brand} •••• ${last4}` : brand,
    status: attempt.outcome,
    failureReason: attempt.failure_message,
    initiatedBy:
      initiatorName ||
      attempt.initiated_role ||
      (attempt.attempt_source === "automatic" ? "System" : "Administrator"),
    stripeUrl:
      intentId && livemode !== null
        ? `https://dashboard.stripe.com/${livemode ? "" : "test/"}payments/${intentId}`
        : null,
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await authorizedActor(request);
    const { id } = await params;
    const state = await loadRetryState(actor, id);
    const latestAttempt = state.attempts[0] || null;
    const failureMessage =
      latestAttempt?.failure_message ||
      state.lastFailure?.message ||
      state.invoice.payment_failure_message ||
      null;
    const adviceCode =
      latestAttempt?.issuer_advice_code || state.lastFailure?.adviceCode || null;
    return Response.json({
      invoice: {
        id: state.invoice.id,
        invoiceNumber: state.invoice.invoice_number,
        customerName: state.client?.name || "Customer",
        amount: state.outstandingAmount,
        currency: state.currency,
      },
      failure: {
        failed: Boolean(
          failureMessage || state.invoice.stripe_checkout_status === "failed",
        ),
        attemptedAt: latestAttempt?.attempted_at || state.invoice.payment_failed_at,
        reason: failureMessage,
        paymentMethod: state.method?.label || "Authorized payment method unavailable",
        authorizationActive: Boolean(
          state.client?.autopay_enabled && state.client?.autopay_consent_at,
        ),
        issuerAdvice:
          adviceCode === "do_not_try_again"
            ? "Do not try again"
            : adviceCode === "try_again_later"
              ? "Try again later"
              : adviceCode
                ? adviceCode.replaceAll("_", " ")
                : "No issuer advice supplied",
        attemptCount: state.attempts.length,
        stripeUrl: stripeDashboardUrl(state.intent),
      },
      retry: state.decision,
      reconciliationPending:
        state.intent?.status === "succeeded" &&
        String(state.invoice.status).toLowerCase() !== "paid",
      attempts: state.attempts.map((attempt) =>
        safeAttempt(
          attempt,
          state.intent?.livemode ?? null,
          state.initiatorNames.get(attempt.initiated_by),
        ),
      ),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load AutoPay recovery";
    return Response.json({ error: message }, { status: forbiddenStatus(message) });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let actor: Actor | null = null;
  let attemptId: string | null = null;
  try {
    actor = await authorizedActor(request);
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { requestId?: unknown };
    const requestId = String(body.requestId || "").trim();
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(requestId)) {
      return Response.json({ error: "A valid retry request identifier is required" }, { status: 400 });
    }

    const priorRequest = await actor.admin
      .from("invoice_payment_attempts")
      .select("*")
      .eq("invoice_id", id)
      .eq("request_key", requestId)
      .maybeSingle();
    if (priorRequest.error) throw new Error(priorRequest.error.message);
    if (priorRequest.data && priorRequest.data.outcome !== "processing") {
      return Response.json({
        status: priorRequest.data.outcome,
        message:
          priorRequest.data.outcome === "succeeded"
            ? "Payment has already been reconciled."
            : priorRequest.data.outcome === "reconciliation_pending"
              ? "Payment received — reconciliation pending."
              : "This retry request has already completed.",
      });
    }
    let state = await loadRetryState(actor, id, priorRequest.data?.id);
    if (!state.decision.eligible) {
      return Response.json(
        { error: state.decision.message, code: state.decision.code },
        { status: state.decision.code === "payment_in_progress" ? 409 : 422 },
      );
    }
    if (!state.intent || !state.client || !state.method) {
      return Response.json({ error: "The original authorized payment is unavailable" }, { status: 422 });
    }
    const authorizedPaymentMethod = state.method;

    const started = await beginInvoicePaymentAttempt(actor.admin, {
      invoiceId: state.invoice.id,
      amount: state.outstandingAmount,
      currency: state.currency,
      source: "manual",
      requestKey: requestId,
      initiatedBy: actor.user.id,
      initiatedRole: normalizeRole(actor.profile.role),
      paymentIntentId: state.intent.id,
      customerId: state.client.stripe_customer_id,
      paymentMethod: state.method,
    });
    if (!started.attempt || started.concurrent) {
      return Response.json(
        { error: "Another payment attempt is already processing for this invoice." },
        { status: 409 },
      );
    }
    const currentAttemptId = String(started.attempt.id);
    attemptId = currentAttemptId;
    if (started.reused && started.attempt.outcome !== "processing") {
      return Response.json({
        status: started.attempt.outcome,
        message:
          started.attempt.outcome === "succeeded"
            ? "Payment has already been reconciled."
            : "This retry request has already completed.",
      });
    }

    // Re-read Stripe after acquiring the shared automatic/manual lock.
    const intent = await getStripe().paymentIntents.retrieve(state.intent.id);
    state = await loadRetryState(actor, id);
    const activeIgnoringCurrent = state.attempts.some(
      (attempt) =>
        attempt.id !== currentAttemptId &&
        ["processing", "reconciliation_pending"].includes(attempt.outcome),
    );
    const decision = evaluateAutopayRetry({
      invoiceStatus: state.invoice.status,
      outstandingMinor: state.outstandingMinor,
      autopayAuthorized: Boolean(
        state.client?.autopay_enabled &&
          state.client?.autopay_consent_at &&
          state.client?.stripe_customer_id &&
          state.client?.stripe_default_payment_method_id,
      ),
      scheduleAuthorized: Boolean(
        state.invoice.generated_from_recurring &&
          state.schedule?.status === "active" &&
          state.schedule?.autopay_enabled === true,
      ),
      paymentMethodOwnedByCustomer: state.method?.customerId === state.client?.stripe_customer_id,
      intentMatchesInvoice:
        intent.id === state.invoice.stripe_payment_intent_id &&
        intent.metadata.kairo_invoice_id === state.invoice.id &&
        intent.metadata.kairo_client_id === state.invoice.client_id,
      intentMatchesCustomer: stripeId(intent.customer) === state.client?.stripe_customer_id,
      intentMatchesAmount: intent.amount === state.outstandingMinor,
      intentMatchesCurrency: intent.currency.toUpperCase() === state.currency,
      intentStatus: intent.status,
      adviceCode: paymentIntentFailure(intent).adviceCode,
      lastAttemptAt: state.attempts.find((attempt) => attempt.id !== currentAttemptId)?.attempted_at,
      recentManualAttempts: Math.max(0, state.attempts.filter((attempt) => attempt.attempt_source === "manual").length - 1),
      successfulPaymentExists: false,
      activePaymentExists: activeIgnoringCurrent,
    });
    if (!decision.eligible) {
      await completeInvoicePaymentAttempt(actor.admin, currentAttemptId, {
        outcome: "failed",
        paymentIntent: intent,
        failure: {
          errorCode: decision.code,
          declineCode: null,
          adviceCode: null,
          networkAdviceCode: null,
          message: decision.message,
        },
      });
      return Response.json({ error: decision.message, code: decision.code }, { status: 422 });
    }

    const confirmed = await getStripe().paymentIntents.confirm(
      intent.id,
      {
        ...(intent.status === "requires_payment_method"
          ? { payment_method: authorizedPaymentMethod.id }
          : {}),
        off_session: true,
      },
      { idempotencyKey: started.attempt.idempotency_key },
    );

    if (confirmed.status === "succeeded") {
      await completeInvoicePaymentAttempt(actor.admin, currentAttemptId, {
        outcome: "reconciliation_pending",
        paymentIntent: confirmed,
      });
      const publicInvoice = await loadPublicInvoice(
        actor.admin,
        String(state.invoice.public_payment_token),
      );
      if (!publicInvoice) throw new Error("Invoice not found");
      try {
        await reconcileStripePaymentIntent({
          admin: actor.admin,
          invoice: publicInvoice,
          paymentIntent: confirmed,
          origin: "status",
        });
        await completeInvoicePaymentAttempt(actor.admin, currentAttemptId, {
          outcome: "succeeded",
          paymentIntent: confirmed,
        });
        await actor.admin.from("invoice_activities").insert({
          invoice_id: state.invoice.id,
          event_type: "autopay_retry_succeeded",
          description: "Manual AutoPay retry succeeded and was reconciled",
        });
        return Response.json({ status: "paid", message: "Payment completed successfully." });
      } catch (reconciliationError) {
        console.error("Manual AutoPay reconciliation pending", {
          invoiceId: state.invoice.id,
          paymentIntentId: confirmed.id,
          error: reconciliationError instanceof Error ? reconciliationError.message : "Unknown error",
        });
        return Response.json(
          {
            status: "reconciliation_pending",
            message: "Payment received — reconciliation pending.",
          },
          { status: 202 },
        );
      }
    }

    if (confirmed.status === "processing") {
      await completeInvoicePaymentAttempt(actor.admin, currentAttemptId, {
        outcome: "reconciliation_pending",
        paymentIntent: confirmed,
      });
      return Response.json(
        { status: "processing", message: "Payment is processing." },
        { status: 202 },
      );
    }

    const failure = paymentIntentFailure(confirmed);
    const outcome = confirmed.status === "requires_action" ? "action_required" : "failed";
    await completeInvoicePaymentAttempt(actor.admin, currentAttemptId, {
      outcome,
      paymentIntent: confirmed,
      failure,
    });
    return Response.json({ error: failure.message, code: outcome }, { status: 422 });
  } catch (error) {
    const failure = stripeFailure(error);
    if (actor && attemptId) {
      try {
        const attempt = await actor.admin
          .from("invoice_payment_attempts")
          .select("stripe_payment_intent_id,invoice_id")
          .eq("id", attemptId)
          .single();
        const latest = attempt.data?.stripe_payment_intent_id
          ? await getStripe().paymentIntents.retrieve(attempt.data.stripe_payment_intent_id)
          : null;
        if (latest?.status === "succeeded" || latest?.status === "processing") {
          await completeInvoicePaymentAttempt(actor.admin, attemptId, {
            outcome: "reconciliation_pending",
            paymentIntent: latest,
          });
          return Response.json(
            {
              status: "reconciliation_pending",
              message: "Payment received — reconciliation pending.",
            },
            { status: 202 },
          );
        }
        await completeInvoicePaymentAttempt(actor.admin, attemptId, {
          outcome: failure.errorCode === "authentication_required" ? "action_required" : "failed",
          paymentIntent: latest,
          failure,
        });
        if (attempt.data?.invoice_id) {
          await actor.admin
            .from("invoices")
            .update({
              stripe_checkout_status: "failed",
              payment_failed_at: new Date().toISOString(),
              payment_failure_message: failure.message,
            })
            .eq("id", attempt.data.invoice_id);
          await actor.admin.from("invoice_activities").insert({
            invoice_id: attempt.data.invoice_id,
            event_type: "autopay_retry_failed",
            description: `Manual AutoPay retry failed: ${failure.message}`,
          });
        }
      } catch (persistenceError) {
        console.error("Unable to persist manual AutoPay retry failure", persistenceError);
      }
    }
    const message = error instanceof Error ? error.message : failure.message;
    return Response.json(
      { error: failure.message },
      { status: forbiddenStatus(message) || 500 },
    );
  }
}
