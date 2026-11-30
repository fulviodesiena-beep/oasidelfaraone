import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LanguageProvider, publicPath, useLanguage, type Language } from "@/lib/i18n";
import { cancelByGuest, cancellationInfo, checkoutResult } from "@/lib/stripe.functions";
import { POLICY_TEXTS } from "@/lib/stripe-policy";
import { trackEvent } from "@/lib/tracking";
import { Cartouche } from "./Cartouche";

/** Texts of the payment result and cancellation pages (translated in the locale dictionaries). */
export const STRIPE_PAGE_TEXTS = [
  "Prenotazione confermata", "Grazie {name}! Il pagamento è andato a buon fine.", "Soggiorno dal {from} al {to} · pagati {total}.",
  "Riceverai a breve l’email di conferma con il link per caricare i documenti dei viaggiatori.", "Stiamo registrando il pagamento…",
  "Il pagamento non risulta completato. Se hai ricevuto un addebito scrivi a Fulvio: +39 334 732 8158.", "Gestisci o cancella la prenotazione", "← Torna al sito",
  "Cancella la prenotazione", "Puoi cancellare fino al {date}: ti rimborsiamo {refund}, tratteniamo {kept} (25%).", "Il rimborso arriva sulla carta usata per pagare in 5–10 giorni lavorativi.",
  "Confermo la cancellazione", "Prenotazione cancellata. Rimborso di {refund} avviato sulla tua carta.", "Il termine per cancellare con rimborso era il {date}: ora il soggiorno non è rimborsabile. Per qualsiasi necessità scrivi a Fulvio: +39 334 732 8158.",
  "Questa prenotazione è già cancellata.", "Il link non è valido. Scrivi a Fulvio: +39 334 732 8158.", "Sei sicuro? La cancellazione non si può annullare.",
] as const;

const param = (k: string) => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(k));
function useLang() {
  const [lang, setLang] = useState<Language>("it");
  useEffect(() => { const l = param("l"); if (l === "en" || l === "de") setLang(l); }, []);
  return lang;
}
function Shell({ children }: { children: React.ReactNode }) {
  const { t, language } = useLanguage();
  return <main className="site-section min-h-svh"><div className="site-container max-w-xl space-y-6">
    <a href={publicPath(language)} className="brand"><Cartouche /><span>{t("Oasi del Faraone")}</span></a>
    {children}
    <p><a className="text-gold-light" href={publicPath(language)}>{t("← Torna al sito")}</a></p>
  </div></main>;
}
const useDate = () => { const { locale } = useLanguage(); return (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale.format, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };

export function PaymentResultPage() { return <LanguageProvider language={useLang()}><PaymentResult /></LanguageProvider>; }
function PaymentResult() {
  const { t, money, language } = useLanguage(); const date = useDate();
  const load = useServerFn(checkoutResult);
  const [r, setR] = useState<Awaited<ReturnType<typeof checkoutResult>> | null>(null);
  useEffect(() => {
    const id = param("session_id") ?? ""; let tries = 0; let stop = false;
    // The webhook usually lands within seconds: poll a few times before giving up.
    const tick = () => load({ data: { sessionId: id } }).then(x => {
      if (stop) return; setR(x);
      if (x.state === "paid") trackEvent("Purchase");
      else if ((x.state === "processing" || x.state === "unknown") && ++tries < 10) window.setTimeout(tick, 2000);
    }, () => setR({ state: "unknown" }));
    tick(); return () => { stop = true; };
  }, [load]);
  return <Shell>
    {(!r || r.state === "processing" || r.state === "unknown")
      ? <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="animate-spin" size={16} />{t("Stiamo registrando il pagamento…")}</p> : null}
    {r?.state === "paid" && <>
      <h1 className="flex items-center gap-3 font-display text-4xl"><Check className="text-success" />{t("Prenotazione confermata")}</h1>
      <p className="font-display text-2xl">{t("Grazie {name}! Il pagamento è andato a buon fine.", { name: r.firstName })}</p>
      <p>{t("Soggiorno dal {from} al {to} · pagati {total}.", { from: date(r.checkIn), to: date(r.checkOut), total: money(r.total) })}</p>
      <p className="text-muted-foreground">{t("Riceverai a breve l’email di conferma con il link per caricare i documenti dei viaggiatori.")}</p>
      <p className="text-sm text-muted-foreground">{t(POLICY_TEXTS[1])}</p>
      <Button asChild variant="outline"><a href={`/cancella/${encodeURIComponent(r.cancelToken)}${language === "it" ? "" : `?l=${language}`}`}>{t("Gestisci o cancella la prenotazione")}</a></Button>
    </>}
    {r?.state === "cancelled" && <p role="alert" className="text-destructive">{t("Il pagamento non risulta completato. Se hai ricevuto un addebito scrivi a Fulvio: +39 334 732 8158.")}</p>}
  </Shell>;
}

export function CancelPage() { return <LanguageProvider language={useLang()}><Cancel /></LanguageProvider>; }
function Cancel() {
  const { t, money } = useLanguage(); const date = useDate();
  const info = useServerFn(cancellationInfo), cancel = useServerFn(cancelByGuest);
  const [token, setToken] = useState("");
  const [d, setD] = useState<Awaited<ReturnType<typeof cancellationInfo>> | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { const tk = decodeURIComponent(window.location.pathname.split("/").pop() ?? ""); setToken(tk); info({ data: { token: tk } }).then(setD, () => setD({ ok: false })); }, [info]);
  return <Shell>
    <h1 className="font-display text-4xl">{t("Cancella la prenotazione")}</h1>
    {!d ? <Loader2 className="animate-spin" /> : !d.ok ? <p role="alert" className="text-destructive">{t("Il link non è valido. Scrivi a Fulvio: +39 334 732 8158.")}</p> : done !== null
      ? <p role="status" className="text-success">{t("Prenotazione cancellata. Rimborso di {refund} avviato sulla tua carta.", { refund: money(done) })}</p>
      : <>
        <p>{t("Soggiorno dal {from} al {to} · pagati {total}.", { from: date(d.checkIn), to: date(d.checkOut), total: money(d.paid) })}</p>
        {d.reason === "already_cancelled" ? <p>{t("Questa prenotazione è già cancellata.")}</p>
          : !d.allowed ? <p role="alert">{t("Il termine per cancellare con rimborso era il {date}: ora il soggiorno non è rimborsabile. Per qualsiasi necessità scrivi a Fulvio: +39 334 732 8158.", { date: date(d.deadline) })}</p>
          : <>
            <p className="text-lg" data-testid="refund-line">{t("Puoi cancellare fino al {date}: ti rimborsiamo {refund}, tratteniamo {kept} (25%).", { date: date(d.deadline), refund: money(d.refund), kept: money(d.kept) })}</p>
            <p className="text-sm text-muted-foreground">{t("Il rimborso arriva sulla carta usata per pagare in 5–10 giorni lavorativi.")}</p>
            <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={confirm} onChange={e => setConfirm(e.target.checked)} />{t("Sei sicuro? La cancellazione non si può annullare.")}</label>
            <Button variant="destructive" disabled={!confirm || busy} onClick={async () => { setBusy(true); setError(null); try { const r = await cancel({ data: { token } }); setDone(r.refunded); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}>
              {busy && <Loader2 className="animate-spin" />}{t("Confermo la cancellazione")}
            </Button>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </>}
      </>}
  </Shell>;
}
