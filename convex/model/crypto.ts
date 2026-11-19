// Hashing, random tokens and the encryption of stored credentials (AES-GCM, keyed by RENO_ENCRYPTION_KEY).
import { ConvexError } from 'convex/values';
import { env } from '../_generated/server';

export async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, '0')).join('');
}

export function randomToken(prefix: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + [...bytes].map((part) => part.toString(16).padStart(2, '0')).join('');
}

async function encryptionKey() {
  const secret = env.RENO_ENCRYPTION_KEY;
  if (!secret || secret.length < 32) throw new ConvexError('Credential storage is unavailable.');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encrypt(token: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(), new TextEncoder().encode(token));
  return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(encrypted)))}`;
}

export async function decrypt(ciphertext: string) {
  const [iv, encrypted] = ciphertext.split('.').map((part) => Uint8Array.from(atob(part), (char) => char.charCodeAt(0)));
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await encryptionKey(), encrypted);
  return new TextDecoder().decode(decrypted);
}
