-- Resumes are now parsed in the browser (no Claude API). The browser can't
-- insert applicant rows or set user_id/email itself, so this function saves
-- the parsed profile for the signed-in user, taking user_id and email from
-- the session rather than from the request.
create or replace function public.save_my_profile(profile jsonb)
returns public.applicant
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  em text;
  clean_skills jsonb;
  saved public.applicant;
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  select nullif(lower(btrim(u.email)), '') into em from auth.users u where u.id = uid;

  -- Claim a pre-seeded row with this email, if the sign-up trigger didn't.
  if em is not null then
    update public.applicant set user_id = uid where user_id is null and email = em;
  end if;

  -- Keep at most 80 skills with weights 1-3.
  select coalesce(jsonb_object_agg(lower(btrim(s.key)),
                    least(3, greatest(1, round((s.value #>> '{}')::numeric)::int))), '{}')
    into clean_skills
    from (select key, value from jsonb_each(coalesce(profile->'skills', '{}'))
           where jsonb_typeof(value) = 'number' and btrim(key) <> '' limit 80) s;

  insert into public.applicant as a (
    user_id, email, name, headline, years_experience, target_roles, locations, open_to_remote,
    remote_allowed_regions, skills, title_include, max_years_required, min_score, resume_parsed_at)
  values (
    uid, em,
    left(nullif(btrim(profile->>'name'), ''), 120),
    left(profile->>'headline', 300),
    -- greatest()/least() skip NULLs, so keep "unknown" as NULL explicitly.
    case when profile->>'years_experience' is not null
         then least(60, greatest(0, (profile->>'years_experience')::numeric)) end,
    coalesce(array(select left(x, 80) from jsonb_array_elements_text(profile->'target_roles') x limit 8), '{}'),
    coalesce(case when jsonb_typeof(profile->'locations') = 'array' then profile->'locations' end, '[]'),
    coalesce((profile->>'open_to_remote')::boolean, true),
    coalesce(array(select lower(left(x, 40)) from jsonb_array_elements_text(profile->'remote_allowed_regions') x limit 20),
             '{worldwide,anywhere,global}'),
    clean_skills,
    coalesce(array(select lower(left(x, 40)) from jsonb_array_elements_text(profile->'title_include') x limit 20), '{}'),
    case when profile->>'max_years_required' is not null
         then least(40, greatest(0, (profile->>'max_years_required')::int)) end,
    least(100, greatest(1, coalesce((profile->>'min_score')::int, 1))),
    now())
  on conflict (user_id) do update set
    email = coalesce(a.email, excluded.email),
    name = excluded.name, headline = excluded.headline, years_experience = excluded.years_experience,
    target_roles = excluded.target_roles, locations = excluded.locations,
    open_to_remote = excluded.open_to_remote, remote_allowed_regions = excluded.remote_allowed_regions,
    skills = excluded.skills, title_include = excluded.title_include,
    max_years_required = excluded.max_years_required, min_score = excluded.min_score,
    resume_parsed_at = excluded.resume_parsed_at
  returning * into saved;
  return saved;
end $$;

revoke execute on function public.save_my_profile(jsonb) from public, anon;
grant execute on function public.save_my_profile(jsonb) to authenticated;
