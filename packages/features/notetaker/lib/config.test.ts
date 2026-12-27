import { ErrorWithCode } from "@calcom/lib/errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getNotetakerConfig,
  getNotetakerRecordedMedia,
  getNotetakerSummaryGeneratorKind,
  isNotetakerAgentBrowserUsable,
  isNotetakerAgentUsable,
  isNotetakerAgentVoiceUsable,
  isNotetakerBotProviderUsable,
  isNotetakerVideoRecordedForEventType,
  NOTETAKER_SWEEP_BATCH_SIZE,
  type NotetakerConfig,
  type NotetakerFakeScenario,
} from "./config";

const env = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  ...overrides,
});

const limitRows = [
  ["NOTETAKER_ADMISSION_TIMEOUT_SECONDS", "admissionTimeoutSeconds", 600],
  ["NOTETAKER_NO_SHOW_TIMEOUT_SECONDS", "noShowTimeoutSeconds", 900],
  ["NOTETAKER_ALONE_TIMEOUT_SECONDS", "aloneTimeoutSeconds", 120],
  ["NOTETAKER_MAX_DURATION_SECONDS", "maxDurationSeconds", 14400],
  ["NOTETAKER_JOIN_LEAD_SECONDS", "joinLeadSeconds", 120],
  ["NOTETAKER_HEARTBEAT_TIMEOUT_SECONDS", "heartbeatTimeoutSeconds", 180],
  ["NOTETAKER_SUMMARY_MIN_WORDS", "summaryMinWords", 40],
] as const;

const getError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

const expectConfigError = (overrides: Record<string, string | undefined>, variable: string) => {
  const error = getError(() => getNotetakerConfig(env(overrides)));
  expect(error).toBeInstanceOf(ErrorWithCode);
  expect((error as ErrorWithCode).message).toContain(variable);
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getNotetakerConfig limits", () => {
  it.each(limitRows)("%s defaults when unset", (_name, field, fallback) => {
    expect(getNotetakerConfig(env()).limits[field]).toBe(fallback);
  });

  it.each(limitRows)("%s defaults when empty or whitespace", (name, field, fallback) => {
    expect(getNotetakerConfig(env({ [name]: "" })).limits[field]).toBe(fallback);
    expect(getNotetakerConfig(env({ [name]: "   " })).limits[field]).toBe(fallback);
  });

  it.each(limitRows)("%s parses a valid integer", (name, field) => {
    expect(getNotetakerConfig(env({ [name]: "45" })).limits[field]).toBe(45);
    expect(getNotetakerConfig(env({ [name]: " 7 " })).limits[field]).toBe(7);
  });

  it.each(limitRows)("%s accepts zero", (name, field) => {
    expect(getNotetakerConfig(env({ [name]: "0" })).limits[field]).toBe(0);
  });

  it.each(limitRows)("%s throws for non-numeric, negative, fractional and exponent values", (name) => {
    for (const value of ["abc", "-1", "1.5", "1e3"]) {
      expectConfigError({ [name]: value }, name);
    }
  });
});

describe("getNotetakerConfig ad-hoc limits", () => {
  const adHocLimitRows = [
    ["NOTETAKER_AD_HOC_MAX_ACTIVE_MEETINGS", "maxActiveMeetings", 10],
    ["NOTETAKER_AD_HOC_MAX_MEETINGS_PER_DAY", "maxMeetingsPerDay", 50],
  ] as const;

  it.each(adHocLimitRows)("%s defaults when unset or blank", (name, field, fallback) => {
    expect(getNotetakerConfig(env()).adHocLimits[field]).toBe(fallback);
    expect(getNotetakerConfig(env({ [name]: " " })).adHocLimits[field]).toBe(fallback);
  });

  it.each(adHocLimitRows)("%s parses a valid integer", (name, field) => {
    expect(getNotetakerConfig(env({ [name]: " 3 " })).adHocLimits[field]).toBe(3);
  });

  it.each(adHocLimitRows)("%s throws for an invalid value", (name) => {
    for (const value of ["abc", "-1", "1.5"]) {
      expectConfigError({ [name]: value }, name);
    }
  });
});

describe("getNotetakerConfig calendar auto-join", () => {
  const calendarRows = [
    ["NOTETAKER_CALENDAR_POLL_INTERVAL_SECONDS", "pollIntervalSeconds", 300],
    ["NOTETAKER_CALENDAR_LOOKAHEAD_HOURS", "lookaheadHours", 24],
    ["NOTETAKER_CALENDAR_POLL_BATCH_SIZE", "pollBatchSize", 20],
    ["NOTETAKER_CALENDAR_MAX_MEETINGS_PER_DAY", "maxMeetingsPerDay", 10],
  ] as const;

  it.each(calendarRows)("%s defaults when unset or blank", (name, field, fallback) => {
    expect(getNotetakerConfig(env()).calendarAutoJoin[field]).toBe(fallback);
    expect(getNotetakerConfig(env({ [name]: " " })).calendarAutoJoin[field]).toBe(fallback);
  });

  it.each(calendarRows)("%s parses a valid integer", (name, field) => {
    expect(getNotetakerConfig(env({ [name]: " 3 " })).calendarAutoJoin[field]).toBe(3);
  });

  it.each(calendarRows)("%s throws for an invalid value", (name) => {
    for (const value of ["abc", "-1", "1.5"]) {
      expectConfigError({ [name]: value }, name);
    }
  });
});

