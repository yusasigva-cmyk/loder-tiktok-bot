export type LanguageScope = 'tr' | 'all' | 'other';

export type FeedTab = 'discover' | 'foryou' | 'popular';

export type AppScreen = 'feed' | 'search' | 'users' | 'creator' | 'live' | 'favorites' | 'profile';

export type SortOption =
  | 'relevance'
  | 'likes'
  | 'views'
  | 'comments'
  | 'popular'
  | 'newest'
  | 'trending';

export type MinLikesFilter = 0 | 10000 | 50000 | 100000 | 1000000;

export interface VerifiedMetrics {
  likes: number | null;
  views: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  source: 'tiktok_public' | 'search_snippet' | 'unavailable';
}

export interface VideoQualityOption {
  id: string;
  label: string;
  resolution: string;
  height: number;
  width: number;
  sizeBytes: number | null;
  bitrate: number | null;
  format: 'mp4';
  hasWatermark: boolean;
  watermarkNote: string;
  downloadable: boolean;
}

export interface TikTokVideoItem {
  id: string;
  url: string;
  embedUrl: string;
  streamUrl: string | null;
  hasDirectStream: boolean;
  title: string;
  hashtags: string[];
  authorName: string;
  authorHandle: string;
  authorUrl: string;
  authorAvatarUrl: string | null;
  authorAvatarProxyUrl: string | null;
  thumbnailUrl: string | null;
  thumbnailProxyUrl: string | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  durationSec: number | null;
  publishedAt: string | null;
  publishedSource: 'tiktok_public' | 'video_id' | 'unavailable';
  metrics: VerifiedMetrics;
  downloadAllowed: boolean;
  downloadStatusNote: string;
  qualities: VideoQualityOption[];
  verifiedByOembed: boolean;
  embedSupported: boolean;
  relevanceScore: number;
  matchReason: string;
  detectedLanguage: string;
  category: string;
  sourceAngle: string;
  matchedQuery: string;
}

export type LiveStreamErrorCode =
  | 'stream_ended'
  | 'missing_stream_url'
  | 'invalid_stream_url'
  | 'stream_restricted'
  | 'embed_unsupported'
  | 'network_error'
  | 'unsupported_format'
  | 'player_init_failed';

export type LiveStreamFormat = 'hls' | 'flv' | 'none';

export interface LiveStreamOption {
  quality: string;
  format: 'hls' | 'flv';
  proxyUrl: string;
  resolution: string | null;
  vcodec: string | null;
  bitrate: number | null;
  mimeType: string | null;
  verified: boolean;
}

export interface TikTokLiveStatus {
  handle: string;
  nickname: string;
  avatarUrl: string | null;
  avatarProxyUrl: string | null;
  isLive: boolean;
  statusCode: number | null;
  roomId: string | null;
  title: string;
  viewerCount: number | null;
  coverUrl: string | null;
  coverProxyUrl: string | null;
  liveUrl: string;
  startedAt: string | null;
  languageHint: string;
  /** True ONLY when an authorized, reachable, non-audio-only video stream was verified */
  playbackSupported: boolean;
  streamAvailable: boolean;
  streamFormat: LiveStreamFormat;
  streamProxyUrl: string | null;
  streamQuality: string | null;
  streamResolution: string | null;
  streamCodec: string | null;
  streamMimeType: string | null;
  streamOptions: LiveStreamOption[];
  embedSupported: boolean;
  errorCode: LiveStreamErrorCode | null;
  errorMessage: string | null;
  statusNote: string;
  checkedAt: string;
  streamCheckedAt: string | null;
}

export type LiveChatConnectionState =
  | 'connecting'
  | 'connected'
  | 'unavailable'
  | 'chat_disabled'
  | 'reconnecting'
  | 'ended'
  | 'error';

export type LiveChatReasonCode =
  | 'no_official_chat_api'
  | 'chat_disabled_by_host'
  | 'stream_ended'
  | 'waiting_for_live'
  | 'connector_error'
  | 'rate_limited'
  | 'access_forbidden'
  | 'network_error';

export interface LiveChatMessage {
  id: string;
  type: 'chat' | 'gift' | 'system';
  uniqueId: string;
  nickname: string;
  avatarProxyUrl: string | null;
  text: string;
  isModerator: boolean;
  isHost: boolean;
  giftName?: string | null;
  giftCount?: number | null;
  spamFlag?: boolean;
  spamReason?: string | null;
  moderationFlag?: boolean;
  moderationCategory?: ModerationViolationCategory | null;
  moderationSeverity?: ModerationSeverity | null;
  moderationActionStatus?: ModerationActionStatus | null;
  moderationReason?: string | null;
  timestamp: string;
}

