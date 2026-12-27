import process from "node:process";
import type {
  NotetakerBotProviderDto,
  NotetakerPlatformDto,
  NotetakerRecordedMediaDto,
} from "@calcom/lib/dto/NotetakerStateDto";
import { ErrorWithCode } from "@calcom/lib/errors";
import { z } from "zod";

type NotetakerFakeScenario =
  | "happy"
  | "not_admitted"
  | "meeting_did_not_start"
  | "no_speech"
  | "removed_by_participant"
  | "interrupted"
  | "length_limit"
  | "link_unusable"
  | "manual"
  | "names_resolved"
  | "names_unavailable";

const RECALL_REGIONS = ["us-east-1", "us-west-2", "eu-central-1", "ap-northeast-1"] as const;
type RecallRegion = (typeof RECALL_REGIONS)[number];
type NotetakerRecallConfig = { apiKey: string; region: RecallRegion; webhookSecret: string };

type NotetakerRecallRecordingPolicy = {
  // Hours Recall keeps a finished recording; null sends no retention, so the Recall account default applies
  retentionHours: number | null;
  // false makes Recall capture audio only
  video: boolean;
  // Event types whose meetings are recorded without video even when `video` is true
  audioOnlyEventTypeIds: number[];
  // Organizations whose bookings and calendar meetings are recorded without video even when `video` is true
  audioOnlyOrganizationIds: number[];
};

type NotetakerAgentSpeechProvider = "NONE" | "DEEPGRAM" | "RECALLAI_EN";

type NotetakerConfig = {
  limits: {
    admissionTimeoutSeconds: number;
    noShowTimeoutSeconds: number;
    aloneTimeoutSeconds: number;
    maxDurationSeconds: number;
    joinLeadSeconds: number;
    heartbeatTimeoutSeconds: number;
    summaryMinWords: number;
  };
  adHocLimits: {
    maxActiveMeetings: number;
    maxMeetingsPerDay: number;
  };
  calendarAutoJoin: {
    pollIntervalSeconds: number;
    lookaheadHours: number;
    pollBatchSize: number;
    maxMeetingsPerDay: number;
  };
  enabledPlatforms: NotetakerPlatformDto[];
  // null means unset in production, which the feature reports as disabled
  botProvider: NotetakerBotProviderDto | null;
  botUrl: string | null;
  botSecret: string | null;
  summaryModel: string;
  // null means no key; getNotetakerSummaryGeneratorKind then picks the stub or the disabled generator
  anthropicApiKey: string | null;
  fakeScenario: NotetakerFakeScenario;
  // null means unset: the app then never touches a calendar event for the notetaker
  googleAccountEmail: string | null;
  // null means unset: the bot is then named after the app and the booking organizer
  botName: string | null;
  // true unless explicitly disabled: the "waiting to be let in" email still fires
  admitPromptEmailsEnabled: boolean;
  // Organizations whose members' personal bookings send attendee emails through the host's organization sender
  attendeeEmailHostSenderOrganizationIds: number[];
  // null means neither RECALL_API_KEY nor RECALL_WEBHOOK_VERIFICATION_SECRET is set
  recall: NotetakerRecallConfig | null;
  recallRecording: NotetakerRecallRecordingPolicy;
  // Off unless explicitly enabled; isNotetakerAgentUsable decides whether it can actually run
  agent: {
    enabled: boolean;
    model: string;
    fastModel: string;
    ackDelayMs: number;
    speechProvider: NotetakerAgentSpeechProvider;
    maxCommandsPerMeeting: number;
    // isNotetakerAgentVoiceUsable decides whether replies can actually be spoken
    voice: {
      enabled: boolean;
      elevenLabsApiKey: string | null;
      voiceId: string;
      ttsModel: string;
    };
  };
  // Off unless explicitly enabled; isNotetakerAgentBrowserUsable decides whether it can actually run
  agentBrowser: {
    enabled: boolean;
    internalUrl: string | null;
    publicUrl: string | null;
    secret: string | null;
    visionEnabled: boolean;
  };
};

