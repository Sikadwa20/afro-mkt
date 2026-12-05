-- Apply after seller_onboarding_launch.sql and automatic_listing_approval.sql.
-- Stripe stores and verifies bank details; AfroMkt stores only connected-account IDs and capability status.
begin;

create table if not exists public.stripe_connect_accounts (
  seller_user_id uuid primary key references auth.users(id) on delete cascade,
  seller_email text not null unique,
  stripe_account_id text not null unique,
  details_submitted boolean not null default false,
  charges_enabled boolean not null default false,
  payouts_enabled boolean not null default false,
  requirements_due text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.stripe_connect_accounts enable row level security;
revoke all on public.stripe_connect_accounts from public, anon, authenticated;
grant all on public.stripe_connect_accounts to service_role;

create table if not exists public.marketplace_orders (
  id uuid primary key default gen_random_uuid(),
  stripe_checkout_session_id text not null unique,
  stripe_payment_intent_id text,
  stripe_account_id text not null,
  seller_user_id uuid not null references auth.users(id),
  seller_email text not null,
  product_id uuid,
  product_name text not null,
  quantity integer not null default 1 check (quantity > 0),
  amount_total integer not null check (amount_total >= 0),
  currency text not null default 'eur',
  application_fee_amount integer not null default 0 check (application_fee_amount >= 0),
  buyer_email text,
  fulfillment_type text not null default 'shipping'
    check (fulfillment_type in ('shipping', 'pickup', 'service', 'digital')),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists marketplace_orders_seller_created_idx
  on public.marketplace_orders (seller_user_id, created_at desc);
alter table public.marketplace_orders enable row level security;
revoke all on public.marketplace_orders from public, anon, authenticated;
grant all on public.marketplace_orders to service_role;

alter table public.products add column if not exists fulfillment_type text not null default 'shipping';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'products_fulfillment_type_check' and conrelid = 'public.products'::regclass) then
    alter table public.products add constraint products_fulfillment_type_check
      check (fulfillment_type in ('shipping', 'pickup', 'service', 'digital'));
  end if;
end $$;
grant select (fulfillment_type) on public.products to anon;

create or replace function private.seller_has_ready_connect_account(seller text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.stripe_connect_accounts a
    where lower(a.seller_email) = lower(trim(seller))
      and a.details_submitted and a.charges_enabled and a.payouts_enabled
  )
$$;
revoke all on function private.seller_has_ready_connect_account(text) from public, anon, authenticated;
grant execute on function private.seller_has_ready_connect_account(text) to service_role;

-- Published listings require an active Connect account. Existing billing rows remain intact;
-- there is no automatic Stripe subscription cancellation in this script.
drop policy if exists launch_public_product_guard on public.products;
create policy launch_public_product_guard on public.products as restrictive
  for select to anon using (is_active and is_approved);

-- Sellers may prepare drafts before Connect setup, but only the automatic checker can publish.
create or replace function private.enforce_seller_listing()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('role', true) not in ('anon', 'authenticated') then return new; end if;
  if auth.uid() is null or lower(new.seller_email) is distinct from lower(auth.jwt() ->> 'email') then
    raise exception 'You can only manage your own listings.' using errcode = '42501';
  end if;
  if TG_OP = 'UPDATE' and new.seller_email is distinct from old.seller_email then
    raise exception 'Listing ownership cannot be changed.' using errcode = '42501';
  end if;
  if TG_OP = 'INSERT' and new.is_approved then
    raise exception 'Listings must pass AfroMkt publication checks.' using errcode = '42501';
  end if;
  if TG_OP = 'UPDATE' then
    if new.is_approved is distinct from old.is_approved then
      raise exception 'Only AfroMkt can approve listings.' using errcode = '42501';
    end if;
    new.is_approved := false;
  end if;
  return new;
end $$;
revoke all on function private.enforce_seller_listing() from public, anon, authenticated;
drop trigger if exists enforce_seller_listing on public.products;
create trigger enforce_seller_listing before insert or update on public.products
  for each row execute function private.enforce_seller_listing();

-- Uploads are limited to the authenticated seller's own folder; monthly plans are not required.
drop policy if exists launch_product_image_upload on storage.objects;
create policy launch_product_image_upload on storage.objects
  for insert to authenticated with check (
    bucket_id = 'product-images' and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists launch_product_image_upload_guard on storage.objects;
create policy launch_product_image_upload_guard on storage.objects as restrictive
  for insert to authenticated with check (
    bucket_id <> 'product-images' or (storage.foldername(name))[1] = auth.uid()::text
  );

-- A seller losing payment or payout capability has their products unpublished until they reconnect.
create or replace function private.unpublish_unpayable_seller_products()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not (new.details_submitted and new.charges_enabled and new.payouts_enabled) then
    update public.products set is_approved = false
    where lower(seller_email) = lower(new.seller_email) and is_approved;
  end if;
  return new;
end $$;
revoke all on function private.unpublish_unpayable_seller_products() from public, anon, authenticated;
drop trigger if exists unpublish_unpayable_seller_products on public.stripe_connect_accounts;
create trigger unpublish_unpayable_seller_products after update of details_submitted, charges_enabled, payouts_enabled
  on public.stripe_connect_accounts for each row execute function private.unpublish_unpayable_seller_products();

-- The previous server-only approval RPC now gates publication on Connect readiness instead of a monthly plan.
create or replace function public.approve_seller_listing(
  listing_id uuid, seller_id uuid, seller text, expected_description text, expected_image text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare changed uuid;
begin
  if not private.seller_has_ready_connect_account(seller) then return false; end if;
  if length(trim(expected_description)) < 80 or length(expected_description) > 1000
    or cardinality(regexp_split_to_array(trim(expected_description), E'\\s+')) < 12 then
    return false;
  end if;
  if expected_image not like 'https://nmusxculduptvefgqfjn.supabase.co/storage/v1/object/public/product-images/' || seller_id::text || '/%' then
    return false;
  end if;
  update public.products set is_approved = true
  where id = listing_id and lower(seller_email) = lower(seller) and is_active
    and description = expected_description and image_url = expected_image
    and private.seller_has_ready_connect_account(seller_email)
  returning id into changed;
  return changed is not null;
end $$;
revoke all on function public.approve_seller_listing(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.approve_seller_listing(uuid, uuid, text, text, text) to service_role;

commit;
