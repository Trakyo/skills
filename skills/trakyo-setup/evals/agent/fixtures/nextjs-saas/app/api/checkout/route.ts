import Stripe from "stripe";
import { NextResponse } from "next/server";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

// Stub: creates a Checkout session for the Pro plan.
export async function POST(request: Request) {
  const { userId, email } = (await request.json()) as { userId: string; email: string };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: email,
    line_items: [{ price: process.env.STRIPE_PRICE_PRO ?? "price_placeholder", quantity: 1 }],
    success_url: "https://example.com/thanks",
    cancel_url: "https://example.com/pricing",
    client_reference_id: userId,
  });
  return NextResponse.json({ url: session.url });
}
