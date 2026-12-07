-- Store one random browser token per destination and source, without account IDs.
create table public.donation_link_clicks (
  community text not null,
  destination text not null,
  browser_id uuid not null,
  clicks bigint not null default 1 check (clicks > 0),
  primary key (community, destination, browser_id),
  check ((community, destination) in (
    ('palestine', 'https://www.icrc.org/en/donate/israelgaza'),
    ('palestine', 'https://www.msf.org/donate'),
    ('sudan', 'https://www.icrc.org/en/donate/sudan-crisis'),
    ('sudan', 'https://www.msf.org/donate'),
    ('congo', 'https://www.icrc.org/en/donate/congo-emergency'),
    ('congo', 'https://www.msf.org/donate')
  ))
);

alter table public.donation_link_clicks enable row level security;
revoke all on public.donation_link_clicks from public, anon, authenticated;

create function public.record_donation_link_click(p_community text, p_destination text, p_browser_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.donation_link_clicks as existing (community, destination, browser_id)
  values (p_community, p_destination, p_browser_id)
  on conflict (community, destination, browser_id)
  do update set clicks = existing.clicks + 1;
$$;

revoke all on function public.record_donation_link_click(text, text, uuid) from public;
grant execute on function public.record_donation_link_click(text, text, uuid) to anon, authenticated;

-- Totals by destination, with separate rows for each referring community.
-- When a URL is shared by several communities, the destination total deduplicates across them.
create view public.donation_link_stats with (security_invoker = true) as
select
  coalesce(community, 'all') as community,
  destination,
  sum(clicks)::bigint as total_clicks,
  count(distinct browser_id) as unique_browsers
from public.donation_link_clicks
group by grouping sets ((destination), (destination, community));

revoke all on public.donation_link_stats from public, anon, authenticated;
