import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';

/**
 * Credential at-rest encryption.
 *
 * v1 (legacy): `v1.<iv>.<tag>.<ciphertext>` with the AES key derived as
 * SHA-256(secret) — no salt, no iteration. v1 ciphertexts are still readable
 * (dual-read, stage 1 of the P0 security package) but are never written any
 * more; any successful v1 read is re-encrypted to v2.
 *
 * v2 (current): `v2.<salt>.<iv>.<tag>.<ciphertext>` with the AES key derived
 * as scrypt(secret, salt, 32, { N: 16384, r: 8, p: 1 }) and a fresh random
 * 16-byte salt per ciphertext. Write path only ever produces v2.
 */
export const LEGACY_VERSION = 'v1';
export const VERSION = 'v2';

/** The public hard-coded fallback key. It must never be used in production. */
export const DEFAULT_CREDENTIAL_ENCRYPTION_KEY = 'development-only-credential-key-change-me';

export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

function legacyKeyFromSecret(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

function keyFromSecret(secret: string, salt: Buffer): Buffer {
  return scryptSync(secret, salt, 32, { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p });
}

function decryptWithKey(encoded: string, key: Buffer): string {
  const parts = encoded.split('.');
  const version = parts[0];
  if (version === LEGACY_VERSION) {
    const [, ivEncoded, tagEncoded, ciphertextEncoded] = parts;
    if (!ivEncoded || !tagEncoded || !ciphertextEncoded) throw new Error('CREDENTIAL_CIPHERTEXT_INVALID');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivEncoded, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagEncoded, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextEncoded, 'base64url')), decipher.final()]).toString('utf8');
  }
  if (version === VERSION) {
    const [, saltEncoded, ivEncoded, tagEncoded, ciphertextEncoded] = parts;
    if (!saltEncoded || !ivEncoded || !tagEncoded || !ciphertextEncoded) throw new Error('CREDENTIAL_CIPHERTEXT_INVALID');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivEncoded, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagEncoded, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextEncoded, 'base64url')), decipher.final()]).toString('utf8');
  }
  throw new Error('CREDENTIAL_CIPHERTEXT_INVALID');
}

/** Encrypts a credential value for persistence. Always produces v2. The returned value is safe to store as text/base64. */
export function encryptCredentialValue(secret: string, encryptionKey: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFromSecret(encryptionKey, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, salt.toString('base64url'), iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

/** Decrypts a persisted credential value for server-side use only. Reads v1 and v2, both under the given key. */
export function decryptCredentialValue(encoded: string, encryptionKey: string): string {
  const version = encoded.split('.', 1)[0];
  if (version === LEGACY_VERSION) return decryptWithKey(encoded, legacyKeyFromSecret(encryptionKey));
  if (version === VERSION) {
    const saltEncoded = encoded.split('.')[1];
    if (!saltEncoded) throw new Error('CREDENTIAL_CIPHERTEXT_INVALID');
    return decryptWithKey(encoded, keyFromSecret(encryptionKey, Buffer.from(saltEncoded, 'base64url')));
  }
  throw new Error('CREDENTIAL_CIPHERTEXT_INVALID');
}

/**
 * Stage-1 dual-read: try the configured key first, then the legacy default
 * key (v1 only). This is the migration bridge for deployments whose stored
 * credentials were encrypted with the public default key: once a real
 * CREDENTIAL_ENCRYPTION_KEY is configured, old rows still decrypt, and the
 * caller re-encrypts them to v2 (see reencryptCredentialValue). The fallback
 * is removed in stage 2 (strong-reject), after the re-encryption audit
 * confirms zero default-key ciphertext remains. Set
 * CREDENTIAL_LEGACY_FALLBACK_ENABLED=false to disable it early.
 */
export function decryptCredentialValueWithLegacyFallback(encoded: string, encryptionKey: string, legacyFallbackEnabled = true): string {
  try {
    return decryptCredentialValue(encoded, encryptionKey);
  } catch (error) {
    if (!legacyFallbackEnabled || encryptionKey === DEFAULT_CREDENTIAL_ENCRYPTION_KEY) throw error;
    return decryptWithKey(encoded, legacyKeyFromSecret(DEFAULT_CREDENTIAL_ENCRYPTION_KEY));
  }
}

/** True when the ciphertext is a legacy v1 value that still needs re-encryption to v2. */
export function isLegacyCredentialCiphertext(encoded: string): boolean {
  return encoded.split('.', 1)[0] === LEGACY_VERSION;
}

/**
 * Re-encrypts a stored value to v2 under `newKey`, reading it with the
 * dual-read fallback. Returns null when the value is already v2 under the
 * new key (nothing to do). Throws when the value cannot be decrypted with
 * either key.
 */
export function reencryptCredentialValue(encoded: string, newKey: string, legacyFallbackEnabled = true): string | null {
  if (!isLegacyCredentialCiphertext(encoded)) {
    // Already v2: verify it is readable under the new key before calling it done.
    decryptCredentialValue(encoded, newKey);
    return null;
  }
  const plaintext = decryptCredentialValueWithLegacyFallback(encoded, newKey, legacyFallbackEnabled);
  return encryptCredentialValue(plaintext, newKey);
}

export function credentialFingerprint(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 16);
}
