import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Copy, CreditCard, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Booking } from "@/lib/admin";
import { cancelByAdmin, cancellationLink } from "@/lib/stripe.functions";
import { cancellationQuote, romeToday, toCents } from "@/lib/stripe-policy";

const eur = (n: number) => n.toLocaleString("it-IT", { style: "currency", currency: "EUR" });

/** Online-paid booking: payment summary, guest cancellation link and "cancel + 75 % refund" by policy. */
export function StripePanel({ booking }: { booking: Booking }) {
  const qc = useQueryClient();
  const linkFn = useServerFn(cancellationLink), cancelFn = useServerFn(cancelByAdmin);
  const [armed, setArmed] = useState(false);
  const q = cancellationQuote({ checkIn: booking.check_in, paidCents: toCents(Number(booking.deposit_paid)), refundedCents: toCents(Number(booking.refunded_amount ?? 0)), today: romeToday(), status: booking.status });
  const link = useMutation({
    mutationFn: () => linkFn({ data: { bookingId: booking.id } }),
    onSuccess: r => navigator.clipboard?.writeText(r.url).then(() => toast.success("Link di cancellazione copiato"), () => toast.message(r.url)),
    onError: (e: Error) => toast.error(e.message),
  });
  const cancel = useMutation({
    mutationFn: () => cancelFn({ data: { bookingId: booking.id } }),
    onSuccess: r => { toast.success(`Cancellata: rimborsati ${eur(r.refunded)}, trattenuti ${eur(r.kept)}`); qc.invalidateQueries({ queryKey: ["admin"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!booking.stripe_payment_intent) return null;
  return <div className="space-y-2 rounded-md border border-border p-3 text-sm sm:col-span-2">
    <p className="flex items-center gap-2"><CreditCard size={16} />Pagata online con Stripe: {eur(Number(booking.deposit_paid))}
      {Number(booking.refunded_amount) > 0 && <span className="text-muted-foreground"> · rimborsati {eur(Number(booking.refunded_amount))}</span>}</p>
    <p className="text-xs text-muted-foreground">{q.allowed ? `Cancellabile con rimborso del 75% (${eur(q.refundCents / 100)}) fino al ${q.deadline.split("-").reverse().join("/")}.` : q.reason === "too_late" ? `Termine di cancellazione con rimborso scaduto il ${q.deadline.split("-").reverse().join("/")}: eventuali rimborsi vanno fatti da Stripe a mano.` : "Nessun rimborso disponibile."}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={link.isPending} onClick={() => link.mutate()}><Copy />Link cancellazione per l'ospite</Button>
      {q.allowed && <Button size="sm" variant={armed ? "destructive" : "outline"} disabled={cancel.isPending} onClick={() => armed ? cancel.mutate() : setArmed(true)}><Undo2 />{armed ? `Conferma: rimborsa ${eur(q.refundCents / 100)}` : "Cancella e rimborsa 75%"}</Button>}
    </div>
  </div>;
}
