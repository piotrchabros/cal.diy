import { APIError } from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaMessage,
  MessageCreateParamsNonStreaming as BetaMessageCreateParamsNonStreaming,
  BetaMessageParam,
  BetaMessageStreamParams,
  BetaToolResultBlockParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ISimpleLogger } from "@calcom/features/di/shared/services/logger.service";
import { z } from "zod";
import type {
  IMeetingAgent,
  MeetingAgentActions,
  MeetingAgentRequest,
  MeetingAgentRunResult,
} from "./IMeetingAgent";
import {
  type BrowserToolOutcome,
  BrowserUrlProvenanceGuard,
  executeBrowserTool,
  isBrowserToolName,
  MEETING_AGENT_BROWSER_TOOLS,
  MEETING_AGENT_BROWSER_VISION_TOOL,
} from "./meetingAgentBrowserTools";
import {
  buildMeetingAgentSystemPrompt,
  buildMeetingAgentUserPrompt,
  MEETING_AGENT_CLIENT_TOOLS,
  MEETING_AGENT_SERVER_TOOLS,
} from "./meetingAgentPrompt";

export type AnthropicAgentMessagesClient = {
  beta: {
    messages: {
      create(params: BetaMessageCreateParamsNonStreaming): Promise<BetaMessage>;
      stream?: <Params extends BetaMessageStreamParams>(
        body: Params
      ) => AsyncIterable<unknown> & { finalMessage: () => Promise<unknown> };
    };
  };
};

export interface IClaudeMeetingAgentDeps {
  client: AnthropicAgentMessagesClient;
  model: string;
  fastModel?: string;
  streamingEnabled?: boolean;
  logger: ISimpleLogger;
  browserVision?: boolean;
  now?: () => number;
}

// Fast-path heuristic: short, no URLs, no share/browser/web-lookup intent.
// Such commands are answered by Haiku in one call instead of Opus with tools.
// Conservative on purpose: bare "pokaż / show" stays fast, only explicit page/
// screenshare/web-lookup intent goes slow.
const FAST_PATH_MAX_CHARS = 220;
const FAST_PATH_BLOCK_PATTERN =
  /https?:\/\/|www\.|udostępnij|udostepnij|pokaż stronę|pokaz strone|otwórz stronę|otworz strone|screenshare|screen[_ -]?share|share[_ -]?screen|browser|wyszukaj|poszukaj|sprawdź w sieci|sprawdz w sieci|najświeższe|najswiezsze|aktualne|pogod|weather|forecast|temperature|temperatura|news|latest|\bsearch\b|\bfetch\b|lookup|kurs|cena|cen[ay]\b/i;

export function isSimpleMeetingCommand(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.length === 0 || trimmed.length > FAST_PATH_MAX_CHARS) return false;
  return !FAST_PATH_BLOCK_PATTERN.test(trimmed);
}

const SENTENCE_END_PATTERN = /[.!?…]\s/;
const MIN_FIRST_CHUNK_CHARS = 30;

export function findFirstCompleteSentence(text: string): string | null {
  const match = SENTENCE_END_PATTERN.exec(text);
  if (!match || match.index + 1 < MIN_FIRST_CHUNK_CHARS) return null;
  return text.slice(0, match.index + 1).trim();
}

// Each call may include server-side web search/fetch, so the cap bounds both latency and cost per command.
export const MEETING_AGENT_MAX_ITERATIONS = 6;
export const MEETING_AGENT_MAX_OUTPUT_TOKENS = 2048;
// Driving a page takes a call per step, so browser mode gets more iterations but a wall-clock cap keeps the meeting from waiting too long.
export const MEETING_AGENT_BROWSER_MAX_ITERATIONS = 12;
export const MEETING_AGENT_BROWSER_TIME_BUDGET_MS = 120_000;

const MAX_SHARE_URL_LENGTH = 2048;

const sendChatMessageInputSchema = z.object({ text: z.string().trim().min(1) });

