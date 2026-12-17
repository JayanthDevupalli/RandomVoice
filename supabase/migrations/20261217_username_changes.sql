-- ============================================================
-- YapClub / RandomVoice — Username Editing & Monthly Quota
-- Run this in your Supabase Dashboard -> SQL Editor
-- ============================================================

-- 0. Ensure is_banned column exists on profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_banned BOOLEAN DEFAULT false;

-- 1. Enforce case-insensitive uniqueness on profiles.username
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower
  ON public.profiles (LOWER(username));

-- 2. Audit & rolling-window quota table for username changes
CREATE TABLE IF NOT EXISTS public.username_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  old_username TEXT NOT NULL,
  new_username TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_username_changes_user_date
  ON public.username_changes (user_id, changed_at DESC);

ALTER TABLE public.username_changes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own username changes" ON public.username_changes;
CREATE POLICY "Users can view own username changes"
  ON public.username_changes
  FOR SELECT
  USING (auth.uid() = user_id);

-- 3. Atomic server-only RPC for committing a username change under row lock
CREATE OR REPLACE FUNCTION public.commit_username_change(
  p_user_id UUID,
  p_new_username TEXT,
  p_window_days INT DEFAULT 30,
  p_max_changes INT DEFAULT 3
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_username TEXT;
  v_is_banned BOOLEAN;
  v_used INT;
  v_oldest_in_window TIMESTAMPTZ;
  v_window_start TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_new_username IS NULL OR char_length(trim(p_new_username)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID_INPUT');
  END IF;

  -- Lock profile row to serialize concurrent rename attempts for this user
  SELECT username, COALESCE(is_banned, false)
    INTO v_old_username, v_is_banned
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PROFILE_NOT_FOUND');
  END IF;

  IF v_is_banned THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ACCOUNT_SUSPENDED');
  END IF;

  IF v_old_username = p_new_username THEN
    RETURN jsonb_build_object('ok', false, 'error', 'UNCHANGED_USERNAME');
  END IF;

  v_window_start := NOW() - make_interval(days => p_window_days);

  SELECT COUNT(*), MIN(changed_at)
    INTO v_used, v_oldest_in_window
  FROM public.username_changes
  WHERE user_id = p_user_id
    AND changed_at >= v_window_start;

  IF v_used >= p_max_changes THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'QUOTA_EXCEEDED',
      'changes_used', v_used,
      'remaining', 0,
      'next_available_at', (v_oldest_in_window + make_interval(days => p_window_days))
    );
  END IF;

  -- Check case-insensitive collision (excluding self for case-only tweaks)
  IF EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE LOWER(username) = LOWER(p_new_username)
      AND id <> p_user_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  END IF;

  BEGIN
    UPDATE public.profiles
    SET username = p_new_username
    WHERE id = p_user_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  END;

  -- Cascade username-keyed room & moderation references atomically
  UPDATE public.junctions
  SET creator_id = p_new_username
  WHERE creator_id IS NOT NULL
    AND LOWER(creator_id) = LOWER(v_old_username);

  UPDATE public.junctions
  SET moderator_identity = p_new_username
  WHERE moderator_identity IS NOT NULL
    AND LOWER(moderator_identity) = LOWER(v_old_username);

  UPDATE public.junctions
  SET banned_identities = (
    SELECT ARRAY(
      SELECT CASE
        WHEN LOWER(elem) = LOWER(v_old_username) THEN p_new_username
        ELSE elem
      END
      FROM unnest(banned_identities) AS elem
    )
  )
  WHERE banned_identities IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM unnest(banned_identities) AS elem
      WHERE LOWER(elem) = LOWER(v_old_username)
    );

  UPDATE public.junction_participants
  SET identity = p_new_username
  WHERE id = p_user_id::text
     OR LOWER(identity) = LOWER(v_old_username);

  -- Update ban_evasion reference if table exists
  IF to_regclass('public.banned_fingerprints') IS NOT NULL THEN
    UPDATE public.banned_fingerprints
    SET source_username = p_new_username
    WHERE source_user_id = p_user_id;
  END IF;

  INSERT INTO public.username_changes (user_id, old_username, new_username)
  VALUES (p_user_id, v_old_username, p_new_username);

  RETURN jsonb_build_object(
    'ok', true,
    'old_username', v_old_username,
    'new_username', p_new_username,
    'changes_used', v_used + 1,
    'remaining', GREATEST(0, p_max_changes - (v_used + 1))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commit_username_change(UUID, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_username_change(UUID, TEXT, INT, INT) TO service_role;
