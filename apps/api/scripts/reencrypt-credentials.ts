/**
 * One-off stage-1 credential re-encryption (P0-1 / D-01, D-02).
 *
 * Scans every stored API-key credential ref (and invite codes) and
 * re-encrypts legacy v1 ciphertexts to v2 (scrypt) under the configured
 * CREDENTIAL_ENCRYPTION_KEY, reading the old value with the dual-read
 * fallback (configured key, then the public default key).
 *
 * Usage:
 *   node --import tsx scripts/reencrypt-credentials.ts            # dry-run: report only
 *   node --import tsx scripts/reencrypt-credentials.ts --apply    # write back
 *
 * Safety:
 * - Refuses to run when CREDENTIAL_ENCRYPTION_KEY is unset or still the
 *   public default key (re-encrypting under the default key is pointless).
 * - Dry-run is the default; --apply is required to write anything.
 * - Each row is re-encrypted only after its plaintext decrypts cleanly;
 *   failures are reported per row and never abort the whole run.
 * - Invite codes are reported but not rewritten: they are short-lived and
 *   their v1 rows expire on their own; new invites are already v2.
 * - After a clean run with zero `legacy` rows remaining, the stage-2
 *   strong-reject deployment may proceed (see docs/operations/p0-security-rollout.md).
 */
import { DEFAULT_CREDENTIAL_ENCRYPTION_KEY, isLegacyCredentialCiphertext, reencryptCredentialValue } from '../src/credential-crypto.js';
import { loadConfig } from '../src/config.js';
import { digestJson } from '../src/security.js';
import { createStore } from '../src/store.js';

interface RowReport {
  credentialId: string;
  accountId: string;
  status: 'already_v2' | 'reencrypted' | 'failed' | 'skipped_no_secret';
  detail?: string;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const config = loadConfig();
  if (!config.credentialEncryptionKeyConfigured || config.credentialEncryptionKey === DEFAULT_CREDENTIAL_ENCRYPTION_KEY) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY must be set to a private random value before re-encryption; refusing to re-encrypt under the public default key.');
  }
  const store = createStore(config);
  const reports: RowReport[] = [];
  let inviteLegacy = 0;
  let inviteTotal = 0;
  try {
    for (const adminId of await store.listAdminIds()) {
      let page = 1;
      for (;;) {
        const accounts = await store.listAccounts(adminId, { page, pageSize: 100 });
        for (const account of accounts.items) {
          for (const ref of await store.listCredentialRefs(adminId, account.id)) {
            const secret = await store.getCredentialRefSecret(adminId, ref.id);
            if (!secret) { reports.push({ credentialId: ref.id, accountId: account.id, status: 'skipped_no_secret' }); continue; }
            if (!isLegacyCredentialCiphertext(secret.secretCiphertext)) { reports.push({ credentialId: ref.id, accountId: account.id, status: 'already_v2' }); continue; }
            try {
              const reencrypted = reencryptCredentialValue(secret.secretCiphertext, config.credentialEncryptionKey, config.credentialLegacyFallbackEnabled);
              if (!reencrypted) { reports.push({ credentialId: ref.id, accountId: account.id, status: 'already_v2' }); continue; }
              if (apply) {
                await store.updateCredentialRefCiphertext({ adminId, credentialId: ref.id, expectedVersion: ref.version, secretCiphertext: reencrypted });
                await store.recordAudit({ id: `reencrypt-${ref.id}`, actorType: 'system', actorId: adminId, action: 'credential_ref.reencrypted', targetRef: ref.id, requestId: 'reencrypt-credentials', traceId: 'reencrypt-credentials', payloadDigest: digestJson({ credentialId: ref.id, fromVersion: 'v1', toVersion: 'v2' }), accountId: account.id, createdAt: new Date().toISOString() });
              }
              reports.push({ credentialId: ref.id, accountId: account.id, status: 'reencrypted' });
            } catch (error) {
              reports.push({ credentialId: ref.id, accountId: account.id, status: 'failed', detail: error instanceof Error ? error.message : String(error) });
            }
          }
        }
        if (page >= accounts.totalPages) break;
        page += 1;
      }
      for (const invite of await store.listInvites(adminId)) {
        inviteTotal += 1;
        if (invite.codeCiphertext && isLegacyCredentialCiphertext(invite.codeCiphertext)) inviteLegacy += 1;
      }
    }
  } finally {
    const close = (store as { close?: () => Promise<void> }).close;
    if (close) await close.call(store);
  }
  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    total: reports.length,
    alreadyV2: reports.filter((row) => row.status === 'already_v2').length,
    reencrypted: reports.filter((row) => row.status === 'reencrypted').length,
    failed: reports.filter((row) => row.status === 'failed').length,
    skippedNoSecret: reports.filter((row) => row.status === 'skipped_no_secret').length,
    inviteCodesTotal: inviteTotal,
    inviteCodesLegacy: inviteLegacy,
  };
  console.info(JSON.stringify({ event: 'reencrypt_credentials', ...summary, failures: reports.filter((row) => row.status === 'failed') }));
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({ event: 'reencrypt_credentials_failed', errorCode: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