describe("getNotetakerConfig platforms", () => {
  it("defaults to Google Meet", () => {
    expect(getNotetakerConfig(env()).enabledPlatforms).toEqual(["GOOGLE_MEET"]);
  });

  it("parses both platforms in order", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_ENABLED_PLATFORMS: "GOOGLE_MEET,MICROSOFT_TEAMS" })).enabledPlatforms
    ).toEqual(["GOOGLE_MEET", "MICROSOFT_TEAMS"]);
  });

  it("tolerates whitespace and empty tokens", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_ENABLED_PLATFORMS: " MICROSOFT_TEAMS , GOOGLE_MEET," }))
        .enabledPlatforms
    ).toEqual(["MICROSOFT_TEAMS", "GOOGLE_MEET"]);
  });

  it("falls back to the default when only empty tokens remain", () => {
    expect(getNotetakerConfig(env({ NOTETAKER_ENABLED_PLATFORMS: " , " })).enabledPlatforms).toEqual([
      "GOOGLE_MEET",
    ]);
  });

  it("removes duplicates keeping first-seen order", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_ENABLED_PLATFORMS: "MICROSOFT_TEAMS,GOOGLE_MEET,MICROSOFT_TEAMS" }))
        .enabledPlatforms
    ).toEqual(["MICROSOFT_TEAMS", "GOOGLE_MEET"]);
  });

  it("throws for unknown or lowercase tokens", () => {
    expectConfigError({ NOTETAKER_ENABLED_PLATFORMS: "ZOOM" }, "NOTETAKER_ENABLED_PLATFORMS");
    expectConfigError({ NOTETAKER_ENABLED_PLATFORMS: "google_meet" }, "NOTETAKER_ENABLED_PLATFORMS");
    expectConfigError({ NOTETAKER_ENABLED_PLATFORMS: "GOOGLE_MEET,ZOOM" }, "NOTETAKER_ENABLED_PLATFORMS");
  });
});

describe("getNotetakerConfig bot provider", () => {
  it("maps the lowercase values", () => {
    expect(getNotetakerConfig(env({ NOTETAKER_BOT_PROVIDER: "self_hosted" })).botProvider).toBe(
      "SELF_HOSTED"
    );
    expect(getNotetakerConfig(env({ NOTETAKER_BOT_PROVIDER: "recall" })).botProvider).toBe("RECALL");
    expect(getNotetakerConfig(env({ NOTETAKER_BOT_PROVIDER: "fake" })).botProvider).toBe("FAKE");
  });

  it("throws for non-lowercase or unknown values", () => {
    for (const value of ["FAKE", "Self_Hosted", "zoom"]) {
      expectConfigError({ NOTETAKER_BOT_PROVIDER: value }, "NOTETAKER_BOT_PROVIDER");
    }
  });

  it("defaults to FAKE outside production", () => {
    expect(getNotetakerConfig(env({ NODE_ENV: "test" })).botProvider).toBe("FAKE");
    expect(getNotetakerConfig(env({ NODE_ENV: "development" })).botProvider).toBe("FAKE");
  });

  it("is null in production when unset or blank", () => {
    expect(getNotetakerConfig(env({ NODE_ENV: "production" })).botProvider).toBeNull();
    expect(
      getNotetakerConfig(env({ NODE_ENV: "production", NOTETAKER_BOT_PROVIDER: " " })).botProvider
    ).toBeNull();
  });
});