const DEFAULT_SUMMARY_MODEL = "claude-opus-5-5";
const DEFAULT_AGENT_MODEL = "claude-opus-5-5";
const DEFAULT_AGENT_FAST_MODEL = "claude-haiku-4-5";
const DEFAULT_AGENT_ACK_DELAY_MS = 900;
const DEFAULT_AGENT_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb";
const DEFAULT_AGENT_TTS_MODEL = "eleven_flash_v2_5";
const DEFAULT_RECALL_RETENTION_HOURS = 168;
// The transcript is made from the recording after the meeting, so a shorter window could delete it too early.
const MIN_RECALL_RETENTION_HOURS = 24;
const DEFAULT_PLATFORMS: NotetakerPlatformDto[] = ["GOOGLE_MEET"];

const PLATFORMS = ["GOOGLE_MEET", "MICROSOFT_TEAMS"] as const satisfies readonly NotetakerPlatformDto[];

const BOT_PROVIDERS: Record<string, NotetakerBotProviderDto> = {
  self_hosted: "SELF_HOSTED",
  recall: "RECALL",
  fake: "FAKE",
};

const FAKE_SCENARIOS = [
  "happy",
  "not_admitted",
  "meeting_did_not_start",
  "no_speech",
  "removed_by_participant",
  "interrupted",
  "length_limit",
  "link_unusable",
  "manual",
  "names_resolved",
  "names_unavailable",
] as const satisfies readonly NotetakerFakeScenario[];

// An empty `VAR=` line must count as unset; coercing "" to a number would silently yield 0.
const trimmedOrUndefined = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const limitSchema = (fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, "must be a non-negative integer")
    .optional()
    .transform((value) => (value === undefined ? fallback : Number.parseInt(value, 10)));

const recallRetentionSchema = limitSchema(DEFAULT_RECALL_RETENTION_HOURS)
  .refine(
    (hours) => hours === 0 || hours >= MIN_RECALL_RETENTION_HOURS,
    `must be 0 (Recall account default) or at least ${MIN_RECALL_RETENTION_HOURS}`
  )
  .transform((hours) => (hours === 0 ? null : hours));

// Strict on purpose: an id lost to a typo would silently keep recording video.
const idListSchema = z
  .string()
  .regex(/^\s*([1-9]\d*(\s*,\s*[1-9]\d*)*)?\s*$/, "must be a comma-separated list of ids")
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0)
      .map(Number)
  );

const platformsSchema = z
  .string()
  .optional()
  .transform((value, ctx): NotetakerPlatformDto[] => {
    const tokens = (value ?? "")
      .split(",")
      .map((token) => token.trim())
      .filter((token) => token.length > 0);
    if (tokens.length === 0) return DEFAULT_PLATFORMS;

    const platforms: NotetakerPlatformDto[] = [];
    for (const token of tokens) {
      const platform = PLATFORMS.find((candidate) => candidate === token);
      if (!platform) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `must only list ${PLATFORMS.join(", ")}` });
        return z.NEVER;
      }
      if (!platforms.includes(platform)) platforms.push(platform);
    }
    return platforms;
  });

const botProviderSchema = z
  .string()
  .optional()
  .transform((value, ctx): NotetakerBotProviderDto | undefined => {
    if (value === undefined) return undefined;
    const provider = Object.hasOwn(BOT_PROVIDERS, value) ? BOT_PROVIDERS[value] : undefined;
    if (!provider) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be one of self_hosted, recall, fake" });
      return z.NEVER;
    }
    return provider;
  });

const botUrlSchema = z
  .string()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  }, "must be an http or https URL")
  .optional()
  .transform((value) => value ?? null);

const recallWebhookSecretSchema = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/=]+$/, "must be the whsec_ verification secret from the Recall dashboard")
  .refine(
    (value) => Buffer.from(value.slice("whsec_".length), "base64").length > 0,
    "must contain a non-empty base64 key after whsec_"
  )
  .optional();

const AGENT_BROWSER_MIN_SECRET_LENGTH = 32;

// Lenient on purpose: a bad agent browser value becomes null instead of failing startup for plain note-taking.
const lenientUrlSchema = (protocols: readonly string[]) =>
  z
    .string()
    .optional()
    .transform((value): string | null => {
      if (value === undefined || !URL.canParse(value)) return null;
      if (!protocols.includes(new URL(value).protocol)) return null;
      return value.replace(/\/+$/, "");
    });

