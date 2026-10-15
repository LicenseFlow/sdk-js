import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLogger, formatAuditLine, maskLicense } from '../src/auditLog';

describe('local audit log', () => {
    it('masks license keys to the last 4 characters', () => {
        expect(maskLicense('LF-ABCD-EFGH-9A2C')).toBe('LF-****-9A2C');
    });

    it('never writes API keys or tokens', () => {
        const line = formatAuditLine({ action: 'verify', result: 'error', detail: 'auth Bearer abc.def.ghi key lf_live_secret123' });
        expect(line).not.toContain('lf_live_secret123');
        expect(line).not.toContain('abc.def.ghi');
    });

    it('writes nothing when disabled', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lf-'));
        await new AuditLogger({ enabled: false, directory: dir }).write({ action: 'verify', result: 'ok' });
        expect(readdirSync(dir)).toHaveLength(0);
    });

    it('appends a dated txt file when enabled, without the full key', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lf-'));
        await new AuditLogger({ enabled: true, directory: dir }).write({ action: 'activate', license: 'LF-ABCD-EFGH-9A2C', result: 'ok' });
        const files = readdirSync(dir);
        expect(files[0]).toMatch(/^licenseflow-audit-\d{4}-\d{2}-\d{2}\.txt$/);
        const text = readFileSync(join(dir, files[0]), 'utf8');
        expect(text).toContain('action=activate');
        expect(text).not.toContain('ABCD-EFGH');
    });
});