describe("getNotetakerConfig other fields", () => {
  it("defaults and overrides the summary model", () => {
    expect(getNotetakerConfig(env()).summaryModel).toBe("claude-opus-5-5");
    expect(getNotetakerConfig(env({ NOTETAKER_SUMMARY_MODEL: " custom-model " })).summaryModel).toBe(
      "custom-model"
    );
  });

  const scenarios: NotetakerFakeScenario[] = [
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
  ];

  it("defaults the fake scenario to happy", () => {
    expect(getNotetakerConfig(env()).fakeScenario).toBe("happy");
  });

  it.each(scenarios)("accepts fake scenario %s", (scenario) => {
    expect(getNotetakerConfig(env({ NOTETAKER_FAKE_SCENARIO: scenario })).fakeScenario).toBe(scenario);
  });

  it("throws for an unknown fake scenario", () => {
    expectConfigError({ NOTETAKER_FAKE_SCENARIO: "chaos" }, "NOTETAKER_FAKE_SCENARIO");
  });

  it("returns null bot url and secret when unset", () => {
    const config = getNotetakerConfig(env());
    expect(config.botUrl).toBeNull();
    expect(config.botSecret).toBeNull();
  });

  it("returns the bot url unchanged and the secret trimmed", () => {
    const config = getNotetakerConfig(
      env({ NOTETAKER_BOT_URL: " https://bot.example.com/api/ ", NOTETAKER_BOT_SECRET: " s3cr3t " })
    );
    expect(config.botUrl).toBe("https://bot.example.com/api/");
    expect(config.botSecret).toBe("s3cr3t");
  });

  it("throws for a malformed or non-http bot url", () => {
    expectConfigError({ NOTETAKER_BOT_URL: "not a url" }, "NOTETAKER_BOT_URL");
    expectConfigError({ NOTETAKER_BOT_URL: "ftp://bot.example.com" }, "NOTETAKER_BOT_URL");
  });

  it("never leaks the bot secret in a thrown error", () => {
    const error = getError(() =>
      getNotetakerConfig(env({ NOTETAKER_BOT_SECRET: "s3cr3t-value", NOTETAKER_JOIN_LEAD_SECONDS: "abc" }))
    ) as ErrorWithCode;
    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error.message).not.toContain("s3cr3t-value");
    expect(JSON.stringify(error.data ?? {})).not.toContain("s3cr3t-value");
  });

  it("returns a null Anthropic API key when unset or blank", () => {
    expect(getNotetakerConfig(env()).anthropicApiKey).toBeNull();
    expect(getNotetakerConfig(env({ ANTHROPIC_API_KEY: "" })).anthropicApiKey).toBeNull();
    expect(getNotetakerConfig(env({ ANTHROPIC_API_KEY: "   " })).anthropicApiKey).toBeNull();
  });

  it("returns the Anthropic API key trimmed", () => {
    expect(getNotetakerConfig(env({ ANTHROPIC_API_KEY: " test-anthropic-key " })).anthropicApiKey).toBe(
      "test-anthropic-key"
    );
  });

  it("never leaks the Anthropic API key in a thrown error", () => {
    const error = getError(() =>
      getNotetakerConfig(env({ ANTHROPIC_API_KEY: "test-anthropic-key", NOTETAKER_JOIN_LEAD_SECONDS: "abc" }))
    ) as ErrorWithCode;
    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error.message).not.toContain("test-anthropic-key");
    expect(JSON.stringify(error.data ?? {})).not.toContain("test-anthropic-key");
  });

  it("returns a null bot name when unset or blank", () => {
    expect(getNotetakerConfig(env()).botName).toBeNull();
    expect(getNotetakerConfig(env({ NOTETAKER_BOT_NAME: "   " })).botName).toBeNull();
  });

  it("returns the bot name trimmed", () => {
    expect(getNotetakerConfig(env({ NOTETAKER_BOT_NAME: "  BlueBee Notetaker  " })).botName).toBe(
      "BlueBee Notetaker"
    );
  });

  it("throws for a bot name longer than 100 characters", () => {
    expectConfigError({ NOTETAKER_BOT_NAME: "x".repeat(101) }, "NOTETAKER_BOT_NAME");
  });

  it("returns a null Google account email when unset or blank", () => {
    expect(getNotetakerConfig(env()).googleAccountEmail).toBeNull();
    expect(getNotetakerConfig(env({ NOTETAKER_GOOGLE_ACCOUNT_EMAIL: "" })).googleAccountEmail).toBeNull();
    expect(getNotetakerConfig(env({ NOTETAKER_GOOGLE_ACCOUNT_EMAIL: "   " })).googleAccountEmail).toBeNull();
  });

  it("returns the Google account email trimmed and lower-cased", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_GOOGLE_ACCOUNT_EMAIL: "  Notetaker.Bot@Example.COM  " }))
        .googleAccountEmail
    ).toBe("notetaker.bot@example.com");
  });

  it("throws for a Google account email that is not an email address", () => {
    for (const value of ["notetaker-bot.example.com", "notetaker@", "notetaker bot@example.com"]) {
      expectConfigError({ NOTETAKER_GOOGLE_ACCOUNT_EMAIL: value }, "NOTETAKER_GOOGLE_ACCOUNT_EMAIL");
    }
  });

  it("never leaks the Google account email value in a thrown error", () => {
    const error = getError(() =>
      getNotetakerConfig(env({ NOTETAKER_GOOGLE_ACCOUNT_EMAIL: "notetaker-bot.example.com" }))
    ) as ErrorWithCode;
    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error.message).toContain("NOTETAKER_GOOGLE_ACCOUNT_EMAIL");
    expect(error.message).not.toContain("notetaker-bot.example.com");
    expect(JSON.stringify(error.data ?? {})).not.toContain("notetaker-bot.example.com");
  });

  it("exposes the sweep batch size", () => {
    expect(NOTETAKER_SWEEP_BATCH_SIZE).toBe(200);
  });

  it("reads process.env by default", () => {
    vi.stubEnv("NOTETAKER_JOIN_LEAD_SECONDS", "30");
    expect(getNotetakerConfig().limits.joinLeadSeconds).toBe(30);
  });
});

