-- Push reminders: device subscriptions, per-account reminder settings, and a delivery
-- queue with history. Reminder TIMES are not copied here; they stay in the owner's
-- organizer document (public.organizers), which the dispatcher only reads.
--
-- Security model (same as organizers):
--   * anon (signed-out visitors) has no access to any of these tables.
--   * authenticated users can only ever see or change their OWN rows (RLS).
--   * Only the server (service_role, used inside Edge Functions) can queue or record
--     deliveries. Browsers can read their own history but never write it.

-- ---------------------------------------------------------------------------------------
-- Device subscriptions. One row per browser/device that enabled notifications.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- A random ID the browser keeps in localStorage. Re-enabling on the same device
  -- replaces its row instead of adding a duplicate that would double every reminder.
  device_id uuid not null,
  -- The push service URL for this browser. Only known push services are accepted, so a
  -- stored row can never make the server contact an arbitrary address.
  endpoint text not null unique check (
    length(endpoint) <= 2048 and endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/'
  ),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{16,32}$'),
  user_agent text check (length(user_agent) <= 512),
  failure_count integer not null default 0 check (failure_count >= 0),
  last_success_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_id, device_id)
);
create index push_subscriptions_owner on public.push_subscriptions (owner_id);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public, anon, authenticated;
-- Browsers list and remove their own devices directly. They add or replace a device only
-- through register_push_subscription below, which also handles devices changing hands.
grant select (id, device_id, endpoint, user_agent, last_success_at, created_at), delete
  on public.push_subscriptions to authenticated;
create policy "read own push devices" on public.push_subscriptions for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "remove own push devices" on public.push_subscriptions for delete to authenticated
  using ((select auth.uid()) = owner_id);

create function public.register_push_subscription(
  p_device_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  created uuid;
begin
  if caller is null then
    raise exception 'Sign in to enable notifications' using errcode = '42501';
  end if;
  -- An endpoint is a secret that only its browser knows, so presenting it proves control
  -- of that browser. If another account registered it earlier (a shared computer whose
  -- previous user did not sign out), that account stops receiving on this device.
  -- Re-registering this caller's device replaces its earlier subscription.
  delete from public.push_subscriptions
    where endpoint = p_endpoint or (owner_id = caller and device_id = p_device_id);
  insert into public.push_subscriptions (owner_id, device_id, endpoint, p256dh, auth, user_agent)
    values (caller, p_device_id, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 512))
    returning id into created;
  return created;
