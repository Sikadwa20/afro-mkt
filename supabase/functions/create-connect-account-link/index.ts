import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { verifiedUser } from "../_shared/auth.ts";
import { stripeApi, connectStatus } from "../_shared/stripe-connect.ts";

const allowedOrigins = new Set(["https://afro-mkt.com", "https://www.afro-mkt.com"]);
function reply(req: Request, body: unknown, status = 200) {
  const origin = req.headers.get("origin") || "";
  const cors = {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "https://afro-mkt.com",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return reply(req, {}, 204);
  if (req.method !== "POST") return reply(req, { error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey || !stripeSecretKey) return reply(req, { error: "Seller payouts are not configured yet." }, 503);

  try {
    const admin = createClient(supabaseUrl, serviceRoleKey);
    const user = await verifiedUser(req, admin);
    if (!user?.id || !user.email || !user.email_confirmed_at) {
      return reply(req, { error: "Sign in with a confirmed email to connect payouts." }, 401);
    }

    const email = user.email.trim().toLowerCase();
    const { data: existing, error: lookupError } = await admin.from("stripe_connect_accounts")
      .select("stripe_account_id,details_submitted,charges_enabled,payouts_enabled")
      .eq("seller_user_id", user.id).maybeSingle();
    if (lookupError) throw lookupError;

    let accountId = existing?.stripe_account_id as string | undefined;
    if (!accountId) {
      const country = (Deno.env.get("STRIPE_CONNECT_DEFAULT_COUNTRY") || "PT").toUpperCase();
      if (!/^[A-Z]{2}$/.test(country)) return reply(req, { error: "The seller payout country is misconfigured." }, 503);
      const body = new URLSearchParams({
        type: "express",
        country,
        email,
        "capabilities[card_payments][requested]": "true",
        "capabilities[transfers][requested]": "true",
        "business_profile[product_description]": "Products and services sold through the AfroMkt marketplace.",
        "metadata[afromkt_user_id]": user.id,
        "metadata[afromkt_seller_email]": email,
      });
      const account = await stripeApi(stripeSecretKey, "accounts", {
        body,
        idempotencyKey: `afromkt-connect-${user.id}`,
      });
      accountId = account.id;
      const status = connectStatus(account);
      const { error: saveError } = await admin.from("stripe_connect_accounts").upsert({
        seller_user_id: user.id,
        seller_email: email,
        stripe_account_id: accountId,
        details_submitted: status.detailsSubmitted,
        charges_enabled: status.chargesEnabled,
        payouts_enabled: status.payoutsEnabled,
        requirements_due: status.requirementsDue,
        updated_at: new Date().toISOString(),
      }, { onConflict: "seller_user_id" });
      if (saveError) throw saveError;
    }

    const link = await stripeApi(stripeSecretKey, "account_links", {
      body: new URLSearchParams({
        account: accountId,
        type: "account_onboarding",
        refresh_url: "https://afro-mkt.com/dashboard.html?connect=refresh",
        return_url: "https://afro-mkt.com/dashboard.html?connect=return",
        "collection_options[fields]": "currently_due",
      }),
    });
    return reply(req, { url: link.url });
  } catch (error) {
    console.error("Connect onboarding failed", error instanceof Error ? error.message : "Unknown error");
    return reply(req, { error: "Stripe could not start seller verification. Please try again or contact support@afro-mkt.com." }, 502);
  }
});