const lenientFlagSchema = z
  .string()
  .optional()
  .transform((value) => value === "1" || value?.toLowerCase() === "true");

const configObjectSchema = z.object({
  NOTETAKER_ADMISSION_TIMEOUT_SECONDS: limitSchema(600),
  NOTETAKER_NO_SHOW_TIMEOUT_SECONDS: limitSchema(900),
  NOTETAKER_ALONE_TIMEOUT_SECONDS: limitSchema(120),
  NOTETAKER_MAX_DURATION_SECONDS: limitSchema(14400),
  NOTETAKER_JOIN_LEAD_SECONDS: limitSchema(120),
  NOTETAKER_HEARTBEAT_TIMEOUT_SECONDS: limitSchema(180),
  NOTETAKER_SUMMARY_MIN_WORDS: limitSchema(40),
  NOTETAKER_AD_HOC_MAX_ACTIVE_MEETINGS: limitSchema(10),
  NOTETAKER_AD_HOC_MAX_MEETINGS_PER_DAY: limitSchema(50),
  NOTETAKER_CALENDAR_POLL_INTERVAL_SECONDS: limitSchema(300),
  NOTETAKER_CALENDAR_LOOKAHEAD_HOURS: limitSchema(24),
  NOTETAKER_CALENDAR_POLL_BATCH_SIZE: limitSchema(20),
  NOTETAKER_CALENDAR_MAX_MEETINGS_PER_DAY: limitSchema(10),
  NOTETAKER_ENABLED_PLATFORMS: platformsSchema,
  NOTETAKER_BOT_PROVIDER: botProviderSchema,
  NOTETAKER_BOT_URL: botUrlSchema,
  NOTETAKER_BOT_SECRET: z
    .string()
    .optional()
    .transform((value) => value ?? null),
  NOTETAKER_SUMMARY_MODEL: z
    .string()
    .optional()
    .transform((value) => value ?? DEFAULT_SUMMARY_MODEL),
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((value) => value ?? null),
  NOTETAKER_FAKE_SCENARIO: z
    .enum(FAKE_SCENARIOS)
    .optional()
    .transform((value): NotetakerFakeScenario => value ?? "happy"),
  NOTETAKER_GOOGLE_ACCOUNT_EMAIL: z
    .string()
    .email("must be an email address")
    .optional()
    .transform((value) => value?.toLowerCase() ?? null),
  NOTETAKER_BOT_NAME: z
    .string()
    .max(100, "must be at most 100 characters")
    .optional()
    .transform((value) => value ?? null),
  NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED: z
    .enum(["0", "1", "false", "true", ""])
    .optional()
    .transform((value) => value === undefined || value === "" || value === "1" || value === "true"),
  RECALL_API_KEY: z.string().optional(),
  RECALL_REGION: z
    .enum(RECALL_REGIONS, { errorMap: () => ({ message: `must be one of ${RECALL_REGIONS.join(", ")}` }) })
    .default("eu-central-1"),
  RECALL_WEBHOOK_VERIFICATION_SECRET: recallWebhookSecretSchema,
  NOTETAKER_RECALL_RETENTION_HOURS: recallRetentionSchema,
  // Strict on purpose: a typo must not silently keep recording video after someone meant to turn it off.
  NOTETAKER_RECALL_RECORD_VIDEO: z
    .enum(["0", "1", "false", "true"])
    .optional()
    .transform((value) => value === undefined || value === "1" || value === "true"),
  NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS: idListSchema,
  NOTETAKER_RECALL_AUDIO_ONLY_ORGANIZATION_IDS: idListSchema,
  NOTETAKER_ATTENDEE_EMAIL_HOST_SENDER_ORGANIZATION_IDS: idListSchema,
  NOTETAKER_AGENT_ENABLED: z
    .enum(["0", "1", "false", "true", ""])
    .optional()
    .transform((value) => value === "1" || value === "true"),
  NOTETAKER_AGENT_MODEL: z
    .string()
    .optional()
    .transform((value) => value ?? DEFAULT_AGENT_MODEL),
  NOTETAKER_AGENT_FAST_MODEL: z
    .string()
    .optional()
    .transform((value) => value ?? DEFAULT_AGENT_FAST_MODEL),
  NOTETAKER_AGENT_ACK_DELAY_MS: limitSchema(DEFAULT_AGENT_ACK_DELAY_MS),
  NOTETAKER_AGENT_SPEECH_PROVIDER: z
    .enum(["none", "deepgram", "recallai_en"])
    .optional()
    .transform((value): NotetakerAgentSpeechProvider => {
      if (value === "deepgram") return "DEEPGRAM";
      if (value === "recallai_en") return "RECALLAI_EN";
      return "NONE";
    }),
  NOTETAKER_AGENT_MAX_COMMANDS_PER_MEETING: limitSchema(30),
  ELEVENLABS_API_KEY: z
    .string()
    .optional()
    .transform((value) => value ?? null),
  // Lenient on purpose: an unexpected value keeps voice on rather than failing startup for plain note-taking.
  NOTETAKER_AGENT_VOICE_ENABLED: z
    .string()
    .optional()
    .transform((value) => !(value === "0" || value?.toLowerCase() === "false")),
  NOTETAKER_AGENT_VOICE_ID: z
    .string()
    .optional()
    .transform((value) => value ?? DEFAULT_AGENT_VOICE_ID),
  NOTETAKER_AGENT_TTS_MODEL: z
    .string()
    .optional()
    .transform((value) => value ?? DEFAULT_AGENT_TTS_MODEL),
  NOTETAKER_AGENT_BROWSER_ENABLED: lenientFlagSchema,
  AGENT_BROWSER_INTERNAL_URL: lenientUrlSchema(["http:", "https:"]),
  // The viewer URL is shared into the meeting and carries a token, so it must never travel in clear text.
  AGENT_BROWSER_PUBLIC_URL: lenientUrlSchema(["https:"]),
  AGENT_BROWSER_SECRET: z
    .string()
    .optional()
    .transform((value) =>
      value !== undefined && value.length >= AGENT_BROWSER_MIN_SECRET_LENGTH ? value : null
    ),
  NOTETAKER_AGENT_BROWSER_VISION: lenientFlagSchema,
});

