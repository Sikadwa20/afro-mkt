export async function stripeApi(
  secretKey: string,
  path: string,
  options: { method?: string; body?: URLSearchParams; accountId?: string; idempotencyKey?: string } = {},
) {
  const headers = new Headers({ Authorization: `Bearer ${secretKey}` });
  if (options.body) headers.set("Content-Type", "application/x-www-form-urlencoded");
  if (options.accountId) headers.set("Stripe-Account", options.accountId);
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
  const response = await fetch(`https://api.stripe.com/v1/${path.replace(/^\//, "")}`, {
    method: options.method || (options.body ? "POST" : "GET"),
    headers,
    body: options.body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Stripe Connect request failed", response.status, data?.error?.code || "unknown");
    throw new Error(data?.error?.message || "Stripe Connect request failed");
  }
  return data;
}

export function connectStatus(account: any) {
  const due = Array.isArray(account?.requirements?.currently_due)
    ? account.requirements.currently_due.filter((value: unknown) => typeof value === "string")
    : [];
  return {
    detailsSubmitted: account?.details_submitted === true,
    chargesEnabled: account?.charges_enabled === true,
    payoutsEnabled: account?.payouts_enabled === true,
    requirementsDue: due,
    ready: account?.details_submitted === true && account?.charges_enabled === true && account?.payouts_enabled === true,
  };
}

export function applicationFeeAmount(amount: number, env: (name: string) => string | undefined) {
  const raw = env("STRIPE_APPLICATION_FEE_BPS") || "0";
  if (!/^\d{1,5}$/.test(raw)) throw new Error("STRIPE_APPLICATION_FEE_BPS must be an integer from 0 to 9999.");
  const basisPoints = Number(raw);
  if (basisPoints < 0 || basisPoints > 9999) throw new Error("STRIPE_APPLICATION_FEE_BPS must be from 0 to 9999.");
  const fee = Math.floor(amount * basisPoints / 10000);
  if (fee >= amount && amount > 0) throw new Error("The configured platform fee must be less than the order total.");
  return fee;
}