end;
$$;
revoke all on function public.register_push_subscription(uuid, text, text, text, text) from public, anon;
grant execute on function public.register_push_subscription(uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------
-- Reminder settings, one row per account.

create table public.push_preferences (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  -- IANA zone used to turn the organizer's wall-clock times into exact instants.
  time_zone text not null check (length(time_zone) between 1 and 64),
  quiet_start time,
  quiet_end time,
  -- Off by default: lock-screen text stays generic unless the owner opts in.
  show_previews boolean not null default false,
  updated_at timestamptz not null default now(),
  check ((quiet_start is null) = (quiet_end is null)),
  check (quiet_start is null or quiet_start <> quiet_end)
);

create function public.check_push_preferences() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Converting a time into the zone fails for names PostgreSQL does not know.
  perform now() at time zone new.time_zone;
  new.updated_at := now();
  return new;
exception when others then
  raise exception 'Unknown time zone' using errcode = '22023';
end;
$$;
create trigger push_preferences_check before insert or update on public.push_preferences
for each row execute function public.check_push_preferences();

alter table public.push_preferences enable row level security;
revoke all on public.push_preferences from public, anon, authenticated;
grant select, delete on public.push_preferences to authenticated;
grant insert (owner_id, time_zone, quiet_start, quiet_end, show_previews) on public.push_preferences to authenticated;
grant update (time_zone, quiet_start, quiet_end, show_previews) on public.push_preferences to authenticated;
create policy "read own push settings" on public.push_preferences for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "create own push settings" on public.push_preferences for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "update own push settings" on public.push_preferences for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "delete own push settings" on public.push_preferences for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- ---------------------------------------------------------------------------------------
-- Delivery queue and history. One row per reminder occurrence.
--
-- The UNIQUE key is what makes sending idempotent: however many times (or however many
-- overlapping runs) plan the same occurrence, only one row, and so one send, can exist.

create table public.push_deliveries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  schedule_id text not null check (length(schedule_id) between 1 and 128),
  occurrence_at timestamptz not null,
  kind text not null default 'reminder' check (kind in ('reminder', 'test')),
  -- accepted = a push service accepted it. Push services do not report whether the
  -- device displayed it, so nothing here claims "delivered".
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'accepted', 'suppressed', 'cancelled', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  last_error text check (length(last_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, schedule_id, occurrence_at)
);
-- Lets claim_push_deliveries find due work without scanning the history.
create index push_deliveries_due on public.push_deliveries (next_attempt_at)
  where status in ('pending', 'sending');
create index push_deliveries_owner_recent on public.push_deliveries (owner_id, created_at desc);

create table public.push_delivery_attempts (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references public.push_deliveries(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  subscription_id uuid references public.push_subscriptions(id) on delete set null,
  outcome text not null check (outcome in ('accepted', 'expired', 'retry', 'rejected')),
  http_status integer not null,
  detail text check (length(detail) <= 300),
  attempted_at timestamptz not null default now()
);
create index push_delivery_attempts_delivery on public.push_delivery_attempts (delivery_id);
create index push_delivery_attempts_owner on public.push_delivery_attempts (owner_id, attempted_at desc);

alter table public.push_deliveries enable row level security;
alter table public.push_delivery_attempts enable row level security;
revoke all on public.push_deliveries, public.push_delivery_attempts from public, anon, authenticated;
grant select on public.push_deliveries, public.push_delivery_attempts to authenticated;
create policy "read own push deliveries" on public.push_deliveries for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "read own push attempts" on public.push_delivery_attempts for select to authenticated
  using ((select auth.uid()) = owner_id);

-- The server role. Supabase grants it table access by default; stated here so the
-- migration is self-describing and works on a plain PostgreSQL test database too.
grant select, insert, update, delete on public.push_subscriptions, public.push_preferences,
  public.push_deliveries, public.push_delivery_attempts to service_role;
grant select on public.organizers to service_role;
grant usage on all sequences in schema public to service_role;

-- ---------------------------------------------------------------------------------------
-- Server-only functions (callable by service_role, not by browsers).

-- Accounts with at least one device, with their settings and organizer document.
create function public.push_recipients(p_owner_ids uuid[] default null)
returns table (owner_id uuid, time_zone text, quiet_start time, quiet_end time, show_previews boolean, organizer jsonb)
language sql stable set search_path = '' as $$
  select p.owner_id, p.time_zone, p.quiet_start, p.quiet_end, p.show_previews, o.payload
  from public.push_preferences p
  left join public.organizers o on o.owner_id = p.owner_id
  where exists (select 1 from public.push_subscriptions s where s.owner_id = p.owner_id)
    and (p_owner_ids is null or p.owner_id = any (p_owner_ids));
$$;

-- Take a batch of due deliveries. FOR UPDATE SKIP LOCKED means two overlapping runs
-- never take the same row; the lease means a row taken by a run that then crashed
-- becomes available again only after lease_until passes.
create function public.claim_push_deliveries(p_limit integer, p_lease_seconds integer, p_max_attempts integer)
returns setof public.push_deliveries
language plpgsql set search_path = '' as $$
begin
  update public.push_deliveries
    set status = 'failed', last_error = 'Retry limit reached.', lease_until = null, updated_at = now()
    where attempts >= p_max_attempts
      and ((status = 'pending' and next_attempt_at <= now()) or (status = 'sending' and lease_until < now()));
  return query
  with claimed as (
    update public.push_deliveries d
      set status = 'sending', attempts = d.attempts + 1,
          lease_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
      where d.id in (
        select q.id from public.push_deliveries q
        where (q.status = 'pending' and q.next_attempt_at <= now())
           or (q.status = 'sending' and q.lease_until < now())
        order by q.next_attempt_at
        limit greatest(p_limit, 0)
        for update skip locked
      )
      returning d.*
  )
  select * from claimed;
end;
$$;

revoke all on function public.push_recipients(uuid[]) from public, anon, authenticated;
revoke all on function public.claim_push_deliveries(integer, integer, integer) from public, anon, authenticated;
grant execute on function public.push_recipients(uuid[]) to service_role;
grant execute on function public.claim_push_deliveries(integer, integer, integer) to service_role;