describe("isNotetakerBotProviderUsable", () => {
  const configFor = (overrides: Record<string, string | undefined>) => getNotetakerConfig(env(overrides));
  const production = { NODE_ENV: "production" };

  it("is false in production when the provider is unset", () => {
    const e = env(production);
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(e), e)).toBe(false);
  });

  it("is false for FAKE in production without E2E", () => {
    const e = env({ ...production, NOTETAKER_BOT_PROVIDER: "fake" });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(e), e)).toBe(false);
    const blank = env({ ...production, NOTETAKER_BOT_PROVIDER: "fake", NEXT_PUBLIC_IS_E2E: " " });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(blank), blank)).toBe(false);
  });

  it("is true for FAKE in production when E2E is set", () => {
    const e = env({ ...production, NOTETAKER_BOT_PROVIDER: "fake", NEXT_PUBLIC_IS_E2E: "1" });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(e), e)).toBe(true);
  });

  it("is false for RECALL without the recall credentials", () => {
    const prod = env({ ...production, NOTETAKER_BOT_PROVIDER: "recall" });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(prod), prod)).toBe(false);
    const dev = env({ NOTETAKER_BOT_PROVIDER: "recall" });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(dev), dev)).toBe(false);
  });

  it("is true for RECALL in every environment when the recall credentials are set", () => {
    const recall = {
      NOTETAKER_BOT_PROVIDER: "recall",
      RECALL_API_KEY: "key-123",
      RECALL_WEBHOOK_VERIFICATION_SECRET: "whsec_c2VjcmV0LWtleS1ieXRlcw==",
    };
    const prod = env({ ...production, ...recall });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(prod), prod)).toBe(true);
    const dev = env(recall);
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(dev), dev)).toBe(true);
  });

  it("is true for SELF_HOSTED with a url and secret", () => {
    const e = env({
      ...production,
      NOTETAKER_BOT_PROVIDER: "self_hosted",
      NOTETAKER_BOT_URL: "https://bot.example.com",
      NOTETAKER_BOT_SECRET: "secret",
    });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(e), e)).toBe(true);
  });

  it("is true for FAKE outside production", () => {
    const e = env();
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(e), e)).toBe(true);
  });

  it("is false for SELF_HOSTED missing the url or the secret", () => {
    const noUrl = env({ NOTETAKER_BOT_PROVIDER: "self_hosted", NOTETAKER_BOT_SECRET: "secret" });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(noUrl), noUrl)).toBe(false);
    const noSecret = env({
      NOTETAKER_BOT_PROVIDER: "self_hosted",
      NOTETAKER_BOT_URL: "https://bot.example.com",
    });
    expect(isNotetakerBotProviderUsable(getNotetakerConfig(noSecret), noSecret)).toBe(false);
  });

  it("is still false for SELF_HOSTED without a url when the Google account email is set", () => {
    const e = env({
      NOTETAKER_BOT_PROVIDER: "self_hosted",
      NOTETAKER_BOT_SECRET: "secret",
      NOTETAKER_GOOGLE_ACCOUNT_EMAIL: "notetaker@example.com",
    });
    const config = getNotetakerConfig(e);
    expect(config.googleAccountEmail).toBe("notetaker@example.com");
    expect(isNotetakerBotProviderUsable(config, e)).toBe(false);
  });

  it("is false for a hand-built config with a null provider", () => {
    const config: NotetakerConfig = { ...configFor({}), botProvider: null };
    expect(isNotetakerBotProviderUsable(config, env())).toBe(false);
  });

  it("reads process.env by default", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_IS_E2E", "");
    expect(isNotetakerBotProviderUsable({ ...configFor({}), botProvider: "FAKE" })).toBe(false);
  });
});

describe("getNotetakerSummaryGeneratorKind", () => {
  const key = "test-anthropic-key";

  it.each([
    [{ ANTHROPIC_API_KEY: key }, "ANTHROPIC"],
    [{ ANTHROPIC_API_KEY: key, NODE_ENV: "production" }, "ANTHROPIC"],
    [{ ANTHROPIC_API_KEY: key, NODE_ENV: "production", NEXT_PUBLIC_IS_E2E: "1" }, "ANTHROPIC"],
    [{}, "STUB"],
    [{ NODE_ENV: "production" }, "DISABLED"],
    [{ NODE_ENV: "production", NEXT_PUBLIC_IS_E2E: "1" }, "STUB"],
  ] as const)("%j gives %s", (overrides, expected) => {
    const e = env(overrides);
    expect(getNotetakerSummaryGeneratorKind(getNotetakerConfig(e), e)).toBe(expected);
  });

  it("is STUB in development without a key", () => {
    const e = env({ NODE_ENV: "development" });
    expect(getNotetakerSummaryGeneratorKind(getNotetakerConfig(e), e)).toBe("STUB");
  });

  it("treats a blank E2E flag as unset in production", () => {
    const e = env({ NODE_ENV: "production", NEXT_PUBLIC_IS_E2E: " " });
    expect(getNotetakerSummaryGeneratorKind(getNotetakerConfig(e), e)).toBe("DISABLED");
  });

  it("reads process.env by default", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_IS_E2E", "");
    expect(getNotetakerSummaryGeneratorKind({ ...getNotetakerConfig(env()), anthropicApiKey: null })).toBe(
      "DISABLED"
    );
  });
});

