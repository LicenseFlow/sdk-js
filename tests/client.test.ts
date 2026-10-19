import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { LicenseFlowClient, RateLimitError, InvalidLicenseError } from '../src/index.ts';

const server = setupServer(
    http.post('https://api.test/functions/v1/activate-license', () => {
        return HttpResponse.json({ success: true, message: 'Activated', proof: 'dummy-jwt' });
    }),
    http.post('https://api.test/functions/v1/verify-license', () => {
        return HttpResponse.json({ valid: true, status: 'active' });
    })
);

beforeAll(() => server.listen());
afterEach(() => {
    server.resetHandlers();
});
afterAll(() => server.close());

describe('LicenseFlowClient', () => {
    const client = new LicenseFlowClient({
        baseUrl: 'https://api.test',
        apiKey: 'test-key',
        jwtSecret: 'test-secret',
        retries: 0
    });

    afterEach(() => {
        client.clearCache();
    });

    it('should activate a license and auto-generate fingerprint', async () => {
        const res = await client.activate({
            license_key: 'TEST-KEY'
            // device_id omitted to test auto-generation
        });
        expect(res.success).toBe(true);
        expect(res.proof).toBe('dummy-jwt');
    });

    it('should verify a license and use cache', async () => {
        const res1 = await client.verify({
            license_key: 'TEST-KEY'
        });
        expect(res1.valid).toBe(true);

        // Second call should come from cache (server would be called once)
        const res2 = await client.verify({
            license_key: 'TEST-KEY'
        });
        expect(res2.valid).toBe(true);
        expect(res2.cached).toBe(true);
    });

    it('should deactivate a license', async () => {
        server.use(
            http.post('https://api.test/functions/v1/deactivate-license', () => {
                return HttpResponse.json({ success: true, message: 'Deactivated' });
            })
        );

        const res = await client.deactivate({ license_key: 'TEST-KEY' });
        expect(res.success).toBe(true);
    });

    it('should throw RateLimitError on 429', async () => {
        server.use(
            http.post('https://api.test/functions/v1/verify-license', () => {
                return new HttpResponse(JSON.stringify({ message: 'Too many requests' }), { status: 429 });
            })
        );

        await expect(client.verify({ license_key: 'TEST-KEY' }))
            .rejects.toThrow(RateLimitError);
    });

    it('should throw InvalidLicenseError on 400', async () => {
        server.use(
            http.post('https://api.test/functions/v1/verify-license', () => {
                return new HttpResponse(JSON.stringify({ message: 'Invalid license' }), { status: 400 });
            })
        );

        await expect(client.verify({ license_key: 'TEST-KEY' }))
            .rejects.toThrow(InvalidLicenseError);
    });

    it('should execute tool via mcp-gateway when allowed', async () => {
        server.use(
            http.post('https://api.test/functions/v1/mcp-gateway', () => {
                return HttpResponse.json({
                    jsonrpc: '2.0',
                    id: '1',
                    result: {
                        content: [{ type: 'text', text: 'Queried 5 records' }],
                        isError: false,
                    },
                });
            })
        );

        const res = await client.executeTool({
            tool: 'query_records',
            arguments: { table: 'users' },
            agentId: 'agent_007',
        });

        expect(res.allowed).toBe(true);
        expect(res.status).toBe('executed');
        expect(res.result).toEqual([{ type: 'text', text: 'Queried 5 records' }]);
    });

    it('should intercept and block tool when policy denies', async () => {
        server.use(
            http.post('https://api.test/functions/v1/mcp-gateway', () => {
                return HttpResponse.json({
                    jsonrpc: '2.0',
                    id: '1',
                    error: {
                        code: 40301,
                        message: 'Policy evaluation denied execution: production delete forbidden',
                        data: { decision: 'DENY', reason: 'production delete forbidden' },
                    },
                });
            })
        );

        const res = await client.executeTool({
            tool: 'drop_database',
            arguments: { db: 'prod' },
            agentId: 'agent_007',
        });

        expect(res.allowed).toBe(false);
        expect(res.decision).toBe('DENY');
        expect(res.status).toBe('denied');
        expect(res.error).toContain('denied execution');
    });

    it('should intercept tool call and require approval ticket', async () => {
        server.use(
            http.post('https://api.test/functions/v1/mcp-gateway', () => {
                return HttpResponse.json({
                    jsonrpc: '2.0',
                    id: '1',
                    error: {
                        code: 20201,
                        message: 'Tool execution intercepted: pending human approval',
                        data: { decision: 'REQUIRE_APPROVAL', approval_request_id: 'appr_req_999' },
                    },
                });
            })
        );

        const res = await client.executeTool({
            tool: 'transfer_funds',
            arguments: { amount: 10000 },
        });

        expect(res.allowed).toBe(false);
        expect(res.decision).toBe('REQUIRE_APPROVAL');
        expect(res.status).toBe('pending_approval');
        expect(res.approvalRequestId).toBe('appr_req_999');
    });

    it('should filter tool discovery in listTools', async () => {
        server.use(
            http.post('https://api.test/functions/v1/mcp-gateway', () => {
                return HttpResponse.json({
                    jsonrpc: '2.0',
                    id: '1',
                    result: {
                        tools: [
                            { name: 'read_doc', description: 'Read document' },
                        ],
                    },
                });
            })
        );

        const res = await client.listTools({ agentId: 'agent_007' });
        expect(res.tools).toHaveLength(1);
        expect(res.tools[0].name).toBe('read_doc');
    });

    it('should wrap local tool and enforce runtime policies via wrapTool', async () => {
        // Mock authorize endpoint
        server.use(
            http.post('https://api.test/functions/v1/authorize', async ({ request }) => {
                const body: any = await request.json();
                if (body.resource === 'tool:dangerous_tool') {
                    return HttpResponse.json({
                        allowed: false,
                        decision: 'DENY',
                        code: 'POLICY_DENIED',
                        reason: 'Dangerous tool forbidden in this environment',
                    });
                }
                return HttpResponse.json({
                    allowed: true,
                    decision: 'ALLOW',
                    code: 'PERMITTED',
                    reason: 'Allowed',
                });
            })
        );

        let executionCount = 0;
        const myTool = client.wrapTool('dangerous_tool', async (args: { action: string }) => {
            executionCount++;
            return `Executed ${args.action}`;
        });

        // Calling wrapped dangerous tool must throw and NEVER run executionCount
        await expect(myTool({ action: 'format_drive' })).rejects.toThrow('Dangerous tool forbidden');
        expect(executionCount).toBe(0);

        // Safe tool allows execution
        const safeTool = client.wrapTool('safe_tool', async (args: { query: string }) => {
            executionCount++;
            return `Result for ${args.query}`;
        });

        const output = await safeTool({ query: 'hello' });
        expect(output).toBe('Result for hello');
        expect(executionCount).toBe(1);
    });

    it('should instantly block authorize and executeTool via local kill switch without network call', async () => {
        client.tripKillSwitchLocal({ subject: 'rogue_agent', license: 'REVOKED_LIC', tool: 'format_drive' });

        expect(client.isRevoked('rogue_agent')).toBe(true);
        expect(client.isRevoked(undefined, 'REVOKED_LIC')).toBe(true);
        expect(client.isRevoked(undefined, undefined, 'format_drive')).toBe(true);
        expect(client.isRevoked('safe_agent')).toBe(false);

        // Pre-flight authorize test
        const authDecision = await client.authorize({
            subject: 'rogue_agent',
            resource: 'model:gpt-4o',
        });
        expect(authDecision.allowed).toBe(false);
        expect(authDecision.decision).toBe('DENY');
        expect(authDecision.code).toBe('EMERGENCY_REVOKED');

        // Pre-flight executeTool test
        const toolRes = await client.executeTool({
            tool: 'format_drive',
            arguments: {},
        });
        expect(toolRes.allowed).toBe(false);
        expect(toolRes.decision).toBe('DENY');
        expect(toolRes.isError).toBe(true);

        // Reset target
        client.resetKillSwitchLocal('rogue_agent');
        expect(client.isRevoked('rogue_agent')).toBe(false);
        // Others still revoked
        expect(client.isRevoked(undefined, 'REVOKED_LIC')).toBe(true);

        // Global reset
        client.resetKillSwitchLocal();
        expect(client.isRevoked(undefined, 'REVOKED_LIC')).toBe(false);
    });

    it('should protect agent swarm loop and throw EMERGENCY_REVOKED when kill switch trips', async () => {
        let loopIterations = 0;
        const runSwarm = async () => {
            loopIterations++;
            return 'Swarm step complete';
        };

        const guardedSwarm = client.protectAgentSwarm(runSwarm, { subject: 'swarm_alpha' });

        // Normal execution
        const res = await guardedSwarm();
        expect(res).toBe('Swarm step complete');
        expect(loopIterations).toBe(1);

        // Trip emergency kill switch for swarm
        client.tripKillSwitchLocal({ subject: 'swarm_alpha' });

        // Next execution must throw PolicyDeniedError with EMERGENCY_REVOKED code
        try {
            await guardedSwarm();
            expect.unreachable('Should have thrown PolicyDeniedError');
        } catch (err: any) {
            expect(err.name).toBe('PolicyDeniedError');
            expect(err.code).toBe('EMERGENCY_REVOKED');
            expect(err.message).toContain('halted by active emergency kill switch');
        }
        expect(loopIterations).toBe(1); // Didn't increment
    });

    it('should sync revocations and reconcile snapshot', async () => {
        server.use(
            http.get('https://api.test/functions/v1/v1-stream-revocations', () => {
                return HttpResponse.json({
                    snapshot: true,
                    events: [
                        { type: 'subject', identifier: 'compromised_bot', reason: 'Leaked API token' },
                        { type: 'license', identifier: 'LIC_PIRATED_01', reason: 'Chargeback' },
                    ],
                });
            })
        );

        let receivedEvent: any = null;
        await client.syncRevocations({
            onRevocation: (ev) => { receivedEvent = ev; },
        });

        expect(client.isRevoked('compromised_bot')).toBe(true);
        expect(client.isRevoked(undefined, 'LIC_PIRATED_01')).toBe(true);
        expect(receivedEvent).not.toBeNull();

        // Server clears compromised_bot, keeping only LIC_PIRATED_01
        server.use(
            http.get('https://api.test/functions/v1/v1-stream-revocations', () => {
                return HttpResponse.json({
                    snapshot: true,
                    events: [
                        { type: 'license', identifier: 'LIC_PIRATED_01', reason: 'Chargeback' },
                    ],
                });
            })
        );

        let restoredTarget: any = null;
        await client.syncRevocations({
            onRestore: (t) => { restoredTarget = t; },
        });

        // Reconciled: compromised_bot un-revoked
        expect(client.isRevoked('compromised_bot')).toBe(false);
        expect(client.isRevoked(undefined, 'LIC_PIRATED_01')).toBe(true);
        expect(restoredTarget).toEqual({ type: 'subject', identifier: 'compromised_bot' });
    });
});
