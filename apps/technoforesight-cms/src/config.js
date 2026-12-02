// Central configuration, read once from environment variables.
// Nothing secret is hard-coded here: secrets arrive as env vars (Secret Manager on Cloud Run).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

export const config = {
  root,
  port: Number(env.PORT || 8080),
  env: env.NODE_ENV || 'development',
  // 'firestore' in Google Cloud, 'local' for development and tests (JSON file / memory)
  dataBackend: env.DATA_BACKEND || (env.K_SERVICE ? 'firestore' : 'local'),
  // 'gcs' in Google Cloud, 'local' for development and tests
  storageBackend: env.STORAGE_BACKEND || (env.K_SERVICE ? 'gcs' : 'local'),
  localDataFile: env.LOCAL_DATA_FILE || path.join(root, '.data', 'db.json'),
  localStorageDir: env.LOCAL_STORAGE_DIR || path.join(root, '.data', 'storage'),
  bucket: env.GCS_BUCKET || '',
  gcpProject: env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || '',
  // Site used when the request's host matches no site (e.g. the *.run.app staging URL)
  defaultSite: env.DEFAULT_SITE || 'aksharadarbar',
  // 'firebase' in production; 'dev' allows passwordless sign-in for local development only
  authMode: env.AUTH_MODE || (env.K_SERVICE ? 'firebase' : 'dev'),
  // Comma separated emails that are platform super admins (Technoforesight staff)
  superAdmins: (env.SUPER_ADMINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  firebaseWeb: {
    apiKey: env.FIREBASE_API_KEY || '',
    authDomain: env.FIREBASE_AUTH_DOMAIN || '',
    projectId: env.FIREBASE_PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || '',
  },
  google: {
    // For "Import from Google Docs" (Picker + Drive API, drive.file scope)
    oauthClientId: env.GOOGLE_OAUTH_CLIENT_ID || '',
    pickerApiKey: env.GOOGLE_PICKER_API_KEY || env.FIREBASE_API_KEY || '',
    appId: env.GOOGLE_PROJECT_NUMBER || '',
  },
  // 32-byte key (base64) used to encrypt each site's Gemini API key at rest
  encryptionKey: env.APP_ENCRYPTION_KEY || '',
  // Platform Gemini key, used only for a small daily trial per site without its own key
  platformGeminiKey: env.PLATFORM_GEMINI_KEY || '',
  platformTrialPerDay: Number(env.PLATFORM_TRIAL_PER_DAY || 20),
  sessionDays: 5,
  cacheSeconds: Number(env.CACHE_SECONDS || 30),
};

export const isProd = config.env === 'production' || Boolean(env.K_SERVICE);