// Half a Recall setup is unusable, so it is reported at startup instead of surfacing as failed joins.
const configSchema = configObjectSchema.superRefine((value, ctx) => {
  const hasKey = value.RECALL_API_KEY !== undefined;
  const hasSecret = value.RECALL_WEBHOOK_VERIFICATION_SECRET !== undefined;
  if (hasKey === hasSecret) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: [hasKey ? "RECALL_WEBHOOK_VERIFICATION_SECRET" : "RECALL_API_KEY"],
    message: "must be set together with RECALL_API_KEY and RECALL_WEBHOOK_VERIFICATION_SECRET",
  });
});

const getDefaultBotProvider = (env: NodeJS.ProcessEnv): NotetakerBotProviderDto | null => {
  if (env.NODE_ENV === "production") return null;
  return "FAKE";
};

const CONFIG_KEYS = Object.keys(configObjectSchema.shape) as (keyof typeof configObjectSchema.shape)[];

function getNotetakerConfig(env: NodeJS.ProcessEnv = process.env): NotetakerConfig {
  const raw: Record<string, string | undefined> = {};
  for (const key of CONFIG_KEYS) raw[key] = trimmedOrUndefined(env[key]);

  const result = configSchema.safeParse(raw);
  if (!result.success) {
    // Only variable names and rules are reported, never values, so NOTETAKER_BOT_SECRET and ANTHROPIC_API_KEY cannot leak.
    const problems = result.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw ErrorWithCode.Factory.InternalServerError(
      `Invalid notetaker configuration: ${problems.join("; ")}`
    );
  }

  const parsed = result.data;
  return {
    limits: {
      admissionTimeoutSeconds: parsed.NOTETAKER_ADMISSION_TIMEOUT_SECONDS,
      noShowTimeoutSeconds: parsed.NOTETAKER_NO_SHOW_TIMEOUT_SECONDS,
      aloneTimeoutSeconds: parsed.NOTETAKER_ALONE_TIMEOUT_SECONDS,
      maxDurationSeconds: parsed.NOTETAKER_MAX_DURATION_SECONDS,
      joinLeadSeconds: parsed.NOTETAKER_JOIN_LEAD_SECONDS,
      heartbeatTimeoutSeconds: parsed.NOTETAKER_HEARTBEAT_TIMEOUT_SECONDS,
      summaryMinWords: parsed.NOTETAKER_SUMMARY_MIN_WORDS,
    },
    adHocLimits: {
      maxActiveMeetings: parsed.NOTETAKER_AD_HOC_MAX_ACTIVE_MEETINGS,
      maxMeetingsPerDay: parsed.NOTETAKER_AD_HOC_MAX_MEETINGS_PER_DAY,
    },
    calendarAutoJoin: {
      pollIntervalSeconds: parsed.NOTETAKER_CALENDAR_POLL_INTERVAL_SECONDS,
      lookaheadHours: parsed.NOTETAKER_CALENDAR_LOOKAHEAD_HOURS,
      pollBatchSize: parsed.NOTETAKER_CALENDAR_POLL_BATCH_SIZE,
      maxMeetingsPerDay: parsed.NOTETAKER_CALENDAR_MAX_MEETINGS_PER_DAY,
    },
    enabledPlatforms: parsed.NOTETAKER_ENABLED_PLATFORMS,
    botProvider: parsed.NOTETAKER_BOT_PROVIDER ?? getDefaultBotProvider(env),
    botUrl: parsed.NOTETAKER_BOT_URL,
    botSecret: parsed.NOTETAKER_BOT_SECRET,
    summaryModel: parsed.NOTETAKER_SUMMARY_MODEL,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    fakeScenario: parsed.NOTETAKER_FAKE_SCENARIO,
    googleAccountEmail: parsed.NOTETAKER_GOOGLE_ACCOUNT_EMAIL,
    botName: parsed.NOTETAKER_BOT_NAME,
    admitPromptEmailsEnabled: parsed.NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED,
    attendeeEmailHostSenderOrganizationIds: parsed.NOTETAKER_ATTENDEE_EMAIL_HOST_SENDER_ORGANIZATION_IDS,
    recall:
      parsed.RECALL_API_KEY !== undefined && parsed.RECALL_WEBHOOK_VERIFICATION_SECRET !== undefined
        ? {
            apiKey: parsed.RECALL_API_KEY,
            region: parsed.RECALL_REGION,
            webhookSecret: parsed.RECALL_WEBHOOK_VERIFICATION_SECRET,
          }
        : null,
    recallRecording: {
      retentionHours: parsed.NOTETAKER_RECALL_RETENTION_HOURS,
      video: parsed.NOTETAKER_RECALL_RECORD_VIDEO,
      audioOnlyEventTypeIds: parsed.NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS,
      audioOnlyOrganizationIds: parsed.NOTETAKER_RECALL_AUDIO_ONLY_ORGANIZATION_IDS,
    },
    agent: {
      enabled: parsed.NOTETAKER_AGENT_ENABLED,
      model: parsed.NOTETAKER_AGENT_MODEL,
      fastModel: parsed.NOTETAKER_AGENT_FAST_MODEL,
      ackDelayMs: parsed.NOTETAKER_AGENT_ACK_DELAY_MS,
      speechProvider: parsed.NOTETAKER_AGENT_SPEECH_PROVIDER,
      maxCommandsPerMeeting: parsed.NOTETAKER_AGENT_MAX_COMMANDS_PER_MEETING,
      voice: {
        enabled: parsed.NOTETAKER_AGENT_VOICE_ENABLED,
        elevenLabsApiKey: parsed.ELEVENLABS_API_KEY,
        voiceId: parsed.NOTETAKER_AGENT_VOICE_ID,
        ttsModel: parsed.NOTETAKER_AGENT_TTS_MODEL,
      },
    },
    agentBrowser: {
      enabled: parsed.NOTETAKER_AGENT_BROWSER_ENABLED,
      internalUrl: parsed.AGENT_BROWSER_INTERNAL_URL,
      publicUrl: parsed.AGENT_BROWSER_PUBLIC_URL,
      secret: parsed.AGENT_BROWSER_SECRET,
      visionEnabled: parsed.NOTETAKER_AGENT_BROWSER_VISION,
    },
  };
}

