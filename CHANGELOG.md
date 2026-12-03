# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.3.1] - 2026-12-03

### Fixed
- The package now loads under Node's ES module loader. `node-machine-id` is CommonJS, so its `machineIdSync` is read from the default export; previously importing `licenseflow` threw "does not provide an export named 'machineIdSync'".
- `npm publish` now runs a smoke check that loads the built `dist` with plain Node, so a package that cannot load is never published.

### Changed
- Requires `axios` ^1.21.1, which includes current security fixes (resolves follow-redirects 1.16.3).

### Security
- `verifyOfflineLicense` now checks the company's signed revocation list, so revoked offline licenses are rejected (`LICENSE_REVOKED`). A fresh list is fetched when credentials are configured; pass `revocationList` from your last sync when offline, and `requireRevocationCheck: true` to refuse licenses when no current list is available.
- New `fetchOfflineRevocationList()` returns the signed list to store next to the license file.

## [2.3.0] - 2026-10-13

### Changed
- Core calls (verify, activate, deactivate, checkout, lease status, offline, usage, entitlements, authorize) use the new canonical API addresses on api.licenseflow.dev, e.g. `/v1/licenses/verify`.
- If the gateway does not recognise a new address it falls back once to the legacy path. Self-hosted and direct backend URLs keep using legacy paths.
- Legacy paths remain supported indefinitely; no code changes are required.

## [2.1.0] - 2026-02-17

### Added
- Environment scoping support: `environment_id` parameter in activation, verification, and usage payloads
- Cache isolation between environments to prevent cross-environment cache collisions
- Floating license lease methods: `checkoutLicense()`, `checkinLicense()`, `getLeaseStatus()`
- Credit system methods: `consumeCredits()`, `getCreditsBalance()`
- Entitlement management: `listEntitlements()`, `createEntitlement()`, `updateEntitlement()`, `deleteEntitlement()`
- Entitlement assignment: `assignEntitlementToLicense()`, `assignEntitlementToPolicy()`
- Heartbeat support: `startHeartbeat()`, `stopHeartbeat()`

### Changed
- Cache key format now includes environment context
- Defaults to `'default'` environment when `environment_id` is not provided

## [2.0.0] - 2025-01-19

### Added - Phase 5 Enterprise Features

#### Entitlements System
- **`hasFeature(verification, featureCode)`** - Check if license has a feature enabled
- **`getEntitlement(verification, featureCode)`** - Get entitlement value (limits, quotas, settings)
- Automatic entitlements included in `verify()` response
- Support for boolean, number, string, and JSON entitlements

#### Release Management
- **`checkForUpdates(opts)`** - Check for software updates by version and channel
- **`downloadArtifact(opts)`** - Get license-gated download URLs for binaries
- Support for multiple channels (stable, beta, alpha, nightly)
- Automatic platform/architecture detection
- SHA-256 checksum verification

#### Offline Licensing
- **`verifyOfflineLicense(licenseFile, publicKey)`** - Verify offline licenses with Ed25519 signatures
- Support for air-gapped environments
- Cryptographic signature verification (no internet required)
- Expiration checking

### Changed
- **`VerificationResponse`** now includes optional `entitlements` field
- Bumped to v2.0.0 for Phase 5 feature release
- Updated TypeScript types for new methods
- Enhanced README with Phase 5 examples

### Technical
- No new dependencies required (uses built-in Node.js crypto)
- Backward compatible (entitlements field is optional)
- Maintains existing caching and retry logic

## [1.0.0] - 2024-12-01

### Added
- Initial release
- License activation and verification
- Hardware binding
- Usage tracking
- Automatic caching with configurable TTL
- Retry logic with exponential backoff
- TypeScript support
- Error handling with custom error classes

### Features
- `activate()` - Activate license on device
- `verify()` - Verify license status
- `deactivate()` - Remove device activation
- `recordUsage()` - Track usage metrics
- `getHardwareId()` - Get unique device identifier
- `clearCache()` - Manual cache clearing

[2.0.0]: https://github.com/licenseflow/js-sdk/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/licenseflow/js-sdk/releases/tag/v1.0.0
