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
  apiBaseUrl: (process.env.API_BASE_URL || 'http://localhost:3001').replace(/\/$/, ''),
  databasePath: process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data/vigilante.db'),
  workspacesDir: process.env.WORKSPACES_DIR || path.resolve(process.cwd(), 'workspaces'),
  sessionSecret: process.env.SESSION_SECRET || ephemeralSecret,
  encryptionMasterKey:
    process.env.ENCRYPTION_MASTER_KEY ||
    crypto.createHash('sha256').update(process.env.SESSION_SECRET || 'vigilante-dev-master-key').digest('hex'),
  githubClientId: process.env.GITHUB_CLIENT_ID || '',
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET || '',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  mainEngineDir: process.env.MAIN_ENGINE_DIR || '',
  mainDatabaseUrl: process.env.MAIN_DATABASE_URL || process.env.DATABASE_URL || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT || 587),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  smtpFrom: process.env.SMTP_FROM || 'Vigilante <noreply@vigilante.local>',
};