function isNotetakerBotProviderUsable(
  config: NotetakerConfig,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  switch (config.botProvider) {
    case null:
      return false;
    case "RECALL":
      return config.recall !== null;
    case "FAKE":
      return env.NODE_ENV !== "production" || Boolean(trimmedOrUndefined(env.NEXT_PUBLIC_IS_E2E));
    case "SELF_HOSTED":
      return config.botUrl !== null && config.botSecret !== null;
  }
}

function isNotetakerVideoRecordedForEventType(
  config: Pick<NotetakerConfig, "recallRecording">,
  eventTypeId: number | null
): boolean {
  const { video, audioOnlyEventTypeIds } = config.recallRecording;
  return video && (eventTypeId === null || !audioOnlyEventTypeIds.includes(eventTypeId));
}

// What the bot provider stores beyond the transcript. The self-hosted and fake bots keep no media.
function getNotetakerRecordedMedia(
  config: Pick<NotetakerConfig, "botProvider">,
  recordVideo: boolean
): NotetakerRecordedMediaDto {
  if (config.botProvider !== "RECALL") return "NONE";
  return recordVideo ? "AUDIO_AND_VIDEO" : "AUDIO";
}

// A misconfigured agent is reported as unusable rather than thrown at startup, so it never blocks plain note-taking.
function isNotetakerAgentUsable(config: NotetakerConfig): boolean {
  return (
    config.agent.enabled &&
    config.botProvider === "RECALL" &&
    config.recall !== null &&
    Boolean(config.anthropicApiKey)
  );
}

