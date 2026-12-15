import { AccessScope } from "@calcom/prisma/enums";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpCaller, McpContext, McpUser } from "../context/createMcpContext";
import { createCalMcpServer } from "../server/createCalMcpServer";

export const TEST_USER: McpUser = {
  id: 7,
  uuid: "user-uuid",
  username: "ada",
  name: "Ada Lovelace",
  email: "ada@example.com",
  timeZone: "Europe/Warsaw",
  locale: "en",
};

export const ALL_SCOPES: AccessScope[] = Object.values(AccessScope);

// Tests fake only the procedures a tool calls; the cast keeps the rest of the tRPC caller out of them.
export function fakeCaller(procedures: Record<string, unknown>): McpCaller {
  return { viewer: procedures } as unknown as McpCaller;
}

export async function connectTestClient(params: {
  caller: McpCaller;
  scopes?: AccessScope[];
}): Promise<Client> {
  const context: McpContext = {
    user: TEST_USER,
    scopes: new Set(params.scopes ?? ALL_SCOPES),
    caller: params.caller,
  };
  const server = createCalMcpServer(context);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ isError: boolean; text: string; json: () => unknown }> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const first = result.content[0];
  const text = first?.type === "text" ? first.text : "";
  return { isError: Boolean(result.isError), text, json: () => JSON.parse(text) };
}