const shareScreenInputSchema = z.object({
  url: z
    .string()
    .max(MAX_SHARE_URL_LENGTH)
    .refine((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
});

const stopScreenShareInputSchema = z.object({});

const CLASSIC_TO_BROWSER_TOOL: Record<string, string> = {
  share_screen: "browser_open",
  stop_screen_share: "browser_close",
};

function joinText(content: BetaContentBlock[]): string {
  let text = "";
  for (const block of content) {
    if (block.type === "text") text += block.text;
  }
  return text.trim();
}

export class ClaudeMeetingAgent implements IMeetingAgent {
  constructor(private readonly deps: IClaudeMeetingAgentDeps) {}

  async run(request: MeetingAgentRequest, actions: MeetingAgentActions): Promise<MeetingAgentRunResult> {
    // Fast path first (only when a distinct fast model is configured, so unit
    // tests and callers without fastModel keep the legacy full-loop behavior):
    // simple questions go to Haiku with streaming + early first-sentence flush,
    // saving ~2-4s vs Opus with full tools. Falls back to the full loop when
    // the command needs tools/browser or streaming fails.
    if (!actions.browser && this.deps.fastModel && isSimpleMeetingCommand(request.command)) {
      try {
        const fastResult = await this.runFastPath(request, actions);
        if (fastResult) return fastResult;
      } catch {
        // Fall through to the full loop below.
      }
    }

    let iterations = 0;
    let chatMessagesSent = 0;
    const browser = actions.browser ?? null;
    const guard = browser ? new BrowserUrlProvenanceGuard(request) : null;
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const maxIterations = browser ? MEETING_AGENT_BROWSER_MAX_ITERATIONS : MEETING_AGENT_MAX_ITERATIONS;
    const tools = browser
      ? [
          ...MEETING_AGENT_CLIENT_TOOLS.filter((tool) => tool.name === "send_chat_message"),
          ...MEETING_AGENT_BROWSER_TOOLS,
          ...(this.deps.browserVision ? [MEETING_AGENT_BROWSER_VISION_TOOL] : []),
          ...MEETING_AGENT_SERVER_TOOLS,
        ]
      : [...MEETING_AGENT_CLIENT_TOOLS, ...MEETING_AGENT_SERVER_TOOLS];

    const executeTool = async (name: string, input: unknown): Promise<BrowserToolOutcome> => {
      try {
        if (name === "send_chat_message") {
          const parsed = sendChatMessageInputSchema.safeParse(input);
          if (!parsed.success)
            return { ok: false, content: "Invalid input: text must be a non-empty string." };
          await actions.sendChatMessage(parsed.data.text);
          chatMessagesSent += 1;
          return { ok: true, content: "Message sent." };
        }
        if (browser && guard) {
          // The classic share tools are not offered in browser mode, but a model that still calls them gets the browser equivalent.
          const browserToolName = CLASSIC_TO_BROWSER_TOOL[name] ?? name;
          if (!isBrowserToolName(browserToolName)) return { ok: false, content: "Unknown tool." };
          return await executeBrowserTool(browserToolName, input, browser, guard, {
            vision: this.deps.browserVision,
          });
        }
        if (name === "share_screen") {
          const parsed = shareScreenInputSchema.safeParse(input);
          if (!parsed.success) return { ok: false, content: "Invalid input: url must be an https URL." };
          await actions.startScreenshare(parsed.data.url);
          return { ok: true, content: "Screen share started." };
        }
        if (name === "stop_screen_share") {
          const parsed = stopScreenShareInputSchema.safeParse(input);
          if (!parsed.success) return { ok: false, content: "Invalid input." };
          await actions.stopScreenshare();
          return { ok: true, content: "Screen share stopped." };
        }
        return { ok: false, content: "Unknown tool." };
      } catch {
        // The exception text may contain provider internals, so the model only learns that the action failed.
        return { ok: false, content: "The action failed." };
      }
    };

    try {
      const system = buildMeetingAgentSystemPrompt({ browser: browser !== null });
      const messages: BetaMessageParam[] = [{ role: "user", content: buildMeetingAgentUserPrompt(request) }];

      while (iterations < maxIterations) {
        if (browser && now() - startedAt >= MEETING_AGENT_BROWSER_TIME_BUDGET_MS) break;
        iterations += 1;
        const response = await this.deps.client.beta.messages.create({
          model: this.deps.model,
          max_tokens: MEETING_AGENT_MAX_OUTPUT_TOKENS,
          system,
          tools,
          tool_choice: { type: "auto" },
          output_config: { effort: "low" },
          messages,
          // Lets the API retry on its default substitute model when the requested model declines, instead of failing the command.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        });

        // Server tool blocks must be passed back exactly as received for pause_turn and follow-up turns.
        messages.push({ role: "assistant", content: response.content });
        guard?.recordServerToolResults(response.content);

        if (response.stop_reason === "refusal") {
          return { outcome: "REFUSED", iterations, chatMessagesSent };
        }
        if (response.stop_reason === "pause_turn") continue;

        if (response.stop_reason === "tool_use") {
          const toolResults: BetaToolResultBlockParam[] = [];
          for (const block of response.content) {
            if (block.type !== "tool_use") continue;
            const outcome = await executeTool(block.name, block.input);
            toolResults.push({
              type: "tool_result",
              tool_use_id: block.id,
              content: outcome.content,
              ...(outcome.ok ? {} : { is_error: true }),
            });
          }
          messages.push({ role: "user", content: toolResults });
          continue;
        }

        const text = joinText(response.content);
        if (chatMessagesSent === 0 && text.length > 0) {
          await actions.sendChatMessage(text);
          chatMessagesSent += 1;
        }
        return { outcome: "COMPLETED", iterations, chatMessagesSent };
      }

      return { outcome: "LOOP_LIMIT", iterations, chatMessagesSent };
    } catch (error) {
      this.deps.logger.error("Meeting agent run failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        status: error instanceof APIError ? error.status : undefined,
      });
      return { outcome: "FAILED", iterations, chatMessagesSent };
    }
  }

  private async runFastPath(
    request: MeetingAgentRequest,
    actions: MeetingAgentActions
  ): Promise<MeetingAgentRunResult | null> {
    const fastModel = this.deps.fastModel ?? this.deps.model;
    const system = `${buildMeetingAgentSystemPrompt({ browser: false })}\nFast mode: answer directly with one send_chat_message call. No web search, no other tools.`;
    const messages: BetaMessageParam[] = [{ role: "user", content: buildMeetingAgentUserPrompt(request) }];
    const tools = MEETING_AGENT_CLIENT_TOOLS.filter((tool) => tool.name === "send_chat_message");
    const baseParams: BetaMessageStreamParams = {
      model: fastModel,
      max_tokens: 512,
      system,
      tools,
      tool_choice: { type: "auto" },
      output_config: { effort: "low" },
      messages,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    };

    // Streaming: flush the first complete sentence early so chat + TTS start
    // while the rest is still generating. Falls back to non-streaming below.
    const streamFn = this.deps.client.beta.messages.stream;
    if (this.deps.streamingEnabled !== false && typeof streamFn === "function") {
      try {
        const streamed = await this.runFastStreaming(baseParams, actions);
        if (streamed) return streamed;
      } catch {
        // Fall through to non-streaming fast call.
      }
    }

    const response = await this.deps.client.beta.messages.create(
      baseParams as BetaMessageCreateParamsNonStreaming
    );
    if (response.stop_reason === "refusal") return { outcome: "REFUSED", iterations: 1, chatMessagesSent: 0 };
    if (response.stop_reason !== "tool_use" && response.stop_reason !== "end_turn") return null;

    let chatMessagesSent = 0;
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "send_chat_message") {
        if (block.type === "tool_use") return null;
        continue;
      }
      const parsed = sendChatMessageInputSchema.safeParse(block.input);
      if (!parsed.success) return null;
      await actions.sendChatMessage(parsed.data.text);
      chatMessagesSent += 1;
    }
    if (chatMessagesSent === 0) {
      const text = joinText(response.content);
      if (!text) return null;
      await actions.sendChatMessage(text);
      chatMessagesSent = 1;
    }
    return { outcome: "COMPLETED", iterations: 1, chatMessagesSent };
  }

  private async runFastStreaming(
    baseParams: BetaMessageStreamParams,
    actions: MeetingAgentActions
  ): Promise<MeetingAgentRunResult | null> {
    const streamFn = this.deps.client.beta.messages.stream;
    if (typeof streamFn !== "function") return null;
    const stream = streamFn(baseParams);

    let streamedText = "";
    let earlyFlushed = "";
    let sawToolUse = false;
    for await (const rawEvent of stream) {
      const event = rawEvent as {
        type?: string;
        content_block?: { type?: string };
        delta?: { type?: string; text?: string };
      };
      if (event.type === "content_block_start") {
        // A tool_use block means this is not a plain answer; let finalMessage decide.
        if (event.content_block?.type === "tool_use") sawToolUse = true;
      }
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
        streamedText += event.delta.text ?? "";
        if (!sawToolUse && !earlyFlushed) {
          const first = findFirstCompleteSentence(streamedText);
          if (first) {
            earlyFlushed = first;
            await actions.sendChatMessage(first);
          }
        }
      }
    }
    const finalMessage = (await stream.finalMessage()) as BetaMessage;
    if (finalMessage.stop_reason === "refusal")
      return { outcome: "REFUSED", iterations: 1, chatMessagesSent: earlyFlushed ? 1 : 0 };

    let chatMessagesSent = earlyFlushed ? 1 : 0;
    const toolTexts: string[] = [];
    for (const block of finalMessage.content) {
      if (block.type === "tool_use") {
        if (block.name !== "send_chat_message") return null;
        const parsed = sendChatMessageInputSchema.safeParse(block.input);
        if (!parsed.success) return null;
        toolTexts.push(parsed.data.text);
      }
    }
    if (toolTexts.length > 0) {
      const full = toolTexts.join("\n").trim();
      if (earlyFlushed && full.startsWith(earlyFlushed)) {
        const rest = full.slice(earlyFlushed.length).trim();
        if (rest) {
          await actions.sendChatMessage(rest);
          chatMessagesSent += 1;
        }
      } else if (!earlyFlushed && full) {
        await actions.sendChatMessage(full);
        chatMessagesSent += 1;
      } else if (!earlyFlushed) {
        return null;
      }
      return { outcome: "COMPLETED", iterations: 1, chatMessagesSent };
    }

    const text = joinText(finalMessage.content);
    if (!text) return earlyFlushed ? { outcome: "COMPLETED", iterations: 1, chatMessagesSent } : null;
    if (earlyFlushed && text.startsWith(earlyFlushed)) {
      const rest = text.slice(earlyFlushed.length).trim();
      if (rest) {
        await actions.sendChatMessage(rest);
        chatMessagesSent += 1;
      }
    } else if (!earlyFlushed) {
      await actions.sendChatMessage(text);
      chatMessagesSent = 1;
    }
    return { outcome: "COMPLETED", iterations: 1, chatMessagesSent };
  }
}
