import { describe, expect, it, vi } from "vitest";
import type { InMemoryBookingSeed } from "../tests/InMemoryNotetakerRepositories";
import {
  InMemoryBookingNotetakerRepository,
  InMemoryNotetakerStore,
} from "../tests/InMemoryNotetakerRepositories";
import { getNotetakerConfig } from "./config";
import { resolveNotetakerVideoRecorded, resolveNotetakerVideoRecordedForEventType } from "./recordingPolicy";

const LINK = "https://meet.google.com/abc-defg-hij";
const AUDIO_ONLY_ID = 77;
const START = new Date("2026-12-28T08:00:00.000Z");
const END = new Date("2026-12-28T08:45:00.000Z");

function resolve(
  booking: { eventTypeId: number | null; location: string | null },
  options: { audioOnlyEventTypeIds?: number[]; video?: boolean; linkIsAudioOnly?: boolean } = {}
) {
  const { audioOnlyEventTypeIds = [AUDIO_ONLY_ID], video = true, linkIsAudioOnly = false } = options;
  const existsByMeetingUrlsAndEventTypeIds = vi.fn(async () => linkIsAudioOnly);
  const existsByMeetingAndOrganizationIds = vi.fn(async () => false);
  const result = resolveNotetakerVideoRecorded({
    booking: { id: 1, metadata: null, references: [], startTime: START, endTime: END, ...booking },
    config: {
      enabledPlatforms: getNotetakerConfig({}).enabledPlatforms,
      recallRecording: { retentionHours: 168, video, audioOnlyEventTypeIds, audioOnlyOrganizationIds: [] },
    },
    bookingNotetakerRepository: { existsByMeetingUrlsAndEventTypeIds, existsByMeetingAndOrganizationIds },
  });
  return { result, existsByMeetingUrlsAndEventTypeIds, existsByMeetingAndOrganizationIds };
}

describe("resolveNotetakerVideoRecorded", () => {
  it("follows the event type without a lookup", async () => {
    const listed = resolve({ eventTypeId: AUDIO_ONLY_ID, location: LINK });
    const other = resolve({ eventTypeId: 1, location: LINK });

    expect(await listed.result).toBe(false);
    expect(await other.result).toBe(true);
    expect(listed.existsByMeetingUrlsAndEventTypeIds).not.toHaveBeenCalled();
    expect(other.existsByMeetingUrlsAndEventTypeIds).not.toHaveBeenCalled();
  });

  it("records no video in an ad-hoc meeting that uses the link of an audio-only booking", async () => {
    const adHoc = resolve({ eventTypeId: null, location: `${LINK}?authuser=0` }, { linkIsAudioOnly: true });

    expect(await adHoc.result).toBe(false);
    expect(adHoc.existsByMeetingUrlsAndEventTypeIds).toHaveBeenCalledWith({
      meetingUrls: [`${LINK}?authuser=0`, LINK],
      eventTypeIds: [AUDIO_ONLY_ID],
    });
  });

  it("records video in other ad-hoc meetings", async () => {
    expect(await resolve({ eventTypeId: null, location: LINK }).result).toBe(true);
  });

  it("makes no lookup when no event type is audio only", async () => {
    const adHoc = resolve({ eventTypeId: null, location: LINK }, { audioOnlyEventTypeIds: [] });

    expect(await adHoc.result).toBe(true);
    expect(adHoc.existsByMeetingUrlsAndEventTypeIds).not.toHaveBeenCalled();
    expect(adHoc.existsByMeetingAndOrganizationIds).not.toHaveBeenCalled();
  });

  it("stays off when the instance records no video", async () => {
    expect(await resolve({ eventTypeId: 1, location: LINK }, { video: false }).result).toBe(false);
  });
});

