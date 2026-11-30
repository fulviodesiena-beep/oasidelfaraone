// Online payment and cancellation policy (Stripe). Pure, browser- and worker-safe: the same rules
// drive the booking form text, the server checkout, the guest cancellation page and the tests.

/** Full payment at booking. Cancellation allowed until CANCEL_DAYS days before check-in, keeping CANCEL_FEE_PCT %. */
export const CANCEL_DAYS = 20;
export const CANCEL_FEE_PCT = 25;
/** Dates are held as an `option` while the guest is on the Stripe page; Stripe's minimum session life is 30 minutes. */
export const CHECKOUT_MINUTES = 30;
export const HOLD_MINUTES = CHECKOUT_MINUTES + 5;
export const STRIPE_SOURCE = "stripe";

export const toCents = (euro: number) => Math.round(euro * 100);
const dayMs = 86_400_000;
const utcDay = (k: string) => Date.parse(`${k.slice(0, 10)}T00:00:00Z`);
/** Today's date in Europe/Rome as YYYY-MM-DD (the policy speaks of calendar days in Italy). */
export const romeToday = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(now);

/** Last day on which the guest can still cancel with a refund (check-in minus CANCEL_DAYS days). */
export function cancelDeadline(checkIn: string) {
  return new Date(utcDay(checkIn) - CANCEL_DAYS * dayMs).toISOString().slice(0, 10);
}

/**
 * Cancellation quote for a booking paid `paidCents`, `refundedCents` of which were already refunded.
 * Allowed while today ≤ check-in − 20 days: the guest gets back 75 % of what was paid, 25 % is kept.
 * After the deadline nothing is refunded online (the guest can still write to Fulvio).
 */
export function cancellationQuote(input: { checkIn: string; paidCents: number; refundedCents?: number; today: string; status: string }) {
  const deadline = cancelDeadline(input.checkIn);
  const feeCents = Math.round((input.paidCents * CANCEL_FEE_PCT) / 100);
  const refundCents = Math.max(0, input.paidCents - feeCents - (input.refundedCents ?? 0));
  if (input.status === "cancelled") return { allowed: false as const, reason: "already_cancelled" as const, deadline, feeCents, refundCents: 0 };
  if (input.paidCents <= 0) return { allowed: false as const, reason: "not_paid" as const, deadline, feeCents: 0, refundCents: 0 };
  if (input.today > deadline) return { allowed: false as const, reason: "too_late" as const, deadline, feeCents, refundCents: 0 };
  return { allowed: true as const, reason: null, deadline, feeCents, refundCents };
}

/** Text of the policy shown before payment and on the cancellation page (translated in the locales). */
export const POLICY_TEXTS = [
  "Pagamento dell’intero soggiorno al momento della prenotazione, con carta, in modo sicuro tramite Stripe.",
  "Cancellazione possibile fino a 20 giorni prima dell’arrivo: ti rimborsiamo il 75% dell’importo pagato (il 25% viene trattenuto). Dopo, il soggiorno non è rimborsabile.",
  "Ho letto e accetto le condizioni di pagamento e cancellazione.",
] as const;

/** Stripe Checkout Session parameters (application/x-www-form-urlencoded, Stripe's bracket notation). */
export function checkoutParams(i: {
  bookingId: string; amountCents: number; description: string; email: string; locale: "it" | "en" | "de";
  successUrl: string; cancelUrl: string; expiresAt: number; productName: string;
}) {
  const p = new URLSearchParams();
  p.set("mode", "payment");
  p.set("client_reference_id", i.bookingId);
  p.set("customer_email", i.email);
  p.set("locale", i.locale);
  p.set("success_url", i.successUrl);
  p.set("cancel_url", i.cancelUrl);
  p.set("expires_at", String(Math.floor(i.expiresAt / 1000)));
  p.set("payment_method_types[0]", "card");
  p.set("line_items[0][quantity]", "1");
  p.set("line_items[0][price_data][currency]", "eur");
  p.set("line_items[0][price_data][unit_amount]", String(i.amountCents));
  p.set("line_items[0][price_data][product_data][name]", i.productName);
  p.set("line_items[0][price_data][product_data][description]", i.description);
  p.set("metadata[booking_id]", i.bookingId);
  p.set("payment_intent_data[metadata][booking_id]", i.bookingId);
  p.set("payment_intent_data[description]", `${i.productName} · ${i.description}`);
  return p;
}

/** Stripe-Signature check (v1 = HMAC-SHA256 of "timestamp.payload"), with a replay window. Web Crypto only. */
export async function verifyStripeSignature(payload: string, header: string | null, secret: string, now = Date.now(), toleranceSec = 300) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map(kv => kv.split("=") as [string, string]).filter(x => x.length === 2).map(([k, v]) => [k.trim(), v]));
  const signatures = header.split(",").filter(x => x.startsWith("v1=")).map(x => x.slice(3));
  const t = Number(parts["t"]);
  if (!t || !signatures.length || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = Array.from(mac, b => b.toString(16).padStart(2, "0")).join("");
  return signatures.some(s => s.length === hex.length && timingSafeEqual(s, hex));
}
function timingSafeEqual(a: string, b: string) { let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
