import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const checkout = vi.fn();
vi.mock("@tanstack/react-start", async orig => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: { __name?: string }) => fn,
}));
vi.mock("@/lib/stripe.functions", () => ({
  stripeEnabled: () => Promise.resolve({ enabled: true }),
  releaseHold: () => Promise.resolve({ ok: true }),
  createCheckout: (i: unknown) => checkout(i),
}));
vi.mock("@/lib/newsletter.functions", () => ({ subscribeNewsletter: () => Promise.resolve({ ok: true }) }));
vi.mock("@/lib/inquiries", async orig => ({ ...(await orig<typeof import("@/lib/inquiries")>()), saveInquiryWithin: () => Promise.resolve(true) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: () => Promise.resolve({ data: [], error: null }) } }));

import { Booking } from "@/components/site/Booking";

function pickAndContinue() {
  const label = (d: Date) => d.toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" });
  const now = new Date(); const m = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  fireEvent.click(screen.getByLabelText("Mese successivo"));
  fireEvent.click(screen.getByRole("button", { name: label(new Date(m.getFullYear(), m.getMonth(), 10)) }));
  fireEvent.click(screen.getByRole("button", { name: label(new Date(m.getFullYear(), m.getMonth(), 15)) }));
  fireEvent.click(screen.getByRole("button", { name: /Vedi disponibilità/ }));
}
function fillContacts() {
  fireEvent.change(screen.getByLabelText("Nome completo"), { target: { value: "Mario Rossi" } });
  fireEvent.change(screen.getByLabelText("Telefono"), { target: { value: "+39 333 1234567" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "mario@example.com" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /informativa privacy/ }));
}

describe("booking with online payment (Stripe on)", () => {
  beforeEach(() => { checkout.mockReset(); });

  it("shows the policy and a pay button for the full total", async () => {
    render(<Booking extras={[]} toggleExtra={() => {}} />);
    pickAndContinue();
    const pay = await screen.findByRole("button", { name: /Paga .* e prenota/ });
    expect(pay).toBeTruthy();
    expect(screen.getByTestId("cancel-policy").textContent).toMatch(/20 giorni prima.*75%.*25%/);
    expect(screen.queryByTestId("iban")).toBeNull();
    expect(screen.getByRole("button", { name: /Chiedi prima a Fulvio/ })).toBeTruthy();
  });

  it("does not start the payment until the cancellation terms are accepted", async () => {
    render(<Booking extras={[]} toggleExtra={() => {}} />);
    pickAndContinue(); fillContacts();
    fireEvent.click(await screen.findByRole("button", { name: /Paga .* e prenota/ }));
    expect(await screen.findByText("Per pagare devi accettare le condizioni di cancellazione.")).toBeTruthy();
    expect(checkout).not.toHaveBeenCalled();
  });

  it("sends dates, guests and transfer to the server (which recomputes the price)", async () => {
    checkout.mockResolvedValue({ url: null });
    render(<Booking extras={[]} toggleExtra={() => {}} />);
    pickAndContinue(); fillContacts();
    fireEvent.click(screen.getByRole("checkbox", { name: /Transfer aeroporto/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Andata e ritorno/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /condizioni di pagamento e cancellazione/ }));
    fireEvent.click(screen.getByRole("button", { name: /Paga .* e prenota/ }));
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(1));
    const arg = checkout.mock.calls[0]![0].data;
    expect(arg).toMatchObject({ adults: 2, children: 0, transfer: "roundTrip", name: "Mario Rossi", email: "mario@example.com", acceptPolicy: true });
    expect(arg).not.toHaveProperty("total");
  });
});
