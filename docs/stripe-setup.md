# Pagamento online con Stripe: cosa configurare

Finché mancano le chiavi, il sito funziona come oggi: richiesta su WhatsApp e bonifico. Quando ci sono entrambe le chiavi compare «Paga e prenota».

## Regole (in `src/lib/stripe-policy.ts`)
- Si paga l'intero soggiorno (alloggio + transfer) con carta al momento della prenotazione. La pulizia finale resta da pagare in reception.
- Mentre l'ospite è sulla pagina Stripe, le date restano bloccate come «opzione» per 35 minuti. Se non paga si liberano da sole (sessione scaduta) o subito (tasto «indietro»).
- Cancellazione fino a 20 giorni prima del check-in, dal link nell'email di conferma (A1) o dalla pagina di conferma: rimborso automatico del 75% sulla carta, il 25% viene trattenuto. Dopo quella data non c'è rimborso online. Dal gestionale: prenotazione → «Cancella e rimborsa 75%».
- Stripe non restituisce la sua commissione sui rimborsi.

## 1. SQL (prima del merge)
Lovable → Cloud → SQL: esegui `docs/db/2026-11-30-stripe.sql`.

## 2. Account Stripe
1. dashboard.stripe.com → crea l'account **a nome di chi incassa** (con i suoi documenti e l'IBAN su cui ricevere i soldi).
2. Prova prima in **modalità test**: Sviluppatori → Chiavi API → copia la **chiave segreta** (`sk_test_…`).
3. Sviluppatori → Webhook → Aggiungi endpoint:
   - URL: `https://oasidelfaraone.it/api/public/stripe-webhook`
   - Eventi: `checkout.session.completed`, `checkout.session.expired`
   - Copia il **segreto di firma** (`whsec_…`).
4. Lovable → Cloud → Secrets: `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET`.

## 3. Prova in test
Prenota sul sito con la carta di test `4242 4242 4242 4242` (scadenza futura qualsiasi, CVC qualsiasi). La prenotazione deve risultare «confermata» e pagata nel gestionale, e a Fulvio arriva l'email «Nuova prenotazione pagata». Poi prova la cancellazione dal link: in Stripe deve comparire il rimborso del 75%.

## 4. Passaggio al live
Ripeti i punti 2.2–2.4 in modalità live (`sk_live_…`, nuovo webhook live, nuovo `whsec_…`) e sostituisci i due segreti. In Gestionale → Automazioni lascia attiva **A1**: l'email di conferma porta il link per i documenti e quello per cancellare.
