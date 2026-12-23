import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').unique(),
  gmailVerifiedAt: text('gmail_verified_at'),
  passwordHash: text('password_hash'),
  displayName: text('display_name').notNull(),
  githubUserId: text('github_user_id').unique(),
  githubUsername: text('github_username'),
  githubAvatarUrl: text('github_avatar_url'),
  googleUserId: text('google_user_id').unique(),
  googleAvatarUrl: text('google_avatar_url'),
  defaultGithubOwner: text('default_github_owner'),
  developerModeEnabled: integer('developer_mode_enabled', { mode: 'boolean' }).notNull().default(false),
  tourCompletedAt: text('tour_completed_at'),
  createdAt: text('created_at').notNull(),
  deletedAt: text('deleted_at'),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  csrfToken: text('csrf_token').notNull(),
  rememberMe: integer('remember_me', { mode: 'boolean' }).notNull().default(false),
  expiresAt: text('expires_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  userAgent: text('user_agent'),
  ipHash: text('ip_hash'),
  revokedAt: text('revoked_at'),
  createdAt: text('created_at').notNull(),
});

export const authTokens = sqliteTable('auth_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // email_verify | password_reset | oauth_state | dev_unlock
  tokenHash: text('token_hash').notNull().unique(),
  payloadJson: text('payload_json'),
  expiresAt: text('expires_at').notNull(),
  usedAt: text('used_at'),
  createdAt: text('created_at').notNull(),
});

