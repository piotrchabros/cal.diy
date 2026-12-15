import { createHash } from "node:crypto";
import { getMcpResourceUrl } from "@calcom/features/oauth/lib/mcpResource";
import { MCP_DEFAULT_SCOPES } from "@calcom/features/oauth/lib/scopes";
import type { AccessCodeRepository } from "@calcom/features/oauth/repositories/AccessCodeRepository";
import type { OAuthClientRepository } from "@calcom/features/oauth/repositories/OAuthClientRepository";
import { ErrorWithCode } from "@calcom/lib/errors";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OAuthService } from "./OAuthService";

const SECRET = "test-encryption-key-of-32-chars!";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CODE_VERIFIER = "a-code-verifier-that-is-long-enough-for-pkce-0123456789";
const CODE_CHALLENGE = createHash("sha256").update(CODE_VERIFIER).digest("base64url");

type StoredClient = {
  clientId: string;
  redirectUri: string;
  redirectUris: string[];
  isDynamicallyRegistered: boolean;
  clientType: "PUBLIC" | "CONFIDENTIAL";
  clientSecret: string | null;
  status: "APPROVED" | "PENDING" | "REJECTED";
  userId: number | null;
  name: string;
  logo: string | null;
  isTrusted: boolean;
};

type StoredCode = {
  code: string;
  clientId: string;
  userId?: number;
  scopes: string[];
  codeChallenge?: string;
  codeChallengeMethod?: string;
};

function createService() {
  const clients = new Map<string, StoredClient>();
  const codes: StoredCode[] = [];

  const oAuthClientRepository = {
    findByClientId: vi.fn(async (clientId: string) => clients.get(clientId) ?? null),
    findByClientIdWithSecret: vi.fn(async (clientId: string) => clients.get(clientId) ?? null),
    create: vi.fn(
      async (data: {
        name: string;
        redirectUri: string;
        redirectUris?: string[];
        isDynamicallyRegistered?: boolean;
      }) => {
        const client: StoredClient = {
          clientId: `client-${clients.size + 1}`,
          redirectUri: data.redirectUri,
          redirectUris: data.redirectUris ?? [],
          isDynamicallyRegistered: data.isDynamicallyRegistered ?? false,
          clientType: "PUBLIC",
          clientSecret: null,
          status: "APPROVED",
          userId: null,
          name: data.name,
          logo: null,
          isTrusted: false,
        };
        clients.set(client.clientId, client);
        return { ...client, createdAt: new Date("2026-12-15T10:00:00Z") };
      }
    ),
  };

  const accessCodeRepository = {
    create: vi.fn(async (input: StoredCode) => {
      codes.push(input);
    }),
    findValidCode: vi.fn(async (code: string, clientId: string) => {
      const found = codes.find((entry) => entry.code === code && entry.clientId === clientId);
      if (!found) return null;
      return {
        userId: found.userId ?? null,
        teamId: null,
        scopes: found.scopes,
        codeChallenge: found.codeChallenge ?? null,
        codeChallengeMethod: found.codeChallengeMethod ?? null,
      };
    }),
    deleteExpiredAndUsedCodes: vi.fn(async () => undefined),
  };

  const service = new OAuthService({
    oAuthClientRepository: oAuthClientRepository as unknown as OAuthClientRepository,
    accessCodeRepository: accessCodeRepository as unknown as AccessCodeRepository,
  });

  return { service, clients, codes, oAuthClientRepository };
}

async function authorizeAndExchange(
  service: OAuthService,
  clientId: string,
  options: { scopes?: string[]; resource?: string } = {}
) {
  const { authorizationCode } = await service.generateAuthorizationCode(
    clientId,
    7,
    CLAUDE_CALLBACK,
    options.scopes ?? [],
    "state",
    undefined,
    CODE_CHALLENGE,
    "S256"
  );
  return service.exchangeCodeForTokens(
    clientId,
    authorizationCode,
    undefined,
    CLAUDE_CALLBACK,
    CODE_VERIFIER,
    options.resource
  );
}

