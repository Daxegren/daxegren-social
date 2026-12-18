-- Brands: several accounts (for example anonymous niche pages) next to your own, each with its own niche, look, channels,
-- rules, ideas, drafts, memos and learning. Your own accounts are the default brand: rows without a brand_id.
create table social_brands (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,30}$'),
  name             text not null check (char_length(name) between 1 and 80),
  niche            text check (char_length(niche) <= 300),
  playbook         text check (char_length(playbook) <= 12000),
  handle           text check (char_length(handle) <= 60),
  accent           text check (accent ~ '^#[0-9a-fA-F]{6}$'),
  theme            text check (theme in ('dark', 'light')),
  language         text check (char_length(language) <= 20),
  buffer_channels  jsonb not null default '{}'::jsonb check (jsonb_typeof(buffer_channels) = 'object'),
  created_at       timestamptz not null default now()
);

alter table social_brands enable row level security;
create policy admin_read on social_brands for select to authenticated using (social_is_admin());
grant select on social_brands to authenticated;

-- restrict, not set null: deleting a brand must never silently turn its content into your own accounts' content.
alter table social_briefs   add column brand_id uuid references social_brands (id) on delete restrict;
alter table social_variants add column brand_id uuid references social_brands (id) on delete restrict;
alter table social_posts    add column brand_id uuid references social_brands (id) on delete restrict;
alter table social_memos    add column brand_id uuid references social_brands (id) on delete restrict;
create index social_posts_brand on social_posts (brand_id, channel);

-- The review app may choose the brand when it requests drafts.
grant insert (brand_id) on social_briefs to authenticated;