describe("getNotetakerConfig recall", () => {
  const secret = "whsec_c2VjcmV0LWtleS1ieXRlcw==";

  it("is null when nothing is set", () => {
    expect(getNotetakerConfig(env()).recall).toBeNull();
  });

  it("parses the key, region and secret", () => {
    const config = getNotetakerConfig(
      env({
        RECALL_API_KEY: "key-123",
        RECALL_REGION: "us-west-2",
        RECALL_WEBHOOK_VERIFICATION_SECRET: secret,
      })
    );
    expect(config.recall).toEqual({ apiKey: "key-123", region: "us-west-2", webhookSecret: secret });
  });

  it("defaults the region to eu-central-1", () => {
    const config = getNotetakerConfig(
      env({ RECALL_API_KEY: "key-123", RECALL_WEBHOOK_VERIFICATION_SECRET: secret })
    );
    expect(config.recall?.region).toBe("eu-central-1");
  });

  it("rejects an unknown region", () => {
    expectConfigError({ RECALL_REGION: "mars-1" }, "RECALL_REGION");
  });

  it("rejects a secret without the whsec_ prefix", () => {
    expectConfigError(
      { RECALL_API_KEY: "key-123", RECALL_WEBHOOK_VERIFICATION_SECRET: "c2VjcmV0" },
      "RECALL_WEBHOOK_VERIFICATION_SECRET"
    );
  });

  it("rejects only one of the key and secret", () => {
    expectConfigError(
      { RECALL_API_KEY: "key-123" },
      "RECALL_WEBHOOK_VERIFICATION_SECRET must be set together"
    );
    expectConfigError({ RECALL_WEBHOOK_VERIFICATION_SECRET: secret }, "RECALL_API_KEY must be set together");
  });

  it("never puts the key or secret value in the error message", () => {
    const error = getError(() =>
      getNotetakerConfig(
        env({ RECALL_API_KEY: "super-secret-key", RECALL_WEBHOOK_VERIFICATION_SECRET: "bad-secret-value" })
      )
    ) as ErrorWithCode;
    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error.message).not.toContain("super-secret-key");
    expect(error.message).not.toContain("bad-secret-value");
  });
});

describe("getNotetakerConfig admit prompt emails", () => {
  it.each([["1"], ["true"]])("stays enabled for %s", (value) => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED: value })).admitPromptEmailsEnabled
    ).toBe(true);
  });

  it("stays enabled when unset or empty", () => {
    expect(getNotetakerConfig(env()).admitPromptEmailsEnabled).toBe(true);
    expect(
      getNotetakerConfig(env({ NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED: "" })).admitPromptEmailsEnabled
    ).toBe(true);
  });

  it.each([["0"], ["false"]])("is disabled for %s", (value) => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED: value })).admitPromptEmailsEnabled
    ).toBe(false);
  });
});

describe("getNotetakerConfig agent", () => {
  it("defaults to disabled with the default model, no speech provider and 30 commands", () => {
    expect(getNotetakerConfig(env()).agent).toEqual({
      enabled: false,
      model: "claude-opus-5-5",
      fastModel: "claude-haiku-4-5",
      ackDelayMs: 900,
      speechProvider: "NONE",
      maxCommandsPerMeeting: 30,
      voice: {
        enabled: true,
        elevenLabsApiKey: null,
        voiceId: "JBFqnCBsd6RMkjVDRZzb",
        ttsModel: "eleven_flash_v2_5",
      },
    });
  });

  it.each([["1"], ["true"]])("is enabled for %s", (value) => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_ENABLED: value })).agent.enabled).toBe(true);
  });

  it.each([["0"], ["false"], [""]])("stays disabled for %j", (value) => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_ENABLED: value })).agent.enabled).toBe(false);
  });

  it("throws for an unknown enabled value", () => {
    expectConfigError({ NOTETAKER_AGENT_ENABLED: "yes" }, "NOTETAKER_AGENT_ENABLED");
  });

  it.each([
    ["none", "NONE"],
    ["deepgram", "DEEPGRAM"],
    ["recallai_en", "RECALLAI_EN"],
  ] as const)("maps speech provider %s to %s", (value, expected) => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_SPEECH_PROVIDER: value })).agent.speechProvider).toBe(
      expected
    );
  });

  it("throws for non-lowercase or unknown speech providers", () => {
    for (const value of ["DEEPGRAM", "whisper"]) {
      expectConfigError({ NOTETAKER_AGENT_SPEECH_PROVIDER: value }, "NOTETAKER_AGENT_SPEECH_PROVIDER");
    }
  });

  it("returns a custom model trimmed", () => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_MODEL: " custom-model " })).agent.model).toBe(
      "custom-model"
    );
  });

  it("returns a custom fast model trimmed with 900ms ack default", () => {
    const agent = getNotetakerConfig(env({ NOTETAKER_AGENT_FAST_MODEL: " custom-fast " })).agent;
    expect(agent.fastModel).toBe("custom-fast");
    expect(agent.ackDelayMs).toBe(900);
  });

  it("parses a custom ack delay", () => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_ACK_DELAY_MS: " 1500 " })).agent.ackDelayMs).toBe(1500);
  });

  it("parses a custom max commands per meeting", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_AGENT_MAX_COMMANDS_PER_MEETING: " 5 " })).agent.maxCommandsPerMeeting
    ).toBe(5);
  });

  it("throws for an invalid max commands per meeting", () => {
    for (const value of ["abc", "-1", "1.5"]) {
      expectConfigError(
        { NOTETAKER_AGENT_MAX_COMMANDS_PER_MEETING: value },
        "NOTETAKER_AGENT_MAX_COMMANDS_PER_MEETING"
      );
    }
  });
});

