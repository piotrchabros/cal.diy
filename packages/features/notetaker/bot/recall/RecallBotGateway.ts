import logger from "@calcom/lib/logger";
import type {
  NotetakerBotJoinRequest,
  NotetakerBotStateDto,
  NotetakerBotStopReason,
} from "@calcom/lib/notetaker/botContract";
import { MEETING_AGENT_NAME } from "../../agent/meetingAgentText";
import type {
  NotetakerAgentSpeechProvider,
  NotetakerConfig,
  NotetakerRecallRecordingPolicy,
} from "../../lib/config";
import {
  isNotetakerAgentBrowserUsable,
  isNotetakerAgentUsable,
  isNotetakerAgentVoiceUsable,
} from "../../lib/config";
import type {
  INotetakerBotGateway,
  NotetakerBotAvatar,
  NotetakerBotJoinOptions,
} from "../INotetakerBotGateway";
import { createNotetakerBotGatewayError } from "../INotetakerBotGateway";
import type { IRecallApiClient } from "./RecallApiClient";
import { getRecallApiErrorInfo } from "./RecallApiClient";
import { findRecallTerminalStatus, getRecallBotPhase, isRecallBotDone } from "./recallEventTranslation";
import type {
  RecallAutomaticAudioOutput,
  RecallBot,
  RecallBotVariant,
  RecallCreateBotRequest,
  RecallRealtimeEventName,
  RecallRecordingConfig,
} from "./recallSchemas";
import { RECALL_SESSION_METADATA_KEY } from "./recallSchemas";
import { RECALL_SILENT_MP3_BASE64 } from "./silentMp3";

const MAX_BOT_NAME_LENGTH = 100;
// Google Meet caps chat messages at 500 characters, the lowest of the supported platforms.
const MAX_CHAT_MESSAGE_LENGTH = 500;
// Recall rejects a join_at in the past, so a start this close to now could already be past once
// request latency and clock skew are counted. Omitting join_at makes Recall dispatch the bot immediately.
const IMMEDIATE_JOIN_MARGIN_MS = 60_000;
const MAX_REPORTED_FIELDS = 10;
const MAX_CREATE_BOT_FALLBACK_RETRIES = 5;

export const RECALL_REALTIME_ENDPOINT_PATH = "/api/notetaker/recall/realtime";

export const RECALL_WEB_4_CORE_VARIANT: RecallBotVariant = {
  zoom: "web_4_core",
  google_meet: "web_4_core",
  microsoft_teams: "web_4_core",
};

export type RecallMeetingAgentOptions = {
  realtimeUrl: string;
  speechProvider: NotetakerAgentSpeechProvider;
  voice: boolean;
  keyterms: boolean;
  variant?: RecallBotVariant | null;
};

