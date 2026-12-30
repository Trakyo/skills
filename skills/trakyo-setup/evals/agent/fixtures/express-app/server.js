import express from "express";

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.static("public"));

// Stub: a real app stores the user here.
app.post("/signup", (req, res) => {
  const email = String(req.body.email ?? "");
  if (!email.includes("@")) return res.status(400).json({ error: "invalid email" });
  res.status(201).json({ id: crypto.randomUUID(), email });
});

// Stub: a real app verifies the Stripe signature and records the payment.
app.post("/webhooks/stripe", express.raw({ type: "application/json" }), (req, res) => {
  const event = JSON.parse(req.body.toString());
  if (event.type === "checkout.session.completed") {
    // TODO: record the paid order for event.data.object.client_reference_id
  }
  res.json({ received: true });
});

app.listen(3000, () => console.log("listening on 3000"));
