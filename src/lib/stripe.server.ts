// Minimal Stripe REST client (server-only, no SDK: works on the Worker runtime).
// Secrets in Cloud → Secrets: STRIPE_SECRET_KEY (sk_test_… / sk_live_…) and STRIPE_WEBHOOK_SECRET (whsec_…).
const env = (k: string) => process.env[k]?.trim() ?? "";
export const hasStripe = () => !!env("STRIPE_SECRET_KEY") && !!env("STRIPE_WEBHOOK_SECRET");
export const stripeWebhookSecret = () => env("STRIPE_WEBHOOK_SECRET");

export async function stripe<T = Record<string, unknown>>(path: string, params?: URLSearchParams, opts: { method?: "GET" | "POST"; idempotencyKey?: string } = {}): Promise<T> {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Error("Stripe non configurato: manca STRIPE_SECRET_KEY.");
  const method = opts.method ?? (params ? "POST" : "GET");
  const res = await fetch(`https://api.stripe.com/v1/${path}${method === "GET" && params ? `?${params}` : ""}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": "2024-06-20",
      ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
    },
    body: method === "POST" ? (params?.toString() ?? "") : null,
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe: ${json.error?.message ?? res.status}`);
  return json;
}

export type CheckoutSession = { id: string; url: string | null; status: string; payment_status: string; amount_total: number | null; payment_intent: string | null; client_reference_id: string | null; metadata?: Record<string, string> };
