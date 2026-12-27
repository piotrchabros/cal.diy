import type { NotetakerSummaryDto } from "./NotetakerSummaryDto";
import type { NotetakerTranscriptDto } from "./NotetakerTranscriptDto";

export type NotetakerSessionStatusDto =
  | "SCHEDULED"
  | "WAITING_TO_BE_ADMITTED"
  | "TRANSCRIBING"
  | "PROCESSING"
  | "READY"
  | "ENDED_EARLY"
  | "FAILED";

export type NotetakerOutcomeReasonDto =
  | "NOT_ADMITTED"
  | "MEETING_DID_NOT_START"
  | "NO_SPEECH_DETECTED"
  | "REMOVED_BY_PARTICIPANT"
  | "STOPPED_BY_HOST"
  | "INTERRUPTED"
  | "LENGTH_LIMIT_REACHED"
  | "MEETING_LINK_UNUSABLE";

export type NotetakerPlatformDto = "GOOGLE_MEET" | "MICROSOFT_TEAMS";

export type NotetakerChoiceSourceDto = "HOST" | "EVENT_TYPE_DEFAULT" | "CALENDAR_AUTO_JOIN";

export type NotetakerBotProviderDto = "SELF_HOSTED" | "RECALL" | "FAKE";

/** What the bot provider stores in addition to the transcript. */
export type NotetakerRecordedMediaDto = "NONE" | "AUDIO" | "AUDIO_AND_VIDEO";

export type NotetakerIneligibilityReasonDto =
  | "FEATURE_DISABLED"
  | "UNSUPPORTED_PLATFORM"
  | "CAL_VIDEO"
  | "IN_PERSON_OR_PHONE"
  | "NO_MEETING_LINK"
  | "BOOKING_NOT_ACTIVE"
  | "MEETING_ENDED"
  | "REJOIN_BLOCKED";

export type NotetakerViewerRoleDto = "HOST" | "PARTICIPANT" | "ATTENDEE" | "SHARED_VIEWER";

export type NotetakerAccessDto = {
  attendees: boolean;
  colleagues:
    | null
    | { route: "TEAM"; teamName: string }
    | { route: "SELECTED_PEOPLE"; people: { name: string }[] };
};

export type NotetakerMeetingContactDto = {
  email: string;
  name: string | null;
  source: "MANUAL" | "CALENDAR";
};

export type NotetakerStateDto = {
  bookingUid: string;
  featureEnabled: boolean;
  viewerRole: NotetakerViewerRoleDto;
  eligibility: {
    eligible: boolean;
    platform: NotetakerPlatformDto | null;
    reason: NotetakerIneligibilityReasonDto | null;
  };
  choice: {
    enabled: boolean;
    source: NotetakerChoiceSourceDto;
    appliedToSeries: boolean;
    setByName: string | null;
    setAt: string;
  } | null;
  status: NotetakerSessionStatusDto | null;
  canToggle: boolean;
  canStop: boolean;
  isRecurring: boolean;
  isAdHoc: boolean;
  isCalendarMeeting: boolean;
  recordedMedia?: NotetakerRecordedMediaDto;
  session: {
    id: string;
    status: NotetakerSessionStatusDto;
    outcomeReason: NotetakerOutcomeReasonDto | null;
    startedLate: boolean;
    joinRequestedAt: string | null;
    admittedAt: string | null;
    endedAt: string | null;
    interruptedAtMs: number | null;
    resultsDeletedAt: string | null;
  } | null;
  transcript: NotetakerTranscriptDto | null;
  summary: NotetakerSummaryDto | null;
  videoAvailable?: boolean;
  sharedWithAttendees: boolean;
  access?: NotetakerAccessDto;
  /** Host only: the meeting's CRM contacts, which are not attendees and receive no email. */
  meetingContacts?: NotetakerMeetingContactDto[];
  /** Host only: whether the latest transcript was already delivered to the transcript webhook. */
  transcriptWebhookSent?: boolean;
};

export type NotetakerEventTypeDefaultDto = {
  enabledByDefault: boolean;
  available: boolean;
  /** Only FEATURE_DISABLED, UNSUPPORTED_PLATFORM or CAL_VIDEO apply to an event type. */
  unavailableReason: NotetakerIneligibilityReasonDto | null;
};

export type NotetakerDisclosureDto = {
  enabledByDefault: boolean;
  onBehalfOf: string | null;
  supportedLocationTypes: string[];
  sharedWithColleagues?: boolean;
  recordedMedia?: NotetakerRecordedMediaDto;
};