describe("audio-only organizations", () => {
  const AUDIO_ONLY_ORG = 3;
  const OTHER_ORG = 2;
  const PRIVATE_ORG = 6;
  const AUDIO_ONLY_USER = 62;
  const OTHER_USER = 1;
  const PRIVATE_USER = 65;
  const MEET_TYPE = "integrations:google:meet";

  function createStore(): InMemoryNotetakerStore {
    const store = new InMemoryNotetakerStore();
    store.userOrganizationIds.set(AUDIO_ONLY_USER, AUDIO_ONLY_ORG);
    store.userOrganizationIds.set(OTHER_USER, OTHER_ORG);
    store.userOrganizationIds.set(PRIVATE_USER, PRIVATE_ORG);
    const eventType = { locations: [], ownerName: null };
    store.addEventType({ ...eventType, id: AUDIO_ONLY_ID, userId: AUDIO_ONLY_USER, teamId: null });
    store.addEventType({ ...eventType, id: 50, userId: AUDIO_ONLY_USER, teamId: null });
    store.addEventType({ ...eventType, id: 51, userId: null, teamId: AUDIO_ONLY_ORG });
    store.addEventType({ ...eventType, id: 52, userId: null, teamId: 30, organizationId: AUDIO_ONLY_ORG });
    store.addEventType({ ...eventType, id: 10, userId: OTHER_USER, teamId: null });
    store.addEventType({ ...eventType, id: 55, userId: PRIVATE_USER, teamId: null });
    return store;
  }

  function booking(overrides: Partial<InMemoryBookingSeed>): InMemoryBookingSeed {
    return {
      id: 1,
      uid: `uid-${overrides.id ?? 1}`,
      userId: AUDIO_ONLY_USER,
      status: "ACCEPTED",
      startTime: START,
      endTime: END,
      title: "Meeting",
      location: LINK,
      metadata: null,
      recurringEventId: null,
      eventTypeId: null,
      attendeeEmails: [],
      references: [],
      eventTypeHosts: [],
      organizer: null,
      ...overrides,
    };
  }

  function configFor(organizationIds: number[], eventTypeIds: number[] = [AUDIO_ONLY_ID]) {
    return {
      enabledPlatforms: getNotetakerConfig({}).enabledPlatforms,
      recallRecording: {
        retentionHours: 168,
        video: true,
        audioOnlyEventTypeIds: eventTypeIds,
        audioOnlyOrganizationIds: organizationIds,
      },
    };
  }

  function recordsVideo(
    store: InMemoryNotetakerStore,
    seed: InMemoryBookingSeed,
    organizationIds = [AUDIO_ONLY_ORG]
  ) {
    store.addBooking(seed);
    return resolveNotetakerVideoRecorded({
      booking: seed,
      config: configFor(organizationIds),
      bookingNotetakerRepository: new InMemoryBookingNotetakerRepository(store),
    });
  }

  it.each([
    ["a listed event type", AUDIO_ONLY_USER, AUDIO_ONLY_ID, false, false],
    ["another event type of the organization", AUDIO_ONLY_USER, 50, false, true],
    ["an event type of the organization itself", null, 51, false, true],
    ["an event type of a sub-team", null, 52, false, true],
    ["a manual calendar event of the organization", AUDIO_ONLY_USER, null, false, true],
    ["a booking of another organization", OTHER_USER, 10, true, true],
    ["a manual calendar event of another organization", OTHER_USER, null, true, true],
    ["a booking of the private organization", PRIVATE_USER, 55, true, true],
    ["a manual calendar event of the private organization", PRIVATE_USER, null, true, true],
  ])("decides on video for %s", async (_label, userId, eventTypeId, video, videoWithoutConfig) => {
    const seed = booking({ userId, eventTypeId });

    expect(await recordsVideo(createStore(), seed)).toBe(video);
    expect(await recordsVideo(createStore(), seed, [])).toBe(videoWithoutConfig);
  });

  it("records no video when a private calendar owns a meeting that is also in the organization's calendar", async () => {
    const store = createStore();
    store.calendarParticipantUserIds.set(1, [PRIVATE_USER, AUDIO_ONLY_USER]);

    expect(await recordsVideo(store, booking({ userId: PRIVATE_USER }))).toBe(false);
  });

  it("records no video when another organization's booking uses the link at the same time", async () => {
    const store = createStore();
    store.addBooking(
      booking({ id: 2, location: MEET_TYPE, references: [{ type: "google_meet_video", meetingUrl: LINK }] })
    );

    expect(await recordsVideo(store, booking({ userId: OTHER_USER, location: `${LINK}?authuser=0` }))).toBe(
      false
    );
  });

  it.each([
    ["at another time", { startTime: END, endTime: new Date(END.getTime() + 60_000) }],
    ["in a cancelled booking", { status: "CANCELLED" as const }],
  ])("keeps video when the organization uses the link %s", async (_label, overrides) => {
    const store = createStore();
    store.addBooking(booking({ id: 2, ...overrides }));

    expect(await recordsVideo(store, booking({ userId: OTHER_USER }))).toBe(true);
  });

  it("does not mistake a shared location type for a shared link", async () => {
    const store = createStore();
    store.addBooking(booking({ id: 2, location: MEET_TYPE }));

    expect(
      await recordsVideo(store, booking({ userId: OTHER_USER, eventTypeId: 10, location: MEET_TYPE }))
    ).toBe(true);
  });

  it.each([
    [AUDIO_ONLY_ID, false],
    [50, false],
    [51, false],
    [52, false],
    [10, true],
    [55, true],
  ])("decides on video for the booking page of event type %s", async (eventTypeId, video) => {
    const bookingNotetakerRepository = new InMemoryBookingNotetakerRepository(createStore());
    const decide = (organizationIds: number[]) =>
      resolveNotetakerVideoRecordedForEventType({
        eventTypeId,
        config: configFor(organizationIds),
        bookingNotetakerRepository,
      });

    expect(await decide([AUDIO_ONLY_ORG])).toBe(video);
    expect(await decide([])).toBe(eventTypeId !== AUDIO_ONLY_ID);
  });
});
