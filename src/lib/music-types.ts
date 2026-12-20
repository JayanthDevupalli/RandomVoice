export type MediaSourceType = 'youtube' | 'radio' | 'custom';

export interface MusicTrack {
  id: string;
  source: MediaSourceType;
  url: string;
  title: string;
  artist?: string;
  thumbnail?: string;
  duration?: number; // duration in seconds, 0 or undefined for live streams
  durationFormatted?: string;
  isLive?: boolean;
}

export interface QueuedTrack extends MusicTrack {
  queueId: string;
  addedByIdentity: string;
  addedByName: string;
  addedAt: number;
}

export interface RoomMusicState {
  isActive: boolean;
  auxHolderIdentity: string | null; // DJ identity
  auxHolderName: string | null;     // DJ name
  auxStartedAt: number | null; // Timestamp when DJ claimed control
  currentTrack: MusicTrack | null;
  isPlaying: boolean;
  seekTime: number; // Current playback progress in seconds
  lastSyncTime: number; // Wall-clock timestamp when seekTime was last updated
  queue: QueuedTrack[]; // Live collaborative song queue
}

export type MusicDataPacket =
  | { type: 'music_sync_request' }
  | { type: 'music_sync'; payload: RoomMusicState }
  | { type: 'music_aux_claim'; payload: { identity: string; name: string } }
  | { type: 'music_aux_release'; payload: { previousIdentity: string } }
  | { type: 'music_aux_pass'; payload: { targetIdentity: string; targetName: string } }
  | { type: 'music_track_change'; payload: { track: MusicTrack; startedAt?: number; auxHolderIdentity?: string; auxHolderName?: string } }
  | { type: 'music_playback_toggle'; payload: { isPlaying: boolean; seekTime: number; timestamp: number; senderIdentity?: string } }
  | { type: 'music_seek'; payload: { seekTime: number; timestamp: number; senderIdentity?: string } }
  | { type: 'music_stop'; payload?: { senderIdentity?: string } }
  | { type: 'music_sync_heartbeat'; payload: { seekTime: number; isPlaying: boolean; timestamp: number } }
  | { type: 'music_queue_add'; payload: { track: QueuedTrack } }
  | { type: 'music_queue_batch_add'; payload: { tracks: QueuedTrack[] } }
  | { type: 'music_queue_remove'; payload: { queueId: string; senderIdentity: string } }
  | { type: 'music_queue_play'; payload: { queueId: string; track: MusicTrack; senderIdentity: string; auxHolderIdentity?: string; auxHolderName?: string } }
  | { type: 'music_queue_clear'; payload: { senderIdentity: string } };

export interface UserPlaylistTrack extends MusicTrack {
  trackId: string;
  playlistId: string;
  position: number;
  addedAt: string;
}

export interface UserPlaylist {
  id: string;
  userId: string;
  name: string;
  description: string;
  isPublic: boolean;
  lastPlayedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tracks: UserPlaylistTrack[];
}

export const MAX_PLAYLISTS_PER_USER = 20;
export const MAX_TRACKS_PER_PLAYLIST = 50;

/**
 * Helper to parse a YouTube playlist URL or list ID
 */
export function extractYouTubePlaylistId(urlOrId: string): string | null {
  if (!urlOrId) return null;
  const clean = urlOrId.trim();
  const match = clean.match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
  return match ? match[1] : null;
}

/**
 * Helper to parse any YouTube URL or string into an embeddable video ID
 */
export function extractYouTubeId(urlOrId: string): string | null {
  if (!urlOrId) return null;
  const clean = urlOrId.trim();

  // If already an 11-char ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(clean)) {
    return clean;
  }

  // Common YouTube URL regex
  const regExp =
    /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([\w-]{11})/;
  const match = clean.match(regExp);
  return match ? match[1] : null;
}


