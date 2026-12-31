export type WorkspaceTab =
  | 'chat'
  | 'github'
  | 'router'
  | 'tools'
  | 'sandbox'
  | 'vault'
  | 'admin';

export type TaskPriorityType = 'fast' | 'coding' | 'review';

export type ProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'deepseek'
  | 'groq'
  | 'mistral'
  | 'xai'
  | 'openrouter';

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface AuthStatus {
  authenticated: boolean;
  requiresSetup: boolean;
  envPasscodeActive: boolean;
  adminLabel: string;
}

export interface SecretStatus {
  key: string;
  label: string;
  provider?: ProviderId;
  category: 'ai' | 'github' | 'database' | 'cloud';
  configured: boolean;
  source: 'env' | 'runtime' | 'none';
  readOnly?: boolean;
  note?: string;
}

export interface ModelDefinition {
  id: string;
  label: string;
  provider: ProviderId;
  providerLabel: string;
  secretKey: string;
  supportsThinking: boolean;
  supportsTemperature: boolean;
  supportsVision: boolean;
  contextLabel: string;
  speedTier: 'فائق' | 'متوازن' | 'عميق';
}

export interface RoutingPriorityConfig {
  fast: string[];
  coding: string[];
  review: string[];
}

export interface RoutingAttempt {
  modelId: string;
  provider: ProviderId;
  ok: boolean;
  reason?: string;
  statusCode?: number;
  latencyMs: number;
  keySlot?: string;
}

export interface RoutingBadge {
  executedModel: string;
  provider: ProviderId;
  taskType: TaskPriorityType;
  failoverOccurred: boolean;
  failoverReason?: string;
  latencyMs: number;
  attempts: RoutingAttempt[];
  timestamp: string;
}

export interface ProposedToolCall {
  id: string;
  toolName:
    | 'read_repo_file'
    | 'search_repo_files'
    | 'patch_file_edit'
    | 'propose_file_edit'
    | 'replace_game_image'
    | 'adjust_wallet_balance'
    | 'force_reload_players'
    | 'create_sandbox_app'
    | 'query_central_ledger';
  summary: string;
  riskLevel: 'low' | 'medium' | 'high';
  arguments: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  executionResult?: string;
  executedAt?: string;
}

export interface CouncilOpinion {
  modelId: string;
  provider: ProviderId;
  confidence: number;
  verdict: string;
  risks: string[];
  latencyMs: number;
  ok: boolean;
  error?: string;
}

export interface CouncilResult {
  enabled: boolean;
  conflictDetected: boolean;
  conflictReason?: string;
  consensusConfidence: number;
  opinions: CouncilOpinion[];
  finalDecision: string;
}

export interface EscalationPack {
  id: string;
  createdAt: string;
  originalPrompt: string;
  affectedFiles: string[];
  diffPreview: string;
  confidence: number;
  reason: string;
  risks: string[];
  modelUsed: string;
  readyPrompt: string;
  councilConflict?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: 'image' | 'file';
  mimeType: string;
  size: number;
  dataUrl?: string;
  textContent?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  attachments?: ChatAttachment[];
  taskType?: TaskPriorityType;
  confidence?: number;
  risks?: string[];
  reasoningSummary?: string;
  routingBadge?: RoutingBadge;
  proposedTools?: ProposedToolCall[];
  councilResult?: CouncilResult;
  escalationPack?: EscalationPack;
  gateBlocked?: boolean;
  accessedFiles?: string[];
  hasGitHubPat?: boolean;
}

