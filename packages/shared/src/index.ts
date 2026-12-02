export interface AuthMethodInfo {
  id: string;
  name: string;
  description?: string | null;
}

export interface AgentInfo {
  name: string;
  version: string;
  title?: string | null;
}

export interface CcSwitchProfileInfo {
  id: string;
  source: 'cc-switch' | 'gemini-env' | 'system';
  appType: 'agy' | 'gemini' | 'system';
  name: string;
  baseUrl: string | null;
  defaultModel: string | null;
  appDataDir: string | null;
  hasApiKey: boolean;
  isCurrentInCcSwitch: boolean;
}

export interface ServerStatus {
  connected: boolean;
  authenticated: boolean;
  authRequired: boolean;
  authMethods: AuthMethodInfo[];
  agentInfo: AgentInfo | null;
  defaultCwd: string;
  sandbox: boolean;
  dangerouslySkipPermissions: boolean;
  processPerSession: boolean;
  activeProfileId: string | null;
  activeProfile: CcSwitchProfileInfo | null;
  availableProfiles: CcSwitchProfileInfo[];
  lastError: string | null;
}

export interface ConfigSelectOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface SessionConfigOption {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: 'select' | 'boolean';
  currentValue: string | boolean;
  options?: ConfigSelectOption[];
}

export interface SessionModeInfo {
  id: string;
  name: string;
  description?: string | null;
}

export interface AvailableCommand {
  name: string;
  description: string;
  inputHint?: string | null;
}

export interface SessionUsage {
  used: number;
  size: number;
  costAmount?: number;
  costCurrency?: string;
}

export interface PlanEntry {
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title: string | null;
  updatedAt: string | null;
  isLoaded: boolean;
  isRunning: boolean;
  additionalDirectories?: string[];
}

export type AttachmentItem =
  | {
      kind: 'image';
      mimeType: string;
      data: string;
      name?: string;
    }
  | {
      kind: 'file';
      path: string;
      uri: string;
      name: string;
    };

export type ToolCallContentBlock =
  | { type: 'text'; text: string }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }
  | { type: 'terminal'; terminalId: string; output?: string }
  | { type: 'image'; mimeType: string; data: string };

export interface ToolCallLocation {
  path: string;
  line?: number | null;
}

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  kind?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: unknown;
  rawOutput?: unknown;
  content: ToolCallContentBlock[];
  locations: ToolCallLocation[];
  startedAt: string;
  updatedAt: string;
}

export type TimelineItem =
  | {
      id: string;
      type: 'user';
      text: string;
      attachments?: AttachmentItem[];
      checkpointId?: string;
      timestamp: string;
    }
  | {
      id: string;
      type: 'thought';
      text: string;
      timestamp: string;
    }
  | {
      id: string;
      type: 'assistant';
      text: string;
      timestamp: string;
    }
  | {
      id: string;
      type: 'tool_call';
      toolCall: ToolCallItem;
      timestamp: string;
    }
  | {
      id: string;
      type: 'system';
      level: 'info' | 'warning' | 'error';
      text: string;
      timestamp: string;
    };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

export interface PendingPermissionRequest {
  requestId: string;
  sessionId: string;
  toolCall: {
    toolCallId: string;
    title?: string | null;
    kind?: string | null;
    rawInput?: unknown;
    locations?: ToolCallLocation[];
    content?: ToolCallContentBlock[];
  };
  options: PermissionOption[];
  createdAt: string;
}

export interface ElicitationChoiceOption {
  value: string;
  label: string;
}

