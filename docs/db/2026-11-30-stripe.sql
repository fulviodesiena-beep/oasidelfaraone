-- Pagamento online con Stripe e cancellazione con rimborso del 75% — da eseguire in Lovable → Cloud → SQL PRIMA del merge.
alter table public.bookings add column if not exists stripe_session_id text;
alter table public.bookings add column if not exists stripe_payment_intent text;
alter table public.bookings add column if not exists refunded_amount numeric not null default 0;
alter table public.bookings add column if not exists cancelled_at timestamptz;
create unique index if not exists bookings_stripe_session_id_key on public.bookings (stripe_session_id) where stripe_session_id is not null;

-- Le prenotazioni online nascono come `option` con scadenza di 35 minuti (bloccano il calendario mentre l'ospite paga)
-- e diventano `confirmed` dal webhook Stripe. Nessuna nuova policy: tutto passa lato server con la service role.
-- Segreti in Cloud → Secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (vedi docs/stripe-setup.md).
