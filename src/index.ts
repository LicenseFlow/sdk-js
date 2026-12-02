import axios, { type AxiosInstance, AxiosError } from 'axios';
import { AuditLogger, type AuditLogOptions } from './auditLog.js';
import axiosRetry from 'axios-retry';
import { canonicalUrlFor } from './endpoints.js';
import * as jose from 'jose';
// node-machine-id is a CommonJS webpack bundle: Node's ESM loader cannot see
// its named exports, so read them from the default (module.exports) object.
import nodeMachineId from 'node-machine-id';
const { machineIdSync } = nodeMachineId;
import NodeCache from 'node-cache';
import os from 'os';
import { webcrypto } from 'node:crypto'; // For offline verification
export { EntitlementCache, type CacheConfig, type CachedEntry } from './cache.js';


/**
 * Custom Error Classes
 */
export class LicenseFlowError extends Error {
    constructor(message: string, public code?: string, public status?: number) {
        super(message);
        this.name = 'LicenseFlowError';
    }
}

export class NetworkError extends LicenseFlowError {
    constructor(message: string) {
        super(message, 'NETWORK_ERROR');
        this.name = 'NetworkError';
    }
}

export class RateLimitError extends LicenseFlowError {
    constructor(message: string) {
        super(message, 'RATE_LIMIT_EXCEEDED', 429);
        this.name = 'RateLimitError';
    }
}

export class InvalidLicenseError extends LicenseFlowError {
    constructor(message: string) {
        super(message, 'INVALID_LICENSE', 400);
        this.name = 'InvalidLicenseError';
    }
}

export class ApprovalRequiredError extends LicenseFlowError {
    constructor(public approvalRequestId: string, message = 'Action requires human approval before execution') {
        super(message, 'APPROVAL_REQUIRED', 202);
        this.name = 'ApprovalRequiredError';
    }
}

export class PolicyDeniedError extends LicenseFlowError {
    constructor(message: string, public reason?: string, public code = 'POLICY_DENIED') {
        super(message, code, 403);
        this.name = 'PolicyDeniedError';
    }
}

export interface LicenseFlowConfig {
    baseUrl: string;
    apiKey?: string;
    licenseKey?: string;
    clientToken?: string;
    jwtSecret?: string;
    cacheTTL?: number; // Caching TTL in seconds (default 300)
    retries?: number;  // Number of retries for network errors (default 3)
    /** Opt-in local audit txt file (or set LICENSEFLOW_AUDIT_LOG=1). */
    auditLog?: AuditLogOptions;
}

export interface ActivationPayload {
    license_key: string;
    device_id?: string;
    device_name?: string;
    hardware_fingerprint?: any;
    is_test?: boolean;
    environment_id?: string;
}

export interface VerificationPayload {
    license_key: string;
    device_id?: string;
    environment_id?: string;
}

export interface UsagePayload {
    license_key: string;
    metric_name: string;
    value: number;
    increment?: boolean;
    is_test?: boolean;
    environment_id?: string;
}

export interface UsageTrackOptions {
    licenseKey?: string;
    customerId?: string;
    featureName: string;
    quantity?: number;
    idempotencyKey?: string;
    dimensions?: Record<string, any>;
    metadata?: Record<string, any>;
    unit?: string;
    isTest?: boolean;
}

export interface UsageTrackResponse {
    success: boolean;
    status: 'normal' | 'warning' | 'critical' | 'exceeded';
    action: 'ALLOW' | 'WARN' | 'BLOCK';
    currentUsage?: number;
    quotaLimit?: number | null;
    overageUnits?: number;
    enforcementPolicy?: string;
    eventId?: string;
    isDuplicate?: boolean;
}

export interface ActivationResponse {
    success: boolean;
    message: string;
    currentActivations?: number;
    expiresAt?: string;
    entitlements?: Record<string, any>; // Feature flags
    proof?: string; // Signed JWT
    error?: string;
}

export interface VerificationResponse {
    valid: boolean;
    status?: string;
    proof?: string; // Signed JWT
    error?: string;
    entitlements?: Record<string, any>;
    cached?: boolean;
}

export interface UpdateInfo {
    id: string;
    version: string;
    changelog?: string;
    published_at: string;
}

export interface ArtifactDownload {
    url: string;
    filename: string;
    file_size: number;
    checksum_sha256: string;
    checksum_md5?: string;
    platform: string;
    architecture: string;
    version: string;
    expires_in: number;
}

export interface LeaseResponse {
    lease_key: string;
    license_id: string;
    expires_at: string;
    duration_seconds: number;
    status: string;
}

export interface CheckoutPayload {
    license_key: string;
    duration_seconds?: number;
    requester_id?: string;
    requester_type?: string;
    metadata?: Record<string, any>;
}

export interface IdentityResolutionPayload {
    /** Verified email address of the authenticated end user. */
    email: string;
    /** Optional: scope the resolution to a single product. */
    product_id?: string;
    /** Optional: environment to resolve against. */
    environment_id?: string;
}

export interface IdentityEntitlementGrant {
    license_id: string;
    license_key?: string;
    product_id: string;
    product_name?: string;
    source: 'owner' | 'seat';
    status: string;
    expires_at?: string | null;
    entitlements: Record<string, any>;
}

export interface IdentityResolutionResponse {
    resolved: boolean;
    email: string;
    grants: IdentityEntitlementGrant[];
    entitlements: Record<string, any>;
    error?: string;
}

export interface AuthorizeOptions {
    /** Subject requesting access (agent, service, user, device, machine, API client, or license key) */
    subject: string;
    /** Resource identifier (model, API, endpoint, dataset, feature, tool, workflow) */
    resource: string;
    /** Action requested (e.g. "invoke", "execute", "read", "write", "export", or "*") */
    action?: string;
    /** Operational environment ("production", "staging", "development") */
    environment?: string;
    /** Geographic region or jurisdiction ("EU", "GB", "US", "eu-west-2") */
    region?: string;
    /** Associated Core license key to validate rights and map tenant context */
    licenseKey?: string;
    /** Consumable units requested for sliding-window quota checks (e.g. 5000 tokens) */
    requestedUnits?: number;
    /** Context metadata passed into dynamic policy rules */
    context?: Record<string, unknown>;
    /** Simulation dry-run flag — evaluates full policy tree without committing changes */
    dryRun?: boolean;
}

export interface AuthorizationDecision {
    allowed: boolean;
    decision: 'ALLOW' | 'DENY' | 'THROTTLE' | 'REQUIRE_APPROVAL';
    code: string;
    reason: string;
    diagnostics?: {
        precedence_step: string;
        matched_policy?: string | null;
        policy_version?: string | null;
        evaluated_environment?: string | null;
        evaluated_region?: string | null;
        required_entitlement?: string | null;
        explanation?: string;
    };
    subject?: { id: string; type: string; name?: string } | null;
    resource?: { id: string; type: string; name?: string } | null;
    action: string;
    environment?: string | null;
    limits?: { remaining_quota: number | null; unit: string };
    routing_override?: Record<string, unknown> | null;
    budget?: { current_spend: number; limit: number; action_on_exceeded: string } | null;
    approval_request_id?: string | null;
    dry_run?: boolean;
    latency_ms: number;
    evaluated_at: string;
}

