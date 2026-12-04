-- ============================================
-- YapClub / RandomVoice — User Music Playlists
-- Run this in the Supabase SQL Editor
-- ============================================

-- 1. User Playlists Table
CREATE TABLE IF NOT EXISTS user_playlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 60),
  description TEXT DEFAULT '' CHECK (char_length(description) <= 200),
  is_public BOOLEAN NOT NULL DEFAULT true,
  last_played_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure legacy mood_tag column is removed if an earlier version was applied
ALTER TABLE user_playlists DROP COLUMN IF EXISTS mood_tag;

CREATE INDEX IF NOT EXISTS idx_user_playlists_user_id
  ON user_playlists(user_id, last_played_at DESC NULLS LAST, updated_at DESC);

-- 2. User Playlist Tracks Table
CREATE TABLE IF NOT EXISTS user_playlist_tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id UUID NOT NULL REFERENCES user_playlists(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'youtube',
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT DEFAULT '',
  thumbnail TEXT DEFAULT '',
  duration INTEGER DEFAULT 0,
  duration_formatted TEXT DEFAULT '',
  is_live BOOLEAN NOT NULL DEFAULT false,
  position INTEGER NOT NULL DEFAULT 0,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_playlist_tracks_playlist_pos
  ON user_playlist_tracks(playlist_id, position ASC, added_at ASC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_playlist_tracks_unique_video
  ON user_playlist_tracks(playlist_id, video_id);

-- 3. Auto-update updated_at on playlist changes
CREATE OR REPLACE FUNCTION update_user_playlist_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_playlists_updated_at ON user_playlists;
CREATE TRIGGER trg_user_playlists_updated_at
  BEFORE UPDATE ON user_playlists
  FOR EACH ROW
  EXECUTE FUNCTION update_user_playlist_timestamp();

CREATE OR REPLACE FUNCTION touch_parent_playlist_on_track_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE user_playlists
  SET updated_at = NOW()
  WHERE id = COALESCE(NEW.playlist_id, OLD.playlist_id);
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_playlist_tracks_touch_parent ON user_playlist_tracks;
CREATE TRIGGER trg_playlist_tracks_touch_parent
  AFTER INSERT OR UPDATE OR DELETE ON user_playlist_tracks
  FOR EACH ROW
  EXECUTE FUNCTION touch_parent_playlist_on_track_change();

-- 4. Enable Row Level Security (RLS)
ALTER TABLE user_playlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_playlist_tracks ENABLE ROW LEVEL SECURITY;

-- Playlists Policies
DROP POLICY IF EXISTS "user_playlists_select_policy" ON user_playlists;
CREATE POLICY "user_playlists_select_policy" ON user_playlists
  FOR SELECT USING (is_public = true OR auth.uid() = user_id);

DROP POLICY IF EXISTS "user_playlists_insert_policy" ON user_playlists;
CREATE POLICY "user_playlists_insert_policy" ON user_playlists
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_playlists_update_policy" ON user_playlists;
CREATE POLICY "user_playlists_update_policy" ON user_playlists
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_playlists_delete_policy" ON user_playlists;
CREATE POLICY "user_playlists_delete_policy" ON user_playlists
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- Playlist Tracks Policies
DROP POLICY IF EXISTS "user_playlist_tracks_select_policy" ON user_playlist_tracks;
CREATE POLICY "user_playlist_tracks_select_policy" ON user_playlist_tracks
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM user_playlists p
      WHERE p.id = user_playlist_tracks.playlist_id
        AND (p.is_public = true OR p.user_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "user_playlist_tracks_insert_policy" ON user_playlist_tracks;
CREATE POLICY "user_playlist_tracks_insert_policy" ON user_playlist_tracks
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (
      SELECT 1 FROM user_playlists p
      WHERE p.id = user_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "user_playlist_tracks_update_policy" ON user_playlist_tracks;
CREATE POLICY "user_playlist_tracks_update_policy" ON user_playlist_tracks
  FOR UPDATE TO authenticated USING (
    EXISTS (
      SELECT 1 FROM user_playlists p
      WHERE p.id = user_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "user_playlist_tracks_delete_policy" ON user_playlist_tracks;
CREATE POLICY "user_playlist_tracks_delete_policy" ON user_playlist_tracks
  FOR DELETE TO authenticated USING (
    EXISTS (
      SELECT 1 FROM user_playlists p
      WHERE p.id = user_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );
