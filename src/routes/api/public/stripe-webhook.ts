import { createFileRoute } from "@tanstack/react-router";

// Stripe → site. Register this URL in Stripe → Developers → Webhooks with the events
// checkout.session.completed and checkout.session.expired; its signing secret goes in STRIPE_WEBHOOK_SECRET.
// "paid" confirms the held booking; "expired" releases the dates. Every handler is idempotent (Stripe retries).
export const Route = createFileRoute("/api/public/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const payload = await request.text();
        const { verifyStripeSignature } = await import("@/lib/stripe-policy");
        const { stripeWebhookSecret } = await import("@/lib/stripe.server");
        if (!(await verifyStripeSignature(payload, request.headers.get("stripe-signature"), stripeWebhookSecret()))) return new Response("invalid signature", { status: 400 });
        const event = JSON.parse(payload) as { type: string; data: { object: { id: string; payment_status?: string; amount_total?: number | null; payment_intent?: string | null; client_reference_id?: string | null; metadata?: Record<string, string> } } };
        const s = event.data.object;
        const bookingId = s.metadata?.["booking_id"] ?? s.client_reference_id;
        if (!bookingId || !/^[0-9a-f-]{36}$/i.test(bookingId)) return Response.json({ ignored: true });
        const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
        const { data: b } = await db.from("bookings").select("id, status, guest_name, guest_email, check_in, check_out, total_price, stripe_session_id, payment_verified_at").eq("id", bookingId).maybeSingle();
        if (!b) return Response.json({ ignored: true });

        if (event.type === "checkout.session.expired") {
          if (b.status === "option") await db.from("bookings").update({ status: "cancelled", option_expires_at: null }).eq("id", b.id).eq("status", "option");
          return Response.json({ released: true });
        }
        if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") return Response.json({ ignored: true });
        if (s.payment_status !== "paid") return Response.json({ waiting: true });
        if (b.status === "confirmed" && b.payment_verified_at) return Response.json({ already: true });

        const now = new Date().toISOString();
        const paid = (s.amount_total ?? 0) / 100;
        const upd = await db.from("bookings").update({
          status: "confirmed", option_expires_at: null, deposit_paid: paid, payment_verified_at: now, confirmed_at: now,
          stripe_session_id: s.id, stripe_payment_intent: s.payment_intent ?? null, pipeline_stage: "confirmed",
        }).eq("id", b.id);
        if (upd.error) {
          // The dates were taken in the meantime (hold released and rebooked): never keep money for a stay we can't give.
          if (s.payment_intent) {
            const { stripe } = await import("@/lib/stripe.server");
            await stripe("refunds", new URLSearchParams({ payment_intent: s.payment_intent, reason: "duplicate" }), { idempotencyKey: `conflict-${b.id}` }).catch(() => {});
          }
          await db.from("bookings").update({ status: "cancelled", notes: `Pagamento ${s.id} rimborsato per intero: date non più disponibili (${upd.error.message}).` }).eq("id", b.id);
          return Response.json({ refunded: true });
        }
        // Fulvio is told at once; the guest gets A1 (confirmation, documents link, cancellation link) from the hourly automations.
        try {
          const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
          const { OWNER_EMAIL } = await import("@/lib/site-data");
          const { SITE } = await import("@/lib/automations/run.server");
          await sendTemplateEmail("oasi-message", OWNER_EMAIL, {
            templateData: {
              subject: `Nuova prenotazione pagata: ${b.guest_name} · ${b.check_in} → ${b.check_out}`,
              body: `${b.guest_name} ha prenotato e pagato online ${paid.toFixed(2)} € (Stripe ${s.id}).\nSoggiorno: ${b.check_in} → ${b.check_out}.\nEmail: ${b.guest_email ?? "—"}.\n\nLa prenotazione è già confermata nel gestionale: ricorda di chiedere i documenti per la delega.`,
              cta: { label: "Apri il gestionale", url: `${SITE}/admin/bookings` },
            },
            idempotencyKey: `stripe-paid-${b.id}`,
          });
        } catch (e) { console.error("[stripe-webhook] notifica proprietario:", (e as Error).message); }
        return Response.json({ confirmed: true });
      },
    },
  },
});