export type LivePkPhase = 'started' | 'punish' | 'finished' | 'cancelled';

export interface LivePkParticipant {
  userId: string;
  uniqueId: string;
  nickname: string;
  avatarProxyUrl: string | null;
  score: number;
  teamId?: string | null;
  result?: 'win' | 'loss' | 'draw' | 'none';
}

export interface LivePkState {
  active: boolean;
  battleId: string;
  phase: LivePkPhase;
  participants: LivePkParticipant[];
  totalScore: number;
  startTimeMs: number | null;
  endTimeMs: number | null;
  durationSec: number | null;
  updatedAt: string;
}

export interface LiveChatRoomMeta {
  handle: string;
  roomId: string | null;
  isLive: boolean;
  enableChat: boolean | null;
  showLiveChat: boolean | null;
  viewerCount: number | null;
  likeCount?: number | null;
  pkActive?: boolean;
  officialUrl: string;
  connectorActive?: boolean;
  source?: 'tiktok_live_connector' | 'provider' | 'metadata_only';
}

export interface SpamViolationRecord {
  id: string;
  handle: string;
  roomId: string | null;
  userId: string | null;
  uniqueId: string;
  nickname: string;
  sampleText: string;
  normalizedText: string;
  repeatCount: number;
  windowMs: number;
  reason: 'repeated_message_flood';
  detectedAt: string;
  actionTaken: 'alert_only';
}

export type ModerationViolationCategory =
  | 'spam'
  | 'profanity'
  | 'harassment'
  | 'threat'
  | 'scam'
  | 'scam_link'
  | 'advertising'
  | 'blacklisted_word'
  | 'blacklisted_user';

export type ModerationSeverity = 'low' | 'medium' | 'high' | 'critical';

export type ModerationDetectionSource = 'rules' | 'gemini' | 'hybrid';

export type ModerationActionStatus =
  | 'alert_only'
  | 'applied'
  | 'unsupported_no_api_permission'
  | 'failed'
  | 'skipped_exempt'
  | 'skipped_duplicate'
  | 'skipped_disabled'
  | 'disconnected_safe';

export type ModerationTargetAction = 'warn' | 'mute' | 'suggest_blacklist';

export type ModerationEscalationStage =
  | 'warn'
  | 'mute_short'
  | 'mute_long'
  | 'suggest_blacklist';

export interface ModerationAdminAuthStatus {
  required: boolean;
  authorized: boolean;
  method: 'oauth_session' | 'admin_token' | null;
  tokenConfigured: boolean;
  openIdRestrictionActive: boolean;
  cookieSession?: boolean;
}

export interface ModerationAiRuntimeStats {
  configured: boolean;
  enabled: boolean;
  model: string;
  totalRequests: number;
  cacheHits: number;
  queueDepth: number;
  maxQueueSize: number;
  rateLimitedCount: number;
  errorCount: number;
  skippedNormalCount: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
  lastErrorAt: string | null;
  circuitOpenUntil: string | null;
}

export interface ModerationUserNote {
  id: string;
  handle: string;
  uniqueId: string;
  note: string;
  author: string;
  createdAt: string;
}

export interface ModerationSettings {
  enabled: boolean;
  spamEnabled: boolean;
  spamThreshold: number;
  spamWindowMs: number;
  spamMaxIntervening: number;
  profanityEnabled: boolean;
  linkAdEnabled: boolean;
  autoPunishEnabled: boolean;
  muteDurationMinutes: number;
  punishmentCooldownSec: number;
  escalationEnabled: boolean;
  escalationWarnThreshold: number;
  escalationShortMuteThreshold: number;
  escalationShortMuteMinutes: number;
  escalationLongMuteThreshold: number;
  escalationLongMuteMinutes: number;
  escalationBlacklistThreshold: number;
  aiClassifierEnabled: boolean;
  bannedWords: string[];
  whitelistUsers: string[];
  blacklistUsers: string[];
  appModerators?: string[];
  updatedAt: string;
}

export interface ModerationCapabilityStatus {
  officialMuteSupported: boolean;
  officialProviderConfigured: boolean;
  geminiServerKeyAvailable: boolean;
  note: string;
}

export interface ModerationActionRecord {
  id: string;
  handle: string;
  roomId: string | null;
  userId: string | null;
  uniqueId: string;
  nickname: string;
  messageId: string | null;
  messageText: string;
  normalizedText: string;
  category: ModerationViolationCategory;
  severity: ModerationSeverity;
  reason: string;
  confidence: number;
  repeatCount: number | null;
  targetAction: ModerationTargetAction;
  muteDurationMinutes: number;
  violationCount?: number | null;
  escalationStage?: ModerationEscalationStage | null;
  allCategories?: ModerationViolationCategory[];
  source?: ModerationDetectionSource;
  aiUsed?: boolean;
  aiModel?: string | null;
  aiLatencyMs?: number | null;
  actionStatus: ModerationActionStatus;
  actionDetail: string;
  officialApiSupported: boolean;
  notifierSent: boolean;
  detectedAt: string;
}

