import type { NotetakerRecordedMediaDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { TFunction } from "i18next";

type NotetakerAttendeeNoticeTexts = { subject: string; title: string; body: string; howToObject: string };

/** One source for the HTML and the plain-text part, so the two never promise different things. */
export function getNotetakerAttendeeNoticeTexts(params: {
  t: TFunction;
  bookingTitle: string;
  bookingDate: string;
  hostName: string;
  isPending: boolean;
  recordedMedia?: NotetakerRecordedMediaDto;
}): NotetakerAttendeeNoticeTexts {
  const { t, bookingTitle, bookingDate, hostName, isPending, recordedMedia = "NONE" } = params;
  const bodyValues = { hostName, title: bookingTitle, date: bookingDate };

  if (recordedMedia === "NONE") {
    return {
      subject: t("notetaker_attendee_notice_email_subject", { title: bookingTitle }),
      title: t("notetaker_attendee_notice_email_title"),
      body: t(
        isPending ? "notetaker_attendee_notice_email_body_pending" : "notetaker_attendee_notice_email_body",
        bodyValues
      ),
      howToObject: t("notetaker_attendee_notice_email_how_to_object", { hostName }),
    };
  }

  const media = t(recordedMedia === "AUDIO" ? "notetaker_media_audio" : "notetaker_media_audio_and_video");
  return {
    subject: t("notetaker_attendee_notice_email_subject_recorded", { title: bookingTitle }),
    title: t("notetaker_attendee_notice_email_title_recorded"),
    body: t(
      isPending
        ? "notetaker_attendee_notice_email_body_recorded_pending"
        : "notetaker_attendee_notice_email_body_recorded",
      { ...bodyValues, media }
    ),
    howToObject: t("notetaker_attendee_notice_email_how_to_object_recorded", { hostName }),
  };
}
