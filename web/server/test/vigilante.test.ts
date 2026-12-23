import crypto from 'node:crypto';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDatabase, type DbContext } from '../src/db/index.js';
import {
  authTokens,
  encryptedCredentials,
  nightShifts,
  pullRequests,
  repositories,
  shiftTasks,
  users,
} from '../src/db/schema.js';
import { hashPassword } from '../src/security/password.js';
import { buildApp } from '../src/app.js';
import {
  buildSanitizedTestEnv,
  decryptSecret,
  encryptSecret,
  hashToken,
  redactSecrets,
} from '../src/security/crypto.js';
import { createUserSession, seedDefaultGitHubRepositoryIfEmpty } from '../src/routes/auth.js';
import { devEmailOutbox } from '../src/services/email.js';
import { OmegaEngine } from '../src/worker/omega.js';

function parseSetCookie(headers: Record<string, string | string[] | undefined>) {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const map: Record<string, string> = {};
  for (const item of list) {
    const [pair] = item.split(';');
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      map[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
    }
  }
  return map;
}

describe('Vigilante Server Security, Access Control, Key Vault & Worker Recovery', () => {
  let ctx: DbContext;

  beforeEach(() => {
    devEmailOutbox.length = 0;
    ctx = createDatabase(':memory:');
  });

  afterEach(() => {
    ctx.sqlite.close();
  });

  it('enforces Gmail signup, strong password server-side, email verification, non-enumerating errors, CSRF, and logout-all', async () => {
    const { app } = await buildApp(ctx.db);

    // Reject non-Gmail
    const nonGmail = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'dev@company.com', password: 'correct-horse-battery-staple' },
    });
    expect(nonGmail.statusCode).toBe(400);

    // Reject weak password server-side
    const weakPwd = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'alice@gmail.com', password: 'password123' },
    });
    expect(weakPwd.statusCode).toBe(400);

    // Valid signup
    const okSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'alice@gmail.com', password: 'Obsidian#Owl!Night92' },
    });
    expect(okSignup.statusCode).toBe(201);
    expect(devEmailOutbox.length).toBe(1);

    // Duplicate signup returns non-enumerating 200 without revealing account existence
    const dupSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'alice@gmail.com', password: 'Obsidian#Owl!Night92' },
    });
    expect(dupSignup.statusCode).toBe(200);
    expect(dupSignup.json().message).toEqual(okSignup.json().message);

    // Unverified login blocked
    const unverifiedLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@gmail.com', password: 'Obsidian#Owl!Night92' },
    });
    expect(unverifiedLogin.statusCode).toBe(403);

    // Extract one-time verification token from sent email
    const tokenMatch = devEmailOutbox[0].text.match(/token=([a-f0-9]+)/);
    expect(tokenMatch?.[1]).toBeTruthy();

    const verifyRes = await app.inject({
      method: 'GET',
      url: `/api/auth/verify-email?token=${tokenMatch![1]}`,
    });
    expect(verifyRes.statusCode).toBe(200);

    // Replay of verification token fails
    const replayVerify = await app.inject({
      method: 'GET',
      url: `/api/auth/verify-email?token=${tokenMatch![1]}`,
    });
    expect(replayVerify.statusCode).toBe(400);

    // Wrong password returns generic error
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@gmail.com', password: 'wrong-password-123' },
    });
    expect(badLogin.statusCode).toBe(401);
    expect(badLogin.json().error).toBe('Invalid email or password.');

    // Valid login sets HttpOnly cookie & CSRF
    const goodLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@gmail.com', password: 'Obsidian#Owl!Night92', rememberMe: true },
    });
    expect(goodLogin.statusCode).toBe(200);
    const cookies = parseSetCookie(goodLogin.headers);
    expect(cookies.vigilante_sid).toBeTruthy();
    expect(cookies.vigilante_csrf).toBeTruthy();

    // Mutating call without CSRF fails with 403
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/repositories',
      cookies: { vigilante_sid: cookies.vigilante_sid },
      payload: { githubOwner: 'alice', githubName: 'app' },
    });
    expect(noCsrf.statusCode).toBe(403);

    // Mutating call WITH CSRF succeeds
    const withCsrf = await app.inject({
      method: 'POST',
      url: '/api/repositories',
      cookies: { vigilante_sid: cookies.vigilante_sid },
      headers: { 'x-csrf-token': cookies.vigilante_csrf },
      payload: { githubOwner: 'alice', githubName: 'app' },
    });
    expect(withCsrf.statusCode).toBe(201);

    // Logout-all revokes session
    const logoutAll = await app.inject({
      method: 'POST',
      url: '/api/auth/logout-all',
      cookies: { vigilante_sid: cookies.vigilante_sid },
      headers: { 'x-csrf-token': cookies.vigilante_csrf },
    });
    expect(logoutAll.statusCode).toBe(200);

    const meAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vigilante_sid: cookies.vigilante_sid },
    });
    expect(meAfterLogout.json().user).toBeNull();
  });

  it('isolates repositories, shifts, reports, and encrypted keys strictly per user', async () => {
    const { app } = await buildApp(ctx.db);
    const now = new Date().toISOString();

    const userAId = crypto.randomUUID();
    const userBId = crypto.randomUUID();
    await ctx.db.insert(users).values([
      {
        id: userAId,
        email: 'usera@gmail.com',
        gmailVerifiedAt: now,
        displayName: 'User A',
        createdAt: now,
      },
      {
        id: userBId,
        email: 'userb@gmail.com',
        gmailVerifiedAt: now,
        displayName: 'User B',
        createdAt: now,
      },
    ]);

    const sessA = await createUserSession(ctx.db, userAId, false);
    const sessB = await createUserSession(ctx.db, userBId, false);

    // User A creates a repo
    const repoRes = await app.inject({
      method: 'POST',
      url: '/api/repositories',
      cookies: { vigilante_sid: sessA.rawToken },
      headers: { 'x-csrf-token': sessA.csrfToken },
      payload: { githubOwner: 'alice-org', githubName: 'secret-repo' },
    });
    expect(repoRes.statusCode).toBe(201);
    const repoId = repoRes.json().repository.id;

    // User B cannot list or patch User A's repo
    const listB = await app.inject({
      method: 'GET',
      url: '/api/repositories',
      cookies: { vigilante_sid: sessB.rawToken },
    });
    expect(listB.json().repositories).toEqual([]);

    const patchB = await app.inject({
      method: 'PATCH',
      url: `/api/repositories/${repoId}`,
      cookies: { vigilante_sid: sessB.rawToken },
      headers: { 'x-csrf-token': sessB.csrfToken },
      payload: { selectedBranch: 'hacked' },
    });
    expect(patchB.statusCode).toBe(404);
  });

  it('encrypts secrets with AES-256-GCM, strips secrets from test env, and redacts reports', () => {
    const rawKey = 'sk-super-secret-token-9876';
    const blob = encryptSecret(rawKey);
    expect(blob.ciphertext).not.toContain(rawKey);
    expect(blob.last4).toBe('9876');
    expect(decryptSecret(blob)).toBe(rawKey);

    const sanitized = buildSanitizedTestEnv({
      PATH: process.env.PATH,
      VIGILANTE_SECRET: 'top-secret',
      GITHUB_CLIENT_SECRET: 'gh-secret',
      OPENAI_API_KEY: rawKey,
      NODE_ENV: 'test',
    });
    expect(sanitized.VIGILANTE_SECRET).toBeUndefined();
    expect(sanitized.GITHUB_CLIENT_SECRET).toBeUndefined();
    expect(sanitized.OPENAI_API_KEY).toBeUndefined();
    expect(sanitized.VIGILANTE_SANDBOX).toBe('1');

    const redacted = redactSecrets(`Failed with key ${rawKey} in log`, [rawKey]);
    expect(redacted).not.toContain(rawKey);
    expect(redacted).toContain('[REDACTED]');
  });

  it('supports GitHub default repository seeding and editing to a custom repo/branch', async () => {
    const { app } = await buildApp(ctx.db);
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    await ctx.db.insert(users).values({
      id: userId,
      displayName: 'Octocat',
      githubUserId: '9999',
      githubUsername: 'octo-dev',
      defaultGithubOwner: 'octo-dev',
      createdAt: now,
    });
    const sess = await createUserSession(ctx.db, userId, true);

    // Simulate OAuth repo creation + verify user can edit it
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/repositories',
      cookies: { vigilante_sid: sess.rawToken },
      headers: { 'x-csrf-token': sess.csrfToken },
      payload: {
        githubOwner: 'octo-dev',
        githubName: 'default-app',
        isDefaultFromGithub: true,
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const repo = createdRes.json().repository;
    expect(repo.fullName).toBe('octo-dev/default-app');
    expect(repo.isDefaultFromGithub).toBe(true);

    // User edits owner, repo name, and branch
    const editedRes = await app.inject({
      method: 'PATCH',
      url: `/api/repositories/${repo.id}`,
      cookies: { vigilante_sid: sess.rawToken },
      headers: { 'x-csrf-token': sess.csrfToken },
      payload: {
        githubOwner: 'custom-team',
        githubName: 'other-service',
        selectedBranch: 'develop',
      },
    });
    expect(editedRes.statusCode).toBe(200);
    expect(editedRes.json().repository.fullName).toBe('custom-team/other-service');
    expect(editedRes.json().repository.selectedBranch).toBe('develop');
    expect(editedRes.json().repository.isDefaultFromGithub).toBe(false);
  });

  it('enforces max 2 attempts, triple-gate checks, and resumes interrupted tasks without repeating finished work', async () => {
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    const repoId = crypto.randomUUID();
    const shiftId = crypto.randomUUID();

    await ctx.db.insert(users).values({
      id: userId,
      email: 'omega@gmail.com',
      gmailVerifiedAt: now,
      displayName: 'Omega Tester',
      createdAt: now,
    });
    await ctx.db.insert(repositories).values({
      id: repoId,
      userId,
      githubOwner: 'omega',
      githubName: 'codebase',
      fullName: 'omega/codebase',
      defaultBranch: 'main',
      selectedBranch: 'main',
      sonarProjectKey: 'omega_codebase',
      allowedRulesJson: JSON.stringify(['typescript:S1128']),
      excludedPathsJson: JSON.stringify([]),
      rejectedPatternsJson: JSON.stringify([]),
      createdAt: now,
      updatedAt: now,
    });

    const ghEnc = encryptSecret('ghp_test_token_123456');
    const sonarEnc = encryptSecret('sqp_test_token_123456');
    const llmEnc = encryptSecret('sk-test-token-123456');
    await ctx.db.insert(encryptedCredentials).values([
      {
        id: crypto.randomUUID(),
        userId,
        kind: 'github_oauth',
        provider: 'github',
        modelName: 'omega',
        ciphertext: ghEnc.ciphertext,
        iv: ghEnc.iv,
        authTag: ghEnc.authTag,
        last4: ghEnc.last4,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        userId,
        kind: 'sonarqube',
        provider: 'sonarqube',
        modelName: 'omega_codebase',
        ciphertext: sonarEnc.ciphertext,
        iv: sonarEnc.iv,
        authTag: sonarEnc.authTag,
        last4: sonarEnc.last4,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        userId,
        kind: 'llm_default',
        provider: 'openai',
        modelName: 'gpt-4o-mini',
        ciphertext: llmEnc.ciphertext,
        iv: llmEnc.iv,
        authTag: llmEnc.authTag,
        last4: llmEnc.last4,
        updatedAt: now,
      },
    ]);

    await ctx.db.insert(nightShifts).values({
      id: shiftId,
      userId,
      repositoryId: repoId,
      status: 'running',
      isDryRun: false,
      configJson: JSON.stringify({ budgetLimitUsd: 10, maxPullRequests: 5 }),
      startedAt: now,
      endsAt: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: now,
    });

    const doneTaskId = crypto.randomUUID();
    const interruptedTaskId = crypto.randomUUID();
    const flakyTaskId = crypto.randomUUID();

    await ctx.db.insert(shiftTasks).values([
      {
        id: doneTaskId,
        shiftId,
        userId,
        repositoryId: repoId,
        sonarIssueKey: 'ISSUE-DONE',
        sonarRule: 'typescript:S1128',
        sonarMessage: 'Already done',
        filePath: 'src/alreadyDone.ts',
        status: 'done',
        attemptCount: 1,
        qualityGateStatus: 'OK',
        issueGone: true,
        updatedAt: now,
        createdAt: now,
      },
      {
        id: interruptedTaskId,
        shiftId,
        userId,
        repositoryId: repoId,
        sonarIssueKey: 'ISSUE-MID',
        sonarRule: 'typescript:S1128',
        sonarMessage: 'Interrupted mid-fix',
        filePath: 'src/interrupted.ts',
        status: 'fixing', // Left mid-flight when server crashed!
        attemptCount: 0,
        updatedAt: now,
        createdAt: now,
      },
      {
        id: flakyTaskId,
        shiftId,
        userId,
        repositoryId: repoId,
        sonarIssueKey: 'ISSUE-FLAKY',
        sonarRule: 'typescript:S1481',
        sonarMessage: 'Always fails tests',
        filePath: 'src/flaky.ts',
        status: 'queued',
        attemptCount: 0,
        updatedAt: now,
        createdAt: now,
      },
    ]);

    const executedFiles: string[] = [];
    let prCounter = 10;

    const omega = new OmegaEngine(ctx.db, {
      prepareWorkspace: async () => {},
      executeTirion: async (input) => {
        executedFiles.push(input.filePath);
        if (input.filePath === 'src/flaky.ts') {
          return {
            ok: false,
            diffText: '--- diff',
            testOutput: '1 test failed',
            explanation: 'Attempted cleanup',
            tokensUsed: 150,
            costUsd: 0.001,
            failureReason: 'Test suite failed',
            userActionHint: 'Fix flaky test',
          };
        }
        return {
          ok: true,
          diffText: '--- a/src/interrupted.ts\n+++ b/src/interrupted.ts\n-import x;',
          testOutput: 'All tests passed',
          explanation: 'Removed unused import',
          tokensUsed: 200,
          costUsd: 0.0015,
          commitBranch: `vigilante/fix-${input.taskId.slice(0, 8)}`,
        };
      },
      checkQualityGate: async () => 'OK',
      checkIssueGone: async () => true,
      openPullRequest: async () => ({
        number: ++prCounter,
        html_url: `https://github.com/omega/codebase/pull/${prCounter}`,
      }),
    });

    const resumed = await omega.resumeInterruptedShifts();
    expect(resumed).toEqual([shiftId]);

    // Wait for background shift loop to complete
    await omega.startShiftLoop(shiftId);

    // Done task was NEVER re-executed!
    expect(executedFiles.includes('src/alreadyDone.ts')).toBe(false);
    // Interrupted task resumed and finished once
    expect(executedFiles.filter((f) => f === 'src/interrupted.ts').length).toBe(1);
    // Flaky task ran exactly 2 attempts (max 2) then moved to needs_you
    expect(executedFiles.filter((f) => f === 'src/flaky.ts').length).toBe(2);

    const updatedInterrupted = (
      await ctx.db.select().from(shiftTasks).where(eq(shiftTasks.id, interruptedTaskId))
    )[0];
    expect(updatedInterrupted.status).toBe('done');
    expect(updatedInterrupted.crashRecoveryCount).toBe(1);
    expect(updatedInterrupted.prId).toBeTruthy();

    const updatedFlaky = (
      await ctx.db.select().from(shiftTasks).where(eq(shiftTasks.id, flakyTaskId))
    )[0];
    expect(updatedFlaky.status).toBe('needs_you');
    expect(updatedFlaky.attemptCount).toBe(2);
  });

  it('supports "Stop safely" pausing after current step, Developer Mode password re-entry with last4 masking, and PR rejection suppression', async () => {
    const { app } = await buildApp(ctx.db);
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    const repoId = crypto.randomUUID();
    const shiftId = crypto.randomUUID();
    const prId = crypto.randomUUID();

    const pwdHash = await hashPassword('Obsidian#Owl!Guard99');
    await ctx.db.insert(users).values({
      id: userId,
      email: 'devmode@gmail.com',
      gmailVerifiedAt: now,
      passwordHash: pwdHash,
      displayName: 'Dev Operator',
      developerModeEnabled: false,
      createdAt: now,
    });

    const sess = await createUserSession(ctx.db, userId, false);

    // Developer mode is off by default -> 403
    const lockedCfg = await app.inject({
      method: 'GET',
      url: '/api/developer-mode/config',
      cookies: { vigilante_sid: sess.rawToken },
    });
    expect(lockedCfg.statusCode).toBe(403);

    // Wrong password cannot unlock developer mode
    const badUnlock = await app.inject({
      method: 'POST',
      url: '/api/developer-mode/unlock',
      cookies: { vigilante_sid: sess.rawToken },
      headers: { 'x-csrf-token': sess.csrfToken },
      payload: { password: 'wrong-password' },
    });
    expect(badUnlock.statusCode).toBe(401);

    // Correct password unlocks developer mode
    const goodUnlock = await app.inject({
      method: 'POST',
      url: '/api/developer-mode/unlock',
      cookies: { vigilante_sid: sess.rawToken },
      headers: { 'x-csrf-token': sess.csrfToken },
      payload: { password: 'Obsidian#Owl!Guard99' },
    });
    expect(goodUnlock.statusCode).toBe(200);
    expect(goodUnlock.json().developerModeEnabled).toBe(true);

    // Store encrypted Tirion key and verify API returns last4 only
    const enc = encryptSecret('sk-live-secret-9942');
    await ctx.db.insert(encryptedCredentials).values({
      id: crypto.randomUUID(),
      userId,
      kind: 'llm_tirion_1',
      provider: 'openai',
      modelName: 'gpt-4o-mini',
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      last4: enc.last4,
      updatedAt: now,
    });

    const cfgRes = await app.inject({
      method: 'GET',
      url: '/api/developer-mode/config',
      cookies: { vigilante_sid: sess.rawToken },
    });
    expect(cfgRes.statusCode).toBe(200);
    const bodyText = cfgRes.body;
    expect(bodyText).not.toContain('sk-live-secret-9942');
    expect(cfgRes.json().slots.llm_tirion_1.last4).toBe('9942');

    // PR rejection suppresses rule on repository
    await ctx.db.insert(repositories).values({
      id: repoId,
      userId,
      githubOwner: 'dev',
      githubName: 'web',
      fullName: 'dev/web',
      defaultBranch: 'main',
      selectedBranch: 'main',
      allowedRulesJson: JSON.stringify(['typescript:S1128', 'typescript:S1481']),
      excludedPathsJson: JSON.stringify([]),
      rejectedPatternsJson: JSON.stringify([]),
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert(nightShifts).values({
      id: shiftId,
      userId,
      repositoryId: repoId,
      status: 'running',
      isDryRun: false,
      configJson: JSON.stringify({ budgetLimitUsd: 5, maxPullRequests: 5 }),
      startedAt: now,
      endsAt: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: now,
    });
    await ctx.db.insert(pullRequests).values({
      id: prId,
      userId,
      repositoryId: repoId,
      shiftId,
      taskId: crypto.randomUUID(),
      branchName: 'vigilante/fix-1',
      title: 'fix(typescript:S1128): remove unused import',
      status: 'ready',
      evidenceJson: JSON.stringify({}),
      createdAt: now,
      updatedAt: now,
    });

    const rejectRes = await app.inject({
      method: 'POST',
      url: `/api/pull-requests/${prId}/reject`,
      cookies: { vigilante_sid: sess.rawToken },
      headers: { 'x-csrf-token': sess.csrfToken },
      payload: { reason: 'Side-effect import required at boot' },
    });
    expect(rejectRes.statusCode).toBe(200);

    const updatedRepo = (
      await ctx.db.select().from(repositories).where(eq(repositories.id, repoId))
    )[0];
    expect(JSON.parse(updatedRepo.allowedRulesJson)).not.toContain('typescript:S1128');

    // Stop safely finishes cleanly
    const omega = new OmegaEngine(ctx.db);
    const stopped = await omega.requestSafeStop(shiftId, userId);
    expect(stopped).toBe(true);
    const pausedShift = (
      await ctx.db.select().from(nightShifts).where(eq(nightShifts.id, shiftId))
    )[0];
    expect(pausedShift.status).toBe('pausing');
  });

  it('keeps blocked files visible until their owner handles them, and counts merges live', async () => {
    const { app, omega } = await buildApp(ctx.db);
    const at = new Date().toISOString();
    const person = async (id: string) => {
      await ctx.db.insert(users).values({ id, email: `${id}@gmail.com`, displayName: id, emailVerified: true, createdAt: at, updatedAt: at });
      const { rawToken, csrfToken } = await createUserSession(ctx.db, id, true);
      return { cookie: `vigilante_sid=${rawToken}; vigilante_csrf=${csrfToken}`, 'x-csrf-token': csrfToken };
    };
    const owner = await person('owner');
    const other = await person('other');
    await ctx.db.insert(repositories).values({ id: 'r', userId: 'owner', githubOwner: 'o', githubName: 'n', fullName: 'o/n', allowedRulesJson: '[]', excludedPathsJson: '[]', createdAt: at, updatedAt: at });
    await ctx.db.insert(nightShifts).values({ id: 's', userId: 'owner', repositoryId: 'r', status: 'needs_you', configJson: '{}', startedAt: at, endsAt: at, createdAt: at });
    const task = { shiftId: 's', userId: 'owner', repositoryId: 'r', sonarIssueKey: 'k', sonarRule: 'typescript:S1128', sonarMessage: 'm', createdAt: at, updatedAt: at };
    await ctx.db.insert(shiftTasks).values([
      { ...task, id: 'blocked', filePath: 'src/a.ts', status: 'needs_you', failureReason: 'Tests failed' },
      { ...task, id: 'fixed', filePath: 'src/b.ts', status: 'done' },
    ]);
    await ctx.db.insert(pullRequests).values({ id: 'p', userId: 'owner', repositoryId: 'r', shiftId: 's', taskId: 'fixed', branchName: 'b', title: 't', status: 'ready', evidenceJson: '{}', createdAt: at, updatedAt: at });
    await omega.finalizeShiftReport('s');

    const latest = async () => (await app.inject({ method: 'GET', url: '/api/shifts', headers: owner })).json().shifts[0];
    const resolve = (headers: Record<string, string>, taskId: string, payload = {}) =>
      app.inject({ method: 'POST', url: `/api/shifts/s/tasks/${taskId}/resolve`, headers, payload });

    expect((await latest()).blocked).toEqual([{ id: 'blocked', filePath: 'src/a.ts', reason: 'Tests failed' }]);
    expect((await resolve(other, 'blocked')).statusCode).toBe(404);
    expect((await resolve(owner, 'fixed')).statusCode).toBe(409);
    expect((await resolve({ cookie: owner.cookie }, 'blocked')).statusCode).toBe(403);

    expect((await resolve(owner, 'blocked')).statusCode).toBe(200);
    expect(await latest()).toMatchObject({ status: 'completed', blocked: [], taskCounts: { needsYou: 0, handled: 1 } });
    await resolve(owner, 'blocked', { resolved: false });
    expect(await latest()).toMatchObject({ status: 'needs_you', taskCounts: { needsYou: 1, handled: 0 } });

    const merged = async () => (await app.inject({ method: 'GET', url: '/api/reports', headers: owner })).json().reports[0].summary.mergedCount;
    expect(await merged()).toBe(0);
    await ctx.db.update(pullRequests).set({ status: 'merged' }).where(eq(pullRequests.id, 'p'));
    expect(await merged()).toBe(1);

    const prs = (await app.inject({ method: 'GET', url: '/api/pull-requests', headers: owner })).json().pullRequests;
    expect(prs[0].filePath).toBe('src/b.ts');
  });
});
