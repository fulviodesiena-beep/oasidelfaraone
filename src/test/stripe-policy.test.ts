import { describe, expect, it } from "vitest";
import { CANCEL_DAYS, CANCEL_FEE_PCT, HOLD_MINUTES, CHECKOUT_MINUTES, cancelDeadline, cancellationQuote, checkoutParams, romeToday, toCents, verifyStripeSignature } from "@/lib/stripe-policy";

describe("cancellation policy: until 20 days before, 25 % kept", () => {
  const base = { checkIn: "2027-06-30", paidCents: toCents(840), status: "confirmed" };
  it("matches the owner's rules", () => {
    expect(CANCEL_DAYS).toBe(20);
    expect(CANCEL_FEE_PCT).toBe(25);
  });
  it("the deadline is check-in minus 20 days", () => {
    expect(cancelDeadline("2027-06-30")).toBe("2027-06-10");
    expect(cancelDeadline("2027-03-05")).toBe("2027-02-13");
  });
  it("refunds 75 % up to and including the deadline", () => {
    expect(cancellationQuote({ ...base, today: "2027-05-01" })).toEqual({ allowed: true, reason: null, deadline: "2027-06-10", feeCents: 21000, refundCents: 63000 });
    expect(cancellationQuote({ ...base, today: "2027-06-10" }).allowed).toBe(true);
  });
  it("refunds nothing online after the deadline", () => {
    const q = cancellationQuote({ ...base, today: "2027-06-11" });
    expect(q.allowed).toBe(false); expect(q.reason).toBe("too_late"); expect(q.refundCents).toBe(0);
  });
  it("never refunds twice or an unpaid booking", () => {
    expect(cancellationQuote({ ...base, status: "cancelled", today: "2027-05-01" }).reason).toBe("already_cancelled");
    expect(cancellationQuote({ ...base, paidCents: 0, today: "2027-05-01" }).reason).toBe("not_paid");
    expect(cancellationQuote({ ...base, refundedCents: 63000, today: "2027-05-01" }).refundCents).toBe(0);
  });
  it("rounds to the cent", () => {
    expect(cancellationQuote({ ...base, paidCents: 33333, today: "2027-05-01" })).toMatchObject({ feeCents: 8333, refundCents: 25000 });
  });
  it("uses the Rome calendar day", () => {
    expect(romeToday(new Date("2027-01-01T23:30:00Z"))).toBe("2027-01-02");
  });
});

describe("Stripe Checkout parameters", () => {
  it("charges the full amount in euro with the booking id attached", () => {
    const p = checkoutParams({ bookingId: "b-1", amountCents: 84000, description: "10/06 → 17/06", email: "g@x.it", locale: "en", successUrl: "https://s/ok?session_id={CHECKOUT_SESSION_ID}", cancelUrl: "https://s/no", expiresAt: 1_900_000_000_000, productName: "Oasi" });
    expect(p.get("mode")).toBe("payment");
    expect(p.get("line_items[0][price_data][unit_amount]")).toBe("84000");
    expect(p.get("line_items[0][price_data][currency]")).toBe("eur");
    expect(p.get("metadata[booking_id]")).toBe("b-1");
    expect(p.get("payment_intent_data[metadata][booking_id]")).toBe("b-1");
    expect(p.get("client_reference_id")).toBe("b-1");
    expect(p.get("success_url")).toContain("{CHECKOUT_SESSION_ID}");
    expect(p.get("expires_at")).toBe("1900000000");
    expect(p.get("locale")).toBe("en");
  });
  it("holds the dates a little longer than the Stripe session lives", () => {
    expect(CHECKOUT_MINUTES).toBeGreaterThanOrEqual(30);
    expect(HOLD_MINUTES).toBeGreaterThan(CHECKOUT_MINUTES);
  });
});

describe("webhook signature", () => {
  const secret = "whsec_test";
  const payload = '{"type":"checkout.session.completed"}';
  const sign = async (t: number, body = payload) => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
    return Array.from(mac, b => b.toString(16).padStart(2, "0")).join("");
  };
  it("accepts a valid, fresh signature", async () => {
    const t = 1_800_000_000;
    expect(await verifyStripeSignature(payload, `t=${t},v1=${await sign(t)}`, secret, t * 1000)).toBe(true);
  });
  it("rejects tampering, replays and missing headers", async () => {
    const t = 1_800_000_000;
    const v1 = await sign(t);
    expect(await verifyStripeSignature(`${payload} `, `t=${t},v1=${v1}`, secret, t * 1000)).toBe(false);
    expect(await verifyStripeSignature(payload, `t=${t},v1=${v1}`, secret, (t + 3600) * 1000)).toBe(false);
    expect(await verifyStripeSignature(payload, null, secret)).toBe(false);
    expect(await verifyStripeSignature(payload, `t=${t},v1=${v1}`, "")).toBe(false);
  });
});
