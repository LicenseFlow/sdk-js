/**
 * Canonical REST paths (v2.3+). The api.licenseflow.dev gateway serves both
 * these and the legacy /functions/v1/<name> paths indefinitely.
 */
export const CANONICAL_ENDPOINTS: Readonly<Record<string, string>> = Object.freeze({
  'verify-license': '/v1/licenses/verify',
  'activate-license': '/v1/licenses/activate',
  'deactivate-license': '/v1/licenses/deactivate',
  'checkout-license': '/v1/licenses/checkout',
  'checkin-license': '/v1/licenses/checkin',
  'lease-status': '/v1/licenses/lease-status',
  'generate-offline-license': '/v1/licenses/offline',
  'record-usage': '/v1/usage/record',
  'resolve-entitlements': '/v1/entitlements/resolve',
  'check-entitlement': '/v1/entitlements/check',
  'authorize': '/v1/access/authorize',
  'mcp-gateway': '/v1/mcp-gateway',
  'v1-vault-kms': '/v1/vault/keys',
  'v1-kill-switch': '/v1/kill-switch',
});

const GATEWAY_HOST = 'api.licenseflow.dev';

/** Function name from a legacy path such as "/functions/v1/verify-license?x=1". */
export function legacyFunctionName(path: string): string | null {
  const m = /^\/?(?:v1\/)?(?:functions\/v1\/)?([a-z0-9-]+)(?:[?#].*)?$/.exec(path);
  return m ? m[1] : null;
}

/**
 * Returns the canonical absolute URL for a legacy path, or null when the
 * base URL is not the LicenseFlow gateway (self-hosted / direct backends
 * only understand legacy paths).
 */
export function canonicalUrlFor(baseUrl: string | undefined, path: string): string | null {
  if (!baseUrl) return null;
  let origin: string;
  try {
    const u = new URL(baseUrl);
    if (u.hostname !== GATEWAY_HOST) return null;
    origin = u.origin;
  } catch {
    return null;
  }
  const name = legacyFunctionName(path);
  if (!name || !(name in CANONICAL_ENDPOINTS)) return null;
  const q = path.indexOf('?');
  return origin + CANONICAL_ENDPOINTS[name] + (q >= 0 ? path.slice(q) : '');
}