export function getRecallMeetingAgentOptions(
  config: NotetakerConfig,
  webappUrl: string
): RecallMeetingAgentOptions | null {
  if (!isNotetakerAgentUsable(config)) return null;
  // Recall only delivers realtime events to a publicly reachable HTTPS endpoint.
  let parsed: URL;
  try {
    parsed = new URL(webappUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  return {
    realtimeUrl: new URL(RECALL_REALTIME_ENDPOINT_PATH, webappUrl).toString(),
    speechProvider: config.agent.speechProvider,
    voice: isNotetakerAgentVoiceUsable(config),
    keyterms: true,
    ...(isNotetakerAgentBrowserUsable(config) ? { variant: RECALL_WEB_4_CORE_VARIANT } : {}),
  };
}

export function buildRecallRecordingConfig(agent: RecallMeetingAgentOptions): RecallRecordingConfig {
  const realtimeEndpoint = (
    events: RecallRealtimeEventName[]
  ): RecallRecordingConfig["realtime_endpoints"] => [{ type: "webhook", url: agent.realtimeUrl, events }];
  // partial_data and speech_on let the agent stop a spoken reply as soon as a participant starts talking over it,
  // without waiting for the finalised transcript.
  const speechEvents: RecallRealtimeEventName[] = agent.voice
    ? [
        "participant_events.chat_message",
        "transcript.data",
        "transcript.partial_data",
        "participant_events.speech_on",
      ]
    : ["participant_events.chat_message", "transcript.data"];
  switch (agent.speechProvider) {
    case "DEEPGRAM":
      return {
        transcript: {
          provider: {
            deepgram_streaming: {
              model: "nova-3",
              language: "multi",
              mip_opt_out: true,
              // Without a keyterm prompt nova-3 spells the made-up bot name differently each time,
              // so the agent misses being addressed.
              ...(agent.keyterms ? { keyterm: [MEETING_AGENT_NAME] } : {}),
            },
          },
        },
        realtime_endpoints: realtimeEndpoint(speechEvents),
      };
    case "RECALLAI_EN":
      return {
        transcript: {
          provider: { recallai_streaming: { mode: "prioritize_low_latency", language_code: "en" } },
        },
        realtime_endpoints: realtimeEndpoint(speechEvents),
      };
    case "NONE":
      return { realtime_endpoints: realtimeEndpoint(["participant_events.chat_message"]) };
  }
}

type RecallStoragePolicy = Pick<NotetakerRecallRecordingPolicy, "retentionHours" | "video">;

// Empty when Recall should record and store by its account defaults.
export function buildRecallStorageConfig(policy: RecallStoragePolicy): RecallRecordingConfig {
  return {
    ...(policy.retentionHours === null
      ? {}
      : { retention: { type: "timed" as const, hours: policy.retentionHours } }),
    // The null skips the video file; the layout is what keeps cameras and shared screens from being captured at all.
    ...(policy.video
      ? {}
      : { video_mixed_mp4: null, audio_mixed_mp3: {}, video_mixed_layout: "audio_only" as const }),
  };
}

// Recall only accepts output_audio calls from a bot created with automatic_audio_output, so a short
// silent clip enables spoken replies without the bot making any sound on join.
export function buildRecallAutomaticAudioOutput(): RecallAutomaticAudioOutput {
  return { in_call_recording: { data: { kind: "mp3", b64_data: RECALL_SILENT_MP3_BASE64 } } };
}

export function buildRecallCreateBotRequest(
  input: NotetakerBotJoinRequest,
  now: Date,
  avatar?: NotetakerBotAvatar | null,
  agent?: RecallMeetingAgentOptions | null,
  recording?: RecallStoragePolicy | null
): RecallCreateBotRequest {
  const recordingConfig: RecallRecordingConfig = {
    ...(recording ? buildRecallStorageConfig(recording) : {}),
    ...(agent ? buildRecallRecordingConfig(agent) : {}),
  };
  const scheduledStartMs = new Date(input.scheduledStartAt).getTime();
  const isScheduledJoin = scheduledStartMs > now.getTime() + IMMEDIATE_JOIN_MARGIN_MS;
  return {
    meeting_url: input.meetingUrl,
    bot_name: input.displayName.slice(0, MAX_BOT_NAME_LENGTH),
    ...(isScheduledJoin ? { join_at: new Date(scheduledStartMs).toISOString() } : {}),
    ...(avatar
      ? {
          automatic_video_output: {
            in_call_recording: { kind: avatar.kind, b64_data: avatar.base64 },
            in_call_not_recording: { kind: avatar.kind, b64_data: avatar.base64 },
          },
        }
      : {}),
    ...(agent?.voice ? { automatic_audio_output: buildRecallAutomaticAudioOutput() } : {}),
    metadata: { [RECALL_SESSION_METADATA_KEY]: input.sessionId },
    chat: {
      on_bot_join: {
        send_to: "everyone",
        message: input.noticeMessage.slice(0, MAX_CHAT_MESSAGE_LENGTH),
        pin: true,
      },
    },
    automatic_leave: {
      waiting_room_timeout: input.limits.admissionTimeoutSeconds,
      noone_joined_timeout: input.limits.noShowTimeoutSeconds,
      // Recall rejects activate_after: 0 (minimum 1); omitting it stores null, which means no delay.
      everyone_left_timeout: { timeout: input.limits.aloneTimeoutSeconds },
      in_call_recording_timeout: input.limits.maxDurationSeconds,
    },
    ...(Object.keys(recordingConfig).length > 0 ? { recording_config: recordingConfig } : {}),
    ...(agent?.variant ? { variant: agent.variant } : {}),
  };
}

function hasNotJoined(bot: RecallBot): boolean {
  return bot.status_changes.every((change) => change.code === "ready");
}

function isTerminal(bot: RecallBot): boolean {
  return findRecallTerminalStatus(bot) !== null || isRecallBotDone(bot);
}

function describeRecallBadRequest(fieldNames: string[]): string {
  if (fieldNames.includes("meeting_url")) return "Recall rejected the meeting URL (status 400)";
  const fields = fieldNames.length > 0 ? fieldNames.slice(0, MAX_REPORTED_FIELDS).join(", ") : "none";
  return `Recall rejected the create bot request (status 400, fields: ${fields})`;
}

function toTransientError(error: unknown, operation: string): unknown {
  const info = getRecallApiErrorInfo(error);
  if (!info) return error;
  const status = info.status === null ? "" : ` (status ${info.status})`;
  return createNotetakerBotGatewayError("TRANSIENT", `Recall ${operation} failed: ${info.kind}${status}`);
}

export class RecallBotGateway implements INotetakerBotGateway {
  private readonly client: IRecallApiClient;
  private readonly findExternalRef: (sessionId: string) => Promise<string | null>;
  private readonly now: () => Date;
  private readonly agent: RecallMeetingAgentOptions | null;
  private readonly recording: RecallStoragePolicy | null;

  constructor(deps: {
    client: IRecallApiClient;
    findExternalRef: (sessionId: string) => Promise<string | null>;
    now?: () => Date;
    agent?: RecallMeetingAgentOptions | null;
    recording?: RecallStoragePolicy | null;
  }) {
    this.client = deps.client;
    this.findExternalRef = deps.findExternalRef;
    this.now = deps.now ?? (() => new Date());
    this.agent = deps.agent ?? null;
    this.recording = deps.recording ?? null;
  }

  async requestJoin(
    input: NotetakerBotJoinRequest,
    options?: NotetakerBotJoinOptions
  ): Promise<{ externalRef: string }> {
    const avatar = options?.avatar ?? null;
    try {
      const bot = await this.createBotWithFallbacks(input, avatar, this.getStoragePolicy(options));
      return { externalRef: bot.id };
    } catch (error) {
      const info = getRecallApiErrorInfo(error);
      // Recall answers 400 only to a request it will never accept, so the sweep's per-minute retry
      // cannot succeed; the session fails instead. Only field names are reported: values can echo the URL.
      if (info?.kind === "BAD_REQUEST") {
        throw createNotetakerBotGatewayError("LINK_UNUSABLE", describeRecallBadRequest(info.fieldNames));
      }
      // The bot may have been created even though the response never arrived; a retry would add a second one.
      if (info?.kind === "NETWORK" || info?.kind === "TIMEOUT") {
        const existing = await this.findBotBySessionMetadata(input.sessionId).catch(() => null);
        if (existing) return { externalRef: existing.id };
      }
      const reason = info ? info.kind : "unexpected error";
      throw createNotetakerBotGatewayError("TRANSIENT", `Recall create bot failed: ${reason}`);
    }
  }

  private getStoragePolicy(options?: NotetakerBotJoinOptions): RecallStoragePolicy | null {
    if (options?.recordVideo !== false) return this.recording;
    return { retentionHours: this.recording?.retentionHours ?? null, video: false };
  }

  // An image or a bad agent setup Recall cannot accept must never stop note-taking, so each optional
  // part it rejects is dropped and the request retried without it. The retention and video policy is never
  // dropped: a meeting stored longer, or with more, than promised is worse than one without notes.
  private async createBotWithFallbacks(
    input: NotetakerBotJoinRequest,
    avatar: NotetakerBotAvatar | null,
    recording: RecallStoragePolicy | null
  ): Promise<RecallBot> {
    let currentAvatar = avatar;
    let currentAgent = this.agent;
    for (let retries = 0; ; retries++) {
      try {
        return await this.client.createBot(
          buildRecallCreateBotRequest(input, this.now(), currentAvatar, currentAgent, recording)
        );
      } catch (error) {
        const info = getRecallApiErrorInfo(error);
        if (info?.kind !== "BAD_REQUEST" || retries >= MAX_CREATE_BOT_FALLBACK_RETRIES) throw error;
        let dropped = false;
        if (currentAvatar !== null && info.fieldNames.includes("automatic_video_output")) {
          logger.warn("Recall rejected the notetaker avatar; retrying the create bot request without it");
          currentAvatar = null;
          dropped = true;
        }
        if (currentAgent?.voice && info.fieldNames.includes("automatic_audio_output")) {
          logger.warn(
            "Recall rejected the meeting agent audio output; retrying the create bot request without voice, chat replies continue"
          );
          currentAgent = { ...currentAgent, voice: false };
          dropped = true;
        }
        if (currentAgent?.variant && info.fieldNames.includes("variant")) {
          logger.warn(
            "Recall rejected the 4-core bot variant; retrying the create bot request on the default bot, the agent browser runs slower"
          );
          currentAgent = { ...currentAgent, variant: null };
          dropped = true;
        }
        // Recall names only the top-level field, so a rejected recording config first loses its newest,
        // least essential part, the Deepgram keyterm prompt, before the whole agent is dropped.
        const recordingConfigRejected = info.fieldNames.some(
          (name) => name === "recording_config" || name.includes("keyterm")
        );
        if (currentAgent?.keyterms && currentAgent.speechProvider === "DEEPGRAM" && recordingConfigRejected) {
          logger.warn(
            "Recall rejected the meeting agent recording config; retrying the create bot request without the Deepgram keyterm prompt"
          );
          currentAgent = { ...currentAgent, keyterms: false };
          dropped = true;
        } else if (currentAgent !== null && info.fieldNames.includes("recording_config")) {
          logger.warn(
            "Recall rejected the meeting agent recording config; retrying the create bot request without the agent, note-taking continues"
          );
          currentAgent = null;
          dropped = true;
        }
        if (!dropped) throw error;
      }
    }
  }

  async requestStop(input: { sessionId: string; reason: NotetakerBotStopReason }): Promise<void> {
    try {
      const botId = await this.resolveBotId(input.sessionId);
      if (!botId) return;
      const bot = await this.client.retrieveBot(botId);
      if (!bot || isTerminal(bot)) return;

      if (hasNotJoined(bot)) {
        const deleted = await this.client.deleteScheduledBot(botId);
        if (deleted !== "NOT_DELETABLE") return;
      }
      // NOT_FOUND and NOT_IN_CALL both mean there is no call left to leave.
      await this.client.leaveCall(botId);
    } catch (error) {
      throw toTransientError(error, "stop");
    }
  }

  async getState(sessionId: string): Promise<NotetakerBotStateDto | null> {
    try {
      const botId = await this.resolveBotId(sessionId);
      if (!botId) return null;
      const bot = await this.client.retrieveBot(botId);
      if (!bot) return null;
      // Recall has no event sequence of its own; webhook sync assigns fixed sequences instead.
      return { sessionId, phase: getRecallBotPhase(bot), lastEventSequence: 0 };
    } catch (error) {
      throw toTransientError(error, "get state");
    }
  }

  private async resolveBotId(sessionId: string): Promise<string | null> {
    const externalRef = await this.findExternalRef(sessionId);
    if (externalRef) return externalRef;
    // externalRef is empty when requestJoin's response was lost, so the bot is found by its metadata.
    const bot = await this.findBotBySessionMetadata(sessionId);
    return bot?.id ?? null;
  }

  private async findBotBySessionMetadata(sessionId: string): Promise<RecallBot | null> {
    const bots = await this.client.listBotsByMetadata(RECALL_SESSION_METADATA_KEY, sessionId);
    return bots[0] ?? null;
  }
}
