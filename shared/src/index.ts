import { z } from 'zod';

export const GLOBAL_STATUS_VALUES = ['idle', 'running', 'paused', 'needs_you'] as const;
export type GlobalStatus = (typeof GLOBAL_STATUS_VALUES)[number];

export const SHIFT_STATUS_VALUES = [
  'idle',
  'running',
  'pausing',
  'paused',
  'completed',
  'failed',
  'needs_you',
  'cancelled',
] as const;
export type ShiftStatus = (typeof SHIFT_STATUS_VALUES)[number];

export const TASK_STATUS_VALUES = [
  'queued',
  'fixing',
  'verifying',
  'done',
  'skipped',
  'needs_you',
] as const;
export type TaskStatus = (typeof TASK_STATUS_VALUES)[number];

export const PR_STATUS_VALUES = ['ready', 'needs_you', 'merged', 'closed', 'rejected'] as const;
export type PullRequestStatus = (typeof PR_STATUS_VALUES)[number];

export const PASSWORD_LEVEL_VALUES = ['empty', 'weak', 'not_bad', 'strong'] as const;
export type PasswordLevel = (typeof PASSWORD_LEVEL_VALUES)[number];

export const DEFAULT_SAFE_SONAR_RULES = [
  'typescript:S1128', // Unused imports
  'typescript:S1481', // Unused local variables
  'typescript:S1854', // Dead stores
  'typescript:S6582', // Prefer optional chaining
  'typescript:S6557', // Prefer String#startsWith / endsWith
  'javascript:S1128',
  'javascript:S1481',
  'javascript:S1854',
  'python:S1481',
  'python:S1128',
] as const;

export const DEFAULT_MODEL_CATALOG = [
  { id: 'gpt-4o-mini', provider: 'openai', label: 'Omega Standard (GPT-4o Mini)', isDefault: true },
  { id: 'claude-3-5-sonnet-latest', provider: 'anthropic', label: 'Claude 3.5 Sonnet', isDefault: false },
  { id: 'gemini-3.5-flash-lite', provider: 'gemini', label: 'Gemini 3.5 Flash Lite', isDefault: false },
] as const;

export const gmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid Gmail address')
  .refine((val) => val.endsWith('@gmail.com'), {
    message: 'Sign up requires a @gmail.com address (or continue with GitHub)',
  });

export const signupSchema = z.object({
  email: gmailSchema,
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  displayName: z.string().trim().min(2).max(60).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean().optional().default(false),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16),
  password: z.string().min(8).max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8).max(128),
});

export const createRepositorySchema = z.object({
  githubOwner: z.string().trim().min(1).max(100),
  githubName: z.string().trim().min(1).max(100),
  selectedBranch: z.string().trim().min(1).max(120).default('main'),
  defaultBranch: z.string().trim().min(1).max(120).default('main'),
  sonarProjectKey: z.string().trim().min(1).max(200).optional(),
  sonarOrg: z.string().trim().max(120).optional(),
  allowedRules: z.array(z.string()).optional(),
  excludedPaths: z.array(z.string()).optional(),
  isDefaultFromGithub: z.boolean().optional(),
});

export const startShiftSchema = z.object({
  repositoryId: z.string().min(1),
  windowMinutes: z.number().int().min(15).max(720).default(480),
  budgetLimitUsd: z.number().min(0.5).max(500).default(10),
  maxPullRequests: z.number().int().min(1).max(50).default(5),
  allowedRules: z.array(z.string()).min(1, 'Select at least one allowed rule'),
  excludedFiles: z.array(z.string()).default([]),
  isDryRun: z.boolean().optional().default(false),
});

export const developerModelSlotSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'gemini', 'custom']),
  modelName: z.string().trim().min(1).max(120),
  customEndpoint: z.string().trim().url().optional().or(z.literal('')),
  apiKey: z.string().trim().optional(),
});

export interface PublicUser {
  id: string;
  email: string | null;
  gmailVerified: boolean;
  displayName: string;
  githubUsername: string | null;
  githubAvatarUrl: string | null;
  googleConnected?: boolean;
  googleAvatarUrl?: string | null;
  defaultGithubOwner: string | null;
  hasPassword: boolean;
  developerModeEnabled: boolean;
  tourCompleted: boolean;
  createdAt: string;
}

export interface PreScanCheckItem {
  key:
    | 'repository_access'
    | 'sonarqube_token'
    | 'model_key_quota'
    | 'main_tests_pass'
    | 'ci_enabled'
    | 'branch_protection'
    | 'workers_online';
  label: string;
  status: 'pass' | 'warning' | 'fail';
  detail: string;
  fixGuidance: string;
}

export interface PreScanIssueBucket {
  rule: string;
  count: number;
  files: string[];
}