export interface ModerationUserHistorySummary {
  handle: string;
  uniqueId: string;
  nickname: string;
  totalViolations: number;
  lastViolationAt: string;
  lastCategory: ModerationViolationCategory;
  lastMessage: string;
  lastActionStatus: ModerationActionStatus;
  activeCooldownUntil: string | null;
  highestRiskLevel?: ModerationSeverity;
  notesCount?: number;
  latestNote?: string | null;
  categories: Partial<Record<ModerationViolationCategory, number>>;
}

export interface ModerationStats {
  totalEvaluatedMessages: number;
  totalViolations: number;
  byCategory: Partial<Record<ModerationViolationCategory, number>>;
  byActionStatus: Partial<Record<ModerationActionStatus, number>>;
  appliedCount: number;
  unsupportedCount: number;
  failedCount: number;
  alertOnlyCount: number;
  exemptSkippedCount: number;
  duplicateSkippedCount: number;
  safeModeActive: boolean;
  connectedRooms: string[];
  trackedUsers: number;
  aiStats?: ModerationAiRuntimeStats;
}

export interface TikTokUserProfile {
  handle: string;
  nickname: string;
  bio: string;
  verified: boolean;
  avatarUrl: string | null;
  avatarProxyUrl: string | null;
  profileUrl: string;
  followerCount: number | null;
  followingCount: number | null;
  heartCount: number | null;
  videoCount: number | null;
  roomId: string | null;
  isLive: boolean;
  liveStatus: TikTokLiveStatus | null;
  statsSource: 'tiktok_public' | 'unavailable';
}

export interface FavoriteCreator {
  handle: string;
  nickname: string;
  avatarProxyUrl: string | null;
  profileUrl: string;
  verified: boolean;
  followerCount: number | null;
  addedAt: string;
  isLive: boolean;
  liveStatus: TikTokLiveStatus | null;
  autoRecord?: boolean;
  lastRecordedAt?: string | null;
  recordingCount?: number;
}

export interface TikTokConnectedUser {
  openId: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  avatarProxyUrl: string | null;
  bio: string | null;
  profileUrl: string | null;
  isVerified: boolean;
  followerCount: number | null;
  followingCount: number | null;
  likesCount: number | null;
  videoCount: number | null;
}

export interface TikTokAuthStatus {
  configured: boolean;
  authenticated: boolean;
  sessionStatus: 'active' | 'expired' | 'unauthenticated' | 'not_configured';
  user: TikTokConnectedUser | null;
  grantedScopes: string[];
  expiresAt: string | null;
  refreshExpiresAt: string | null;
  redirectUri: string;
  capabilities: {
    profileAccess: boolean;
    liveChatAuthorized: boolean;
    officialLiveApiAuthorized: boolean;
    note: string;
  };
  missingEnvVars?: string[];
  lastError?: string | null;
}

export type RecordingQualityPref = 'auto' | 'origin' | '2160p' | '1440p' | '1080p' | '720p';

export type RecordingStatus =
  | 'recording'
  | 'paused'
  | 'finalizing'
  | 'completed'
  | 'failed'
  | 'interrupted';

export type RecordingLifecycleState = 'active' | 'archive' | 'trash';

export type RecordingStage =
  | 'rec'
  | 'processing'
  | 'verifying'
  | 'ready'
  | 'error'
  | 'recovering';

export interface LiveRecordingRecord {
  id: string;
  handle: string;
  nickname: string;
  avatarProxyUrl: string | null;
  title: string;
  customTitle: string | null;
  roomId: string | null;
  liveUrl: string;
  mode: 'manual' | 'auto';
  status: RecordingStatus;
  recordingState: RecordingStage;
  lifecycleState: RecordingLifecycleState;
  startedAt: string;
  endedAt: string | null;
  archivedAt: string | null;
  expiresToTrashAt: string | null;
  trashedAt: string | null;
  purgeAt: string | null;
  exemptFromAutoDelete: boolean;
  sha256: string | null;
  integrityVerified: boolean;
  playable: boolean;
  moovFastStart: boolean;
  audioCompatible: boolean;
  lastVerifiedAt: string | null;
  networkInterrupted: boolean;
  durationSec: number;
  fileSizeBytes: number;
  resolution: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  audioSampleRate: number | null;
  videoBitrate: number | null;
  audioBitrate: number | null;
  audioChannels: number | null;
  format: 'mp4';
  sourceFormat: 'hls' | 'flv';
  qualityRequested: RecordingQualityPref;
  qualityActual: string | null;
  targetQualityNote: string | null;
  sessionGroupId: string | null;
  partNumber: number;
  parentRecordingId: string | null;
  mergedFromIds: string[];
  isMerged: boolean;
  chunkCount: number;
  hasChatArchive: boolean;
  chatNote: string | null;
  errorMessage: string | null;
  warningMessage: string | null;
  fileUrl: string;
  downloadUrl: string;
  chatUrl: string | null;
  thumbUrl: string | null;
}

