import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
// The backend's own decryption: what the control process and the workers run (scripts/supervise.js).
import { decryptSettings, SETTINGS_VARIABLES } from '../../../src/shared/settings.js';
import {
  encryptBackendSettings,
  istClock,
  parsePrescanOutput,
  tirionModels,
  tirionProvider,
  windowArg,
} from '../src/bridge/backend.js';
import { eventType, shiftStatus, taskStatus } from '../src/bridge/engine.js';

describe('bridge to the SHARIK-LAYLA backend', () => {
  it('writes settings the backend decrypts, and drops variables it does not allow', () => {
    const keyHex = crypto.randomBytes(32).toString('hex');
    const row = encryptBackendSettings(
      {
        GITHUB_TOKEN: ' github_pat_example ',
        GITHUB_REPO: 'octo/async',
        SONAR_TOKEN: 'sonar-example',
        TIRION_MODELS: 'google:gemini-3.5-flash-lite,google:gemini-3.5-flash',
        JOB_ID: '7',
        // Not a settings variable: must never reach a worker's environment.
        ...({ NODE_OPTIONS: '--require /tmp/evil.js' } as object),
      },
      keyHex,
    );
    const back = decryptSettings(row, Buffer.from(keyHex, 'hex'));
    expect(back).toEqual({
      GITHUB_TOKEN: 'github_pat_example',
      GITHUB_REPO: 'octo/async',
      SONAR_TOKEN: 'sonar-example',
      TIRION_MODELS: 'google:gemini-3.5-flash-lite,google:gemini-3.5-flash',
      JOB_ID: '7',
    });
    expect(SETTINGS_VARIABLES).not.toContain('NODE_OPTIONS');
    expect(row.ciphertext).not.toContain('github_pat');
  });

  it('refuses settings encrypted under another key', () => {
    const row = encryptBackendSettings({ GITHUB_REPO: 'octo/async' }, crypto.randomBytes(32).toString('hex'));
    expect(() => decryptSettings(row, crypto.randomBytes(32))).toThrow();
  });

  it('reads the checklist and the job id from the pre-scan output', () => {
    const out = [
      'PASS  Target is a fork owned by us: octo/async',
      'WARN  Automatic Analysis: cannot be read through the API',
      'FAIL  Workers online: none seen in the last 60 s',
      'Job 12 submitted for octo/async. Start it with: npm run start -- 12',
    ].join('\n');
    const { lines, jobId } = parsePrescanOutput(out);
    expect(jobId).toBe(12);
    expect(lines.map((l) => l.status)).toEqual(['PASS', 'WARN', 'FAIL']);
    expect(lines[0]).toEqual({ status: 'PASS', label: 'Target is a fork owned by us', detail: 'octo/async' });
    expect(parsePrescanOutput('FAIL  Workers online: none\nNo job created: fix the FAIL lines').jobId).toBeNull();
  });

  it('gives the night window in IST, as the backend expects', () => {
    const at = new Date('2026-12-23T06:30:00Z'); // 12:00 IST
    expect(istClock(at)).toBe('12:00');
    expect(windowArg(at, 450)).toBe('12:00-19:30');
    expect(windowArg(new Date('2026-12-23T17:00:00Z'), 480)).toBe('22:30-06:30');
  });

  it('maps the model choice to Tirion providers, with a Gemini fallback', () => {
    expect(tirionProvider('gemini')).toBe('google');
    expect(tirionModels('gemini', 'gemini-3.5-flash-lite')).toBe('google:gemini-3.5-flash-lite,google:gemini-3.5-flash');
    expect(tirionModels('gemini', 'gemini-3.5-flash')).toBe('google:gemini-3.5-flash,google:gemini-3.5-flash-lite');
    expect(tirionModels('anthropic', 'claude-sonnet-5-6')).toBe('anthropic:claude-sonnet-5-6');
  });

  it('maps backend task, event and job states to the app', () => {
    expect(taskStatus('running', 'fixing')).toBe('fixing');
    expect(taskStatus('running', 'pushed')).toBe('verifying');
    expect(taskStatus('running', 'pr_open')).toBe('verifying');
    expect(taskStatus('needs_human', null)).toBe('needs_you');
    expect(taskStatus('done', null)).toBe('done');

    expect(eventType('takeover')).toBe('takeover');
    expect(eventType('gate_pass')).toBe('verification');
    expect(eventType('gate_failed')).toBe('rejection');
    expect(eventType('pr')).toBe('pr_opened');
    expect(eventType('outage')).toBe('error');
    expect(eventType('claim')).toBe('info');

    const job = { id: 1, repo: 'octo/async', status: 'running', stop_reason: null, window_start: new Date(), window_end: new Date(), budget_usd: '10', created_at: new Date() };
    expect(shiftStatus(job, [], 'running')).toBe('running');
    expect(shiftStatus(job, [], 'pausing')).toBe('pausing');
    expect(shiftStatus({ ...job, status: 'finished' }, [], 'running')).toBe('completed');
    const blocked = [{ status: 'needs_human' }] as Parameters<typeof shiftStatus>[1];
    expect(shiftStatus({ ...job, status: 'finished' }, blocked, 'running')).toBe('needs_you');
    expect(shiftStatus({ ...job, status: 'stopped', stop_reason: 'stopped from the web app' }, [], 'pausing')).toBe('cancelled');
  });
});
