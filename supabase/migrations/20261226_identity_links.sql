-- Identity Linking History Migration (Super Admin Investigation & Anti-Evasion)
-- Run this in your Supabase Dashboard -> SQL Editor
-- Preserves historical User <-> Guest associations per device/network without overwriting.
-- Privacy-safe: stores only salted SHA-256 hashes (ip_hash, subnet_hash) and coarse OS/browser family.

CREATE TABLE IF NOT EXISTS public.identity_links (
  id BIGSERIAL PRIMARY KEY,
  identity_type TEXT NOT NULL CHECK (identity_type IN ('user', 'guest')),
  identity_key TEXT NOT NULL,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  guest_id TEXT,
  display_name TEXT,
  device_hash TEXT NOT NULL DEFAULT '',
  device_token TEXT NOT NULL DEFAULT '',
  hw_hash TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  subnet_hash TEXT NOT NULL DEFAULT '',
  ua_family TEXT,
  last_junction_id TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  seen_count INTEGER NOT NULL DEFAULT 1,
  UNIQUE (identity_type, identity_key, device_token, hw_hash, ip_hash)
);

CREATE INDEX IF NOT EXISTS idx_identity_links_last_seen
  ON public.identity_links (last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_identity_links_user_id
  ON public.identity_links (user_id);

CREATE INDEX IF NOT EXISTS idx_identity_links_device_token
  ON public.identity_links (device_token)
  WHERE device_token <> '';

CREATE INDEX IF NOT EXISTS idx_identity_links_hw_hash
  ON public.identity_links (hw_hash)
  WHERE hw_hash <> '';

CREATE INDEX IF NOT EXISTS idx_identity_links_ip_hash
  ON public.identity_links (ip_hash)
  WHERE ip_hash <> '';

CREATE INDEX IF NOT EXISTS idx_identity_links_subnet_hash
  ON public.identity_links (subnet_hash)
  WHERE subnet_hash <> '';

-- Server-only access via SUPABASE_SERVICE_ROLE_KEY (blocks all anon/authenticated reads & writes)
ALTER TABLE public.identity_links ENABLE ROW LEVEL SECURITY;
