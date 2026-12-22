"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type RecoveryData = {
  invoice: {
    invoiceNumber: number | null;
    customerName: string;
    amount: number;
    currency: string;
  };
  failure: {
    failed: boolean;
    attemptedAt: string | null;
    reason: string | null;
    paymentMethod: string;
    authorizationActive: boolean;
    issuerAdvice: string;
    attemptCount: number;
    stripeUrl: string | null;
  };
  retry: {
    eligible: boolean;
    code: string;
    message: string;
    retryAfter: string | null;
  };
  reconciliationPending: boolean;
  attempts: Array<{
    id: string;
    attemptedAt: string;
    source: "automatic" | "manual";
    amount: number;
    currency: string;
    paymentMethod: string;
    status: string;
    failureReason: string | null;
    initiatedBy: string;
    stripeUrl: string | null;
  }>;
};

function money(currency: string, amount: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(amount);
}

function dateTime(value: string | null) {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function statusLabel(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

export default function AutopayRecovery({
  invoiceId,
  enabled,
  onUpdated,
}: {
  invoiceId: string;
  enabled: boolean;
  onUpdated: () => void;
}) {
  const [data, setData] = useState<RecoveryData | null>(null);
  const [error, setError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [resultMessage, setResultMessage] = useState("");

  const load = useCallback(async () => {
    if (!enabled) return;
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) return;
    const response = await fetch(`/api/invoices/${invoiceId}/autopay-retry`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const result = (await response.json().catch(() => ({}))) as RecoveryData & {
      error?: string;
    };
    if (!response.ok) {
      setError(result.error || "Unable to load AutoPay recovery details.");
      return;
    }
    setData(result);
    setError("");
  }, [enabled, invoiceId]);

  useEffect(() => {
    void load();
  }, [load]);

  function openDialog() {
    setRequestId(crypto.randomUUID());
    setResultMessage("");
    setDialogOpen(true);
  }

  async function retry() {
    if (!requestId || retrying) return;
    setRetrying(true);
    setError("");
    const session = await supabase.auth.getSession();
    const token = session.data.session?.access_token;
    if (!token) {
      setError("Your session has expired. Please sign in again.");
      setRetrying(false);
      return;
    }
    try {
      const response = await fetch(`/api/invoices/${invoiceId}/autopay-retry`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ requestId }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!response.ok && response.status !== 202) {
        setError(result.error || "Unable to retry AutoPay.");
        return;
      }
      setResultMessage(result.message || "Payment retry submitted.");
      setDialogOpen(false);
      await load();
      onUpdated();
    } catch {
      setError(
        "The payment response is uncertain. Refresh before trying again; Kairo will verify Stripe first.",
      );
    } finally {
      setRetrying(false);
    }
  }

  if (!enabled || (!data && !error)) return null;
  if (!data) {
    return (
      <div className="rounded-3xl border border-red-200 bg-red-50 p-5 text-sm font-semibold text-red-700">
        {error}
      </div>
    );
  }
  if (!data.failure.failed && !data.attempts.length && !data.reconciliationPending) {
    return null;
  }

  return (
    <>
      <section className="rounded-3xl border border-red-200 bg-gradient-to-br from-white to-red-50/70 p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-red-600">
              {data.reconciliationPending ? "Payment reconciliation" : "AutoPay failed"}
            </p>
            <h2 className="mt-2 text-xl font-bold text-slate-950">
              {data.reconciliationPending
                ? "Payment received — reconciliation pending"
                : data.failure.reason || "The authorized payment was not completed"}
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Last attempt: {dateTime(data.failure.attemptedAt)}
            </p>
          </div>
          <span className="rounded-full bg-red-100 px-3 py-1.5 text-xs font-bold text-red-700 ring-1 ring-red-200">
            {data.failure.attemptCount} attempt{data.failure.attemptCount === 1 ? "" : "s"}
          </span>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Amount", money(data.invoice.currency, data.invoice.amount)],
            ["Payment method", data.failure.paymentMethod],
            ["Authorization", data.failure.authorizationActive ? "Active" : "Unavailable"],
            ["Issuer advice", data.failure.issuerAdvice],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl border border-white bg-white/90 p-4 shadow-sm">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">{label}</p>
              <p className="mt-2 text-sm font-bold text-slate-800">{value}</p>
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-red-100 pt-5">
          <button
            type="button"
            onClick={openDialog}
            disabled={!data.retry.eligible || retrying || data.reconciliationPending}
            className="rounded-xl bg-[var(--kairo-primary)] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-blue-900/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none"
          >
            {retrying ? "Retrying…" : "Retry AutoPay"}
          </button>
          {data.failure.stripeUrl ? (
            <a
              href={data.failure.stripeUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-bold text-[var(--kairo-primary)] hover:bg-blue-50"
            >
              View in Stripe ↗
            </a>
          ) : null}
          {!data.retry.eligible ? (
            <p className="max-w-2xl text-xs font-semibold text-slate-500">{data.retry.message}</p>
          ) : null}
        </div>
        {error ? <p className="mt-4 rounded-xl bg-red-100 px-4 py-3 text-sm font-semibold text-red-800">{error}</p> : null}
        {resultMessage ? <p className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{resultMessage}</p> : null}
      </section>

      {data.attempts.length ? (
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--kairo-primary)]">Payment history</p>
              <h2 className="mt-2 text-xl font-bold text-slate-950">Payment Attempts</h2>
            </div>
            <p className="text-xs text-slate-400">Newest first</p>
          </div>
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">
                  {['#', 'Date & time', 'Source', 'Amount', 'Payment method', 'Status', 'Initiated by', 'Stripe'].map((heading) => (
                    <th key={heading} className="px-3 py-3">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.attempts.map((attempt, index) => (
                  <tr key={attempt.id} className="border-b border-slate-100 align-top last:border-0">
                    <td className="px-3 py-4 text-sm font-bold text-slate-500">{data.attempts.length - index}</td>
                    <td className="px-3 py-4 text-sm text-slate-600">{dateTime(attempt.attemptedAt)}</td>
                    <td className="px-3 py-4 text-sm capitalize text-slate-600">{attempt.source}</td>
                    <td className="px-3 py-4 text-sm font-bold text-slate-800">{money(attempt.currency, attempt.amount)}</td>
                    <td className="px-3 py-4 text-sm text-slate-600">{attempt.paymentMethod}</td>
                    <td className="px-3 py-4">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${attempt.status === 'succeeded' ? 'bg-emerald-50 text-emerald-700' : attempt.status === 'failed' || attempt.status === 'action_required' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                        {statusLabel(attempt.status)}
                      </span>
                      {attempt.failureReason ? <p className="mt-2 max-w-52 text-xs text-red-600">{attempt.failureReason}</p> : null}
                    </td>
                    <td className="px-3 py-4 text-sm capitalize text-slate-600">{attempt.initiatedBy}</td>
                    <td className="px-3 py-4 text-sm">
                      {attempt.stripeUrl ? <a href={attempt.stripeUrl} target="_blank" rel="noreferrer" className="font-bold text-[var(--kairo-primary)] hover:underline">View ↗</a> : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {dialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="retry-autopay-title">
          <div className="w-full max-w-lg rounded-3xl bg-white p-7 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--kairo-primary)]">Payment confirmation</p>
                <h2 id="retry-autopay-title" className="mt-2 text-2xl font-bold text-slate-950">Retry AutoPay</h2>
              </div>
              <button type="button" onClick={() => setDialogOpen(false)} disabled={retrying} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-xl text-slate-500 hover:bg-slate-200 disabled:opacity-50">×</button>
            </div>
            <div className="mt-6 space-y-3 rounded-2xl bg-slate-50 p-5">
              <div className="flex justify-between gap-4"><span className="text-sm text-slate-500">Customer</span><strong className="text-right text-sm text-slate-900">{data.invoice.customerName}</strong></div>
              <div className="flex justify-between gap-4"><span className="text-sm text-slate-500">Invoice</span><strong className="text-right text-sm text-slate-900">#{data.invoice.invoiceNumber}</strong></div>
              <div className="flex justify-between gap-4"><span className="text-sm text-slate-500">Outstanding amount</span><strong className="text-right text-sm text-slate-900">{money(data.invoice.currency, data.invoice.amount)}</strong></div>
              <div className="flex justify-between gap-4"><span className="text-sm text-slate-500">Payment method</span><strong className="text-right text-sm text-slate-900">{data.failure.paymentMethod}</strong></div>
              <div className="border-t border-slate-200 pt-3"><span className="text-sm text-slate-500">Previous failure</span><p className="mt-1 text-sm font-semibold text-red-700">{data.failure.reason || 'Payment was not completed.'}</p></div>
            </div>
            <p className="mt-5 text-sm leading-6 text-slate-600">This action will attempt to charge the customer&apos;s authorized payment method for the outstanding invoice amount.</p>
            <div className="mt-7 flex justify-end gap-3">
              <button type="button" onClick={() => setDialogOpen(false)} disabled={retrying} className="rounded-xl border border-slate-200 px-5 py-3 text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
              <button type="button" onClick={() => void retry()} disabled={retrying} className="rounded-xl bg-[var(--kairo-primary)] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-blue-900/15 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none">{retrying ? 'Retrying…' : 'Confirm Retry'}</button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
