import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTOPAY_MANUAL_RETRY_LIMIT,
  evaluateAutopayRetry,
  userFriendlyStripeFailure,
} from "../src/lib/autopay-retry-policy";

const source = (path: string) => readFileSync(path, "utf8");

const eligible = {
  invoiceStatus: "sent",
  outstandingMinor: 12500,
  autopayAuthorized: true,
  scheduleAuthorized: true,
  paymentMethodOwnedByCustomer: true,
  intentMatchesInvoice: true,
  intentMatchesCustomer: true,
  intentMatchesAmount: true,
  intentMatchesCurrency: true,
  intentStatus: "requires_payment_method",
  adviceCode: null,
  lastAttemptAt: "2026-12-20T00:00:00.000Z",
  recentManualAttempts: 0,
  successfulPaymentExists: false,
  activePaymentExists: false,
};

describe("manual AutoPay retry policy", () => {
  it("allows an eligible failed off-session payment", () => {
    expect(evaluateAutopayRetry(eligible).eligible).toBe(true);
  });

  it.each([
    ["AutoPay disabled", { autopayAuthorized: false }, "authorization_missing"],
    ["revoked schedule", { scheduleAuthorized: false }, "authorization_missing"],
    ["wrong customer", { intentMatchesCustomer: false }, "customer_mismatch"],
    ["wrong payment method", { paymentMethodOwnedByCustomer: false }, "payment_method_mismatch"],
    ["already paid", { invoiceStatus: "paid" }, "already_paid"],
    ["concurrent retry", { activePaymentExists: true }, "payment_in_progress"],
    ["amount mismatch", { intentMatchesAmount: false }, "payment_terms_changed"],
    ["currency mismatch", { intentMatchesCurrency: false }, "payment_terms_changed"],
    ["authentication required", { intentStatus: "requires_action" }, "authentication_required"],
    ["issuer prohibition", { adviceCode: "do_not_try_again" }, "issuer_prohibited"],
  ])("blocks %s", (_name, override, code) => {
    expect(evaluateAutopayRetry({ ...eligible, ...override }).code).toBe(code);
  });

  it("enforces issuer try-again-later timing", () => {
    const decision = evaluateAutopayRetry(
      {
        ...eligible,
        adviceCode: "try_again_later",
        lastAttemptAt: "2026-12-22T08:00:00.000Z",
      },
      new Date("2026-12-22T09:00:00.000Z"),
    );
    expect(decision.code).toBe("retry_too_soon");
    expect(decision.retryAfter).toBe("2026-12-23T08:00:00.000Z");
  });

  it("enforces the rolling manual retry limit", () => {
    expect(
      evaluateAutopayRetry({
        ...eligible,
        recentManualAttempts: AUTOPAY_MANUAL_RETRY_LIMIT,
      }).code,
    ).toBe("retry_limit_reached");
  });

  it("returns safe decline messages", () => {
    expect(userFriendlyStripeFailure({ declineCode: "insufficient_funds" })).toBe(
      "The payment method has insufficient funds.",
    );
    expect(userFriendlyStripeFailure({ code: "authentication_required" })).toContain(
      "secure payment page",
    );
    expect(userFriendlyStripeFailure({ code: "card_declined" })).toBe(
      "The card issuer declined the payment.",
    );
  });
});

describe("AutoPay recovery integration contracts", () => {
  it("uses one shared database lock for automatic and manual attempts", () => {
    const migration = source(
      "supabase/migrations/202612220001_invoice_autopay_retry.sql",
    );
    const automatic = source("src/lib/stripe-autopay.ts");
    const manual = source("src/app/api/invoices/[id]/autopay-retry/route.ts");
    expect(migration).toContain("invoice_payment_attempts_one_active_idx");
    expect(migration).toContain("'processing', 'reconciliation_pending'");
    expect(automatic).toContain("beginInvoicePaymentAttempt");
    expect(manual).toContain("beginInvoicePaymentAttempt");
  });

  it("restricts the endpoint and never creates a replacement PaymentIntent", () => {
    const route = source("src/app/api/invoices/[id]/autopay-retry/route.ts");
    expect(route).toContain("hasSuperAdminAccess");
    expect(route).toContain("paymentIntents.retrieve");
    expect(route).toContain("paymentIntents.confirm");
    expect(route).not.toContain("paymentIntents.create");
  });

  it("uses persistent Stripe idempotency and defers paid state to reconciliation", () => {
    const route = source("src/app/api/invoices/[id]/autopay-retry/route.ts");
    const attempts = source("src/lib/stripe-autopay-attempts.ts");
    expect(attempts).toContain("idempotency_key: idempotencyKey");
    expect(route).toContain("idempotencyKey: started.attempt.idempotency_key");
    expect(route).toContain("reconcileStripePaymentIntent");
    expect(route).toContain("Payment received — reconciliation pending.");
  });

  it("keeps webhook and payment records idempotent", () => {
    const webhook = source("src/app/api/stripe/webhook/route.ts");
    const reconciliation = source("src/lib/stripe-reconciliation.ts");
    expect(webhook).toContain("recordPaymentIntentWebhookAttempt");
    expect(webhook).toContain("duplicate: true");
    expect(reconciliation).toContain('rpc: "record_stripe_invoice_payment"');
  });

  it("renders a guarded confirmation and disables repeated submission", () => {
    const component = source(
      "src/app/(app)/invoices/[id]/components/AutopayRecovery.tsx",
    );
    expect(component).toContain(
      "This action will attempt to charge the customer&apos;s authorized payment method",
    );
    expect(component).toContain("disabled={retrying}");
    expect(component).toContain("Payment Attempts");
  });
});
