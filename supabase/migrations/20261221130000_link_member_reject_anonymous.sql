-- SABAY-54: link_member_by_email rejects anonymous (demo) callers.
--
-- Why: the demo signs visitors in with Supabase anonymous sign-in. Their JWT has
-- role `authenticated` and `is_anonymous: true`, and each demo visitor owns a
-- group (create_group gives role 'both'), so is_group_driver() passes. The API
-- route refuses anonymous callers, but the publishable key plus the visitor's own
-- session can call rpc/link_member_by_email DIRECTLY over PostgREST, bypassing
-- the route — letting a demo visitor link any existing real user (looked up by
-- email) into the demo group, or create member_invites and "Pending invite"
-- passenger rows (an annoyance and enumeration vector). The defence belongs in
-- the database.
--
-- The same writes are also possible straight through the member_invites and
-- members table policies; 20261221140000_member_writes_reject_anonymous.sql
-- closes that path with the same claim check.
--
-- Change: one guard, the first statement after `begin`, rejecting callers whose
-- JWT carries is_anonymous = true (Supabase's documented claim; the same source
-- of truth as the app's isRequestAnonymous). The function body is otherwise
-- byte-identical to 20260620120000_invite_case_insensitive_self_heal.sql
-- (signature, return type, security definer, search_path, statements, error
-- messages and comments unchanged). Grants are re-asserted.
--
-- Forward-only. Rollback: a new forward migration re-applying the
-- link_member_by_email definition (and its grants) from
-- 20260620120000_invite_case_insensitive_self_heal.sql.

create or replace function public.link_member_by_email(
  p_group_id uuid,
  p_email    text,
  p_role     text
) returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email_lc         text := lower(trim(p_email));
  v_user_id          uuid;
  v_existing_pass_id uuid;
  v_invite_pass_id   uuid;
  v_passenger_id     uuid;
  v_name             text;
begin
  -- Demo (Supabase anonymous) sessions may never invite or link members, even
  -- by calling this RPC directly over PostgREST (the API route also refuses).
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'forbidden: not available in demo'
      using errcode = '42501';
  end if;

  if not public.is_group_driver(p_group_id) then
    raise exception 'forbidden: must be a driver in this group'
      using errcode = '42501';
  end if;

  if p_role not in ('driver','passenger','both') then
    raise exception 'invalid role: %', p_role using errcode = '22023';
  end if;

  -- auth.users.email is stored lowercased by Supabase; match case-insensitively.
  select id into v_user_id from auth.users where lower(email) = v_email_lc;

  if v_user_id is not null then
    insert into public.members (group_id, user_id, role)
    values (p_group_id, v_user_id, p_role)
    on conflict (group_id, user_id) do update
      set role = excluded.role;

    -- Auto-create a passenger record for riding roles.
    if p_role in ('passenger', 'both') then
      select passenger_id into v_existing_pass_id
      from   public.members
      where  group_id = p_group_id and user_id = v_user_id;

      if v_existing_pass_id is null then
        select display_name into v_name
        from   public.profiles
        where  user_id = v_user_id;

        -- Real name when known, otherwise an explicit placeholder — never an
        -- email local-part.
        if v_name is null or trim(v_name) = '' then
          v_name := 'Pending invite';
        else
          v_name := trim(v_name);
        end if;

        insert into public.passengers (group_id, name, active)
        values (p_group_id, v_name, true)
        returning id into v_passenger_id;

        update public.members
        set    passenger_id = v_passenger_id
        where  group_id = p_group_id and user_id = v_user_id;
      end if;
    end if;
  else
    -- No auth user yet: record the pending invite (lowercased email).
    insert into public.member_invites (group_id, email, role, invited_by)
    values (p_group_id, v_email_lc, p_role, auth.uid())
    on conflict (group_id, email) do update
      set role       = excluded.role,
          invited_by = excluded.invited_by
    returning passenger_id into v_invite_pass_id;

    -- Create a "Pending invite" placeholder passenger so the invitee appears in
    -- the roster immediately. The claim renames this same row (preserving trips).
    if p_role in ('passenger', 'both') and v_invite_pass_id is null then
      insert into public.passengers (group_id, name, active)
      values (p_group_id, 'Pending invite', true)
      returning id into v_passenger_id;

      update public.member_invites
      set    passenger_id = v_passenger_id
      where  group_id = p_group_id and email = v_email_lc;
    end if;
  end if;
end;
$$;

revoke  execute on function public.link_member_by_email(uuid, text, text) from public;
grant   execute on function public.link_member_by_email(uuid, text, text) to authenticated;
revoke  execute on function public.link_member_by_email(uuid, text, text) from anon;