describe("isNotetakerAgentUsable", () => {
  const usable = {
    NOTETAKER_AGENT_ENABLED: "true",
    NOTETAKER_BOT_PROVIDER: "recall",
    RECALL_API_KEY: "key-123",
    RECALL_WEBHOOK_VERIFICATION_SECRET: "whsec_c2VjcmV0LWtleS1ieXRlcw==",
    ANTHROPIC_API_KEY: "test-anthropic-key",
  };
  const configFor = (overrides: Record<string, string | undefined>): NotetakerConfig =>
    getNotetakerConfig(env({ ...usable, ...overrides }));

  it("is true when enabled with recall and an Anthropic API key", () => {
    expect(isNotetakerAgentUsable(configFor({}))).toBe(true);
  });

  it("is false when disabled", () => {
    expect(isNotetakerAgentUsable(configFor({ NOTETAKER_AGENT_ENABLED: undefined }))).toBe(false);
  });

  it("is false when the bot provider is not recall", () => {
    expect(isNotetakerAgentUsable(configFor({ NOTETAKER_BOT_PROVIDER: "fake" }))).toBe(false);
  });

  it("is false without the recall config", () => {
    expect(
      isNotetakerAgentUsable(
        configFor({ RECALL_API_KEY: undefined, RECALL_WEBHOOK_VERIFICATION_SECRET: undefined })
      )
    ).toBe(false);
  });

  it("is false without an Anthropic API key", () => {
    expect(isNotetakerAgentUsable(configFor({ ANTHROPIC_API_KEY: undefined }))).toBe(false);
    expect(isNotetakerAgentUsable({ ...configFor({}), anthropicApiKey: "" })).toBe(false);
  });
});

describe("getNotetakerConfig agent voice", () => {
  it.each([["0"], ["false"], ["FALSE"], [" false "]])("disables voice for %j", (value) => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_VOICE_ENABLED: value })).agent.voice.enabled).toBe(false);
  });

  it.each([["1"], ["true"], ["yes"], [""]])("keeps voice enabled for %j without throwing", (value) => {
    expect(getNotetakerConfig(env({ NOTETAKER_AGENT_VOICE_ENABLED: value })).agent.voice.enabled).toBe(true);
  });

  it("returns the ElevenLabs API key trimmed", () => {
    expect(getNotetakerConfig(env({ ELEVENLABS_API_KEY: " el-key " })).agent.voice.elevenLabsApiKey).toBe(
      "el-key"
    );
  });

  it.each([[""], ["   "]])("treats an empty ElevenLabs API key %j as unset", (value) => {
    expect(getNotetakerConfig(env({ ELEVENLABS_API_KEY: value })).agent.voice.elevenLabsApiKey).toBeNull();
  });

  it("returns a custom voice id and TTS model trimmed", () => {
    const { voice } = getNotetakerConfig(
      env({ NOTETAKER_AGENT_VOICE_ID: " voice-1 ", NOTETAKER_AGENT_TTS_MODEL: " eleven_multilingual_v2 " })
    ).agent;
    expect(voice.voiceId).toBe("voice-1");
    expect(voice.ttsModel).toBe("eleven_multilingual_v2");
  });

  it("falls back to the default voice id and TTS model when empty", () => {
    const { voice } = getNotetakerConfig(
      env({ NOTETAKER_AGENT_VOICE_ID: "", NOTETAKER_AGENT_TTS_MODEL: " " })
    ).agent;
    expect(voice.voiceId).toBe("JBFqnCBsd6RMkjVDRZzb");
    expect(voice.ttsModel).toBe("eleven_flash_v2_5");
  });
});

describe("isNotetakerAgentVoiceUsable", () => {
  const usable = {
    NOTETAKER_AGENT_ENABLED: "true",
    NOTETAKER_BOT_PROVIDER: "recall",
    RECALL_API_KEY: "key-123",
    RECALL_WEBHOOK_VERIFICATION_SECRET: "whsec_c2VjcmV0LWtleS1ieXRlcw==",
    ANTHROPIC_API_KEY: "test-anthropic-key",
    NOTETAKER_AGENT_SPEECH_PROVIDER: "deepgram",
    ELEVENLABS_API_KEY: "test-elevenlabs-key",
  };
  const configFor = (overrides: Record<string, string | undefined>): NotetakerConfig =>
    getNotetakerConfig(env({ ...usable, ...overrides }));

  it("is true with a usable agent, a speech provider and an ElevenLabs API key", () => {
    expect(isNotetakerAgentVoiceUsable(configFor({}))).toBe(true);
  });

  it("is false when the agent is not usable", () => {
    expect(isNotetakerAgentVoiceUsable(configFor({ NOTETAKER_AGENT_ENABLED: undefined }))).toBe(false);
    expect(isNotetakerAgentVoiceUsable(configFor({ NOTETAKER_BOT_PROVIDER: "fake" }))).toBe(false);
    expect(
      isNotetakerAgentVoiceUsable(
        configFor({ RECALL_API_KEY: undefined, RECALL_WEBHOOK_VERIFICATION_SECRET: undefined })
      )
    ).toBe(false);
    expect(isNotetakerAgentVoiceUsable(configFor({ ANTHROPIC_API_KEY: undefined }))).toBe(false);
  });

  it.each([[undefined], ["none"]])("is false with speech provider %j", (value) => {
    expect(isNotetakerAgentVoiceUsable(configFor({ NOTETAKER_AGENT_SPEECH_PROVIDER: value }))).toBe(false);
  });

  it("is true with the recallai_en speech provider", () => {
    expect(isNotetakerAgentVoiceUsable(configFor({ NOTETAKER_AGENT_SPEECH_PROVIDER: "recallai_en" }))).toBe(
      true
    );
  });

  it("is false when voice is disabled", () => {
    expect(isNotetakerAgentVoiceUsable(configFor({ NOTETAKER_AGENT_VOICE_ENABLED: "false" }))).toBe(false);
  });

  it("is false without an ElevenLabs API key", () => {
    expect(isNotetakerAgentVoiceUsable(configFor({ ELEVENLABS_API_KEY: undefined }))).toBe(false);
    expect(isNotetakerAgentVoiceUsable(configFor({ ELEVENLABS_API_KEY: "" }))).toBe(false);
  });
});

