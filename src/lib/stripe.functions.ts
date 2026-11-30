// Online booking with full payment (Stripe Checkout) and self-service cancellation with a 75 % refund.
// Flow: the server re-checks dates and price, holds the dates as an `option` (35 min), opens a Checkout Session;
// the webhook confirms the booking when Stripe says "paid", or releases it when the session expires.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CHECKOUT_MINUTES, HOLD_MINUTES, STRIPE_SOURCE, cancellationQuote, checkoutParams, romeToday, toCents } from "./stripe-policy";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
type Lang = "it" | "en" | "de";

/** Whether online payment is switched on (both Stripe secrets present). The form falls back to the WhatsApp request otherwise. */
export const stripeEnabled = createServerFn({ method: "GET" }).handler(async () => {
  const { hasStripe } = await import("./stripe.server");
  return { enabled: hasStripe() };
});

type CheckoutInput = {
  checkIn: string; checkOut: string; adults: number; children: number; transfer: "oneWay" | "roundTrip" | null;
  name: string; email: string; phone: string; language: Lang; notes: string; acceptPolicy: boolean;
};

export const createCheckout = createServerFn({ method: "POST" })
  .inputValidator((i: CheckoutInput): CheckoutInput => {
    if (!DATE.test(i.checkIn) || !DATE.test(i.checkOut) || i.checkOut <= i.checkIn) throw new Error("Date non valide");
    const adults = Number(i.adults), children = Number(i.children);
    if (!Number.isInteger(adults) || !Number.isInteger(children) || adults < 1 || children < 0 || adults + children > 4) throw new Error("Numero di ospiti non valido (massimo 4).");
    const name = String(i.name ?? "").trim().slice(0, 120), email = String(i.email ?? "").trim().slice(0, 200), phone = String(i.phone ?? "").trim().slice(0, 40);
    if (name.length < 2 || !EMAIL.test(email) || phone.replace(/\D/g, "").length < 6) throw new Error("Inserisci nome, email e telefono validi.");
    if (i.acceptPolicy !== true) throw new Error("Per pagare devi accettare le condizioni di cancellazione.");
    const transfer = i.transfer === "oneWay" || i.transfer === "roundTrip" ? i.transfer : null;
    const language: Lang = i.language === "en" || i.language === "de" ? i.language : "it";
    return { checkIn: i.checkIn, checkOut: i.checkOut, adults, children, transfer, name, email, phone, language, notes: String(i.notes ?? "").slice(0, 1000), acceptPolicy: true };
  })
  .handler(async ({ data }) => {
    const { hasStripe, stripe } = await import("./stripe.server");
    if (!hasStripe()) throw new Error("Il pagamento online non è ancora attivo: invia la richiesta su WhatsApp.");
    const { quote, transferTotal, TRANSFER_PRICES, MAX_GUESTS } = await import("./pricing");
    const { ELISIR_ROOM_ID } = await import("./site-data");
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { SITE } = await import("./automations/run.server");

    // Price recomputed on the server: the browser total is never trusted.
    const [y1, m1, d1] = data.checkIn.split("-").map(Number), [y2, m2, d2] = data.checkOut.split("-").map(Number);
    const q = quote(new Date(y1!, m1! - 1, d1!), new Date(y2!, m2! - 1, d2!), transferTotal(data.transfer));
    if (data.adults + data.children > MAX_GUESTS) throw new Error("Massimo 4 ospiti.");
    if (data.checkIn <= romeToday()) throw new Error("Scegli un arrivo da domani in poi.");
    if (q.total === null || q.accommodation === null) throw new Error("Per queste date il prezzo è su richiesta: scrivi a Fulvio su WhatsApp.");
    if (q.minStayWarning) throw new Error(`Per queste date il soggiorno minimo è di ${q.minStayWarning} notti.`);

    // Availability: same rule as the admin live check (blocks + active bookings, expired options ignored).
    const [blocks, bks] = await Promise.all([
      db.from("availability_blocks").select("id").eq("room_id", ELISIR_ROOM_ID).lt("start_date", data.checkOut).gt("end_date", data.checkIn),
      db.from("bookings").select("id, status, option_expires_at").eq("room_id", ELISIR_ROOM_ID).not("status", "in", "(cancelled,pending)").lt("check_in", data.checkOut).gt("check_out", data.checkIn),
    ]);
    if (blocks.error || bks.error) throw new Error("Verifica disponibilità non riuscita, riprova.");
    const now = Date.now();
    const busy = blocks.data.length > 0 || bks.data.some(b => !(b.status === "option" && b.option_expires_at && Date.parse(b.option_expires_at) < now));
    if (busy) throw new Error("Queste date non sono più disponibili: scegline altre.");

    // Hold the dates while the guest pays (the no-overlap constraint makes a parallel checkout fail here).
    const transferLabel = data.transfer ? (data.transfer === "oneWay" ? "Transfer aeroporto · solo andata" : "Transfer aeroporto · andata e ritorno") : null;
    const ins = await db.from("bookings").insert({
      room_id: ELISIR_ROOM_ID, guest_name: data.name, guest_email: data.email, guest_phone: data.phone,
      check_in: data.checkIn, check_out: data.checkOut, adults: data.adults, children: data.children,
      status: "option", option_expires_at: new Date(now + HOLD_MINUTES * 60_000).toISOString(),
      total_nights: q.nightsCount, price_per_night: Math.round((q.accommodation / q.nightsCount) * 100) / 100, total_price: q.total,
      deposit_paid: 0, channel: "diretto", channel_commission: 0, source: STRIPE_SOURCE,
      extras: transferLabel ? [`${transferLabel} (${TRANSFER_PRICES[data.transfer!]} €)`] : [],
      notes: [`Prenotazione online con pagamento Stripe (lingua ${data.language}).`, data.notes.trim()].filter(Boolean).join("\n"),
    }).select("id").single();
    if (ins.error) throw new Error(ins.error.code === "23P01" ? "Queste date sono appena state prenotate: scegline altre." : "Prenotazione non riuscita, riprova.");
    const bookingId = ins.data.id;

    const { signToken } = await import("./automations/tokens");
    const hold = await signToken("hold", bookingId);
    const home = data.language === "it" ? SITE : `${SITE}/${data.language}`;
    const fmt = (k: string) => k.split("-").reverse().join("/");
    try {
      const session = await stripe<{ id: string; url: string }>("checkout/sessions", checkoutParams({
        bookingId, amountCents: toCents(q.total), email: data.email, locale: data.language,
        productName: "Oasi del Faraone · Elisir d'Oriente",
        description: `${fmt(data.checkIn)} → ${fmt(data.checkOut)} · ${q.nightsCount} notti · ${data.adults + data.children} ospiti${transferLabel ? ` · ${transferLabel}` : ""}`,
        successUrl: `${SITE}/prenotazione-confermata?session_id={CHECKOUT_SESSION_ID}${data.language === "it" ? "" : `&l=${data.language}`}`,
        cancelUrl: `${home}?pagamento=annullato&h=${encodeURIComponent(hold)}#book`,
        expiresAt: now + CHECKOUT_MINUTES * 60_000 + 30_000,
      }), { idempotencyKey: `checkout-${bookingId}` });
      await db.from("bookings").update({ stripe_session_id: session.id }).eq("id", bookingId);
      return { url: session.url };
    } catch (e) {
      await db.from("bookings").update({ status: "cancelled", option_expires_at: null, notes: "Checkout Stripe non avviato" }).eq("id", bookingId);
      throw e;
    }
  });