export interface McpToolCallRequest {
    /** Name of the tool to invoke */
    tool: string;
    /** Arguments to pass to the tool */
    arguments?: Record<string, unknown>;
    /** Optional alias for arguments */
    args?: Record<string, unknown>;
    /** Identifier of the invoking agent */
    agentId?: string;
    /** Subject identifier for policy evaluation (defaults to agentId) */
    subject?: string;
    /** Registered MCP server UUID or slug */
    mcpServerId?: string;
    /** Downstream MCP server endpoint (must pass SSRF egress checks) */
    downstreamUrl?: string;
    /** Target operational environment (e.g. "production", "development") */
    environment?: string;
    /** Geographic region or jurisdiction (e.g. "EU", "US") */
    region?: string;
    /** Core or Plus license key */
    licenseKey?: string;
    /** Optional custom headers to forward downstream */
    downstreamHeaders?: Record<string, string>;
}

export interface McpToolCallResponse {
    allowed: boolean;
    decision: 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL' | 'THROTTLE';
    status: 'executed' | 'denied' | 'pending_approval' | 'error';
    result?: unknown;
    error?: string;
    approvalRequestId?: string;
    isError?: boolean;
    rawRpcResponse?: unknown;
}

export interface McpListToolsRequest {
    agentId?: string;
    subject?: string;
    mcpServerId?: string;
    downstreamUrl?: string;
    licenseKey?: string;
}

export interface McpToolDefinition {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
}

// ── Real-time revocation types ──

export type RevocationTargetType = 'subject' | 'license' | 'tool' | 'resource' | 'organization';
const KNOWN_REVOCATION_TYPES = new Set<string>(['subject', 'license', 'tool', 'resource', 'organization']);

export interface RevocationEvent {
    type: RevocationTargetType;
    identifier: string;
    reason: string;
    killSwitchId?: string;
    expiresAt?: string | null;
}

export interface KillSwitchListenerOptions {
    /** Poll interval in ms (default 5000, minimum 250). */
    pollIntervalMs?: number;
    /** Override feed path (default `/functions/v1/v1-stream-revocations`). */
    endpoint?: string;
    /** Called once per newly-revoked target. */
    onRevocation?: (event: RevocationEvent) => void;
    /** Called when a server-side revocation is restored or expires. */
    onRestore?: (target: { type: RevocationTargetType; identifier: string }) => void;
    /** Called on poll failures (network, 401, ...). Polling continues. */
    onError?: (error: unknown) => void;
}

// ── ChatOps approval webhook types (Slack Block Kit / Teams Adaptive Cards) ──
// Votes only count when the provider user is linked in `approver_identity_links`
// to an org owner/admin; a valid provider signature alone is not sufficient.

export type ApprovalDecisionValue = 'approve' | 'reject';

export interface SlackActionPayload {
    type: 'block_actions';
    user: { id: string; username?: string; team_id?: string };
    team?: { id: string; domain?: string };
    actions: Array<{ action_id: string; value: string; block_id?: string }>;
    response_url?: string;
    trigger_id?: string;
}

export interface TeamsActionPayload {
    type: 'invoke' | 'message';
    from: { id: string; aadObjectId?: string; name?: string };
    conversation?: { id: string; tenantId?: string };
    value: { approval_request_id: string; decision: ApprovalDecisionValue; [k: string]: unknown };
}

export interface ApproverVerificationResult {
    /** True only when the provider identity maps to an org owner/admin. */
    counted: boolean;
    provider: 'slack' | 'teams';
    providerUserId: string;
    linkedUserId?: string | null;
    role?: 'owner' | 'admin' | string | null;
    reason?: string;
}

export interface MultiPartyApprovalState {
    approvalRequestId: string;
    status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
    requiredApprovals: number;
    approvalsCounted: number;
    rejectionsCounted: number;
    voters: ApproverVerificationResult[];
}

export interface OfflineRevocationList {
    version: string;
    crl: {
        organization_id: string;
        issued_at: string;
        next_update: string;
        /** SHA-256 hex fingerprints of revoked license keys. */
        revoked: string[];
    };
    signature: string;
    signature_algorithm?: 'Ed25519';
}

export interface VerifyOfflineLicenseOptions {
    /** Signed revocation list from your last sync (object or JSON text). */
    revocationList?: OfflineRevocationList | string;
    /** Fetch a fresh revocation list when credentials are configured (default true). */
    checkOnline?: boolean;
    /** Refuse the license when no valid, current revocation list can be checked (default false). */
    requireRevocationCheck?: boolean;
}

async function sha256Hex(value: string): Promise<string> {
    const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Buffer.from(digest).toString('hex');
}

async function verifyEd25519(message: string, signatureBase64: string, publicKeyHex: string): Promise<boolean> {
    const cryptoKey = await webcrypto.subtle.importKey(
        'raw',
        Buffer.from(publicKeyHex, 'hex'),
        { name: 'Ed25519', namedCurve: 'Ed25519' } as any,
        false,
        ['verify']
    );
    return webcrypto.subtle.verify('Ed25519', cryptoKey, Buffer.from(signatureBase64, 'base64'), new TextEncoder().encode(message));
}

/** Verifies a signed revocation list and returns its contents. */
export async function verifyRevocationList(list: OfflineRevocationList, publicKeyHex: string): Promise<OfflineRevocationList['crl']> {
    const crl = list?.crl;
    if (!crl || typeof list.signature !== 'string' || !Array.isArray(crl.revoked) || typeof crl.organization_id !== 'string') {
        throw new LicenseFlowError('Invalid offline revocation list format', 'INVALID_REVOCATION_LIST', 400);
    }
    if (!(await verifyEd25519(JSON.stringify(crl), list.signature, publicKeyHex))) {
        throw new LicenseFlowError('Invalid offline revocation list signature', 'INVALID_REVOCATION_LIST', 400);
    }
    return crl;
}

export class LicenseFlowClient {
    private api: AxiosInstance;
    private audit: AuditLogger;
    private config: LicenseFlowConfig;
    private cache: NodeCache;

    constructor(config: LicenseFlowConfig) {
        this.config = {
            cacheTTL: 300,
            retries: 3,
            ...config
        };

        this.cache = new NodeCache({ stdTTL: this.config.cacheTTL });
        this.audit = new AuditLogger(config.auditLog);

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };
        if (config.apiKey) {
            headers['x-api-key'] = config.apiKey;
            headers['Authorization'] = `Bearer ${config.apiKey}`;
        }
        if (config.clientToken) {
            headers['x-client-token'] = config.clientToken;
            if (!config.apiKey) {
                headers['Authorization'] = `Bearer ${config.clientToken}`;
            }
        }

        this.api = axios.create({
            baseURL: config.baseUrl,
            headers,
        });

