import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
serve((req) => {
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  return new Response(JSON.stringify({ error: "Monthly seller subscriptions are closed. Connect Stripe from your seller dashboard to receive order payments." }), { status: 410, headers });
});
