-- Affiliate tables were readable and writable by anon/authenticated (no RLS).
-- All writes go through SECURITY DEFINER RPCs / service role, so clients only need SELECT.
alter table public.affiliates enable row level security;
alter table public.affiliate_commissions enable row level security;
alter table public.affiliate_tiers enable row level security;

drop policy if exists "own affiliate" on public.affiliates;
create policy "own affiliate" on public.affiliates
  for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "own affiliate commissions" on public.affiliate_commissions;
create policy "own affiliate commissions" on public.affiliate_commissions
  for select using (
    affiliate_id in (select a.id from public.affiliates a where a.user_id = auth.uid())
    or public.is_admin()
  );

drop policy if exists "public affiliate tiers" on public.affiliate_tiers;
create policy "public affiliate tiers" on public.affiliate_tiers
  for select using (true);
