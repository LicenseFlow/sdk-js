/**
 * Local audit/activity log (opt-in). Writes one plain-text line per SDK
 * action to ~/.licenseflow/logs/licenseflow-audit-YYYY-MM-DD.txt (Windows:
 * %LOCALAPPDATA%\LicenseFlow\logs). Never writes full license keys, API
 * keys, tokens or passwords. Format: sdk/AUDIT_LOG_FORMAT.md
 */
export interface AuditLogOptions {
    enabled?: boolean;
    directory?: string;
    actor?: string; // user | app | agent | platform (default "app")
    maxBytes?: number; // default 10 MB per file
    retentionDays?: number; // default 14
}

export interface AuditEvent {
    actor?: string;
    action: string;
    license?: string;
    result: string;
    status?: number;
    durationMs?: number;
    requestId?: string;
    detail?: string;
}

const SECRET_RE = /(lf_(?:live|test)_[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9._-]{10,})/g;

/** Masks a license key, keeping only the last 4 characters. */
export function maskLicense(key: string | undefined | null): string {
    if (!key) return '-';
    const clean = String(key);
    if (clean.length <= 4) return '****';
    const prefix = /^[A-Za-z]{2,4}-/.exec(clean)?.[0] ?? '';
    return `${prefix}****-${clean.slice(-4)}`;
}

/** Removes anything that looks like an API key or token. */
export function scrubSecrets(text: string): string {
    return text.replace(SECRET_RE, '[redacted]').replace(/[\r\n]+/g, ' ');
}

export function formatAuditLine(e: AuditEvent, now: Date = new Date()): string {
    const parts = [
        now.toISOString(),
        `actor=${e.actor ?? 'app'}`,
        `action=${e.action}`,
        `license=${maskLicense(e.license)}`,
        `result=${e.result}`,
        `status=${e.status ?? '-'}`,
        `duration_ms=${e.durationMs ?? '-'}`,
        `request_id=${e.requestId ?? '-'}`,
    ];
    if (e.detail) parts.push(`detail="${scrubSecrets(e.detail).replace(/"/g, "'").slice(0, 300)}"`);
    return scrubSecrets(parts.join(' | '));
}

function isNode(): boolean {
    return typeof process !== 'undefined' && !!process.versions?.node;
}

export function isAuditEnabled(opts?: AuditLogOptions): boolean {
    if (opts?.enabled !== undefined) return opts.enabled;
    return isNode() && ['1', 'true', 'yes'].includes(String(process.env.LICENSEFLOW_AUDIT_LOG ?? '').toLowerCase());
}

export class AuditLogger {
    constructor(private opts: AuditLogOptions = {}) {}

    get enabled(): boolean {
        return isAuditEnabled(this.opts);
    }

    async write(e: AuditEvent): Promise<void> {
        if (!this.enabled) return;
        const line = formatAuditLine({ actor: this.opts.actor, ...e });
        if (!isNode()) {
            console.info('[licenseflow-audit]', line);
            return;
        }
        try {
            const fs = await import('node:fs');
            const path = await import('node:path');
            const os = await import('node:os');
            const dir = this.opts.directory
                ?? process.env.LICENSEFLOW_AUDIT_DIR
                ?? (process.platform === 'win32'
                    ? path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'LicenseFlow', 'logs')
                    : path.join(os.homedir(), '.licenseflow', 'logs'));
            fs.mkdirSync(dir, { recursive: true });
            const day = new Date().toISOString().slice(0, 10);
            let file = path.join(dir, `licenseflow-audit-${day}.txt`);
            const max = this.opts.maxBytes ?? 10 * 1024 * 1024;
            for (let i = 1; fs.existsSync(file) && fs.statSync(file).size >= max; i++) {
                file = path.join(dir, `licenseflow-audit-${day}.${i}.txt`);
            }
            fs.appendFileSync(file, line + '\n', { encoding: 'utf8', mode: 0o600 });
            const cutoff = Date.now() - (this.opts.retentionDays ?? 14) * 86400000;
            for (const f of fs.readdirSync(dir)) {
                if (!f.startsWith('licenseflow-audit-')) continue;
                const full = path.join(dir, f);
                if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
            }
        } catch {
            // Logging must never break the host application.
        }
    }
}
