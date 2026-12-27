import type {
  IBookingNotetakerRepository,
  NotetakerBookingContext,
} from "../repositories/interfaces/IBookingNotetakerRepository";
import { parseAdHocMeetingUrl } from "./adHocMeeting";
import type { NotetakerConfig } from "./config";
import { isNotetakerVideoRecordedForEventType } from "./config";

/**
 * Whether the bot may record video in this booking's meeting. The bot, the chat notice, the emails and the booking
 * page all ask here, so none of them can promise something else than what is recorded.
 *
 * An ad-hoc or calendar meeting has no event type, but its link can belong to a booking that does: a host who adds
 * the bot by pasting the link must not turn an audio-only meeting into a video recording.
 */
export async function resolveNotetakerVideoRecorded(params: {
  booking: Pick<NotetakerBookingContext, "eventTypeId" | "location">;
  config: Pick<NotetakerConfig, "recallRecording" | "enabledPlatforms">;
  bookingNotetakerRepository: Pick<IBookingNotetakerRepository, "existsByMeetingUrlsAndEventTypeIds">;
}): Promise<boolean> {
  const { booking, config, bookingNotetakerRepository } = params;
  const { audioOnlyEventTypeIds } = config.recallRecording;

  if (!isNotetakerVideoRecordedForEventType(config, booking.eventTypeId)) return false;
  if (audioOnlyEventTypeIds.length === 0 || booking.eventTypeId !== null || !booking.location) return true;

  // Ad-hoc meetings store the canonical link, booking integrations the provider's own form.
  const canonical = parseAdHocMeetingUrl(booking.location, config.enabledPlatforms);
  const meetingUrls = Array.from(
    new Set([booking.location, ...(canonical.ok ? [canonical.meetingUrl] : [])])
  );
  return !(await bookingNotetakerRepository.existsByMeetingUrlsAndEventTypeIds({
    meetingUrls,
    eventTypeIds: audioOnlyEventTypeIds,
  }));
}
