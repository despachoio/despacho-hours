export const AUTOPAY_RETRY_WAIT_MS = 24 * 60 * 60 * 1000;
export const AUTOPAY_MANUAL_RETRY_LIMIT = 3;
export const AUTOPAY_RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type AutopayRetryDecision = {
  eligible: boolean;
  code: string;
  message: string;
  retryAfter: string | null;
};

export type AutopayRetryFacts = {
  invoiceStatus: string;
  outstandingMinor: number;
  autopayAuthorized: boolean;
  scheduleAuthorized: boolean;
  paymentMethodOwnedByCustomer: boolean;
  intentMatchesInvoice: boolean;
  intentMatchesCustomer: boolean;
  intentMatchesAmount: boolean;
  intentMatchesCurrency: boolean;
  intentStatus: string;
  adviceCode?: string | null;
  lastAttemptAt?: string | null;
  recentManualAttempts: number;
  successfulPaymentExists: boolean;
  activePaymentExists: boolean;
};

function blocked(code: string, message: string, retryAfter: string | null = null) {
  return { eligible: false, code, message, retryAfter } satisfies AutopayRetryDecision;
}

export function evaluateAutopayRetry(
  facts: AutopayRetryFacts,
  now = new Date(),
): AutopayRetryDecision {
  const status = facts.invoiceStatus.trim().toLowerCase();
  if (status === "paid" || facts.successfulPaymentExists) {
    return blocked("already_paid", "This invoice has already been paid.");
  }
  if (["draft", "void", "cancelled", "written_off"].includes(status)) {
    return blocked("invoice_not_payable", "This invoice is not eligible for payment.");
  }
  if (facts.outstandingMinor <= 0) {
    return blocked("no_outstanding_balance", "This invoice has no outstanding balance.");
  }
  if (!facts.autopayAuthorized || !facts.scheduleAuthorized) {
    return blocked(
      "authorization_missing",
      "AutoPay authorization is missing, revoked, or no longer covers this invoice.",
    );
  }
  if (!facts.intentMatchesInvoice) {
    return blocked("intent_mismatch", "The original payment does not belong to this invoice.");
  }
  if (!facts.intentMatchesCustomer) {
    return blocked("customer_mismatch", "The payment customer does not match this invoice.");
  }
  if (!facts.paymentMethodOwnedByCustomer) {
    return blocked(
      "payment_method_mismatch",
      "The authorized payment method is missing or does not belong to this customer.",
    );
  }
  if (!facts.intentMatchesAmount || !facts.intentMatchesCurrency) {
    return blocked(
      "payment_terms_changed",
      "The original payment amount or currency no longer matches the outstanding invoice.",
    );
  }
  if (facts.activePaymentExists) {
    return blocked(
      "payment_in_progress",
      "Another payment attempt is already processing for this invoice.",
    );
  }
  if (["succeeded", "processing", "requires_capture"].includes(facts.intentStatus)) {
    return blocked(
      "payment_in_progress",
      facts.intentStatus === "succeeded"
        ? "Payment was received and reconciliation is pending."
        : "A payment is already processing for this invoice.",
    );
  }
  if (facts.intentStatus === "requires_action") {
    return blocked(
      "authentication_required",
      "Customer authentication is required. Ask the customer to use the secure payment page.",
    );
  }
  if (facts.intentStatus === "canceled") {
    return blocked(
      "intent_canceled",
      "The original payment was cancelled and cannot be retried.",
    );
  }
  if (!["requires_payment_method", "requires_confirmation"].includes(facts.intentStatus)) {
    return blocked("intent_not_retryable", "Stripe does not allow this payment to be retried.");
  }
  if (facts.adviceCode === "do_not_try_again") {
    return blocked(
      "issuer_prohibited",
      "The card issuer has prohibited another attempt. Ask the customer to use another payment method.",
    );
  }
  if (facts.adviceCode === "try_again_later" && facts.lastAttemptAt) {
    const retryAt = new Date(facts.lastAttemptAt).getTime() + AUTOPAY_RETRY_WAIT_MS;
    if (Number.isFinite(retryAt) && retryAt > now.getTime()) {
      const retryAfter = new Date(retryAt).toISOString();
      return blocked(
        "retry_too_soon",
        `The issuer advised trying later. Retry after ${new Intl.DateTimeFormat("en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Asia/Kolkata",
        }).format(new Date(retryAfter))}.`,
        retryAfter,
      );
    }
  }
  if (facts.recentManualAttempts >= AUTOPAY_MANUAL_RETRY_LIMIT) {
    return blocked(
      "retry_limit_reached",
      "The manual retry limit has been reached for this payment. Ask the customer to use the secure payment page.",
    );
  }
  return {
    eligible: true,
    code: "eligible",
    message: "The authorized AutoPay payment can be retried.",
    retryAfter: null,
  };
}

export function userFriendlyStripeFailure(input: {
  code?: string | null;
  declineCode?: string | null;
  adviceCode?: string | null;
  message?: string | null;
}) {
  if (input.adviceCode === "do_not_try_again") {
    return "The card issuer has prohibited another payment attempt.";
  }
  if (input.adviceCode === "try_again_later") {
    return "The card issuer asked us to try again later.";
  }
  if (input.code === "authentication_required") {
    return "Customer authentication is required. The customer must use the secure payment page.";
  }
  if (input.declineCode === "insufficient_funds") {
    return "The payment method has insufficient funds.";
  }
  if (["expired_card", "card_expired"].includes(input.declineCode || input.code || "")) {
    return "The authorized card has expired.";
  }
  if (input.code === "card_declined" || input.declineCode) {
    return "The card issuer declined the payment.";
  }
  return input.message?.trim() || "Stripe could not complete the payment.";
}
