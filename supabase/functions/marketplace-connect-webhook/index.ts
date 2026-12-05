import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { connectStatus } from "../_shared/stripe-connect.ts";
async function verifyStripeSignature(raw: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=", 2))), timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !parts.v1) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parts.t}.${raw}`))), expected = [...signed].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return parts.v1.split(" ").some((candidate: string) => candidate.length === expected.length && [...candidate].reduce((acc, char, i) => acc | (char.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}
serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const secret = Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET"), url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || !url || !key) return new Response("Webhook is not configured", { status: 503 });
  const raw = await req.text();
  if (!await verifyStripeSignature(raw, req.headers.get("stripe-signature") || "", secret)) return new Response("Invalid signature", { status: 400 });
  try {
    const event = JSON.parse(raw), admin = createClient(url, key), obj = event.data?.object, accountId = event.account || obj?.account || (event.type === "account.updated" ? obj?.id : null);
    if (event.type === "account.updated" && accountId) {
      const status = connectStatus(obj);
      const { error } = await admin.from("stripe_connect_accounts").update({ details_submitted: status.detailsSubmitted, charges_enabled: status.chargesEnabled, payouts_enabled: status.payoutsEnabled, requirements_due: status.requirementsDue, updated_at: new Date().toISOString() }).eq("stripe_account_id", accountId);
      if (error) throw error;
    }
    if (["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"].includes(event.type) && obj?.metadata?.product_id && accountId) {
      const { data: seller, error: sellerError } = await admin.from("stripe_connect_accounts").select("seller_user_id,seller_email").eq("stripe_account_id", accountId).maybeSingle();
      if (sellerError) throw sellerError;
      if (seller) {
        const paid = ["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type) && obj.payment_status === "paid";
        const status = event.type === "checkout.session.expired" ? "cancelled" : event.type === "checkout.session.async_payment_failed" ? "failed" : paid ? "paid" : "pending";
        const { error } = await admin.from("marketplace_orders").upsert({ stripe_checkout_session_id: obj.id, stripe_payment_intent_id: typeof obj.payment_intent === "string" ? obj.payment_intent : null, stripe_account_id: accountId, seller_user_id: seller.seller_user_id, seller_email: seller.seller_email, product_id: obj.metadata.product_id, product_name: obj.metadata.product_name || "AfroMkt product", quantity: 1, amount_total: obj.amount_total || 0, currency: obj.currency || "eur", application_fee_amount: Number(obj.metadata.application_fee_amount || 0), buyer_email: obj.customer_details?.email || obj.customer_email || null, fulfillment_type: ["shipping", "pickup", "service", "digital"].includes(obj.metadata.fulfillment_type) ? obj.metadata.fulfillment_type : "shipping", status, updated_at: new Date().toISOString() }, { onConflict: "stripe_checkout_session_id" });
        if (error) throw error;
      }
    }
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  } catch (error) { console.error("Marketplace webhook failed", error instanceof Error ? error.message : "Unknown error"); return new Response("Webhook processing failed", { status: 500 }); }
});