// Like the agent itself, missing voice settings mean chat-only replies rather than a startup error.
function isNotetakerAgentVoiceUsable(config: NotetakerConfig): boolean {
  return (
    isNotetakerAgentUsable(config) &&
    config.agent.speechProvider !== "NONE" &&
    config.agent.voice.enabled &&
    Boolean(config.agent.voice.elevenLabsApiKey)
  );
}

// Like voice, a half-configured browser means the agent runs without it rather than a startup error.
function isNotetakerAgentBrowserUsable(config: NotetakerConfig): boolean {
  return (
    isNotetakerAgentUsable(config) &&
    config.agentBrowser.enabled &&
    config.agentBrowser.internalUrl !== null &&
    config.agentBrowser.publicUrl !== null &&
    config.agentBrowser.secret !== null
  );
}

type NotetakerSummaryGeneratorKind = "ANTHROPIC" | "STUB" | "DISABLED";

function getNotetakerSummaryGeneratorKind(
  config: NotetakerConfig,
  env: NodeJS.ProcessEnv = process.env
): NotetakerSummaryGeneratorKind {
  if (config.anthropicApiKey !== null) return "ANTHROPIC";
  // The stub must never be chosen silently in production, where fake summaries would reach real users.
  if (env.NODE_ENV !== "production" || Boolean(trimmedOrUndefined(env.NEXT_PUBLIC_IS_E2E))) return "STUB";
  return "DISABLED";
}

const NOTETAKER_SWEEP_BATCH_SIZE = 200;

export type {
  NotetakerAgentSpeechProvider,
  NotetakerConfig,
  NotetakerFakeScenario,
  NotetakerRecallConfig,
  NotetakerRecallRecordingPolicy,
  NotetakerSummaryGeneratorKind,
  RecallRegion,
};
export {
  getNotetakerConfig,
  getNotetakerRecordedMedia,
  getNotetakerSummaryGeneratorKind,
  isNotetakerAgentBrowserUsable,
  isNotetakerAgentUsable,
  isNotetakerVideoRecordedForEventType,
  isNotetakerAgentVoiceUsable,
  isNotetakerBotProviderUsable,
  NOTETAKER_SWEEP_BATCH_SIZE,
  RECALL_REGIONS,
};
