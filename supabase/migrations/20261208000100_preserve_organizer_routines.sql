-- Keep the additive extension when an older Ijabah client saves the organizer.
-- Routine reminders live inside the extension so older clients can still parse schedules.
create or replace function public.set_organizer_update_time() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.revision <> old.revision + 1 then
    raise exception 'Invalid organizer revision';
  end if;
  if old.payload ? 'routineState' and not (new.payload ? 'routineState') then
    new.payload := new.payload || pg_catalog.jsonb_build_object('routineState', old.payload -> 'routineState');
  end if;
  new.updated_at := now();
  return new;
end;
$$;