describe("getNotetakerConfig agent browser", () => {
  const secret = "s".repeat(32);

  it("defaults to disabled with no URLs, no secret and no vision", () => {
    expect(getNotetakerConfig(env()).agentBrowser).toEqual({
      enabled: false,
      internalUrl: null,
      publicUrl: null,
      secret: null,
      visionEnabled: false,
    });
  });

  it("returns the configured values with trailing slashes stripped", () => {
    expect(
      getNotetakerConfig(
        env({
          NOTETAKER_AGENT_BROWSER_ENABLED: "true",
          AGENT_BROWSER_INTERNAL_URL: "http://127.0.0.1:4410/",
          AGENT_BROWSER_PUBLIC_URL: " https://example.com/agent-browser// ",
          AGENT_BROWSER_SECRET: secret,
          NOTETAKER_AGENT_BROWSER_VISION: "1",
        })
      ).agentBrowser
    ).toEqual({
      enabled: true,
      internalUrl: "http://127.0.0.1:4410",
      publicUrl: "https://example.com/agent-browser",
      secret,
      visionEnabled: true,
    });
  });

  it("accepts an https internal URL", () => {
    expect(
      getNotetakerConfig(env({ AGENT_BROWSER_INTERNAL_URL: "https://browser.internal" })).agentBrowser
        .internalUrl
    ).toBe("https://browser.internal");
  });

  it("gives a null public URL for plain http", () => {
    expect(
      getNotetakerConfig(env({ AGENT_BROWSER_PUBLIC_URL: "http://example.com/agent-browser" })).agentBrowser
        .publicUrl
    ).toBeNull();
  });

  it("gives a null secret when shorter than 32 characters", () => {
    expect(getNotetakerConfig(env({ AGENT_BROWSER_SECRET: "s".repeat(31) })).agentBrowser.secret).toBeNull();
  });

  it.each([["TRUE"], ["true"], ["1"]])("enables the browser and vision for %j", (value) => {
    const { agentBrowser } = getNotetakerConfig(
      env({ NOTETAKER_AGENT_BROWSER_ENABLED: value, NOTETAKER_AGENT_BROWSER_VISION: value })
    );
    expect(agentBrowser.enabled).toBe(true);
    expect(agentBrowser.visionEnabled).toBe(true);
  });

  it("never throws on garbage values", () => {
    const parse = () =>
      getNotetakerConfig(
        env({
          NOTETAKER_AGENT_BROWSER_ENABLED: "maybe",
          AGENT_BROWSER_INTERNAL_URL: "not a url",
          AGENT_BROWSER_PUBLIC_URL: "ftp://example.com",
          AGENT_BROWSER_SECRET: "short",
          NOTETAKER_AGENT_BROWSER_VISION: "yes please",
        })
      );
    expect(parse).not.toThrow();
    expect(parse().agentBrowser).toEqual({
      enabled: false,
      internalUrl: null,
      publicUrl: null,
      secret: null,
      visionEnabled: false,
    });
  });

  it("rejects a javascript: internal URL", () => {
    expect(
      getNotetakerConfig(env({ AGENT_BROWSER_INTERNAL_URL: "javascript:alert(1)" })).agentBrowser.internalUrl
    ).toBeNull();
  });
});

