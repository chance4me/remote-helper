import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { requireEnv } from '../env';

function encryptionKey(): Buffer {
  const buf = Buffer.from(requireEnv('ENCRYPTION_KEY'), 'base64');
  if (buf.length !== 32) {
    throw new Error('ENCRYPTION_KEY must be 32 random bytes in base64 (see .env.example).');
  }
  return buf;
}

/** AES-256-GCM. Output: "v1:" + base64(iv | tag | ciphertext). */
export function encryptJson(value: Record<string, string>): string {
  if (!value || Object.keys(value).length === 0) return '';
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
}

export function decryptJson(stored: string | null | undefined): Record<string, string> {
  if (!stored) return {};
  if (!stored.startsWith('v1:')) throw new Error('Unknown encrypted format.');
  const raw = Buffer.from(stored.slice(3), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  return JSON.parse(text) as Record<string, string>;
}

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

