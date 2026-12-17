export type UserRole = 'super_admin' | 'admin' | 'manager' | 'user';
export type ParticipantRole = 'moderator' | 'speaker' | 'listener';

export interface Junction {
  id: string;
  name: string;
  description: string;
  category: 'casual' | 'gaming' | 'tech' | 'music' | 'philosophy' | 'languages' | 'chill';
  icon: string;
  tags: string[];
  maxParticipants: number; // Default 10 (up to 12 for custom rooms)
  currentCount: number;
  participants: JunctionParticipant[];
  createdAt: number;
  isCustom?: boolean;
  creatorId?: string;
  moderatorIdentity: string;
  isLocked?: boolean;
  bannedIdentities?: string[];
  expiresAt?: number | null;
  durationType?: string;
}

export interface WaitingGuest {
  id: string;
  identity: string;
  name: string;
  username?: string;
  avatar: string;
  color: string;
  knockedAt: number;
}

export interface JunctionParticipant {
  id: string;
  identity: string;
  name: string; // Shown Name (e.g. "Jay")
  username?: string; // Unique handle (e.g. "devdallii")
  displayName?: string;
  avatar: string;
  color: string;
  cardBgColor?: string;
  role: ParticipantRole;
  userRole?: UserRole;
  accountCreatedAt?: number;
  isGuest?: boolean;
  isMuted?: boolean;
  isMutedByMod?: boolean;
  isSpeaking?: boolean;
  joinedAt: number;
  connectionQuality?: 'excellent' | 'good' | 'poor';
  reportedBy?: string[];
}

export interface GuestUser {
  id: string;
  name: string; // Shown Name (e.g. "Jay")
  username?: string; // Unique handle (e.g. "devdallii")
  displayName?: string; // Display Name (e.g. "Jay")
  avatar: string;
  color: string;
  cardBgColor?: string;
  bio?: string;
  interests?: string[];
  vibeStatus?: string;
  profileChangesLeft?: number;
}

export interface RoomChatMessage {
  id: string;
  senderId: string;
  senderIdentity?: string;
  senderName: string;
  senderAvatar: string;
  senderColor: string;
  text: string;
  timestamp: number;
  isModerator?: boolean;
  targetIdentity?: string; // For private whispering
  isEdited?: boolean;
  replyTo?: {
    id: string;
    senderName: string;
    text: string;
  };
}

export interface SoundReaction {
  id: string;
  emoji: string;
  label: string;
  senderName: string;
  x: number;
}

export type ModerationActionType = 
  | 'mute_participant' 
  | 'unmute_participant' 
  | 'kick_participant' 
  | 'ban_participant' 
  | 'promote_mod' 
  | 'demote_mod' 
  | 'end_junction';

export interface UserReportRecord {
  id: string;
  reporterIdentity: string;
  reporterName: string;
  targetIdentity: string;
  targetName: string;
  targetUsername?: string;
  targetAvatar?: string;
  targetIsGuest?: boolean;
  junctionId: string;
  junctionName: string;
  category: string;
  reason: string;
  timestamp: number;
  createdAt?: string;
  status: 'pending' | 'resolved' | 'dismissed';
}
