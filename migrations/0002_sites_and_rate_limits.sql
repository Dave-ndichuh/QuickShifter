CREATE TABLE IF NOT EXISTS sg_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  slug text NOT NULL,
  timezone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

ALTER TABLE sg_shift_slots ADD COLUMN IF NOT EXISTS site_id uuid;

CREATE TABLE IF NOT EXISTS sg_rate_limit_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 1 CHECK (request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, bucket_key)
);

CREATE INDEX IF NOT EXISTS sg_sites_tenant_active_idx ON sg_sites(tenant_id, active);

INSERT INTO sg_schema_migrations (version, name)
VALUES (2, 'sites_and_rate_limits')
ON CONFLICT (version) DO NOTHING;
