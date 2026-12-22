-- Product library: what the engine may say about a product, the material it has, and real reviews it may quote.
-- A product belongs to a brand (or to your own accounts when brand_id is null).
create table social_products (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,40}$'),
  name             text not null check (char_length(name) between 1 and 120),
  brand_id         uuid references social_brands (id) on delete restrict,
  description      text check (char_length(description) <= 2000),
  url              text check (char_length(url) <= 500),
  -- [{ "label": "Koffein", "value": "180 mg" }, ...]: the only figures a post may state.
  facts            jsonb not null default '[]'::jsonb check (jsonb_typeof(facts) = 'array'),
  -- Statements that are approved, and statements that must never appear.
  allowed_claims   text[] not null default '{}',
  forbidden_claims text[] not null default '{}',
  -- Who owns names, faces and logos on the product, and what has been cleared. Free text, read by humans.
  rights_note      text check (char_length(rights_note) <= 1000),
  created_at       timestamptz not null default now()
);

create table social_product_assets (
  id                uuid primary key default gen_random_uuid(),
  product_id        uuid not null references social_products (id) on delete cascade,
  kind              text not null check (kind in ('photo', 'packshot', 'video', 'unboxing', 'logo')),
  uri               text not null check (uri ~ '^https://'),
  drive_file_id     text,
  caption           text check (char_length(caption) <= 300),
  -- A person (or a name) in the material has agreed to it being used.
  rights_confirmed  boolean not null default false,
  created_at        timestamptz not null default now()
);
create index social_product_assets_product on social_product_assets (product_id);

-- Real customer reviews. Quoted word for word, never reworded.
create table social_reviews (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references social_products (id) on delete cascade,
  quote       text not null check (char_length(quote) between 1 and 600),
  author      text check (char_length(author) <= 80),
  source      text check (char_length(source) <= 300),
  -- The author has agreed to the quote being used in marketing.
  consent     boolean not null default false,
  created_at  timestamptz not null default now()
);
create index social_reviews_product on social_reviews (product_id);

alter table social_products       enable row level security;
alter table social_product_assets enable row level security;
alter table social_reviews        enable row level security;
create policy admin_read on social_products       for select to authenticated using (social_is_admin());
create policy admin_read on social_product_assets for select to authenticated using (social_is_admin());
create policy admin_read on social_reviews        for select to authenticated using (social_is_admin());
grant select on social_products, social_product_assets, social_reviews to authenticated;

-- restrict: a product with ideas behind it is never deleted by accident.
alter table social_briefs add column product_id uuid references social_products (id) on delete restrict;
grant insert (product_id) on social_briefs to authenticated;

-- Things the engine's own check found in a draft (a forbidden claim, a figure not on the fact list, a quote that is not a real review).
alter table social_variants add column warnings text[] not null default '{}';
