import { ErrorWithCode } from "@calcom/lib/errors";
import { HttpError } from "@calcom/lib/http-error";
import logger from "@calcom/lib/logger";
import type { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { McpContext } from "../context/createMcpContext";

const log = logger.getSubLogger({ prefix: ["mcp-tool"] });

export type ScopedToolDefinition<Shape extends z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  // The tool is only offered to a client whose token was granted this scope.
  scope: AccessScope;
  inputSchema: Shape;
  annotations?: ToolAnnotations;
};

export function toolResult(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

export function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

// Errors the app raises on purpose carry a message meant for the user (not found, forbidden,
// invalid input); anything else is logged and reported without its details.
function describeError(error: unknown): string | null {
  if (error instanceof TRPCError || error instanceof ErrorWithCode || error instanceof HttpError) {
    return error.message;
  }
  return null;
}

export function registerScopedTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  context: McpContext,
  definition: ScopedToolDefinition<Shape>,
  handler: (input: z.output<z.ZodObject<Shape>>) => Promise<unknown>
): void {
  if (!context.scopes.has(definition.scope)) return;

  const inputParser = z.object(definition.inputSchema);
  // The SDK types its shapes against the "zod/v3" declaration files, which TypeScript treats as
  // distinct from the "zod" ones the app imports, although both are the same zod 3 at runtime.
  // Arguments are parsed again below with the app's own schema, so the handler stays fully typed.
  const sdkInputShape = definition.inputSchema as unknown as ZodRawShapeCompat;

  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      inputSchema: sdkInputShape,
      annotations: definition.annotations,
    },
    async (args: Record<string, unknown>): Promise<CallToolResult> => {
      const parsed = inputParser.safeParse(args);
      if (!parsed.success) return toolError(`Invalid arguments: ${parsed.error.message}`);
      try {
        return toolResult(await handler(parsed.data));
      } catch (error) {
        const message = describeError(error);
        if (message) return toolError(message);
        log.error(`MCP tool ${definition.name} failed`, error instanceof Error ? error.name : "unknown");
        return toolError(`${definition.name} failed. Try again later.`);
      }
    }
  );
}