/** Guest pressed "back" on Stripe: release the held dates at once instead of waiting for the session to expire. */
export const releaseHold = createServerFn({ method: "POST" })
  .inputValidator((i: { token: string }) => ({ token: String(i?.token ?? "").slice(0, 400) }))
  .handler(async ({ data }) => {
    const { verifyToken } = await import("./automations/tokens");
    const id = await verifyToken("hold", data.token);
    if (!id) return { ok: false };
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { data: b } = await db.from("bookings").select("id, status, stripe_session_id").eq("id", id).maybeSingle();
    if (!b || b.status !== "option") return { ok: false };
    if (b.stripe_session_id) {
      const { stripe } = await import("./stripe.server");
      // Expire the session first: if it was paid in the meantime Stripe refuses and the booking stays.
      try { await stripe(`checkout/sessions/${b.stripe_session_id}/expire`, new URLSearchParams()); } catch { return { ok: false }; }
    }
    await db.from("bookings").update({ status: "cancelled", option_expires_at: null }).eq("id", id).eq("status", "option");
    return { ok: true };
  });

/** Success page: reads the booking created for this Checkout Session (confirmed by the webhook, usually within seconds). */
export const checkoutResult = createServerFn({ method: "POST" })
  .inputValidator((i: { sessionId: string }) => { const s = String(i?.sessionId ?? ""); if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(s)) throw new Error("Sessione non valida"); return { sessionId: s }; })
  .handler(async ({ data }) => {
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { data: b } = await db.from("bookings").select("id, status, guest_name, check_in, check_out, total_price, payment_verified_at").eq("stripe_session_id", data.sessionId).maybeSingle();
    if (!b) return { state: "unknown" as const };
    if (b.status === "confirmed" && b.payment_verified_at) {
      const { signToken } = await import("./automations/tokens");
      return { state: "paid" as const, firstName: b.guest_name.split(" ")[0] ?? "", checkIn: b.check_in, checkOut: b.check_out, total: Number(b.total_price), cancelToken: await signToken("cancel", b.id) };
    }
    return { state: b.status === "cancelled" ? ("cancelled" as const) : ("processing" as const) };
  });

