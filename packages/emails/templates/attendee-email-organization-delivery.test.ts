import type { CalendarEvent, Person } from "@calcom/types/Calendar";
import type { TFunction } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AttendeeCancelledEmail from "./attendee-cancelled-email";
import AttendeeNotetakerNoticeEmail from "./attendee-notetaker-notice-email";
import OrganizerCancelledEmail from "./organizer-cancelled-email";

const ENV_FROM = "notifications@cal.example";
const ORGANIZATION_ID = 3;
const HOST_ID = 7;

const { createTransport, orgSend, defaultSend, killSwitch } = vi.hoisted(() => {
  const orgSend = vi.fn();
  const defaultSend = vi.fn();
  return {
    orgSend,
    defaultSend,
    killSwitch: { active: false },
    createTransport: vi.fn((options: { host?: string }) => ({
      sendMail: options.host === "default.example" ? defaultSend : orgSend,
      close: vi.fn(),
    })),
  };
});

vi.mock("nodemailer", () => ({ createTransport }));
vi.mock("@calcom/lib/smtp/smtpHostPolicy", () => ({
  resolveSmtpHostAddress: async () => ({ ok: true, address: "203.0.113.10" }),
}));
vi.mock("@calcom/lib/serverConfig", () => ({
  serverConfig: {
    transport: { host: "default.example" },
    from: "notifications@cal.example",
    headers: undefined,
  },
}));
vi.mock("@calcom/prisma", () => ({ prisma: {} }));
vi.mock("@calcom/features/flags/features.repository", () => ({
  FeaturesRepository: class {
    checkIfFeatureIsEnabledGlobally() {
      return Promise.resolve(killSwitch.active);
    }
  },
}));
vi.mock("../src/renderEmail", () => ({ default: async () => "<p>Hi</p>" }));
vi.mock("../lib/generateIcsFile", () => ({
  default: () => undefined,
  GenerateIcsRole: { ATTENDEE: "attendee", ORGANIZER: "organizer" },
}));
vi.mock("@calcom/features/organizations/di/OrganizationEmailSenderService.container", () => ({
  getOrganizationEmailSenderService: () => ({
    // Only the host with id 7 and organization 3 have a sender of their own.
    resolveDeliveryForScope: async (scope: { organizationId?: number; userId?: number }) =>
      scope.organizationId === 3 || scope.userId === 7
        ? {
            sender: { name: "Acme Cal", address: "cal@acme.example" },
            smtp: {
              organizationId: 3,
              version: "1",
              host: "smtp.acme.example",
              port: 465,
              security: "SSL",
              username: "u",
              password: "p",
            },
          }
        : null,
  }),
}));

type SendCallback = (error: Error | null, info?: unknown) => void;
const succeed = (_payload: unknown, callback: SendCallback) => callback(null, {});
const fail = (_payload: unknown, callback: SendCallback) =>
  callback(new Error("550 domain is not verified for guest@example.com"));

const t = ((key: string) => key) as unknown as TFunction;

function buildNotice(organizationId: number | null): AttendeeNotetakerNoticeEmail {
  return new AttendeeNotetakerNoticeEmail({
    t,
    locale: "en",
    timeZone: "UTC",
    to: { email: "guest@example.com", name: "Guest" },
    bookingTitle: "Planning call",
    bookingStartTime: new Date("2026-10-12T10:00:00.000Z"),
    hostName: "Host",
    isPending: false,
    organizationId,
  });
}

function buildPerson(overrides: Partial<Person>): Person {
  return {
    name: "Person",
    email: "person@example.com",
    timeZone: "UTC",
    language: { translate: t, locale: "en" },
    ...overrides,
  };
}

function buildCalEvent(hostId: number): CalendarEvent {
  return {
    type: "call",
    title: "Planning call",
    startTime: "2026-10-12T10:00:00.000Z",
    endTime: "2026-10-12T10:30:00.000Z",
    organizer: buildPerson({ id: hostId, name: "Host", email: "host@example.com" }),
    attendees: [buildPerson({ name: "Guest", email: "guest@example.com" })],
  };
}

const froms = (send: typeof orgSend) => send.mock.calls.map(([payload]) => payload.from);

describe("attendee emails of an organization's host", () => {
  const integrationTestMode = process.env.INTEGRATION_TEST_MODE;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTEGRATION_TEST_MODE = "false";
    killSwitch.active = false;
    orgSend.mockImplementation(succeed);
    defaultSend.mockImplementation(succeed);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env.INTEGRATION_TEST_MODE = integrationTestMode;
  });

  it("sends the recording notice from the organization's address through its SMTP server", async () => {
    await buildNotice(ORGANIZATION_ID).sendEmail();

    expect(froms(orgSend)).toEqual(["Acme Cal <cal@acme.example>"]);
    expect(defaultSend).not.toHaveBeenCalled();
  });

  it("rejects the recording notice when the organization and the default transport both fail", async () => {
    orgSend.mockImplementation(fail);
    defaultSend.mockImplementation(fail);

    const error = await buildNotice(ORGANIZATION_ID)
      .sendEmail()
      .then(
        () => null,
        (caught: unknown) => caught
      );

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain("delivery failed");
    expect(String(error)).not.toContain("guest@example.com");
  });

  it("resolves the recording notice when the default transport delivers it instead", async () => {
    orgSend.mockImplementation(fail);

    await expect(buildNotice(ORGANIZATION_ID).sendEmail()).resolves.toBeDefined();
    expect(defaultSend).toHaveBeenCalledTimes(1);
  });

  it("rejects the recording notice while emails are switched off", async () => {
    killSwitch.active = true;

    await expect(buildNotice(ORGANIZATION_ID).sendEmail()).rejects.toThrow("emails are disabled");
    expect(orgSend).not.toHaveBeenCalled();
  });

  it("sends both cancellation emails of a personal booking through the host's organization", async () => {
    const calEvent = buildCalEvent(HOST_ID);

    await new AttendeeCancelledEmail(calEvent, calEvent.attendees[0]).sendEmail();
    await new OrganizerCancelledEmail({ calEvent }).sendEmail();

    expect(froms(orgSend)).toEqual(["Host <cal@acme.example>", "Acme Cal <cal@acme.example>"]);
    expect(defaultSend).not.toHaveBeenCalled();
  });

  it("keeps the default sender for a host whose organization has none, and only logs a failure", async () => {
    defaultSend.mockImplementation(fail);
    const calEvent = buildCalEvent(HOST_ID + 1);

    await expect(
      new AttendeeCancelledEmail(calEvent, calEvent.attendees[0]).sendEmail()
    ).resolves.toBeDefined();

    expect(froms(defaultSend)).toEqual([`Host <${ENV_FROM}>`]);
    expect(orgSend).not.toHaveBeenCalled();
  });
});
