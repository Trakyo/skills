import Stripe from "stripe";
import { NextResponse } from "next/server";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

// Stub: a real app verifies the signature, then records the payment.
export async function POST(request: Request) {
  const body = await request.text();
  const event = JSON.parse(body) as Stripe.Event;
  if (event.type === "checkout.session.completed") {
    // TODO: record the paid subscription for event.data.object.client_reference_id
  }
  return NextResponse.json({ received: true });
}