async function loadForCancel(bookingId: string) {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { data: b } = await db.from("bookings").select("id, status, guest_name, check_in, check_out, deposit_paid, refunded_amount, stripe_payment_intent, source").eq("id", bookingId).maybeSingle();
  return { db, b };
}
const quoteFor = (b: { check_in: string; deposit_paid: number; refunded_amount: number | null; status: string }) =>
  cancellationQuote({ checkIn: b.check_in, paidCents: toCents(Number(b.deposit_paid)), refundedCents: toCents(Number(b.refunded_amount ?? 0)), today: romeToday(), status: b.status });

/** Refunds 75 % through Stripe and cancels the booking. Shared by the guest page and the admin button. */
async function cancelWithRefund(bookingId: string, by: "guest" | "admin") {
  const { db, b } = await loadForCancel(bookingId);
  if (!b) throw new Error("Prenotazione non trovata");
  const q = quoteFor(b);
  if (!q.allowed) throw new Error(q.reason === "too_late" ? "Il termine per cancellare con rimborso è scaduto: scrivi a Fulvio." : q.reason === "already_cancelled" ? "La prenotazione è già cancellata." : "Nessun pagamento online da rimborsare.");
  if (!b.stripe_payment_intent) throw new Error("Pagamento Stripe non trovato: il rimborso va fatto a mano.");
  const { stripe } = await import("./stripe.server");
  const p = new URLSearchParams({ payment_intent: b.stripe_payment_intent, amount: String(q.refundCents), reason: "requested_by_customer" });
  p.set("metadata[booking_id]", b.id); p.set("metadata[policy]", `cancellazione ${by}: rimborso 75%`);
  const refund = await stripe<{ id: string; status: string; amount: number }>("refunds", p, { idempotencyKey: `cancel-${b.id}` });
  const now = new Date().toISOString();
  const { error } = await db.from("bookings").update({
    status: "cancelled", cancelled_at: now, refunded_amount: Number(b.refunded_amount ?? 0) + refund.amount / 100,
    notes: `Cancellata (${by}) il ${now.slice(0, 10)}: rimborso ${(refund.amount / 100).toFixed(2)} € (Stripe ${refund.id}), trattenuto ${(q.feeCents / 100).toFixed(2)} €.`,
  }).eq("id", b.id);
  if (error) throw new Error(`Rimborso eseguito (${refund.id}) ma prenotazione non aggiornata: ${error.message}`);
  return { refunded: refund.amount / 100, kept: q.feeCents / 100 };
}

export const cancellationInfo = createServerFn({ method: "POST" })
  .inputValidator((i: { token: string }) => ({ token: String(i?.token ?? "").slice(0, 400) }))
  .handler(async ({ data }) => {
    const { verifyToken } = await import("./automations/tokens");
    const id = await verifyToken("cancel", data.token);
    if (!id) return { ok: false as const };
    const { b } = await loadForCancel(id);
    if (!b) return { ok: false as const };
    const q = quoteFor(b);
    return { ok: true as const, firstName: b.guest_name.split(" ")[0] ?? "", checkIn: b.check_in, checkOut: b.check_out, paid: Number(b.deposit_paid), allowed: q.allowed, reason: q.reason, deadline: q.deadline, refund: q.refundCents / 100, kept: q.feeCents / 100 };
  });

export const cancelByGuest = createServerFn({ method: "POST" })
  .inputValidator((i: { token: string }) => ({ token: String(i?.token ?? "").slice(0, 400) }))
  .handler(async ({ data }) => {
    const { verifyToken } = await import("./automations/tokens");
    const id = await verifyToken("cancel", data.token);
    if (!id) throw new Error("Link non valido.");
    return cancelWithRefund(id, "guest");
  });

/** Admin: same policy (75 % refund until 20 days before), e.g. when the guest asks by phone. */
export const cancelByAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { bookingId: string }) => { if (!/^[0-9a-f-]{36}$/i.test(i.bookingId)) throw new Error("Id non valido"); return i; })
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Non autorizzato");
    return cancelWithRefund(data.bookingId, "admin");
  });

/** Admin: private cancellation link to send to the guest. */
export const cancellationLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { bookingId: string }) => { if (!/^[0-9a-f-]{36}$/i.test(i.bookingId)) throw new Error("Id non valido"); return i; })
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Non autorizzato");
    const { signToken } = await import("./automations/tokens");
    const { SITE } = await import("./automations/run.server");
    return { url: `${SITE}/cancella/${await signToken("cancel", data.bookingId)}` };
  });