describe("OAuthService for MCP clients", () => {
  beforeEach(() => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("registerDynamicClient", () => {
    it("registers an approved public client that is never trusted", async () => {
      const { service, clients, oAuthClientRepository } = createService();

      const registration = await service.registerDynamicClient({
        clientName: "  Claude  ",
        redirectUris: [CLAUDE_CALLBACK, CLAUDE_CALLBACK],
      });

      expect(registration).toEqual({
        clientId: "client-1",
        clientName: "Claude",
        redirectUris: [CLAUDE_CALLBACK],
        clientIdIssuedAt: 1797328800,
      });
      expect(oAuthClientRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ enablePkce: true, status: "APPROVED", isDynamicallyRegistered: true })
      );
      expect(clients.get("client-1")?.isTrusted).toBe(false);
    });

    it("names a client that sent no name", async () => {
      const { service } = createService();
      const registration = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });
      expect(registration.clientName).toBe("MCP client");
    });

    it("refuses a redirect URI outside the allowlist", async () => {
      const { service, oAuthClientRepository } = createService();

      await expect(
        service.registerDynamicClient({ clientName: "Claude", redirectUris: ["https://evil.example.com/cb"] })
      ).rejects.toThrow("invalid_redirect_uri");
      expect(oAuthClientRepository.create).not.toHaveBeenCalled();
    });

    it("refuses an empty or oversized redirect URI list", async () => {
      const { service } = createService();
      await expect(service.registerDynamicClient({ redirectUris: [] })).rejects.toThrow(ErrorWithCode);
      const sixLoopbacks = [1, 2, 3, 4, 5, 6].map((port) => `http://localhost:${port}/callback`);
      await expect(service.registerDynamicClient({ redirectUris: sixLoopbacks })).rejects.toThrow(
        "invalid_redirect_uri"
      );
    });
  });

  describe("authorization", () => {
    it("accepts every registered redirect URI and returns the one in use", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({
        redirectUris: [CLAUDE_CALLBACK, "http://localhost:4000/callback"],
      });

      const client = await service.getClientForAuthorization(clientId, "http://localhost:4000/callback", 7);

      expect(client.redirectUri).toBe("http://localhost:4000/callback");
      expect(client.isDynamicallyRegistered).toBe(true);
      await expect(
        service.getClientForAuthorization(clientId, "http://localhost:4001/callback", 7)
      ).rejects.toThrow("invalid_request");
    });

    it("grants every MCP scope when a dynamically registered client asks for none", async () => {
      const { service, codes } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });

      const tokens = await authorizeAndExchange(service, clientId);

      expect(codes[0].scopes).toEqual([...MCP_DEFAULT_SCOPES]);
      expect(tokens.scope).toBe(MCP_DEFAULT_SCOPES.join(" "));
    });

    it("refuses unknown scopes", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });

      await expect(
        authorizeAndExchange(service, clientId, { scopes: ["READ_BOOKING", "ADMIN"] })
      ).rejects.toThrow("invalid_scope");
    });
  });

  describe("audience-bound tokens", () => {
    it("binds the tokens of a dynamically registered client to the MCP server", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });

      const tokens = await authorizeAndExchange(service, clientId, { scopes: ["READ_NOTETAKER"] });

      const verified = service.verifyAccessToken(tokens.accessToken, { audience: getMcpResourceUrl() });
      expect(verified).toEqual({ userId: 7, teamId: null, scopes: ["READ_NOTETAKER"], clientId });
      expect(
        service.verifyAccessToken(tokens.accessToken, { audience: "https://elsewhere.example.com" })
      ).toBe(null);
    });

    it("refuses a resource other than the MCP server", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });

      await expect(
        authorizeAndExchange(service, clientId, { resource: "https://elsewhere.example.com/api" })
      ).rejects.toThrow("invalid_target");
    });

    it("accepts the MCP resource with a trailing slash", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });

      const tokens = await authorizeAndExchange(service, clientId, { resource: `${getMcpResourceUrl()}/` });

      expect(service.verifyAccessToken(tokens.accessToken, { audience: getMcpResourceUrl() })).not.toBeNull();
    });

    it("keeps the audience when the token is refreshed", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });
      const tokens = await authorizeAndExchange(service, clientId, { scopes: ["READ_BOOKING"] });

      const refreshed = await service.refreshAccessToken(clientId, tokens.refreshToken);

      expect(service.verifyAccessToken(refreshed.accessToken, { audience: getMcpResourceUrl() })).toEqual(
        expect.objectContaining({ userId: 7, scopes: ["READ_BOOKING"] })
      );
    });

    it("does not accept a refresh token as an access token", async () => {
      const { service } = createService();
      const { clientId } = await service.registerDynamicClient({ redirectUris: [CLAUDE_CALLBACK] });
      const tokens = await authorizeAndExchange(service, clientId);

      expect(service.verifyAccessToken(tokens.refreshToken, { audience: getMcpResourceUrl() })).toBeNull();
    });

    it("does not accept a token without an audience", () => {
      const { service } = createService();
      const unbound = jwt.sign(
        { userId: 7, scope: ["READ_BOOKING"], token_type: "Access Token", clientId: "legacy" },
        SECRET
      );

      expect(service.verifyAccessToken(unbound, { audience: getMcpResourceUrl() })).toBeNull();
    });
  });
});