        // v2.3: send core calls to canonical REST paths on the LicenseFlow
        // gateway; fall back once to the legacy path if the gateway 404s.
        this.api.interceptors.request.use((req) => {
            const url = req.url ?? '';
            if (!(req as any).__lfLegacy && !/^https?:/i.test(url)) {
                const canonical = canonicalUrlFor(req.baseURL ?? config.baseUrl, url);
                if (canonical) {
                    (req as any).__lfLegacyUrl = url;
                    req.url = canonical;
                }
            }
            return req;
        });
        this.api.interceptors.response.use(undefined, (error: AxiosError) => {
            const req: any = error.config;
            if (error.response?.status === 404 && !error.response.headers?.['x-licenseflow-route'] && req?.__lfLegacyUrl && !req.__lfLegacy) {
                return this.api.request({ ...req, url: req.__lfLegacyUrl, __lfLegacy: true });
            }
            return Promise.reject(error);
        });

        // Local audit trail (opt-in)
        const actionOf = (url: string) => (url.split('?')[0].split('/').filter(Boolean).slice(-2).join('.') || 'request');
        const licenseOf = (data: unknown): string | undefined => {
            try { const d = typeof data === 'string' ? JSON.parse(data) : data as any; return d?.license_key; } catch { return undefined; }
        };
        this.api.interceptors.request.use((req) => { (req as any).__lfStart = Date.now(); return req; });
        this.api.interceptors.response.use((res) => {
            const req: any = res.config;
            void this.audit.write({ action: actionOf(req.url ?? ''), license: licenseOf(req.data), result: 'ok', status: res.status,
                durationMs: req.__lfStart ? Date.now() - req.__lfStart : undefined, requestId: res.headers?.['x-request-id'] ?? res.headers?.['cf-ray'] });
            return res;
        }, (error: AxiosError) => {
            const req: any = error.config ?? {};
            void this.audit.write({ action: actionOf(req.url ?? ''), license: licenseOf(req.data), result: 'error', status: error.response?.status,
                durationMs: req.__lfStart ? Date.now() - req.__lfStart : undefined, requestId: (error.response?.headers as any)?.['x-request-id'], detail: error.message });
            return Promise.reject(error);
        });

