-- Schedules the push reminder dispatcher. Run ONCE per Supabase project in the SQL Editor
-- AFTER the push-dispatch Edge Function is deployed (see docs/push-notifications.md).
--
-- This is not a migration because it needs two project-specific values, one of them a
-- secret. They are stored in Supabase Vault (encrypted at rest), never in this file.
-- Replace the two <...> placeholders below in the SQL Editor only; do not commit them.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1. Store the function URL and the shared secret in Vault.
--    <PROJECT_REF>: from your project URL, https://<PROJECT_REF>.supabase.co
--    <PUSH_CRON_SECRET>: the same random value you set with `supabase secrets set`.
select vault.create_secret('https://<PROJECT_REF>.supabase.co/functions/v1/push-dispatch', 'push_dispatch_url');
select vault.create_secret('<PUSH_CRON_SECRET>', 'push_cron_secret');

-- 2. Call the dispatcher every minute. pg_net sends the request asynchronously, so a slow
--    run never blocks the database; overlapping runs are safe because the delivery queue
--    is idempotent.
select cron.schedule(
  'ijabah-push-dispatch',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $$
);

-- 3. Keep 90 days of delivery history (attempts are removed with their delivery).
select cron.schedule(
  'ijabah-push-history-cleanup',
  '17 3 * * *',
  $$ delete from public.push_deliveries where created_at < now() - interval '90 days' $$
);

-- Useful checks:
--   select jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
--   select status_code, content, created from net._http_response order by created desc limit 10;
--   select status, count(*) from public.push_deliveries group by status;
-- To stop all reminders immediately:
--   select cron.unschedule('ijabah-push-dispatch');
