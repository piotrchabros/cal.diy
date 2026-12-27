import { describe, expect, it, vi } from "vitest";
import { getNotetakerConfig } from "./config";
import { resolveNotetakerVideoRecorded } from "./recordingPolicy";

const LINK = "https://meet.google.com/abc-defg-hij";
const AUDIO_ONLY_ID = 77;

function resolve(
  booking: { eventTypeId: number | null; location: string | null },
  options: { audioOnlyEventTypeIds?: number[]; video?: boolean; linkIsAudioOnly?: boolean } = {}
) {
  const { audioOnlyEventTypeIds = [AUDIO_ONLY_ID], video = true, linkIsAudioOnly = false } = options;
  const existsByMeetingUrlsAndEventTypeIds = vi.fn(async () => linkIsAudioOnly);
  const result = resolveNotetakerVideoRecorded({
    booking,
    config: {
      enabledPlatforms: getNotetakerConfig({}).enabledPlatforms,
      recallRecording: { retentionHours: 168, video, audioOnlyEventTypeIds },
    },
    bookingNotetakerRepository: { existsByMeetingUrlsAndEventTypeIds },
  });
  return { result, existsByMeetingUrlsAndEventTypeIds };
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
  });

  it("stays off when the instance records no video", async () => {
    expect(await resolve({ eventTypeId: 1, location: LINK }, { video: false }).result).toBe(false);
  });
});