export interface ProjectSettings {
  repoFullName: string;
  branch: string;
  systemInstructions: string;
  selectedModel: string;
  temperature: number;
  thinkingLevel: ThinkingLevel;
  confidenceThreshold: number;
  councilModeDefault: boolean;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

export interface StagedFileChange {
  path: string;
  originalContent: string;
  updatedContent: string;
  originalSha: string | null;
  commitMessageHint?: string;
  stagedAt: string;
  source: 'manual' | 'agent';
}

export interface LedgerAccount {
  id: string;
  ownerName: string;
  phone?: string;
  role: 'player' | 'admin' | 'treasury';
  balance: number;
  currency: string;
  version: number;
  updatedAt: string;
}

export interface LedgerTransaction {
  id: string;
  idempotencyKey: string;
  accountId: string;
  ownerName: string;
  phone?: string;
  type: 'credit' | 'debit';
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  reason: string;
  actor: string;
  createdAt: string;
}

export interface LivePlayerSummary {
  name: string;
  phone: string;
  balance: number;
  banned?: boolean;
  role?: string;
}

export interface PendingGameRefresh {
  needed: boolean;
  reason: string;
  changedFiles: string[];
  changedAt: string;
  pushedVersion?: number;
  lastPushedAt?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  category: 'auth' | 'tool' | 'github' | 'ledger' | 'vault' | 'routing' | 'escalation' | 'round' | 'cloud';
  action: string;
  actor: string;
  status: 'ok' | 'warning' | 'error';
  details: string;
}

export interface GameRound {
  id: string;
  idempotencyKey: string;
  accountId: string;
  ownerName: string;
  stake: number;
  status: 'active' | 'won' | 'lost' | 'refunded';
  payout: number;
  note: string;
  startedAt: string;
  settledAt?: string;
  actor: string;
}

export interface CloudAssetEntry {
  id: string;
  name: string;
  kind: 'backup' | 'asset';
  sizeBytes: number;
  storageMode: 'cloud-s3' | 'local-backup';
  bucket: string;
  createdAt: string;
  createdBy: string;
  checksum: string;
}

export interface DatabaseHealth {
  mode: 'postgres' | 'local-atomic-store';
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  latencyMs: number;
  message: string;
  tables: string[];
  checkedAt: string;
}

export interface CloudStorageHealth {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  mode: 'cloud-s3' | 'local-backup' | 'disabled';
  bucket: string;
  endpointHost: string;
  message: string;
  checkedAt: string;
}

export interface ProviderHealthItem {
  provider: ProviderId;
  label: string;
  secretKey: string;
  configured: boolean;
  enabled: boolean;
  modelCount: number;
}

export interface AdminPanelOverview {
  db: DatabaseHealth;
  cloud: CloudStorageHealth;
  providers: ProviderHealthItem[];
  rounds: GameRound[];
  assets: CloudAssetEntry[];
  panelUnlocked: boolean;
  envPasscodeActive: boolean;
}

export interface SandboxApp {
  id: string;
  title: string;
  description: string;
  html: string;
  updatedAt: string;
  sourceModel?: string;
}

export interface WorkspaceBootstrapPayload {
  projectSettings: ProjectSettings;
  priorities: RoutingPriorityConfig;
  models: ModelDefinition[];
  secrets: SecretStatus[];
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  auditLogs: AuditLogEntry[];
  stagedChanges: StagedFileChange[];
  sandboxApps: SandboxApp[];
  connectedClients: number;
  defaultRepo: string;
  providerEnabled: Record<ProviderId, boolean>;
  rounds: GameRound[];
  assets: CloudAssetEntry[];
  pendingGameRefresh: PendingGameRefresh;
}

export interface NotificationPreferences {
  enabled: boolean;
  deposits: boolean;
  withdrawals: boolean;
  otp: boolean;
  matchBets: boolean;
  newAccounts: boolean;
  systemEvents: boolean;
}

export interface IraqBetWatcherStatus {
  running: boolean;
  connected: boolean;
  projectId: string;
  databaseId: string;
  lastEventAt?: string;
  lastEventTitle?: string;
  alertsSentCount: number;
  lastError?: string;
  startedAt?: string;
  counts: {
    paymentsWatched: number;
    otpsWatched: number;
    betsWatched: number;
    accountsWatched: number;
  };
}

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  deviceLabel: string;
  userAgent?: string;
  createdAt: string;
  lastSuccessAt?: string;
  lastError?: string;
}

export interface WebPushStatus {
  configured: boolean;
  publicKey: string;
  subscriptionCount: number;
  subscriptions: PushSubscriptionRecord[];
}

export interface SentAlertLogEntry {
  id: string;
  timestamp: string;
  kind: 'deposit' | 'withdraw' | 'otp' | 'bet' | 'account' | 'system' | 'test';
  title: string;
  body: string;
  ok: boolean;
  channel: 'webpush' | 'telegram' | 'both';
  error?: string;
}

export type RealtimeEvent =
  | { type: 'presence'; connectedClients: number }
  | { type: 'ledger:updated'; accounts: LedgerAccount[]; transaction: LedgerTransaction }
  | { type: 'accounts:updated'; accounts: LedgerAccount[] }
  | { type: 'audit:created'; entry: AuditLogEntry }
  | { type: 'staged:updated'; stagedChanges: StagedFileChange[] }
  | { type: 'sandbox:updated'; sandboxApps: SandboxApp[] }
  | { type: 'settings:updated'; projectSettings: ProjectSettings }
  | { type: 'rounds:updated'; rounds: GameRound[]; accounts?: LedgerAccount[] }
  | { type: 'providers:updated'; providerEnabled: Record<ProviderId, boolean> }
  | { type: 'assets:updated'; assets: CloudAssetEntry[] }
  | { type: 'game-refresh:updated'; pendingGameRefresh: PendingGameRefresh }
  | { type: 'alert:sent'; entry: SentAlertLogEntry };
