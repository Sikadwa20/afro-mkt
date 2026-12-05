import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { verifiedUser } from "../_shared/auth.ts";
import { stripeApi, connectStatus } from "../_shared/stripe-connect.ts";

const allowedOrigins = new Set(["https://afro-mkt.com", "https://www.afro-mkt.com"]);
function reply(req: Request, body: unknown, status = 200) {
  const origin = req.headers.get("origin") || "";
  return new Response(JSON.stringify(body), { status, headers: {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "https://afro-mkt.com",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400", Vary: "Origin",
    "Content-Type": "application/json",
  } });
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
    if (!user?.id || !user.email) return reply(req, { error: "Sign in to view your payout status." }, 401);
    const { data: saved, error: lookupError } = await admin.from("stripe_connect_accounts")
      .select("stripe_account_id").eq("seller_user_id", user.id).maybeSingle();
    if (lookupError) throw lookupError;
    if (!saved?.stripe_account_id) return reply(req, { connected: false, ready: false });

    const account = await stripeApi(stripeSecretKey, `accounts/${encodeURIComponent(saved.stripe_account_id)}`);
    const status = connectStatus(account);
    const { error: updateError } = await admin.from("stripe_connect_accounts").update({
      details_submitted: status.detailsSubmitted,
      charges_enabled: status.chargesEnabled,
      payouts_enabled: status.payoutsEnabled,
      requirements_due: status.requirementsDue,
      updated_at: new Date().toISOString(),
    }).eq("seller_user_id", user.id);
    if (updateError) throw updateError;
    return reply(req, { connected: true, ...status });
  } catch (error) {
    console.error("Connect status lookup failed", error instanceof Error ? error.message : "Unknown error");
    return reply(req, { error: "Could not refresh Stripe payout status. Please try again." }, 502);
  }
});