export const encryptedCredentials = sqliteTable('encrypted_credentials', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // github_oauth | sonarqube | llm_default | llm_tirion_1 | llm_tirion_2 | llm_omega_1 | llm_omega_2
  provider: text('provider'),
  modelName: text('model_name'),
  customEndpoint: text('custom_endpoint'),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  last4: text('last4').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const repositories = sqliteTable('repositories', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  githubOwner: text('github_owner').notNull(),
  githubName: text('github_name').notNull(),
  fullName: text('full_name').notNull(),
  defaultBranch: text('default_branch').notNull().default('main'),
  selectedBranch: text('selected_branch').notNull().default('main'),
  sonarProjectKey: text('sonar_project_key'),
  sonarOrg: text('sonar_org'),
  allowedRulesJson: text('allowed_rules_json').notNull(),
  excludedPathsJson: text('excluded_paths_json').notNull(),
  rejectedPatternsJson: text('rejected_patterns_json').notNull().default('[]'),
  isDefaultFromGithub: integer('is_default_from_github', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const preScans = sqliteTable('pre_scans', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: text('repository_id')
    .notNull()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  status: text('status').notNull(), // passed | warning | failed
  checksJson: text('checks_json').notNull(),
  issuesSummaryJson: text('issues_summary_json').notNull(),
  estimatedMinutes: integer('estimated_minutes').notNull().default(0),
  estimatedCostUsd: real('estimated_cost_usd').notNull().default(0),
  clarificationsJson: text('clarifications_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
});

export const nightShifts = sqliteTable('night_shifts', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: text('repository_id')
    .notNull()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  status: text('status').notNull(), // running | pausing | paused | completed | failed | needs_you | cancelled
  isDryRun: integer('is_dry_run', { mode: 'boolean' }).notNull().default(false),
  configJson: text('config_json').notNull(),
  budgetSpentUsd: real('budget_spent_usd').notNull().default(0),
  tokensUsed: integer('tokens_used').notNull().default(0),
  startedAt: text('started_at').notNull(),
  endsAt: text('ends_at').notNull(),
  completedAt: text('completed_at'),
  stopRequestedAt: text('stop_requested_at'),
  checkpointSeq: integer('checkpoint_seq').notNull().default(0),
  mainJobId: text('main_job_id'),
  errorSummary: text('error_summary'),
  createdAt: text('created_at').notNull(),
});

export const shiftTasks = sqliteTable('shift_tasks', {
  id: text('id').primaryKey(),
  shiftId: text('shift_id')
    .notNull()
    .references(() => nightShifts.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: text('repository_id')
    .notNull()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  sonarIssueKey: text('sonar_issue_key').notNull(),
  sonarRule: text('sonar_rule').notNull(),
  sonarMessage: text('sonar_message').notNull(),
  filePath: text('file_path').notNull(),
  lineNumber: integer('line_number').notNull().default(1),
  status: text('status').notNull(), // queued | fixing | verifying | done | skipped | needs_you
  attemptCount: integer('attempt_count').notNull().default(0),
  crashRecoveryCount: integer('crash_recovery_count').notNull().default(0),
  assignedWorkerId: text('assigned_worker_id'),
  modelUsed: text('model_used'),
  tokensUsed: integer('tokens_used').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
  diffText: text('diff_text'),
  testOutput: text('test_output'),
  qualityGateStatus: text('quality_gate_status'),
  issueGone: integer('issue_gone', { mode: 'boolean' }).notNull().default(false),
  failureReason: text('failure_reason'),
  userActionHint: text('user_action_hint'),
  prId: text('pr_id'),
  checkpointStateJson: text('checkpoint_state_json').notNull().default('{}'),
  traceJson: text('trace_json').notNull().default('[]'),
  updatedAt: text('updated_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const shiftEvents = sqliteTable('shift_events', {
  id: text('id').primaryKey(),
  shiftId: text('shift_id')
    .notNull()
    .references(() => nightShifts.id, { onDelete: 'cascade' }),
  taskId: text('task_id'),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  eventType: text('event_type').notNull(), // info | retry | rejection | takeover | verification | pr_opened | error
  title: text('title').notNull(),
  detail: text('detail').notNull(),
  createdAt: text('created_at').notNull(),
});

export const workers = sqliteTable('workers', {
  id: text('id').primaryKey(),
  slotName: text('slot_name').notNull().unique(),
  status: text('status').notNull(), // online | busy | offline
  currentShiftId: text('current_shift_id'),
  currentTaskId: text('current_task_id'),
  lastHeartbeatAt: text('last_heartbeat_at').notNull(),
});

export const pullRequests = sqliteTable('pull_requests', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: text('repository_id')
    .notNull()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  shiftId: text('shift_id')
    .notNull()
    .references(() => nightShifts.id, { onDelete: 'cascade' }),
  taskId: text('task_id').notNull(),
  githubPrNumber: integer('github_pr_number'),
  githubUrl: text('github_url'),
  branchName: text('branch_name').notNull(),
  title: text('title').notNull(),
  status: text('status').notNull(), // ready | needs_you | merged | closed | rejected
  evidenceJson: text('evidence_json').notNull(),
  rejectionReason: text('rejection_reason'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const morningReports = sqliteTable('morning_reports', {
  id: text('id').primaryKey(),
  shiftId: text('shift_id')
    .notNull()
    .references(() => nightShifts.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: text('repository_id')
    .notNull()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  summaryJson: text('summary_json').notNull(),
  markdownContent: text('markdown_content').notNull(),
  featuredPublic: integer('featured_public', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const notificationPreferences = sqliteTable('notification_preferences', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  emailNightFinished: integer('email_night_finished', { mode: 'boolean' }).notNull().default(true),
  emailNeedsYou: integer('email_needs_you', { mode: 'boolean' }).notNull().default(true),
  emailBudgetReached: integer('email_budget_reached', { mode: 'boolean' }).notNull().default(true),
  scheduleEnabled: integer('schedule_enabled', { mode: 'boolean' }).notNull().default(false),
  scheduleCron: text('schedule_cron').notNull().default('0 1 * * *'),
  scheduleWindowMinutes: integer('schedule_window_minutes').notNull().default(360),
  updatedAt: text('updated_at').notNull(),
});

export const notifications = sqliteTable('notifications', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  shiftId: text('shift_id'),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  readAt: text('read_at'),
  createdAt: text('created_at').notNull(),
});
