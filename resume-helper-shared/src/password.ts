/*
 * Password hashing in the browser (dashboard and extension). The server only stores and compares a SHA-256 of the
 * result, so a login costs it almost no CPU (Cloudflare Workers Free: 10 ms of CPU per request).
 *
 * Login:  POST /auth/salt { email } -> { salt }   then   POST /auth/login { email, key: passwordKey(password, salt) }
 * Signup: salt = newPasswordSalt()                then   POST /auth/signup { email, name, salt, key }
 *
 * Same scrypt settings as the server used before (N=16384, r=8, p=1, 64 bytes), so the old hashes stay valid:
 * stored "scrypt$salt$key" becomes "scrypt2$salt$sha256(key)" (migration 0013).
 */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { z } from 'zod';

export const PASSWORD_SCRYPT = { N: 16384, r: 8, p: 1, dkLen: 64 } as const;
export const PASSWORD_SALT_BYTES = 16;

/** The password rule, checked in the browser (the server never sees the password). */
export const passwordRule = z.string().min(10, 'Password must be at least 10 characters.').max(200);

export function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function b64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** A new random salt for a new password (base64). */
export function newPasswordSalt(): string {
  return bytesToB64(crypto.getRandomValues(new Uint8Array(PASSWORD_SALT_BYTES)));
}

/** scrypt(password, salt) as base64: what the browser sends instead of the password. Takes ~0.1-0.5 s. */
export async function passwordKey(password: string, saltB64: string): Promise<string> {
  const key = await scryptAsync(password, b64ToBytes(saltB64), { ...PASSWORD_SCRYPT });
  return bytesToB64(key);
}