        // Configure Retries
        axiosRetry(this.api, {
            retries: this.config.retries,
            retryDelay: axiosRetry.exponentialDelay,
            retryCondition: (error: AxiosError) => {
                return axiosRetry.isNetworkOrIdempotentRequestError(error) || error.response?.status === 429;
            },
        });
    }

    /**
     * Runtime Authorization Control Plane (POST /v1/authorize)
     * Evaluates whether a subject (user, agent, service, API client) is entitled
     * to perform an action on a protected resource under active policies, quotas, and budgets.
     */
    async authorize(options: AuthorizeOptions): Promise<AuthorizationDecision> {
        // Fail-closed local pre-flight: no network round trip when a kill switch is active
        const preflightLicense = options.licenseKey || this.config.licenseKey;
        if (this.isRevoked(options.subject, preflightLicense, undefined, options.resource)) {
            return {
                allowed: false,
                decision: 'DENY',
                code: 'EMERGENCY_REVOKED',
                reason: 'Target revoked by active emergency kill switch',
                action: options.action || '*',
                latency_ms: 0,
                evaluated_at: new Date().toISOString(),
            };
        }
        try {
            const licenseKey = options.licenseKey || this.config.licenseKey;
            const payload = {
                subject: options.subject,
                resource: options.resource,
                action: options.action || '*',
                environment: options.environment,
                region: options.region,
                license_key: licenseKey,
                requested_units: options.requestedUnits,
                context: options.context,
                dry_run: options.dryRun || false,
            };

            const response = await this.api.post('/functions/v1/authorize', payload);
            return response.data;
        } catch (error: any) {
            if (error.response?.data?.decision) {
                return error.response.data as AuthorizationDecision;
            }
            throw this.handleError(error);
        }
    }

    /**
     * Authorize a capability or AI model directly for the initialized license.
     * Evaluates runtime policies, quota limits, and budget spend caps.
     */
    async authorizeCapability(
        resource: string,
        action = 'inference',
        options: Omit<AuthorizeOptions, 'resource' | 'action' | 'subject'> & { subject?: string } = {}
    ): Promise<AuthorizationDecision> {
        const subject = options.subject || `agent_${this.config.licenseKey?.substring(0, 10) || 'default'}`;
        return this.authorize({
            ...options,
            subject,
            resource,
            action,
            licenseKey: options.licenseKey || this.config.licenseKey,
        });
    }

    /**
     * Check if a subject has explicit entitlement to access a resource.
     * Returns true if allowed, false if denied.
     */
    async checkEntitlement(subject: string, resource: string, action = '*'): Promise<boolean> {
        try {
            const decision = await this.authorize({ subject, resource, action });
            return decision.allowed;
        } catch {
            return false;
        }
    }

    /**
     * MCP Enforcement Gateway: Execute Tool with Pre-Flight Runtime Enforcement
     * Intercepts tool calls before execution, enforcing kill switches, policy rules,
     * human approval gates, and SSRF boundaries.
     */
    async executeTool(options: McpToolCallRequest): Promise<McpToolCallResponse> {
        const licenseKey = options.licenseKey || this.config.licenseKey;

        // Zero-latency local kill switch & revocation check
        if (this.isRevoked(options.subject || options.agentId, licenseKey, options.tool)) {
            return {
                allowed: false,
                decision: 'DENY',
                status: 'denied',
                error: 'Action blocked: Kill switch active (EMERGENCY_REVOKED)',
                isError: true,
            };
        }

        const toolArgs = options.arguments || options.args || {};
        const rpcPayload = {
            jsonrpc: '2.0',
            id: `call-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            method: 'tools/call',
            params: {
                name: options.tool,
                arguments: toolArgs,
                _meta: {
                    agent_id: options.agentId,
                    subject: options.subject || options.agentId || 'agent_default',
                    mcp_server_id: options.mcpServerId,
                    downstream_url: options.downstreamUrl,
                    environment: options.environment,
                    region: options.region,
                    license_key: licenseKey,
                    headers: options.downstreamHeaders,
                },
            },
        };

        try {
            const response = await this.api.post('/functions/v1/mcp-gateway', rpcPayload, {
                headers: licenseKey ? { 'x-license-key': licenseKey } : undefined,
            });

            const data = response.data;
            if (data?.error) {
                const errData = data.error.data || {};
                const decision = errData.decision || (data.error.code === 20201 ? 'REQUIRE_APPROVAL' : 'DENY');
                return {
                    allowed: false,
                    decision,
                    status: decision === 'REQUIRE_APPROVAL' ? 'pending_approval' : 'denied',
                    error: data.error.message,
                    approvalRequestId: errData.approval_request_id,
                    isError: true,
                    rawRpcResponse: data,
                };
            }

            return {
                allowed: true,
                decision: 'ALLOW',
                status: 'executed',
                result: data?.result?.content ?? data?.result,
                isError: data?.result?.isError ?? false,
                rawRpcResponse: data,
            };
        } catch (error: any) {
            const errResp = error.response?.data;
            if (errResp?.error) {
                const errData = errResp.error.data || {};
                const decision = errData.decision || (errResp.error.code === 20201 ? 'REQUIRE_APPROVAL' : 'DENY');
                return {
                    allowed: false,
                    decision,
                    status: decision === 'REQUIRE_APPROVAL' ? 'pending_approval' : 'denied',
                    error: errResp.error.message,
                    approvalRequestId: errData.approval_request_id,
                    isError: true,
                    rawRpcResponse: errResp,
                };
            }
            throw this.handleError(error);
        }
    }

    /**
     * MCP Enforcement Gateway: List Permitted Tools
     * Intercepts tool discovery, filtering out forbidden or unentitled tools.
     */
    async listTools(options: McpListToolsRequest = {}): Promise<{ tools: McpToolDefinition[]; rawRpcResponse?: unknown }> {
        const licenseKey = options.licenseKey || this.config.licenseKey;
        const rpcPayload = {
            jsonrpc: '2.0',
            id: `list-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            method: 'tools/list',
            params: {
                _meta: {
                    agent_id: options.agentId,
                    subject: options.subject || options.agentId || 'agent_default',
                    mcp_server_id: options.mcpServerId,
                    downstream_url: options.downstreamUrl,
                    license_key: licenseKey,
                },
            },
        };

        try {
            const response = await this.api.post('/functions/v1/mcp-gateway', rpcPayload, {
                headers: licenseKey ? { 'x-license-key': licenseKey } : undefined,
            });

            const data = response.data;
            if (data?.error) {
                throw new LicenseFlowError(data.error.message, 'MCP_LIST_FAILED', data.error.code);
            }

            return {
                tools: data?.result?.tools || [],
                rawRpcResponse: data,
            };
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Agent Runtime Middleware: Wrap a tool execution handler
     * Automatically verifies authorization and policy enforcement before invoking the handler.
     * Prevents execution and throws ApprovalRequiredError or PolicyDeniedError if disallowed.
     */
    wrapTool<TArgs extends Record<string, unknown> = Record<string, unknown>, TResult = unknown>(
        toolName: string,
        toolFn: (args: TArgs) => Promise<TResult>,
        options: Omit<McpToolCallRequest, 'tool' | 'arguments'> = {}
    ): (args: TArgs) => Promise<TResult> {
        return async (args: TArgs): Promise<TResult> => {
            // If downstreamUrl is supplied, route through the central MCP Enforcement Gateway
            if (options.downstreamUrl) {
                const res = await this.executeTool({
                    ...options,
                    tool: toolName,
                    arguments: args,
                });
                if (!res.allowed) {
                    if (res.decision === 'REQUIRE_APPROVAL' && res.approvalRequestId) {
                        throw new ApprovalRequiredError(res.approvalRequestId, res.error);
                    }
                    throw new PolicyDeniedError(res.error || 'Execution denied by policy', res.error);
                }
                return res.result as TResult;
            }

            // Local tool execution: run pre-flight policy evaluation before running toolFn
            const authDecision = await this.authorize({
                subject: options.subject || options.agentId || 'agent_default',
                resource: `tool:${toolName}`,
                action: 'execute',
                environment: options.environment,
                region: options.region,
                licenseKey: options.licenseKey || this.config.licenseKey,
                context: {
                    arguments: args,
                    mcp_server_id: options.mcpServerId,
                },
            });

            if (!authDecision.allowed) {
                if (authDecision.decision === 'REQUIRE_APPROVAL' && authDecision.approval_request_id) {
                    throw new ApprovalRequiredError(authDecision.approval_request_id, authDecision.reason);
                }
                throw new PolicyDeniedError(authDecision.reason || 'Policy denied tool execution', authDecision.code);
            }

            // If allowed, execute underlying handler
            return await toolFn(args);
        };
    }

    /**
     * Universal Metering Event Ingestion (POST /v1/meter)
     * Records consumption, updates dimensioned meters, and deducts from spending budgets.
     */
    async recordUsageEvent(options: {
        subject: string;
        resource: string;
        meterKey: string;
        units: number;
        dimensions?: Record<string, unknown>;
        metadata?: Record<string, unknown>;
        idempotencyKey?: string;
    }): Promise<{ success: boolean; event_id?: string; credits_deducted?: number }> {
        try {
            const payload = {
                operation: 'record',
                meter_key: options.meterKey,
                subject: options.subject,
                resource: options.resource,
                units: options.units,
                dimensions: options.dimensions || {},
                metadata: options.metadata || {},
                idempotency_key: options.idempotencyKey,
            };

            const response = await this.api.post('/functions/v1/meter', payload);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Emergency Revocation / Kill Switch Trigger
     */
    async revoke(targetIdentifier: string, reason: string): Promise<{ success: boolean; status: string }> {
        try {
            const response = await this.api.post('/functions/v1/kill-switch', {
                targetId: targetIdentifier,
                level: 'hard',
                reason,
            });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Get unique hardware fingerprint for the current device
     */
    getHardwareId(): string {
        try {
            return machineIdSync();
        } catch (error) {
            console.warn('Failed to get hardware ID, falling back to hostname');
            return os.hostname();
        }
    }

    /**
     * Activate a license for a specific device
     */
    async activate(payload: ActivationPayload): Promise<ActivationResponse> {
        try {
            // Automatically include hardware ID if not provided
            if (!payload.device_id) {
                payload.device_id = this.getHardwareId();
            }

            const response = await this.api.post('/functions/v1/activate-license', payload);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Verify the current status of a license
     */
    async verify(payload: VerificationPayload): Promise<VerificationResponse> {
        // Automatically include hardware ID if not provided
        if (!payload.device_id) {
            payload.device_id = this.getHardwareId();
        }

        const cacheKey = `verify:${payload.license_key}:${payload.device_id}:${payload.environment_id || 'default'}`;
        const cached = this.cache.get<VerificationResponse>(cacheKey);

        if (cached) {
            return { ...cached, cached: true };
        }

        try {
            // Map environment_id to environmentId for the backend if needed (backend expects environmentId in verify)
            const backendPayload = {
                licenseKey: payload.license_key,
                deviceId: payload.device_id,
                environmentId: payload.environment_id
            };
            const response = await this.api.post('/functions/v1/verify-license', backendPayload);
            const data = response.data;

            if (data.valid) {
                this.cache.set(cacheKey, data);
            }

            return data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Record usage metrics for a license (legacy signature)
     */
    async recordUsage(payload: UsagePayload): Promise<{ success: boolean; error?: string }> {
        try {
            const response = await this.api.post('/functions/v1/record-usage', payload);
            return { success: true, ...response.data };
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * High-throughput usage & telemetry tracking with idempotency, dimensions, and quota enforcement.
     */
    async trackUsage(options: UsageTrackOptions): Promise<UsageTrackResponse> {
        try {
            const payload = {
                license_key: options.licenseKey,
                customer_id: options.customerId,
                event_name: options.featureName,
                quantity: options.quantity ?? 1,
                idempotency_key: options.idempotencyKey,
                dimensions: options.dimensions || {},
                metadata: options.metadata || {},
                unit: options.unit || 'units',
                is_test: options.isTest,
            };
            const response = await this.api.post('/functions/v1/record-usage', payload);
            const data = response.data;
            return {
                success: data.success ?? true,
                status: data.status || 'normal',
                action: data.action || 'ALLOW',
                currentUsage: data.current_usage ?? data.currentUsage,
                quotaLimit: data.quota_limit ?? data.quotaLimit,
                overageUnits: data.overage_units ?? data.overageUnits ?? 0,
                enforcementPolicy: data.enforcement_policy,
                eventId: data.event_id,
                isDuplicate: data.is_duplicate,
            };
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Fluent usage namespace helper
     */
    public get usage() {
        return {
            track: (opts: UsageTrackOptions) => this.trackUsage(opts),
        };
    }

    /**
     * Identity-based (keyless) entitlement resolution.
     *
     * Resolve everything an authenticated person is entitled to from their email
     * alone — licenses they own plus any seats assigned to them — without handling
     * a license key. Authenticate the user in your own app (or IDP) first, then
     * call this from your backend with the verified email.
     */
    async resolveForIdentity(payload: IdentityResolutionPayload): Promise<IdentityResolutionResponse> {
        const cacheKey = `identity:${payload.email}:${payload.product_id || 'all'}:${payload.environment_id || 'default'}`;

        // Seats can be reclaimed at any time, so the server is always asked first.
        // A cached result is only used when the server can't be reached, and only
        // for a short window — never as a substitute for a real revocation answer.
        try {
            const response = await this.api.post('/functions/v1/resolve-entitlements', {
                email: payload.email,
                productId: payload.product_id,
                environmentId: payload.environment_id,
            });
            const data = response.data as IdentityResolutionResponse;

            if (data.resolved) {
                this.cache.set(cacheKey, { data, cachedAt: Date.now() });
            } else {
                this.cache.del(cacheKey);
            }

            return data;
        } catch (error: any) {
            const status = error?.response?.status;
            const isNetworkFailure = !status || status >= 500;
            const cached = this.cache.get<{ data: IdentityResolutionResponse; cachedAt: number }>(cacheKey);
            const IDENTITY_FALLBACK_MS = 5 * 60 * 1000;
            if (isNetworkFailure && cached && Date.now() - cached.cachedAt < IDENTITY_FALLBACK_MS) {
                return cached.data;
            }
            if (!isNetworkFailure) this.cache.del(cacheKey);
            throw this.handleError(error);
        }
    }

    /**
     * Validate a signed proof offline
     * @param proof The signed JWT from the server
     * @param publicKey The secret key used for signing (HS256)
     */
    async validateProofOffline(proof: string, secret?: string): Promise<any> {
        const key = secret || this.config.jwtSecret;
        if (!key) {
            throw new Error('JWT Secret is required for offline validation');
        }

        try {
            const secretKey = new TextEncoder().encode(key);
            const { payload } = await jose.jwtVerify(proof, secretKey);
            return {
                valid: true,
                payload,
            };
        } catch (error: any) {
            return {
                valid: false,
                error: error.message,
            };
        }
    }

    async deactivate(payload: { license_key: string; device_id?: string; environment_id?: string }): Promise<{ success: boolean }> {
        const deviceId = payload.device_id || this.getHardwareId();

        try {
            const response = await this.api.post('/functions/v1/deactivate-license', {
                license_key: payload.license_key,
                device_id: deviceId,
                environment_id: payload.environment_id
            });

            this.clearCache(); // Clear cache to reflect changes
            return response.data;
        } catch (error) {
            throw this.handleError(error);
        }
    }

    /**
     * Clears the internal verification cache.
     */
    clearCache(): void {
        this.cache.flushAll();
    }

    /**
     * Phase 5: Entitlements - Check if license has a feature enabled
     */
    hasFeature(verification: VerificationResponse, featureCode: string): boolean {
        if (!verification.valid || !verification.entitlements) {
            return false;
        }

        const ent = verification.entitlements[featureCode];
        if (!ent) return false;

        if (typeof ent === 'boolean') return ent;
        if (typeof ent === 'object') {
            return ent.enabled === true || ent.value === true;
        }
        return ent === true;
    }

    /**
     * Phase 5: Entitlements - Get entitlement value
     */
    getEntitlement(verification: VerificationResponse, featureCode: string): any {
        if (!verification.valid || !verification.entitlements) {
            return null;
        }
        return verification.entitlements[featureCode] || null;
    }

    /**
     * Phase 5: Release Management - Check for software updates
     */
    async checkForUpdates(opts: {
        currentVersion: string;
        product_id: string;
        channel?: string;
    }): Promise<UpdateInfo | null> {
        try {
            const response = await this.api.get('/functions/v1/release-management/latest', {
                params: {
                    product_id: opts.product_id,
                    channel: opts.channel || 'stable',
                },
            });

            const data = response.data;

            if (!data || data.version === opts.currentVersion) {
                return null;
            }

            return {
                id: data.id,
                version: data.version,
                changelog: data.changelog,
                published_at: data.published_at,
            };
        } catch (error: any) {
            if (error.response?.status === 404) return null; // No release found
            throw this.handleError(error);
        }
    }

    /**
     * Phase 5: Release Management - Download artifact with license verification
     */
    async downloadArtifact(opts: {
        licenseKey: string;
        release_id?: string;
        artifact_id?: string;
        platform?: string;
        architecture?: string;
    }): Promise<ArtifactDownload> {
        try {
            const response = await this.api.post('/functions/v1/artifact-download', opts);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Phase 5: Offline Licensing - Fetch the company's signed revocation list.
     * The list holds SHA-256 fingerprints of revoked license keys and is signed
     * with the same Ed25519 key as offline license files. Persist it next to the
     * license file so offline checks can still reject revoked licenses.
     */
    async fetchOfflineRevocationList(): Promise<OfflineRevocationList> {
        try {
            const response = await this.api.post('/functions/v1/generate-offline-license', { action: 'revocation_list' });
            this.lastRevocationList = response.data as OfflineRevocationList;
            return this.lastRevocationList;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Phase 5: Offline Licensing - Verify offline license file.
     * Checks the signature, expiry and the signed revocation list. When online
     * (API key or client token configured) a fresh list is fetched; otherwise
     * pass `revocationList` from your last sync. Set `requireRevocationCheck`
     * to refuse licenses when no valid revocation list can be checked.
     */
    async verifyOfflineLicense(licenseFile: string, publicKey: string, options: VerifyOfflineLicenseOptions = {}): Promise<any> {
        try {
            const data = JSON.parse(licenseFile);

            if (!data.license || !data.signature) {
                throw new Error('Invalid offline license format');
            }

            const isValid = await verifyEd25519(JSON.stringify(data.license), data['signature'], publicKey);
            if (!isValid) {
                throw new Error('Invalid offline license signature');
            }

            const validUntil = new Date(data.license.valid_until);
            if (validUntil < new Date()) {
                throw new Error('Offline license has expired');
            }

            const revocationList = await this.resolveRevocationList(options);
            if (revocationList) {
                const crl = await verifyRevocationList(revocationList, publicKey);
                if (data.license.organization_id && crl.organization_id !== data.license.organization_id) {
                    throw new LicenseFlowError('Revocation list belongs to a different company', 'INVALID_REVOCATION_LIST', 400);
                }
                const fingerprint = await sha256Hex(String(data.license.key ?? ''));
                if (crl.revoked.map((h) => h.toLowerCase()).includes(fingerprint)) {
                    throw new LicenseFlowError('Offline license has been revoked', 'LICENSE_REVOKED', 403);
                }
                const stale = Date.parse(crl.next_update) < Date.now();
                if (stale && options.requireRevocationCheck) {
                    throw new LicenseFlowError('Offline revocation list is out of date', 'REVOCATION_LIST_STALE', 400);
                }
            } else if (options.requireRevocationCheck) {
                throw new LicenseFlowError('No revocation list available to check this offline license', 'REVOCATION_CHECK_UNAVAILABLE', 400);
            }

            return data.license;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    private lastRevocationList: OfflineRevocationList | null = null;

    private async resolveRevocationList(options: VerifyOfflineLicenseOptions): Promise<OfflineRevocationList | null> {
        const supplied = typeof options.revocationList === 'string'
            ? JSON.parse(options.revocationList) as OfflineRevocationList
            : options.revocationList ?? null;
        const canFetch = options.checkOnline !== false && Boolean(this.config.apiKey || this.config.clientToken);
        if (canFetch) {
            try {
                return await this.fetchOfflineRevocationList();
            } catch {
                // Offline or no list yet: fall back to the supplied or last fetched list.
            }
        }
        return supplied ?? this.lastRevocationList;
    }

    // ── Floating License Lease Methods ──

    /**
     * Acquire a temporary floating license lease
     */
    async checkoutLicense(payload: CheckoutPayload): Promise<LeaseResponse> {
        try {
            const body = {
                license_key: payload.license_key,
                duration_seconds: payload.duration_seconds ?? 3600,
                requester_id: payload.requester_id ?? this.getHardwareId(),
                requester_type: payload.requester_type ?? 'sdk',
                metadata: payload.metadata,
            };
            const response = await this.api.post('/functions/v1/checkout-license', body);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Release (check-in) a floating license lease
     */
    async checkinLicense(leaseKey: string): Promise<{ success: boolean }> {
        try {
            const response = await this.api.post('/functions/v1/checkin-license', { lease_key: leaseKey });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Get the status of a floating license lease
     */
    async getLeaseStatus(leaseKey: string): Promise<LeaseResponse> {
        try {
            const response = await this.api.post('/functions/v1/lease-status', { lease_key: leaseKey });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    // ── Credits / Usage-Based Billing & Token Metering ──

    /**
     * Meter usage (record consumption or decrement units for token-metered licenses)
     */
    async meterUsage(payload: {
        metric_name: string;
        value?: number;
        license_key?: string;
        client_token?: string;
        metadata?: Record<string, any>;
    }): Promise<{
        accepted: boolean;
        current_usage?: number;
        usage_limit?: number;
        remaining_tokens?: number;
        event_count?: number;
        processing?: string;
        error?: string;
    }> {
        try {
            const headers: Record<string, string> = {};
            if (payload.client_token) {
                headers['x-client-token'] = payload.client_token;
                headers['Authorization'] = `Bearer ${payload.client_token}`;
            }
            const response = await this.api.post('/functions/v1/record-usage', {
                metric_name: payload.metric_name,
                metric_value: payload.value ?? 1,
                license_key: payload.license_key,
                metadata: payload.metadata,
            }, { headers });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Consume credits from the organization's balance
     */
    async consumeCredits(payload: {
        amount: number;
        description?: string;
        product_id?: string;
        currency?: string;
        reference_id?: string;
        reference_type?: string;
        metadata?: Record<string, any>;
    }): Promise<{ success: boolean; remaining?: number; consumed?: number; error?: string }> {
        try {
            const response = await this.api.post('/functions/v1/consume-credits', payload);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Get credit balance for the organization
     */
    async getCreditsBalance(productId?: string, currency?: string): Promise<any> {
        try {
            const params: Record<string, string> = {};
            if (productId) params.product_id = productId;
            if (currency) params.currency = currency;
            const response = await this.api.get('/functions/v1/get-credit-balance', { params });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    // ── Entitlements Management ──

    /**
     * List all entitlements for the organization
     */
    async listEntitlements(): Promise<any[]> {
        try {
            const response = await this.api.get('/functions/v1/manage-entitlements');
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Create a new entitlement definition
     */
    async createEntitlement(payload: {
        code: string;
        name: string;
        description?: string;
        data_type?: 'boolean' | 'number' | 'string' | 'json';
        metadata?: Record<string, any>;
    }): Promise<any> {
        try {
            const response = await this.api.post('/functions/v1/manage-entitlements', payload);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Update an existing entitlement definition
     */
    async updateEntitlement(entitlementId: string, payload: {
        code?: string;
        name?: string;
        description?: string;
        data_type?: 'boolean' | 'number' | 'string' | 'json';
        metadata?: Record<string, any>;
    }): Promise<any> {
        try {
            const response = await this.api.patch(`/functions/v1/manage-entitlements/${entitlementId}`, payload);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Delete an entitlement definition
     */
    async deleteEntitlement(entitlementId: string): Promise<{ success: boolean }> {
        try {
            const response = await this.api.delete(`/functions/v1/manage-entitlements/${entitlementId}`);
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Assign an entitlement to a specific license
     */
    async assignEntitlementToLicense(entitlementId: string, licenseId: string, value: Record<string, any>): Promise<any> {
        try {
            const response = await this.api.post(`/functions/v1/manage-entitlements/${entitlementId}/assign-to-license`, {
                license_id: licenseId,
                value,
            });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    /**
     * Assign an entitlement to a policy (as default)
     */
    async assignEntitlementToPolicy(entitlementId: string, policyId: string, defaultValue: Record<string, any>): Promise<any> {
        try {
            const response = await this.api.post(`/functions/v1/manage-entitlements/${entitlementId}/assign-to-policy`, {
                policy_id: policyId,
                default_value: defaultValue,
            });
            return response.data;
        } catch (error: any) {
            throw this.handleError(error);
        }
    }

    // ── Heartbeat ──

    private heartbeatInterval: ReturnType<typeof setInterval> | null = null;

    /**
     * Start periodic heartbeat to keep a license session alive
     */
    startHeartbeat(licenseKey: string, intervalMs: number = 60000): void {
        this.stopHeartbeat();
        this.heartbeatInterval = setInterval(async () => {
            try {
                await this.verify({ license_key: licenseKey });
            } catch (err) {
                console.warn('LicenseFlow heartbeat failed:', err);
            }
        }, intervalMs);
    }

    /**
     * Stop the periodic heartbeat
     */
    stopHeartbeat(): void {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    // ── Real-Time Kill-Switch & Revocation Stream (Python SDK parity) ──

    public readonly revokedSubjects = new Set<string>();
    public readonly revokedLicenses = new Set<string>();
    public readonly revokedTools = new Set<string>();
    public readonly revokedResources = new Set<string>();
    /** True while an organization-wide kill switch is active. */
    public organizationRevoked = false;
    private killSwitchListenerInterval: ReturnType<typeof setInterval> | null = null;
    private killSwitchPollInFlight = false;
    /** `${type}:${identifier}` keys that came from the server snapshot. */
    private serverRevocationKeys = new Set<string>();
    /** `${type}:${identifier}` keys tripped locally; never cleared by reconciliation. */
    private localRevocationKeys = new Set<string>();

    private revocationSetFor(type: RevocationTargetType): Set<string> | null {
        switch (type) {
            case 'subject': return this.revokedSubjects;
            case 'license': return this.revokedLicenses;
            case 'tool': return this.revokedTools;
            case 'resource': return this.revokedResources;
            default: return null;
        }
    }

    private applyRevocation(type: RevocationTargetType, identifier: string): void {
        if (type === 'organization') { this.organizationRevoked = true; return; }
        this.revocationSetFor(type)?.add(identifier);
        // Drop cached verifications/decisions that mention the target
        for (const key of this.cache.keys()) {
            if (key.includes(identifier)) this.cache.del(key);
        }
    }

    private removeRevocation(type: RevocationTargetType, identifier: string): void {
        if (type === 'organization') { this.organizationRevoked = false; return; }
        this.revocationSetFor(type)?.delete(identifier);
    }

    /**
     * Check if a subject, license, tool, or resource is currently revoked in local memory.
     * No network call: this is a Set lookup.
     */
    isRevoked(subjectId?: string, licenseId?: string, toolName?: string, resourceId?: string): boolean {
        if (this.organizationRevoked) return true;
        if (subjectId && this.revokedSubjects.has(subjectId)) return true;
        if (licenseId && this.revokedLicenses.has(licenseId)) return true;
        if (toolName && this.revokedTools.has(toolName)) return true;
        if (resourceId && this.revokedResources.has(resourceId)) return true;
        return false;
    }

    /**
     * Locally trip a kill switch immediately (e.g. on an out-of-band signal or in tests).
     * Local trips survive listener reconciliation until reset explicitly.
     */
    tripKillSwitchLocal(options: { subject?: string; license?: string; tool?: string; resource?: string; organization?: boolean }): void {
        const entries: Array<[RevocationTargetType, string | undefined]> = [
            ['subject', options.subject], ['license', options.license],
            ['tool', options.tool], ['resource', options.resource],
        ];
        for (const [type, id] of entries) {
            if (!id) continue;
            this.applyRevocation(type, id);
            this.localRevocationKeys.add(`${type}:${id}`);
        }
        if (options.organization) {
            this.applyRevocation('organization', '*');
            this.localRevocationKeys.add('organization:*');
        }
    }

    /**
     * Clear local revocations. With no argument, clears everything (previous behaviour).
     * With an identifier, removes just that target from every set.
     */
    resetKillSwitchLocal(identifier?: string): void {
        if (identifier === undefined) {
            this.revokedSubjects.clear();
            this.revokedLicenses.clear();
            this.revokedTools.clear();
            this.revokedResources.clear();
            this.organizationRevoked = false;
            this.localRevocationKeys.clear();
            this.serverRevocationKeys.clear();
            return;
        }
        for (const type of ['subject', 'license', 'tool', 'resource'] as const) {
            this.removeRevocation(type, identifier);
            this.localRevocationKeys.delete(`${type}:${identifier}`);
            this.serverRevocationKeys.delete(`${type}:${identifier}`);
        }
    }

    /**
     * Fetch the revocation snapshot once and reconcile local state.
     * Targets missing from the snapshot (restored or expired) are un-revoked,
     * unless they were tripped locally. Returns the parsed events.
     */
    async syncRevocations(options?: Pick<KillSwitchListenerOptions, 'endpoint' | 'onRevocation' | 'onRestore'>): Promise<RevocationEvent[]> {
        const endpoint = options?.endpoint ?? '/functions/v1/v1-stream-revocations';
        const response = await this.api.get(endpoint, {
            params: this.config.licenseKey ? { license_key: this.config.licenseKey } : undefined,
        });
        const raw: any[] = response.data?.events ?? response.data?.kill_switches ?? [];
        const events: RevocationEvent[] = [];
        const nextKeys = new Set<string>();

        for (const item of raw) {
            const type = String(item?.type ?? item?.target_type ?? 'subject') as RevocationTargetType;
            const identifier = String(item?.identifier ?? item?.target_identifier ?? '');
            if (!identifier || !KNOWN_REVOCATION_TYPES.has(type)) continue;
            const key = `${type}:${type === 'organization' ? '*' : identifier}`;
            nextKeys.add(key);
            const event: RevocationEvent = {
                type, identifier, reason: item?.reason ?? 'Emergency kill switch',
                killSwitchId: item?.kill_switch_id, expiresAt: item?.expires_at ?? null,
            };
            events.push(event);
            if (!this.serverRevocationKeys.has(key)) {
                this.applyRevocation(type, identifier);
                options?.onRevocation?.(event);
            }
        }

        // Only a full snapshot is safe to reconcile against
        if (response.data?.snapshot === true) {
            for (const key of this.serverRevocationKeys) {
                if (nextKeys.has(key) || this.localRevocationKeys.has(key)) continue;
                const sep = key.indexOf(':');
                const type = key.slice(0, sep) as RevocationTargetType;
                const identifier = key.slice(sep + 1);
                this.removeRevocation(type, identifier);
                options?.onRestore?.({ type, identifier });
            }
            this.serverRevocationKeys = nextKeys;
        } else {
            for (const k of nextKeys) this.serverRevocationKeys.add(k);
        }
        return events;
    }

    /**
     * Start the background revocation listener. Polls immediately, then every
     * `pollIntervalMs`. The timer is unref'd so it never keeps Node alive.
     * Returns a stop function (equivalent to `stopKillSwitchListener()`).
     */
    startKillSwitchListener(options?: KillSwitchListenerOptions): () => void {
        this.stopKillSwitchListener();
        const intervalMs = Math.max(250, options?.pollIntervalMs ?? 5000);

        const tick = async () => {
            if (this.killSwitchPollInFlight) return; // avoid overlapping polls on slow links
            this.killSwitchPollInFlight = true;
            try {
                await this.syncRevocations(options);
            } catch (err) {
                options?.onError?.(err);
            } finally {
                this.killSwitchPollInFlight = false;
            }
        };

        void tick();
        const timer = setInterval(tick, intervalMs);
        (timer as any).unref?.();
        this.killSwitchListenerInterval = timer;
        return () => this.stopKillSwitchListener();
    }

    /**
     * Stop background real-time revocation listener.
     */
    stopKillSwitchListener(): void {
        if (this.killSwitchListenerInterval) {
            clearInterval(this.killSwitchListenerInterval);
            this.killSwitchListenerInterval = null;
        }
    }

    /**
     * Alias for startKillSwitchListener. Starts the background revocation stream listener.
     */
    startRevocationListener(options?: KillSwitchListenerOptions): () => void {
        return this.startKillSwitchListener(options);
    }

    /**
     * Alias for stopKillSwitchListener. Stops the background revocation stream listener.
     */
    stopRevocationListener(): void {
        this.stopKillSwitchListener();
    }


    /**
     * Wrap an agent loop / tool function so it aborts with PolicyDeniedError
     * (code EMERGENCY_REVOKED) when the subject, license, or tool is revoked.
     * Works with LangChain.js tools, LlamaIndex.TS, Vercel AI SDK `execute` handlers, etc.
     *
     * @example
     * const guarded = client.protectAgentSwarm(runAgent, { subject: 'agent_support' });
     */
    protectAgentSwarm<A extends unknown[], R>(
        fn: (...args: A) => R | Promise<R>,
        options: { subject?: string; licenseKey?: string; tool?: string; resource?: string } = {},
    ): (...args: A) => Promise<R> {
        return async (...args: A): Promise<R> => {
            const subject = options.subject ?? 'agent_swarm';
            const license = options.licenseKey ?? this.config.licenseKey;
            if (this.isRevoked(subject, license, options.tool, options.resource)) {
                throw new PolicyDeniedError(
                    `Agent swarm '${subject}' halted by active emergency kill switch`,
                    'EMERGENCY_REVOKED',
                    'EMERGENCY_REVOKED',
                );
            }
            return fn(...args);
        };
    }

    /**
     * Cross-plane authorization helper directly binding Core license rights
     */
    async authorizeWithLicense(options: {
        resource: string;
        action?: string;
        licenseKey?: string;
        environment?: string;
        region?: string;
        requestedUnits?: number;
    }): Promise<AuthorizationDecision> {
        const key = options.licenseKey ?? this.config.licenseKey;
        if (!key) throw new InvalidLicenseError("licenseKey is required for authorizeWithLicense");

        if (this.isRevoked(undefined, key)) {
            return {
                allowed: false,
                decision: 'DENY',
                code: 'EMERGENCY_REVOKED',
                reason: 'License has been revoked via kill switch',
                action: options.action ?? 'execute',
                latency_ms: 0,
                evaluated_at: new Date().toISOString(),
            };
        }

        try {
            const response = await this.api.post('/functions/v1/authorize', {
                subject: {
                    identifier: key,
                    type: 'license',
                    license_key: key,
                },
                resource: {
                    identifier: options.resource,
                    type: 'model',
                },
                action: options.action ?? 'execute',
                environment: options.environment ?? 'production',
                region: options.region,
                estimated_units: options.requestedUnits,
            });
            return response.data;
        } catch (error) {
            throw this.handleError(error);
        }
    }

    /**
     * AI Control Plane & Ingress Gateway
     */
    public readonly gateway = {
        createCompletion: async (payload: {
            model: string;
            messages: Array<{ role: string; content: string }>;
            agentId?: string;
            geoPolicy?: string;
            fallbackModel?: string;
            temperature?: number;
            max_tokens?: number;
            stream?: boolean;
            metadata?: Record<string, unknown>;
        }) => {
            try {
                const headers: Record<string, string> = {};
                if (payload.agentId) headers['x-lf-agent-id'] = payload.agentId;
                if (payload.geoPolicy) headers['x-lf-geo-policy'] = payload.geoPolicy;
                if (payload.fallbackModel) headers['x-lf-fallback-model'] = payload.fallbackModel;

                const response = await this.api.post('/functions/v1/ai-gateway', payload, { headers });
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    /**
     * Zero-Trust Credential Vault
     */
    public readonly vault = {
        storeSecret: async (params: {
            provider: string;
            keyLabel: string;
            secretKey: string;
            allowedModels?: string[];
            allowedAgentIds?: string[];
        }) => {
            try {
                const response = await this.api.post('/functions/v1/vault-keys', params);
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    /**
     * Autonomous Emergency Kill Switches & TTL
     */
    public readonly killSwitch = {
        trigger: async (params: {
            targetId: string;
            level: 'soft' | 'hard' | 'cascading' | 'panic';
            reason: string;
            ttlSeconds?: number;
        }) => {
            try {
                const response = await this.api.post('/functions/v1/kill-switch', params);
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
        panic: async (reason = 'Global Emergency Swarm Quarantine') => {
            try {
                const response = await this.api.post('/functions/v1/kill-switch', {
                    targetId: '*',
                    level: 'panic',
                    reason,
                });
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    /**
     * Sovereign Regional Geo-Policies (GDPR / Data Residency)
     */
    public readonly geoPolicies = {
        create: async (params: {
            policyName: string;
            allowedRegions: string[];
            enforcementMode?: 'warn' | 'block';
            targetAgentPatterns?: string[];
        }) => {
            try {
                const response = await this.api.post('/functions/v1/geo-policies', params);
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    /**
     * AI Token Budget & Gateway (License-key-based AI access)
     *
     * Query the remaining inference token quota for a license key
     * and send chat completions directly through the AI Gateway
     * using the license key as authentication.
     */
    public readonly aiGateway = {
        /**
         * Check AI token budget for a license key.
         * Returns quota, used, remaining, allowed models, and whether
         * a given token count fits within the remaining budget.
         */
        getAiTokenBudget: async (licenseKey: string, requestedTokens = 0): Promise<{
            has_quota: boolean;
            quota?: number;
            used?: number;
            remaining?: number;
            sufficient?: boolean;
            allowed_models?: string;
            reason?: string;
        }> => {
            try {
                const response = await this.api.post('/rest/v1/rpc/check_ai_token_budget', {
                    p_license_id: licenseKey,
                    p_requested_tokens: requestedTokens,
                });
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },

        /**
         * Send a chat completion through the AI Gateway using a license key.
         * The license key must have an ai_token_quota entitlement.
         *
         * @param licenseKey - The software license key
         * @param params - Chat completion parameters (model, messages, etc.)
         */
        chatCompletion: async (licenseKey: string, params: {
            model: string;
            messages: Array<{ role: string; content: string }>;
            subject?: string;
            temperature?: number;
            max_tokens?: number;
            stream?: boolean;
            metadata?: Record<string, unknown>;
        }) => {
            try {
                const response = await this.api.post('/functions/v1/ai-gateway', params, {
                    headers: {
                        'x-license-key': licenseKey,
                    },
                });
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    /**
     * Continuous SOC 2 Type II Evidence Engine
     */
    public readonly compliance = {
        getSoc2Evidence: async (params?: { timeframe?: string; format?: string }) => {
            try {
                const response = await this.api.get('/functions/v1/soc2-evidence-collector', { params });
                return response.data;
            } catch (error) {
                throw this.handleError(error);
            }
        },
    };

    private handleError(error: any): LicenseFlowError {
        if (error instanceof LicenseFlowError) return error;
        if (axios.isAxiosError(error)) {
            const status = error.response?.status;
            const data = error.response?.data;
            const message = data?.message || data?.error || error.message;

            if (status === 429) {
                return new RateLimitError(message);
            }
            if (status === 400 || status === 404) {
                return new InvalidLicenseError(message);
            }
            if (!status || status >= 500) {
                return new NetworkError(message);
            }
            return new LicenseFlowError(message, 'API_ERROR', status);
        }

        return new LicenseFlowError(error.message || 'Unknown error');
    }
}

export { AuditLogger, maskLicense, formatAuditLine } from './auditLog.js';
export type { AuditLogOptions, AuditEvent } from './auditLog.js';
