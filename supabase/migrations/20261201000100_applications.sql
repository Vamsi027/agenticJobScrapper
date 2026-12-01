-- Apply queue / application tracking, plus the answers the local apply helper
-- (python -m jobscraper.apply) types into application forms.

create table public.applications (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  -- Postings are pruned after 60 days; keep the application history anyway.
  job_id bigint references public.job_postings(id) on delete set null,
  title text not null,
  company text,
  url text not null,
  source text,
  status text not null default 'queued'
    check (status in ('queued', 'needs_you', 'applied', 'skipped')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_at timestamptz
);
create unique index applications_user_job on public.applications (user_id, job_id);
create index applications_user_status on public.applications (user_id, status);

-- Title/company/url are copied from the posting, never taken from the client;
-- applied_at follows status.
create or replace function public.applications_fill()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select j.title, j.company, j.url, j.source
      into new.title, new.company, new.url, new.source
      from public.job_postings j where j.id = new.job_id;
    if new.url is null then
      raise exception 'Unknown job %', new.job_id using errcode = '23503';
    end if;
  end if;
  new.updated_at := now();
  if new.status = 'applied' and (tg_op = 'INSERT' or old.status is distinct from 'applied') then
    new.applied_at := now();
  elsif new.status <> 'applied' then
    new.applied_at := null;
  end if;
  return new;
end $$;
create trigger applications_fill before insert or update on public.applications
  for each row execute function public.applications_fill();

alter table public.applications enable row level security;
create policy "Users read their own applications" on public.applications
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users add their own applications" on public.applications
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users update their own applications" on public.applications
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "Users delete their own applications" on public.applications
  for delete to authenticated using ((select auth.uid()) = user_id);

grant select, delete on public.applications to authenticated;
grant insert (job_id, status, note) on public.applications to authenticated;
grant update (status, note) on public.applications to authenticated;
grant select, insert, update, delete on public.applications to service_role;

-- Answers for application forms (phone, links, notice period, ...). Readable
-- only by the owner (applicant RLS) and by the local helper's secret key.
alter table public.applicant add column apply_answers jsonb not null default '{}'
  check (jsonb_typeof(apply_answers) = 'object' and pg_column_size(apply_answers) < 20000);
grant update (apply_answers) on public.applicant to authenticated;