export interface RecordingNotificationItem {
  id: string;
  recordingId: string;
  handle: string;
  type:
    | 'live'
    | 'started'
    | 'completed'
    | 'failed'
    | 'warning'
    | 'storage'
    | 'archive_expiring'
    | 'moved_to_trash'
    | 'trash_expiring'
    | 'purged'
    | 'merged'
    | 'resumed';
  mode: 'manual' | 'auto';
  message: string;
  timestamp: string;
  read?: boolean;
}

export interface RecordingSettings {
  autoRecordEnabled: boolean;
  /** 0 means unlimited (continues until broadcast ends or storage limit is reached) */
  maxDurationMinutes: number;
  /** Automatic safe chunk rotation interval in minutes for long broadcasts */
  segmentChunkMinutes: number;
  maxStorageMb: number;
  defaultQuality: RecordingQualityPref;
  exemptManualFromAutoDelete: boolean;
  recordChatLog: boolean;
  wifiOnlyNotice: boolean;
  notifyOnComplete: boolean;
  notifyOnFailure: boolean;
  notifyOnExpiring: boolean;
  storageWarningThresholdPct: number;
}

export interface StorageStatusInfo {
  usedBytes: number;
  archiveBytes: number;
  trashBytes: number;
  maxBytes: number;
  freeDiskBytes: number | null;
  usagePct: number;
  warning: string | null;
  recordingCount: number;
  archiveCount: number;
  trashCount: number;
  activeCount: number;
  schedulerRunning: boolean;
  lastSchedulerCheckAt: string | null;
  lastCleanupAt: string | null;
  autoCreatorCount: number;
  databaseEngine: 'sqlite';
}

export interface LiveNotificationEntry {
  id: string;
  key: string;
  handle: string;
  nickname: string;
  title: string;
  roomId: string | null;
  liveUrl: string;
  avatarProxyUrl: string | null;
  viewerCount: number | null;
  createdAt: string;
  read: boolean;
}

export interface UserSearchHistoryEntry {
  id: string;
  handle: string;
  nickname: string;
  avatarProxyUrl: string | null;
  timestamp: string;
}

export interface SemanticExpansion {
  originalQuery: string;
  coreMeaning: string;
  essenceKeywords: string[];
  relatedConcepts: string[];
  synonyms: string[];
  hashtags: string[];
  searchQueries: string[];
  languageFocus: 'tr' | 'all';
}

export interface SearchRequestPayload {
  query: string;
  language: 'tr' | 'all';
  page: number;
  excludeIds: string[];
  strictRelevance: boolean;
}

export interface SearchResponsePayload {
  query: string;
  page: number;
  hasMore: boolean;
  expansion: SemanticExpansion;
  results: TikTokVideoItem[];
  stats: {
    candidatesFound: number;
    verifiedCount: number;
    filteredOutCount: number;
    duplicatesRemoved: number;
    metricsAvailableCount: number;
  };
  dataNotice: string;
}

export interface DownloadInfoResponse {
  videoId: string;
  title: string;
  authorHandle: string;
  durationSec: number | null;
  downloadAllowed: boolean;
  statusNote: string;
  thumbnailProxyUrl: string | null;
  qualities: VideoQualityOption[];
  tiktokUrl: string;
}

export interface SearchHistoryEntry {
  id: string;
  query: string;
  language: 'tr' | 'all';
  resultCount: number;
  timestamp: string;
}

export interface WatchHistoryEntry {
  video: TikTokVideoItem;
  watchedAt: string;
}

export interface DownloadHistoryEntry {
  id: string;
  videoId: string;
  title: string;
  authorHandle: string;
  qualityLabel: string;
  sizeBytes: number | null;
  status: 'completed' | 'failed' | 'canceled';
  errorMessage?: string;
  downloadedAt: string;
  tiktokUrl: string;
  thumbnailProxyUrl: string | null;
}

export interface UserPreferences {
  autoplay: boolean;
  startMuted: boolean;
  preferredQuality: 'highest' | '720p' | '540p';
  language: 'tr' | 'all';
  strictRelevance: boolean;
  liveNotifications: boolean;
}
