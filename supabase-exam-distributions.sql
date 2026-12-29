create table if not exists public.exam_distributions (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid references public.academic_subjects(id) on delete set null,
  subject_name text not null,
  student_year text not null,
  group_name text not null default '',
  exclude_without_group boolean not null default false,
  title text not null,
  exam_date date not null,
  exam_time time not null,
  labs jsonb not null,
  assignments jsonb not null,
  created_by text not null,
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  constraint exam_distributions_labs_array check (jsonb_typeof(labs) = 'array'),
  constraint exam_distributions_assignments_array check (jsonb_typeof(assignments) = 'array')
);

alter table public.exam_distributions
  add column if not exists exclude_without_group boolean not null default false;

alter table public.exam_distributions
  alter column subject_id drop not null;

alter table public.exam_distributions
  drop constraint if exists exam_distributions_subject_id_fkey;

alter table public.exam_distributions
  add constraint exam_distributions_subject_id_fkey
  foreign key (subject_id) references public.academic_subjects(id) on delete set null;

create index if not exists exam_distributions_student_year_date_idx
  on public.exam_distributions (student_year, exam_date desc, created_at desc);

alter table public.exam_distributions enable row level security;
revoke all on public.exam_distributions from anon, authenticated;
grant all on public.exam_distributions to service_role;
