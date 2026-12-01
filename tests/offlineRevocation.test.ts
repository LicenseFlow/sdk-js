import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { LicenseFlowClient, type OfflineRevocationList } from '../src/index.ts';

// Offline license files and revocation lists are both signed with the
// company's Ed25519 key; a revoked key must fail verification offline.
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyHex = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('hex');
const signJson = (value: unknown) => sign(null, Buffer.from(JSON.stringify(value)), privateKey).toString('base64');

const orgId = 'org-1';
const license = {
    key: 'LF-OFFLINE-001',
    organization_id: orgId,
    valid_until: new Date(Date.now() + 86_400_000).toISOString(),
};
const licenseFile = JSON.stringify({ version: '1.0', license, signature: signJson(license) });

function revocationList(revokedKeys: string[], overrides: Partial<OfflineRevocationList['crl']> = {}): OfflineRevocationList {
    const crl = {
        organization_id: orgId,
        issued_at: new Date().toISOString(),
        next_update: new Date(Date.now() + 86_400_000).toISOString(),
        revoked: revokedKeys.map((k) => createHash('sha256').update(k).digest('hex')),
        ...overrides,
    };
    return { version: '1.0', crl, signature: signJson(crl), signature_algorithm: 'Ed25519' };
}

const client = new LicenseFlowClient({ baseUrl: 'https://api.test' });

describe('offline license revocation', () => {
    it('rejects a license listed on the signed revocation list', async () => {
        await expect(client.verifyOfflineLicense(licenseFile, publicKeyHex, { revocationList: revocationList(['LF-OFFLINE-001']) }))
            .rejects.toMatchObject({ code: 'LICENSE_REVOKED' });
    });

    it('accepts a license that is not revoked', async () => {
        await expect(client.verifyOfflineLicense(licenseFile, publicKeyHex, { revocationList: revocationList(['LF-OTHER']) }))
            .resolves.toMatchObject({ key: 'LF-OFFLINE-001' });
    });

    it('refuses a revocation list that was edited after signing', async () => {
        const list = revocationList(['LF-OFFLINE-001']);
        list.crl.revoked = [];
        await expect(client.verifyOfflineLicense(licenseFile, publicKeyHex, { revocationList: list }))
            .rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' });
    });

    it('refuses a revocation list from another company', async () => {
        await expect(client.verifyOfflineLicense(licenseFile, publicKeyHex, { revocationList: revocationList([], { organization_id: 'org-2' }) }))
            .rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' });
    });

    it('fails closed when a revocation check is required but no list is available', async () => {
        await expect(client.verifyOfflineLicense(licenseFile, publicKeyHex, { requireRevocationCheck: true }))
            .rejects.toMatchObject({ code: 'REVOCATION_CHECK_UNAVAILABLE' });
    });
});
