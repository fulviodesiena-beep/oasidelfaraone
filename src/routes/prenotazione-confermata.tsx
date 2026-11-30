import { createFileRoute } from "@tanstack/react-router";
import { PaymentResultPage } from "@/components/site/StripePages";

// Stripe Checkout success_url: shows the booking once the webhook has confirmed the payment.
export const Route = createFileRoute("/prenotazione-confermata")({
  head: () => ({ meta: [{ title: "Prenotazione confermata — Oasi del Faraone" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: PaymentResultPage,
});
