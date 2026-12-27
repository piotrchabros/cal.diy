import type {
  IBookingNotetakerRepository,
  NotetakerBookingContext,
} from "../repositories/interfaces/IBookingNotetakerRepository";
import { parseAdHocMeetingUrl } from "./adHocMeeting";
import type { NotetakerConfig } from "./config";
import { isNotetakerVideoRecordedForEventType } from "./config";
import { resolveMeetingLink } from "./eligibility";

// Ad-hoc meetings store the canonical link, booking integrations the provider's own form.
function getMeetingUrlForms(meetingUrl: string, config: Pick<NotetakerConfig, "enabledPlatforms">): string[] {
  const canonical = parseAdHocMeetingUrl(meetingUrl, config.enabledPlatforms);
  return Array.from(new Set([meetingUrl, ...(canonical.ok ? [canonical.meetingUrl] : [])]));
}

/**
 * Whether the bot may record video in this booking's meeting. The bot, the chat notice, the emails and the booking
 * page all ask here, so none of them can promise something else than what is recorded.
 *
 * An ad-hoc or calendar meeting has no event type, but its link can belong to a booking that does: a host who adds
 * the bot by pasting the link must not turn an audio-only meeting into a video recording. The same goes for a meeting
 * that an audio-only organization shares with another one, whichever of them the booking belongs to.
 */
export async function resolveNotetakerVideoRecorded(params: {
  booking: Pick<
    NotetakerBookingContext,
    "id" | "eventTypeId" | "location" | "metadata" | "references" | "startTime" | "endTime"
  >;
  config: Pick<NotetakerConfig, "recallRecording" | "enabledPlatforms">;
  bookingNotetakerRepository: Pick<
    IBookingNotetakerRepository,
    "existsByMeetingUrlsAndEventTypeIds" | "existsByMeetingAndOrganizationIds"
  >;
}): Promise<boolean> {
  const { booking, config, bookingNotetakerRepository } = params;
  const { audioOnlyEventTypeIds, audioOnlyOrganizationIds } = config.recallRecording;

  if (!isNotetakerVideoRecordedForEventType(config, booking.eventTypeId)) return false;

  if (audioOnlyOrganizationIds.length > 0) {
    // Never the raw location: "integrations:google:meet" is shared by unrelated bookings.
    const meetingUrl = resolveMeetingLink(booking);
    const isAudioOnly = await bookingNotetakerRepository.existsByMeetingAndOrganizationIds({
      bookingId: booking.id,
      meetingUrls: meetingUrl === null ? [] : getMeetingUrlForms(meetingUrl, config),
      startTime: booking.startTime,
      endTime: booking.endTime,
      organizationIds: audioOnlyOrganizationIds,
    });
    if (isAudioOnly) return false;
  }

  if (audioOnlyEventTypeIds.length === 0 || booking.eventTypeId !== null || !booking.location) return true;
  return !(await bookingNotetakerRepository.existsByMeetingUrlsAndEventTypeIds({
    meetingUrls: getMeetingUrlForms(booking.location, config),
    eventTypeIds: audioOnlyEventTypeIds,
  }));
}

/** The same decision for the public booking page, where no booking exists yet. */
export async function resolveNotetakerVideoRecordedForEventType(params: {
  eventTypeId: number;
  config: Pick<NotetakerConfig, "recallRecording">;
  bookingNotetakerRepository: Pick<IBookingNotetakerRepository, "isEventTypeInOrganizations">;
}): Promise<boolean> {
  const { eventTypeId, config, bookingNotetakerRepository } = params;
  const { audioOnlyOrganizationIds } = config.recallRecording;

  if (!isNotetakerVideoRecordedForEventType(config, eventTypeId)) return false;
  if (audioOnlyOrganizationIds.length === 0) return true;
  return !(await bookingNotetakerRepository.isEventTypeInOrganizations({
    eventTypeId,
    organizationIds: audioOnlyOrganizationIds,
  }));
}
