# AfroMkt Stripe Connect rollout

This replaces new monthly seller subscriptions with Stripe Connect onboarding and one-product buyer checkout. Seller payout details stay with Stripe. AfroMkt stores the connected-account ID and capability status. Buyers pay the seller's connected account; sellers arrange delivery.

## Configure Stripe

1. Enable Stripe Connect and Express accounts for the AfroMkt Stripe account. Confirm the platform country and seller countries you intend to support. `STRIPE_CONNECT_DEFAULT_COUNTRY` defaults to `PT` and should match the seller onboarding launch market.
2. Add Supabase function secrets: `STRIPE_SECRET_KEY`, `STRIPE_CONNECT_WEBHOOK_SECRET`, and `SUPABASE_SERVICE_ROLE_KEY` (normally already present). `STRIPE_APPLICATION_FEE_BPS` is optional and defaults to `0`; configure a basis-point rate only after deciding AfroMkt's commission.
3. Create a Connect webhook endpoint at `/functions/v1/marketplace-connect-webhook` for connected-account events. Subscribe to `account.updated`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Store that endpoint's signing secret as `STRIPE_CONNECT_WEBHOOK_SECRET`.
4. Confirm Stripe has enabled card payments and payouts for the platform and the connected-account capabilities requested by the onboarding flow.

## Apply and deploy

1. Apply `seller_onboarding_launch.sql`, `automatic_listing_approval.sql`, then `stripe_connect_marketplace.sql` to the intended Supabase project. Review the SQL and verify project identity before applying.
2. Deploy the changed functions: `create-connect-account-link`, `get-connect-status`, `create-marketplace-checkout`, `marketplace-connect-webhook`, `get-seller-orders`, `approve-listing`, and the closed `create-checkout-session` endpoint. Keep the existing `stripe-webhook` deployed so legacy subscriptions remain recorded and manageable.
3. Publish the static website files, including `index.html`, `shop.html`, `dashboard.html`, `success.html`, `policies.html`, and `_redirects`. Legacy seller entry links redirect to the dashboard.
4. Verify with Stripe test mode using a test seller account and test card: finish hosted onboarding, confirm account capabilities, publish a listing, complete checkout, verify the connected-account charge and webhook-created marketplace order, and confirm the seller-only orders view. Check cancellation and failed-payment webhook events too.
5. After verification, configure live-mode Connect and webhook secrets separately and run the same staged rollout before public checkout.

## Existing monthly subscribers

This code closes new monthly subscription checkout but does not cancel any existing Stripe subscription. Keep the old subscription webhook and status endpoint while reviewing and contacting existing subscribers. Handle cancellations through Stripe after the account owner chooses a transition.

## Current state

The SQL and function/site changes are local only. No Supabase migration, Edge Function deployment, Stripe dashboard setting, commit, or website deployment has been applied by this change.
