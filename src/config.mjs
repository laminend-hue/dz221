import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadLocalEnvFile() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!/^[A-Z0-9_]+$/i.test(key)) continue;
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env file and rely on process.env
  }
}

loadLocalEnvFile();

export const PORT = Number(process.env.PORT || 3000);
export const HOST = process.env.HOST || '127.0.0.1';
export const IS_PROD = process.env.NODE_ENV === 'production';

export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const SEED_DIR = path.join(ROOT_DIR, 'outputs', 'seed');
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'dripzone221.sqlite');
export const UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(ROOT_DIR, 'uploads');

export const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'owele60@gmail.com').trim().toLowerCase();
export const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '2212429391';

export const SESSION_COOKIE_NAME = 'dz221_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 jours
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 Mo
export const MAX_JSON_BYTES = 1024 * 512; // 512 Ko

export const ALLOWED_CATEGORIES = ['Vêtements', 'Sneakers', 'Accessoires'];
export const ORDER_STATUSES = [
  'En attente',
  'Confirmée',
  'En préparation',
  'Expédiée',
  'Livrée',
  'Annulée',
  'Remboursée'
];
export const RESTOCK_STATUSES = new Set(['Annulée', 'Remboursée']);
export const ADMIN_ROLES = ['owner', 'admin', 'manager', 'fulfillment'];