export interface ElicitationFieldSchema {
  key: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  title?: string;
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?: ElicitationChoiceOption[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface PendingElicitationRequest {
  requestId: string;
  sessionId: string;
  mode: 'form' | 'url' | string;
  message: string;
  title?: string | null;
  description?: string | null;
  url?: string | null;
  fields: ElicitationFieldSchema[];
  createdAt: string;
}

export interface SubagentItem {
  sessionId: string;
  title: string;
  description?: string | null;
  status: string;
  detail?: string | null;
  cwd?: string | null;
  updatedAt: string;
}

export interface SessionState {
  sessionId: string;
  cwd: string;
  additionalDirectories: string[];
  title: string | null;
  updatedAt: string | null;
  isRunning: boolean;
  stopReason: string | null;
  configOptions: SessionConfigOption[];
  modes: SessionModeInfo[];
  currentModeId: string | null;
  availableCommands: AvailableCommand[];
  usage: SessionUsage | null;
  plan: PlanEntry[];
  subagents: SubagentItem[];
  promptSuggestions: string[];
  timeline: TimelineItem[];
  pendingPermissions: PendingPermissionRequest[];
  pendingElicitations: PendingElicitationRequest[];
}

export interface ProtocolLogEntry {
  id: string;
  timestamp: string;
  direction: 'out' | 'in' | 'stderr' | 'sys';
  summary: string;
  payload: unknown;
}

export interface FileEntry {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
  size?: number;
}

export interface QuickDirectoryItem {
  label: string;
  path: string;
  category: 'quick' | 'recent' | 'trusted';
}

export interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
  indexStatus?: string;
  worktreeStatus?: string;
  hasStaged?: boolean;
  hasUnstaged?: boolean;
  origPath?: string;
}

export interface GitCommitItem {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  dateIso: string;
  relativeDate: string;
  refs: string[];
}

export interface GitSummary {
  isGitRepo: boolean;
  repoRoot: string;
  branch: string;
  branches: string[];
  ahead?: number;
  behind?: number;
  changes: GitFileChange[];
  diff: string;
  commits: GitCommitItem[];
  selectedFile?: string | null;
}

export interface ContentSearchMatch {
  path: string;
  relativePath: string;
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchEnd: number;
}

export interface ContentSearchResult {
  query: string;
  matches: ContentSearchMatch[];
  truncated: boolean;
  engine: 'rg' | 'node';
  elapsedMs: number;
}

export interface CheckpointRecord {
  id: string;
  sessionId: string;
  repoRoot: string;
  treeHash: string;
  label: string;
  createdAt: string;
  isAutoBackup?: boolean;
}

export interface WorkspaceScriptsResult {
  hasPackageJson: boolean;
  packageManager: 'pnpm' | 'yarn' | 'bun' | 'npm';
  scripts: Array<{ name: string; command: string }>;
}

export interface GitWorktreeItem {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;
  dirtyCount: number;
  aheadCount: number;
}

export interface GitWorktreeListResult {
  isGitRepo: boolean;
  repoRoot: string;
  mainBranch: string;
  worktrees: GitWorktreeItem[];
}

export interface GitWorktreeDiffResult {
  mainBranch: string;
  worktreeBranch: string;
  commitsAhead: string[];
  dirtyCount: number;
  diff: string;
}

export interface GitCommitDetail {
  hash: string;
  shortHash: string;
  subject: string;
  body: string;
  author: string;
  authorEmail: string;
  dateIso: string;
  relativeDate: string;
  refs: string[];
  stat: string;
  diff: string;
  truncated?: boolean;
}

export interface McpServerItem {
  name: string;
  type: string;
  enabled: boolean;
  status: string;
  target: string;
}

export interface AddMcpServerRequestBody {
  name: string;
  type: 'stdio' | 'http';
  commandOrUrl: string;
  args?: string[];
  env?: string[];
  headers?: string[];
}

export interface CliSettingsSnapshot {
  settingsPath: string;
  settings: Record<string, unknown>;
  mcpOutput: string;
  mcpServers: McpServerItem[];
  agentsOutput: string;
  modelsOutput: string;
}

export type SessionDelta =
  | { kind: 'timeline_append'; item: TimelineItem }
  | { kind: 'timeline_text_delta'; itemId: string; itemType: 'thought' | 'assistant' | 'user'; delta: string; timestamp: string }
  | { kind: 'tool_call_upsert'; toolCall: ToolCallItem; timestamp: string }
  | { kind: 'config_options'; configOptions: SessionConfigOption[] }
  | { kind: 'current_mode'; modeId: string }
  | { kind: 'available_commands'; commands: AvailableCommand[] }
  | { kind: 'usage'; usage: SessionUsage }
  | { kind: 'plan'; plan: PlanEntry[] }
  | { kind: 'subagent_upsert'; subagent: SubagentItem }
  | { kind: 'prompt_suggestions'; suggestions: string[] }
  | { kind: 'meta'; title?: string | null; updatedAt?: string | null; isRunning?: boolean; stopReason?: string | null };

export type ServerToClientMessage =
  | {
      type: 'init';
      status: ServerStatus;
      sessions: SessionSummary[];
      activeSessions: Record<string, SessionState>;
      protocolLogs: ProtocolLogEntry[];
    }
  | { type: 'status_update'; status: ServerStatus }
  | { type: 'sessions_list'; sessions: SessionSummary[] }
  | { type: 'session_snapshot'; session: SessionState }
  | { type: 'session_delta'; sessionId: string; delta: SessionDelta }
  | { type: 'session_removed'; sessionId: string }
  | { type: 'permission_request'; request: PendingPermissionRequest }
  | { type: 'permission_resolved'; requestId: string; sessionId: string }
  | { type: 'elicitation_request'; request: PendingElicitationRequest }
  | { type: 'elicitation_resolved'; requestId: string; sessionId: string }
  | { type: 'protocol_log'; entry: ProtocolLogEntry }
  | { type: 'error'; message: string; sessionId?: string };

export interface PromptRequestBody {
  text: string;
  attachments?: AttachmentItem[];
}

export interface CreateSessionRequestBody {
  cwd?: string;
  additionalDirectories?: string[];
}

export interface RestartAcpRequestBody {
  sandbox?: boolean;
  dangerouslySkipPermissions?: boolean;
  processPerSession?: boolean;
  profileId?: string;
}
