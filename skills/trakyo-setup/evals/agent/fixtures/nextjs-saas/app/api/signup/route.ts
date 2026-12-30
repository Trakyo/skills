import { NextResponse } from "next/server";

// Stub: a real app would create the user in its database here.
export async function POST(request: Request) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  if (!email.includes("@")) return NextResponse.json({ error: "invalid email" }, { status: 400 });
  const userId = crypto.randomUUID();
  return NextResponse.json({ id: userId, email }, { status: 201 });
}
