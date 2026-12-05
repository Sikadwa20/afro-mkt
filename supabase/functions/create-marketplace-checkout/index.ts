import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { stripeApi, applicationFeeAmount } from "../_shared/stripe-connect.ts";
const origins = new Set(["https://afro-mkt.com", "https://www.afro-mkt.com"]);
function reply(req: Request, body: unknown, status = 200) { const origin = req.headers.get("origin") || ""; return new Response(JSON.stringify(body), { status, headers: { "Access-Control-Allow-Origin": origins.has(origin) ? origin : "https://afro-mkt.com", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400", Vary: "Origin", "Content-Type": "application/json" } }); }
serve(async (req) => {
  if (req.method === "OPTIONS") return reply(req, {}, 204);
  if (req.method !== "POST") return reply(req, { error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!url || !key || !stripeKey) return reply(req, { error: "Buyer checkout is not configured." }, 503);
  try {
    const payload = await req.json(), id = typeof payload?.product_id === "string" ? payload.product_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply(req, { error: "Choose a valid product." }, 400);
    const admin = createClient(url, key);
    const { data: product, error } = await admin.from("products").select("id,seller_email,seller_name,name,price,description,category,image_url,fulfillment_type").eq("id", id).eq("is_active", true).eq("is_approved", true).maybeSingle();
    if (error) throw error;
    if (!product) return reply(req, { error: "This listing is no longer available." }, 404);
    const { data: seller, error: accountError } = await admin.from("stripe_connect_accounts").select("seller_user_id,stripe_account_id,details_submitted,charges_enabled,payouts_enabled").eq("seller_email", String(product.seller_email).toLowerCase()).maybeSingle();
    if (accountError) throw accountError;
    if (!seller?.stripe_account_id || !seller.details_submitted || !seller.charges_enabled || !seller.payouts_enabled) return reply(req, { error: "This seller cannot accept payments right now." }, 409);
    const amount = Math.round(Number(product.price) * 100);
    if (!Number.isSafeInteger(amount) || amount < 50 || amount > 10000000) return reply(req, { error: "This product price cannot be checked out." }, 400);
    const fee = applicationFeeAmount(amount, (name) => Deno.env.get(name));
    const body = new URLSearchParams({ mode: "payment", "line_items[0][price_data][currency]": "eur", "line_items[0][price_data][unit_amount]": String(amount), "line_items[0][price_data][product_data][name]": String(product.name).slice(0, 120), "line_items[0][quantity]": "1", success_url: "https://afro-mkt.com/success.html?marketplace=1&session_id={CHECKOUT_SESSION_ID}", cancel_url: "https://afro-mkt.com/shop.html?checkout=cancelled#products", "payment_intent_data[metadata][afromkt_product_id]": product.id, "payment_intent_data[metadata][afromkt_seller_id]": seller.seller_user_id, "metadata[product_id]": product.id, "metadata[seller_user_id]": seller.seller_user_id, "metadata[product_name]": String(product.name).slice(0, 120), "metadata[fulfillment_type]": product.fulfillment_type || "shipping", "metadata[application_fee_amount]": String(fee) });
    if (fee > 0) body.set("payment_intent_data[application_fee_amount]", String(fee));
    const session = await stripeApi(stripeKey, "checkout/sessions", { body, accountId: seller.stripe_account_id, idempotencyKey: `afromkt-product-${product.id}-${crypto.randomUUID()}` });
    return reply(req, { url: session.url });
  } catch (error) { console.error("Marketplace checkout failed", error instanceof Error ? error.message : "Unknown error"); return reply(req, { error: "Checkout could not start. Please try again." }, 502); }
});
