import { config } from 'dotenv';
import path from 'node:path';

/** Scripts (migrate, seed, worker) load .env.local themselves; Next.js does it automatically. */
export function loadEnv(): void {
  config({ path: path.resolve(process.cwd(), '.env.local'), quiet: true });
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} is not set. Add it to resume-helper-server/.env.local (see .env.example).`);
  }
  return value.trim();
}