describe("isNotetakerAgentBrowserUsable", () => {
  const usable = {
    NOTETAKER_AGENT_ENABLED: "true",
    NOTETAKER_BOT_PROVIDER: "recall",
    RECALL_API_KEY: "key-123",
    RECALL_WEBHOOK_VERIFICATION_SECRET: "whsec_c2VjcmV0LWtleS1ieXRlcw==",
    ANTHROPIC_API_KEY: "test-anthropic-key",
    NOTETAKER_AGENT_BROWSER_ENABLED: "true",
    AGENT_BROWSER_INTERNAL_URL: "http://127.0.0.1:4410",
    AGENT_BROWSER_PUBLIC_URL: "https://example.com/agent-browser",
    AGENT_BROWSER_SECRET: "s".repeat(32),
  };
  const configFor = (overrides: Record<string, string | undefined>): NotetakerConfig =>
    getNotetakerConfig(env({ ...usable, ...overrides }));

  it("is true with a usable agent and the browser enabled and fully configured", () => {
    expect(isNotetakerAgentBrowserUsable(configFor({}))).toBe(true);
  });

  it("is false when the agent is not usable", () => {
    expect(isNotetakerAgentBrowserUsable(configFor({ NOTETAKER_AGENT_ENABLED: undefined }))).toBe(false);
    expect(isNotetakerAgentBrowserUsable(configFor({ NOTETAKER_BOT_PROVIDER: "fake" }))).toBe(false);
    expect(isNotetakerAgentBrowserUsable(configFor({ ANTHROPIC_API_KEY: undefined }))).toBe(false);
  });

  it("is false when the browser is disabled", () => {
    expect(isNotetakerAgentBrowserUsable(configFor({ NOTETAKER_AGENT_BROWSER_ENABLED: undefined }))).toBe(
      false
    );
    expect(isNotetakerAgentBrowserUsable(configFor({ NOTETAKER_AGENT_BROWSER_ENABLED: "false" }))).toBe(
      false
    );
  });

  it.each([
    ["AGENT_BROWSER_INTERNAL_URL", undefined],
    ["AGENT_BROWSER_PUBLIC_URL", undefined],
    ["AGENT_BROWSER_PUBLIC_URL", "http://example.com/agent-browser"],
    ["AGENT_BROWSER_SECRET", undefined],
    ["AGENT_BROWSER_SECRET", "too-short"],
  ])("is false when %s is %j", (variable, value) => {
    expect(isNotetakerAgentBrowserUsable(configFor({ [variable]: value }))).toBe(false);
  });
});

describe("getNotetakerConfig recall recording", () => {
  it("deletes recordings after 7 days and keeps video by default", () => {
    expect(getNotetakerConfig(env()).recallRecording).toEqual({
      retentionHours: 168,
      video: true,
      audioOnlyEventTypeIds: [],
      audioOnlyOrganizationIds: [],
    });
  });

  it("reads an explicit retention and video switch", () => {
    expect(
      getNotetakerConfig(
        env({ NOTETAKER_RECALL_RETENTION_HOURS: "72", NOTETAKER_RECALL_RECORD_VIDEO: "false" })
      ).recallRecording
    ).toEqual({ retentionHours: 72, video: false, audioOnlyEventTypeIds: [], audioOnlyOrganizationIds: [] });
  });

  it("treats 0 hours as the Recall account default", () => {
    expect(
      getNotetakerConfig(env({ NOTETAKER_RECALL_RETENTION_HOURS: "0" })).recallRecording.retentionHours
    ).toBeNull();
  });

  it.each([
    ["NOTETAKER_RECALL_RETENTION_HOURS", "23"],
    ["NOTETAKER_RECALL_RETENTION_HOURS", "7d"],
    ["NOTETAKER_RECALL_RECORD_VIDEO", "nope"],
    ["NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS", "7,abc"],
    ["NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS", "7;8"],
    ["NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS", "0"],
    ["NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS", "7,,8"],
    ["NOTETAKER_RECALL_AUDIO_ONLY_ORGANIZATION_IDS", "3,abc"],
    ["NOTETAKER_ATTENDEE_EMAIL_HOST_SENDER_ORGANIZATION_IDS", "3,abc"],
  ])("rejects %s=%s", (name, value) => {
    expectConfigError({ [name]: value }, name);
  });

  it("turns video off only for the listed event types", () => {
    const config = getNotetakerConfig(env({ NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS: "7, 8" }));
    expect(config.recallRecording.audioOnlyEventTypeIds).toEqual([7, 8]);
    expect(isNotetakerVideoRecordedForEventType(config, 7)).toBe(false);
    expect(isNotetakerVideoRecordedForEventType(config, 9)).toBe(true);
    expect(isNotetakerVideoRecordedForEventType(config, null)).toBe(true);
  });

  it("reads the audio-only organizations", () => {
    const { recallRecording } = getNotetakerConfig(
      env({ NOTETAKER_RECALL_AUDIO_ONLY_ORGANIZATION_IDS: "3, 5" })
    );
    expect(recallRecording).toMatchObject({ video: true, audioOnlyOrganizationIds: [3, 5] });
  });

  it("does not turn video back on when it is off for the whole instance", () => {
    const config = getNotetakerConfig(
      env({ NOTETAKER_RECALL_RECORD_VIDEO: "false", NOTETAKER_RECALL_AUDIO_ONLY_EVENT_TYPE_IDS: "7" })
    );
    expect(isNotetakerVideoRecordedForEventType(config, 9)).toBe(false);
  });

  it("names the stored media only for Recall", () => {
    expect(getNotetakerRecordedMedia({ botProvider: "RECALL" }, true)).toBe("AUDIO_AND_VIDEO");
    expect(getNotetakerRecordedMedia({ botProvider: "RECALL" }, false)).toBe("AUDIO");
    expect(getNotetakerRecordedMedia({ botProvider: "SELF_HOSTED" }, true)).toBe("NONE");
  });

  it("reads the organizations whose attendee emails use the host's sender", () => {
    expect(getNotetakerConfig(env()).attendeeEmailHostSenderOrganizationIds).toEqual([]);
    expect(
      getNotetakerConfig(env({ NOTETAKER_ATTENDEE_EMAIL_HOST_SENDER_ORGANIZATION_IDS: "3, 5" }))
        .attendeeEmailHostSenderOrganizationIds
    ).toEqual([3, 5]);
  });
});
