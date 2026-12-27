import type { NotetakerSharingModeDto } from "@calcom/lib/dto/NotetakerEventTypeSharingDto";
import type { NotetakerChoiceSourceDto, NotetakerSessionStatusDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { NotetakerSummaryStatusDto } from "@calcom/lib/dto/NotetakerSummaryDto";

export type NotetakerBookingStatus = "CANCELLED" | "ACCEPTED" | "REJECTED" | "PENDING" | "AWAITING_HOST";

export type BookingNotetakerRecord = {
  bookingId: number;
  enabled: boolean;
  pendingDispatch: boolean;
  source: NotetakerChoiceSourceDto;
  appliedToSeries: boolean;
  rejoinBlocked: boolean;
  setByUserId: number | null;
  setAt: Date;
  attendeesNotifiedAt: Date | null;
  notifiedAttendeeEmails: string[];
};

export type NotetakerSharingGrantRecord = {
  bookingId: number;
  grantedByUserId: number | null;
  grantedAt: Date;
};

export type NotetakerAttendeeRecord = {
  email: string;
  name: string;
  locale: string | null;
  timeZone: string;
};

export type NotetakerBookingReferenceRecord = {
  type: string;
  /** The provider's id of the event. */
  uid: string;
  externalCalendarId: string | null;
  credentialId: number | null;
  delegationCredentialId: string | null;
};

/** `subscription` is the stored JSON string, unparsed. */
export type NotetakerWebPushSubscriptionRecord = { userId: number; subscription: string };

export type NotetakerBookingContext = {
  id: number;
  uid: string;
  userId: number | null;
  status: NotetakerBookingStatus;
  startTime: Date;
  endTime: Date;
  title: string;
  location: string | null;
  metadata: unknown;
  recurringEventId: string | null;
  eventTypeId: number | null;
  /** Effective sharing team: EventType.teamId, else the team chosen on a personal event type that has an owner. */
  teamId: number | null;
  /** Name of the effective sharing team. */
  teamName: string | null;
  /** EventType.team.parentId; null when the team is the one chosen on a personal event type. */
  organizationId: number | null;
  /** Owner of a personal event type, who must stay an accepted member of teamId. Null for a team event type. */
  sharingOwnerUserId: number | null;
  /** "HOSTS_ONLY" when the event type has no settings row or there is no event type. */
  sharingMode: NotetakerSharingModeDto;
  attendeeEmails: string[];
  /** Non-deleted references only. */
  references: { type: string; meetingUrl: string | null }[];
  /** EventType.hosts and EventType.users merged. */
  eventTypeHosts: { userId: number; email: string }[];
  organizer: { id: number; name: string | null; email: string; locale: string | null } | null;
  choice: BookingNotetakerRecord | null;
};

export type NotetakerSeriesBookingRecord = {
  bookingId: number;
  bookingUid: string;
  startTime: Date;
  endTime: Date;
  status: NotetakerBookingStatus;
  choice: BookingNotetakerRecord | null;
};

export type NotetakerBookingWithResultsSessionRecord = {
  bookingId: number;
  bookingUid: string;
  title: string;
  startTime: Date;
  eventTypeId: number;
  organizerUserId: number | null;
  organizerName: string | null;
  attendeeEmails: string[];
  /** Latest session (dispatchedAt desc, id desc) that has a transcript. */
  resultsSession: {
    id: string;
    colleagueSharingDisclosed: boolean;
    resultsDeletedAt: Date | null;
    summaryStatus: NotetakerSummaryStatusDto | null;
  } | null;
};

export type NotetakerAdHocBookingWithResultsSessionRecord = Omit<
  NotetakerBookingWithResultsSessionRecord,
  "eventTypeId"
> & {
  /** Team chosen in the booking metadata (notetakerSharingTeamId). */
  sharingTeamId: number;
  /** Null when the chosen team no longer exists. */
  sharingTeamName: string | null;
};

export type NotetakerAdHocBookingWithLatestSessionRecord = {
  bookingUid: string;
  location: string | null;
  choice: { enabled: boolean; pendingDispatch: boolean } | null;
  /** Status of the latest session (dispatchedAt desc, id desc); null when the booking has none. */
  latestSessionStatus: NotetakerSessionStatusDto | null;
};

export type NotetakerMeetingForWebhookRecord = {
  booking: {
    id: number;
    uid: string;
    title: string;
    startTime: Date;
    endTime: Date;
    status: NotetakerBookingStatus;
    location: string | null;
    metadata: unknown;
  };
  /** Null when the booking has no owner. */
  owner: { name: string | null; email: string; timeZone: string; locale: string | null } | null;
  /** NotetakerMeetingContact rows, ordered by createdAt asc, then email asc. */
  contacts: { email: string; name: string | null }[];
};

export interface IBookingNotetakerRepository {
  findByBookingId(bookingId: number): Promise<BookingNotetakerRecord | null>;
  findByBookingUidIncludeBooking(bookingUid: string): Promise<NotetakerBookingContext | null>;
  findByBookingIdIncludeBooking(bookingId: number): Promise<NotetakerBookingContext | null>;
  upsert(data: {
    bookingId: number;
    enabled: boolean;
    pendingDispatch: boolean;
    source: NotetakerChoiceSourceDto;
    appliedToSeries: boolean;
    setByUserId: number | null;
    setAt: Date;
    notifiedAttendeeEmails?: string[];
  }): Promise<BookingNotetakerRecord>;
  /** Sets enabled = false and pendingDispatch = false. */
  disable(bookingId: number): Promise<void>;
  /**
   * Atomic compare-and-swap: updateMany where bookingId matches AND pendingDispatch = true.
   * Resolves true when this call won the swap.
   */
  clearPendingDispatch(bookingId: number): Promise<boolean>;
  setPendingDispatch(bookingId: number, pendingDispatch: boolean): Promise<void>;
  setRejoinBlocked(bookingId: number, rejoinBlocked: boolean): Promise<void>;
  /** Ordered by booking.startTime ascending. */
  findEnabledIncludeBooking(params: {
    bookingStatuses: NotetakerBookingStatus[];
    startTimeLte: Date;
    endTimeGt?: Date;
    pendingDispatch?: boolean;
    limit: number;
  }): Promise<NotetakerBookingContext[]>;
  /** Ordered by startTime asc, then bookingId asc. Every status is returned; callers filter. */
  findByRecurringEventIdFromStartTime(params: {
    recurringEventId: string;
    startTimeGte: Date;
  }): Promise<NotetakerSeriesBookingRecord[]>;
  appendNotifiedAttendeeEmails(bookingId: number, emails: string[], at: Date): Promise<void>;
  findNotifiedAttendeeEmailsByRecurringEventId(recurringEventId: string): Promise<string[]>;
  findSharingGrant(bookingId: number): Promise<NotetakerSharingGrantRecord | null>;
  createSharingGrant(data: {
    bookingId: number;
    grantedByUserId: number | null;
  }): Promise<NotetakerSharingGrantRecord>;
  deleteSharingGrant(bookingId: number): Promise<boolean>;
  /**
   * The primary email ONLY when User.emailVerified is set, plus SecondaryEmail rows with
   * emailVerified set. An account whose primary email was never confirmed matches no attendee.
   */
  findVerifiedEmailsByUserId(userId: number): Promise<string[]>;
  /**
   * Atomic off-to-on. Creates the row with enabled = true and pendingDispatch = true, or flips a
   * row that has enabled = false AND rejoinBlocked = false. Resolves true only for the call that
   * made the change; false when the row is already enabled or is rejoin-blocked (nothing is
   * written). Never touches notifiedAttendeeEmails, attendeesNotifiedAt or rejoinBlocked.
   */
  enableIfDisabled(data: {
    bookingId: number;
    source: NotetakerChoiceSourceDto;
    appliedToSeries: boolean;
    setByUserId: number | null;
    setAt: Date;
  }): Promise<boolean>;
  /** The booking's current Attendee rows, ordered by id ascending. */
  findAttendeesByBookingId(bookingId: number): Promise<NotetakerAttendeeRecord[]>;
  /**
   * The booking's non-deleted BookingReference rows of exactly this type, ordered by id ascending.
   * Selects these five columns only; never the credential relation.
   */
  findReferencesByBookingIdAndType(params: {
    bookingId: number;
    type: string;
  }): Promise<NotetakerBookingReferenceRecord[]>;
  /**
   * Compare-and-swap off: updateMany where bookingId matches AND enabled = true, setting
   * enabled = false and pendingDispatch = false; every other column unchanged. Resolves true only
   * for the call that flipped the row.
   */
  disableIfEnabled(bookingId: number): Promise<boolean>;
  /**
   * At most one row per user: the most recent (highest id) NotificationsSubscriptions row of each
   * listed user, in the order the users first appear in userIds. Empty input gives [] without a query.
   */
  findWebPushSubscriptionsByUserIds(userIds: number[]): Promise<NotetakerWebPushSubscriptionRecord[]>;
  /** updateMany where bookingId matches; a missing row is a no-op. Touches no other column. */
  setAppliedToSeries(bookingId: number, appliedToSeries: boolean): Promise<void>;
  /**
   * Idempotent share. Inserts the grant row unless one exists for the booking. Resolves true only
   * for the call that inserted the row; false when a row was already there (nothing is written,
   * grantedByUserId and grantedAt of the existing row are kept). Never throws on a duplicate.
   */
  createSharingGrantIfMissing(data: { bookingId: number; grantedByUserId: number | null }): Promise<boolean>;
  /**
   * Bookings of the given event types that have at least one disclosed session with a transcript.
   * Ordered by startTime desc, id desc. Empty eventTypeIds gives [] without a query.
   */
  findByEventTypeIdsIncludeResultsSession(params: {
    eventTypeIds: number[];
    cursor: { startTime: Date; id: number } | null;
    limit: number;
  }): Promise<NotetakerBookingWithResultsSessionRecord[]>;
  /**
   * Ad-hoc bookings (no event type, metadata notetakerAdHoc = "true") whose chosen sharing team is
   * one of teamIds, with the same session criteria and order as findByEventTypeIdsIncludeResultsSession.
   * Empty teamIds gives [] without a query.
   */
  findAdHocBySharingTeamIdsIncludeResultsSession(params: {
    teamIds: number[];
    cursor: { startTime: Date; id: number } | null;
    limit: number;
  }): Promise<NotetakerAdHocBookingWithResultsSessionRecord[]>;
  /** Creates an ACCEPTED booking without an event type. Selects id and uid only. */
  createAdHocBooking(data: {
    uid: string;
    userId: number;
    title: string;
    startTime: Date;
    endTime: Date;
    location: string;
    metadata: Record<string, string>;
  }): Promise<{ id: number; uid: string }>;
  /** Whether a booking of one of the event types has a reference with one of the meeting links. */
  existsByMeetingUrlsAndEventTypeIds(params: {
    meetingUrls: string[];
    eventTypeIds: number[];
  }): Promise<boolean>;
  /**
   * Whether the booking belongs to one of the organizations through its organizer, its event type or an active
   * calendar meeting participant, or another active booking at the same time on one of the links does.
   */
  existsByMeetingAndOrganizationIds(params: {
    bookingId: number;
    meetingUrls: string[];
    startTime: Date;
    endTime: Date;
    organizationIds: number[];
  }): Promise<boolean>;
  /** Whether the event type's owner or team belongs to one of the organizations. */
  isEventTypeInOrganizations(params: { eventTypeId: number; organizationIds: number[] }): Promise<boolean>;
  /** The organization of the booking's host, also when the booking itself has none (personal event types). */
  findHostOrganizationId(bookingId: number): Promise<number | null>;
  /** Counts the user's ad-hoc bookings (metadata notetakerAdHoc = "true") created at or after `since`. */
  countAdHocByUserIdSince(params: { userId: number; since: Date }): Promise<number>;
  /**
   * The user's ACCEPTED ad-hoc bookings whose endTime is after `endTimeAfter`, ordered by id asc,
   * with the choice flags and the status of the latest session (dispatchedAt desc, id desc).
   */
  findAcceptedAdHocByUserIdIncludeLatestSession(params: {
    userId: number;
    endTimeAfter: Date;
  }): Promise<NotetakerAdHocBookingWithLatestSessionRecord[]>;
  /** The booking, its owner and its meeting contacts, for the transcript webhook of a booking without an event type. */
  findMeetingForWebhook(bookingId: number): Promise<NotetakerMeetingForWebhookRecord | null>;
}
