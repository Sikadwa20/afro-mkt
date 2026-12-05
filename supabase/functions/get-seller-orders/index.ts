import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { verifiedUser } from "../_shared/auth.ts";
const origins = new Set(["https://afro-mkt.com", "https://www.afro-mkt.com"]);
function response(req: Request, data: unknown, status = 200) { const origin = req.headers.get("origin") || ""; return new Response(JSON.stringify(data), { status, headers: { "Access-Control-Allow-Origin": origins.has(origin) ? origin : "https://afro-mkt.com", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400", Vary: "Origin", "Content-Type": "application/json" } }); }
serve(async (req) => {
  if (req.method === "OPTIONS") return response(req, {}, 204);
  if (req.method !== "POST") return response(req, { error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return response(req, { error: "Orders are not configured." }, 503);
  try {
    const admin = createClient(url, key), user = await verifiedUser(req, admin);
    if (!user?.id) return response(req, { error: "Sign in to view orders." }, 401);
    const { data, error } = await admin.from("marketplace_orders").select("id,product_name,quantity,amount_total,currency,buyer_email,fulfillment_type,status,created_at").eq("seller_user_id", user.id).order("created_at", { ascending: false }).limit(100);
    if (error) throw error;
    return response(req, { orders: data || [] });
  } catch (error) { console.error("Seller order lookup failed", error instanceof Error ? error.message : "Unknown error"); return response(req, { error: "Could not load orders." }, 500); }
});
