-- Procurement platform schema. Every extracted fact keeps a pointer to its source.

create table if not exists users (
  id text primary key,
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

-- One row (id = 1): the business's eligibility facts and the app settings.
create table if not exists settings (
  id int primary key default 1 check (id = 1),
  business_profile jsonb not null default '{}'::jsonb,
  alert_offsets_hours int[] not null default '{336,168,72,24,6}',
  internal_offsets_hours jsonb not null default '{}'::jsonb,
  search_profile jsonb not null default '{}'::jsonb,
  sam_daily_call_budget int not null default 8,
  kill_switch boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into settings (id) values (1) on conflict do nothing;

create table if not exists opportunities (
  id text primary key,
  notice_id text not null unique,
  solicitation_number text,
  title text not null,
  notice_type text,
  base_type text,
  agency_path text,
  agency_path_code text,
  department text,
  subtier text,
  office text,
  posted_at timestamptz,
  response_deadline_raw text,
  response_deadline_utc timestamptz,
  active boolean,
  set_aside_code text,
  set_aside text,
  naics text,
  psc text,
  place_of_performance jsonb,
  office_address jsonb,
  points_of_contact jsonb not null default '[]'::jsonb,
  award jsonb,
  ui_link text,
  description_url text,
  description_text text,
  resource_links jsonb not null default '[]'::jsonb,
  category text,
  content_hash text not null,
  version_no int not null default 1,
  -- Internal pipeline state
  status text not null default 'new',
  needs_human_review boolean not null default false,
  review_reasons jsonb not null default '[]'::jsonb,
  unacknowledged_changes boolean not null default false,
  score jsonb,
  priority text,
  calc_inputs jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_changed_at timestamptz not null default now()
);
create index if not exists opportunities_deadline on opportunities (response_deadline_utc);
create index if not exists opportunities_solnum on opportunities (solicitation_number);

-- Every version SAM has shown us, with a field-level diff against the previous one.
create table if not exists opportunity_versions (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  version_no int not null,
  fetched_at timestamptz not null default now(),
  content_hash text not null,
  raw jsonb not null,
  changes jsonb not null default '[]'::jsonb,
  unique (opportunity_id, version_no)
);

create table if not exists documents (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  url text not null,
  filename text,
  content_type text,
  sha256 text,
  size_bytes int,
  bytes bytea,
  fetched_at timestamptz not null default now(),
  -- 'current' or 'superseded' (an older copy of a changed attachment)
  state text not null default 'current',
  text_status text not null default 'pending',
  pages jsonb,
  error text
);
create index if not exists documents_opp on documents (opportunity_id);

create table if not exists extractions (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  model text,
  status text not null,
  result jsonb,
  issues jsonb not null default '[]'::jsonb,
  error text
);

create table if not exists line_items (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  extraction_id text references extractions(id) on delete set null,
  line_no text,
  name text,
  quantity numeric,
  unit text,
  units_per_package numeric,
  packages_needed numeric,
  overage_units numeric,
  details jsonb not null,
  verified boolean not null default false,
  sort int not null default 0
);
create index if not exists line_items_opp on line_items (opportunity_id);

create table if not exists destinations (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  extraction_id text references extractions(id) on delete set null,
  label text,
  address_verbatim text,
  details jsonb not null,
  line_refs jsonb not null default '[]'::jsonb,
  verified boolean not null default false,
  sort int not null default 0
);

create table if not exists requirements (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  extraction_id text references extractions(id) on delete set null,
  category text not null,
  text text not null,
  classification text not null default 'unclear',
  status text not null default 'open',
  source jsonb,
  sort int not null default 0
);

create table if not exists deadlines (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  kind text not null,
  label text not null,
  due_utc timestamptz,
  timezone text,
  raw_text text,
  official boolean not null default true,
  source jsonb,
  problems jsonb not null default '[]'::jsonb,
  status text not null default 'open',
  confirmed_at timestamptz,
  unique (opportunity_id, kind)
);

create table if not exists alerts (
  id text primary key,
  deadline_id text not null references deadlines(id) on delete cascade,
  offset_hours int not null,
  fire_at timestamptz not null,
  fired_at timestamptz,
  unique (deadline_id, offset_hours)
);

create table if not exists suppliers (
  id text primary key,
  name text not null,
  website text,
  email text,
  phone text,
  address text,
  source_url text,
  accessed_at timestamptz,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists quotes (
  id text primary key,
  opportunity_id text not null references opportunities(id) on delete cascade,
  supplier_id text not null references suppliers(id) on delete cascade,
  line_item_id text references line_items(id) on delete set null,
  product_cost_cents bigint,
  shipping_cents bigint,
  lead_days int,
  moq numeric,
  payment_terms text,
  expires_on date,
  status text not null default 'received',
  source text not null default 'manual',
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists approvals (
  id text primary key,
  kind text not null,
  summary text not null,
  payload jsonb not null,
  payload_hash text not null,
  opportunity_id text references opportunities(id) on delete set null,
  status text not null default 'pending',
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  executed_at timestamptz
);

create table if not exists activity_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  opportunity_id text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists activity_at on activity_log (at desc);

create table if not exists errors (
  id bigserial primary key,
  at timestamptz not null default now(),
  module text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb,
  resolved boolean not null default false
);

create table if not exists sam_api_calls (
  id bigserial primary key,
  at timestamptz not null default now(),
  endpoint text not null,
  params jsonb not null,
  http_status int,
  total_records int,
  returned int,
  error text
);

create table if not exists jobs (
  id text primary key,
  kind text not null,
  opportunity_id text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued',
  attempts int not null default 0,
  run_after timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists jobs_ready on jobs (status, run_after);
