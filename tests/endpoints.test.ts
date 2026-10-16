import { describe, it, expect } from 'vitest';
import { canonicalUrlFor } from '../src/endpoints.js';

describe('canonical endpoints', () => {
  it('maps legacy verify to the new address on the LicenseFlow gateway', () => {
    expect(canonicalUrlFor('https://api.licenseflow.dev', '/functions/v1/verify-license'))
      .toBe('https://api.licenseflow.dev/v1/licenses/verify');
    expect(canonicalUrlFor('https://api.licenseflow.dev/v1', '/verify-license'))
      .toBe('https://api.licenseflow.dev/v1/licenses/verify');
  });
  it('maps usage and entitlements', () => {
    expect(canonicalUrlFor('https://api.licenseflow.dev', '/functions/v1/record-usage'))
      .toBe('https://api.licenseflow.dev/v1/usage/record');
    expect(canonicalUrlFor('https://api.licenseflow.dev', '/functions/v1/lease-status?lease_id=1'))
      .toBe('https://api.licenseflow.dev/v1/licenses/lease-status?lease_id=1');
  });
  it('keeps legacy paths for self-hosted or direct backends', () => {
    expect(canonicalUrlFor('https://licensing.example.com', '/functions/v1/verify-license')).toBeNull();
  });
  it('leaves unmapped functions alone', () => {
    expect(canonicalUrlFor('https://api.licenseflow.dev', '/functions/v1/consume-credits')).toBeNull();
  });
});
