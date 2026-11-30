import { createFileRoute } from "@tanstack/react-router";
import { CancelPage } from "@/components/site/StripePages";

// Guest self-service cancellation (signed link): 75 % refund until 20 days before check-in.
export const Route = createFileRoute("/cancella/$token")({
  head: () => ({ meta: [{ title: "Cancella la prenotazione — Oasi del Faraone" }, { name: "robots", content: "noindex, nofollow" }, { name: "referrer", content: "no-referrer" }] }),
  component: CancelPage,
});
