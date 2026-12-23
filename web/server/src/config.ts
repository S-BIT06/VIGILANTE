import dotenv from 'dotenv';
import path from 'node:path';
import crypto from 'node:crypto';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

const ephemeralSecret = crypto.randomBytes(32).toString('hex');

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT || 3001),
  appBaseUrl: (process.env.APP_BASE_URL || 'http://localhost:5173').replace(/\/$/, ''),
  /** local: no sign-in, one owner (a self-hosted install; default in production). accounts: sign-up and login. */
  localMode: (process.env.AUTH_MODE || (process.env.NODE_ENV === 'production' ? 'local' : 'accounts')) === 'local',
  /** Secure cookies need HTTPS: on when the app is served over https://, off on http://localhost. */
  secureCookies: (process.env.APP_BASE_URL || '').startsWith('https://'),
  apiBaseUrl: (process.env.API_BASE_URL || 'http://localhost:3001').replace(/\/$/, ''),
  databasePath: process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data/vigilante.db'),
  sessionSecret: process.env.SESSION_SECRET || ephemeralSecret,
  encryptionMasterKey:
    process.env.ENCRYPTION_MASTER_KEY ||
    crypto.createHash('sha256').update(process.env.SESSION_SECRET || 'vigilante-dev-master-key').digest('hex'),
  githubClientId: process.env.GITHUB_CLIENT_ID || '',
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT || 587),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  smtpFrom: process.env.SMTP_FROM || 'Vigilante <noreply@vigilante.local>',
  /**
   * Without a mail server, a production deployment lets only these addresses sign up, and verifies
   * them at once: the owners of this deployment. Everyone else is refused.
   */
  ownerEmails: (process.env.OWNER_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
};

export const emailDelivery = (): boolean => Boolean(config.smtpHost && config.smtpUser);
