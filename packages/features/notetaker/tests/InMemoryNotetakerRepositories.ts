import type { NotetakerStoredActivityActionDto } from "@calcom/lib/dto/NotetakerActivityDto";
import type { NotetakerSharingModeDto } from "@calcom/lib/dto/NotetakerEventTypeSharingDto";
import type { NotetakerChoiceSourceDto, NotetakerSessionStatusDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { NotetakerSummaryStatusDto } from "@calcom/lib/dto/NotetakerSummaryDto";
import {
  NOTETAKER_AD_HOC_KEY,
  NOTETAKER_AD_HOC_SHARING_TEAM_KEY,
  readAdHocBookingMetadata,
} from "../lib/adHocMeeting";
import { NOTETAKER_LIVE_SESSION_STATUSES } from "../lib/sessionStateMachine";
import type { NotetakerSharingTeam } from "../lib/sharingScope";
import { deriveNotetakerSharingTeam } from "../lib/sharingScope";
import type {
  BookingNotetakerRecord,
  IBookingNotetakerRepository,
  NotetakerAdHocBookingWithLatestSessionRecord,
  NotetakerAdHocBookingWithResultsSessionRecord,
  NotetakerAttendeeRecord,
  NotetakerBookingContext,
  NotetakerBookingReferenceRecord,
  NotetakerBookingStatus,
  NotetakerBookingWithResultsSessionRecord,
  NotetakerMeetingForWebhookRecord,
  NotetakerSeriesBookingRecord,
  NotetakerSharingGrantRecord,
  NotetakerWebPushSubscriptionRecord,
} from "../repositories/interfaces/IBookingNotetakerRepository";
import type {
  EventTypeNotetakerSettingsRecord,
  IEventTypeNotetakerSettingsRepository,
  NotetakerEventTypeContext,
  NotetakerSharedEventTypeRecord,
  NotetakerSharingChangeRecord,
  NotetakerSharingMemberRecord,
} from "../repositories/interfaces/IEventTypeNotetakerSettingsRepository";
import type {
  INotetakerActivityRepository,
  NotetakerActivityRecord,
} from "../repositories/interfaces/INotetakerActivityRepository";
import type {
  INotetakerMeetingContactRepository,
  NotetakerMeetingContactRecord,
  NotetakerMeetingContactSource,
} from "../repositories/interfaces/INotetakerMeetingContactRepository";
import type {
  INotetakerSessionRepository,
  NotetakerSessionCreateInput,
  NotetakerSessionRecord,
  NotetakerSessionUpdateInput,
} from "../repositories/interfaces/INotetakerSessionRepository";
import type {
  INotetakerSummaryRepository,
  NotetakerSummaryRecord,
} from "../repositories/interfaces/INotetakerSummaryRepository";
import type {
  INotetakerTranscriptRepository,
  NotetakerPassageRecord,
  NotetakerTranscriptRecord,
} from "../repositories/interfaces/INotetakerTranscriptRepository";

type InMemoryBookingSeed = Omit<
  NotetakerBookingContext,
  "choice" | "teamId" | "teamName" | "organizationId" | "sharingOwnerUserId" | "sharingMode"
> & {
  teamId?: number | null;
  teamName?: string | null;
  organizationId?: number | null;
  sharingOwnerUserId?: number | null;
  /** Overrides the resolved mode, for one a real booking cannot reach, such as SELECTED_PEOPLE without an event type. */
  sharingMode?: NotetakerSharingModeDto;
};
type InMemoryEventTypeSeed = Omit<
  NotetakerEventTypeContext,
  | "settings"
  | "title"
  | "teamName"
  | "organizationId"
  | "effectiveSharingTeamId"
  | "effectiveSharingTeamName"
  | "sharingOwnerUserId"
> & {
  title?: string;
  teamName?: string | null;
  organizationId?: number | null;
};
type InMemoryUser = { name: string | null; email: string; avatarUrl: string | null; timeZone?: string };
type InMemorySharingMember = { userId: number; addedByUserId: number | null; addedAt: Date };

function copySeed(seed: InMemoryBookingSeed): InMemoryBookingSeed {
  return {
    ...seed,
    attendeeEmails: [...seed.attendeeEmails],
    references: seed.references.map((reference) => ({ ...reference })),
    eventTypeHosts: seed.eventTypeHosts.map((host) => ({ ...host })),
    organizer: seed.organizer ? { ...seed.organizer } : null,
  };
}

function copyEventTypeSeed(seed: InMemoryEventTypeSeed): InMemoryEventTypeSeed {
  return { ...seed };
}

function copyChoice(choice: BookingNotetakerRecord): BookingNotetakerRecord {
  return { ...choice, notifiedAttendeeEmails: [...choice.notifiedAttendeeEmails] };
}

function copyGrant(grant: NotetakerSharingGrantRecord): NotetakerSharingGrantRecord {
  return { ...grant };
}

function copyAttendee(attendee: NotetakerAttendeeRecord): NotetakerAttendeeRecord {
  return { ...attendee };
}

function copyReference(reference: NotetakerBookingReferenceRecord): NotetakerBookingReferenceRecord {
  return { ...reference };
}

function copySettings(settings: EventTypeNotetakerSettingsRecord): EventTypeNotetakerSettingsRecord {
  return { ...settings };
}

function copySession(session: NotetakerSessionRecord): NotetakerSessionRecord {
  return { ...session };
}

function copyTranscript(transcript: NotetakerTranscriptRecord): NotetakerTranscriptRecord {
  return { ...transcript };
}

function copyPassage(passage: NotetakerPassageRecord): NotetakerPassageRecord {
  return { ...passage };
}

function copySummary(summary: NotetakerSummaryRecord): NotetakerSummaryRecord {
  return {
    ...summary,
    keyPoints: [...summary.keyPoints],
    decisions: [...summary.decisions],
    topics: summary.topics.map((topic) => ({ ...topic, details: [...topic.details] })),
    actionItems: summary.actionItems.map((item) => ({ ...item })),
  };
}

function cloneDetail(detail: NotetakerActivityRecord["detail"]): NotetakerActivityRecord["detail"] {
  if (!detail) return null;
  return JSON.parse(JSON.stringify(detail));
}

function copyActivity(activity: NotetakerActivityRecord): NotetakerActivityRecord {
  return { ...activity, detail: cloneDetail(activity.detail) };
}

// Prisma ignores undefined keys in update data; null still writes null.
function applyDefined<T extends object>(target: T, patch: Partial<T>): void {
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = patch[key];
    if (value !== undefined) {
      target[key] = value as T[keyof T];
    }
  }
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareNumbers(a: number, b: number): number {
  return a - b;
}

function compareLatestSessionFirst(a: NotetakerSessionRecord, b: NotetakerSessionRecord): number {
  const byDispatchedAt = b.dispatchedAt.getTime() - a.dispatchedAt.getTime();
  if (byDispatchedAt !== 0) return byDispatchedAt;
  return compareStrings(b.id, a.id);
}

export class InMemoryNotetakerStore {
  readonly bookings = new Map<number, InMemoryBookingSeed>();
  // Bookings have no createdAt in the seed; createAdHocBooking and tests record it here, and
  // countAdHocByUserIdSince falls back to startTime for a booking without an entry.
  readonly bookingCreatedAt = new Map<number, Date>();
  readonly eventTypes = new Map<number, InMemoryEventTypeSeed>();
  readonly verifiedEmails = new Map<number, string[]>();
  readonly attendees = new Map<number, NotetakerAttendeeRecord[]>();
  readonly references = new Map<number, NotetakerBookingReferenceRecord[]>();
  readonly webPushSubscriptions = new Map<number, string[]>();
  readonly choices = new Map<number, BookingNotetakerRecord>();
  readonly sharingGrants = new Map<number, NotetakerSharingGrantRecord>();
  readonly eventTypeSettings = new Map<number, EventTypeNotetakerSettingsRecord>();
  readonly sharingMembers = new Map<number, InMemorySharingMember[]>();
  readonly sharingChanges: NotetakerSharingChangeRecord[] = [];
  readonly users = new Map<number, InMemoryUser>();
  readonly teams = new Map<number, string>();
  readonly organizationIds = new Set<number>();
  readonly userOrganizationIds = new Map<number, number>();
  // Active calendar meeting participants by booking id.
  readonly calendarParticipantUserIds = new Map<number, number[]>();
  readonly sessions = new Map<string, NotetakerSessionRecord>();
  readonly transcripts = new Map<string, NotetakerTranscriptRecord>();
  readonly passages = new Map<string, Map<number, NotetakerPassageRecord>>();
  readonly webhookDispatchedTranscriptIds = new Set<string>();
  readonly summaries = new Map<string, NotetakerSummaryRecord>();
  readonly activities: NotetakerActivityRecord[] = [];
  // Insertion order stands in for the createdAt asc ordering of listByBookingId.
  readonly meetingContacts = new Map<number, NotetakerMeetingContactRecord[]>();

  private idCounter = 0;

  // The interfaces tie-break on `id desc`. Under a fixed clock random uuids would make "latest"
  // non-deterministic; increasing ids make the latest-created row win.
  nextId(): string {
    this.idCounter += 1;
    return `00000000-0000-4000-8000-${String(this.idCounter).padStart(12, "0")}`;
  }

  addBooking(booking: InMemoryBookingSeed): void {
    this.bookings.set(booking.id, copySeed(booking));
  }

  removeBooking(bookingId: number): void {
    this.bookings.delete(bookingId);
    this.bookingCreatedAt.delete(bookingId);
    this.choices.delete(bookingId);
    this.sharingGrants.delete(bookingId);
    this.attendees.delete(bookingId);
    this.references.delete(bookingId);
    this.meetingContacts.delete(bookingId);

    const sessionIds = new Set<string>();
    for (const session of Array.from(this.sessions.values())) {
      if (session.bookingId === bookingId) sessionIds.add(session.id);
    }
    for (const sessionId of Array.from(sessionIds)) {
      this.sessions.delete(sessionId);
    }

    const transcriptIds: string[] = [];
    for (const transcript of Array.from(this.transcripts.values())) {
      if (transcript.bookingId === bookingId || sessionIds.has(transcript.sessionId)) {
        transcriptIds.push(transcript.id);
      }
    }
    for (const transcriptId of transcriptIds) {
      this.removeTranscript(transcriptId);
    }

    for (let i = this.activities.length - 1; i >= 0; i -= 1) {
      if (this.activities[i].bookingId === bookingId) this.activities.splice(i, 1);
    }
  }

  addEventType(eventType: InMemoryEventTypeSeed): void {
    this.eventTypes.set(eventType.id, copyEventTypeSeed(eventType));
  }

  setUser(userId: number, user: InMemoryUser): void {
    this.users.set(userId, { ...user });
  }

  getUser(userId: number): InMemoryUser {
    const user = this.users.get(userId);
    return user ? { ...user } : { name: null, email: `user${userId}@example.com`, avatarUrl: null };
  }

  // Creates the settings row when missing so tests need no event type seed.
  setSharingMode(eventTypeId: number, mode: NotetakerSharingModeDto): void {
    const existing = this.eventTypeSettings.get(eventTypeId);
    if (existing) {
      existing.sharingMode = mode;
      return;
    }
    this.eventTypeSettings.set(eventTypeId, {
      eventTypeId,
      enabledByDefault: false,
      updatedAt: new Date(),
      sharingMode: mode,
      sharingSetByUserId: null,
      sharingSetAt: null,
      sharingTeamId: null,
    });
  }

  setTeam(teamId: number, name: string): void {
    this.teams.set(teamId, name);
  }

  setOrganization(id: number, name: string): void {
    this.teams.set(id, name);
    this.organizationIds.add(id);
  }

  // Mirrors the foreign key: deleting a team sets sharingTeamId to null and keeps the settings row.
  removeTeam(teamId: number): void {
    this.teams.delete(teamId);
    this.organizationIds.delete(teamId);
    for (const settings of Array.from(this.eventTypeSettings.values())) {
      if (settings.sharingTeamId === teamId) settings.sharingTeamId = null;
    }
  }

  // Creates the settings row when missing, like setSharingMode.
  setSharingTeam(eventTypeId: number, teamId: number | null): void {
    const existing = this.eventTypeSettings.get(eventTypeId);
    if (existing) {
      existing.sharingTeamId = teamId;
      return;
    }
    this.eventTypeSettings.set(eventTypeId, {
      eventTypeId,
      enabledByDefault: false,
      updatedAt: new Date(),
      sharingMode: "HOSTS_ONLY",
      sharingSetByUserId: null,
      sharingSetAt: null,
      sharingTeamId: teamId,
    });
  }

  setSharingMembers(eventTypeId: number, userIds: number[]): void {
    const addedAt = new Date();
    this.sharingMembers.set(
      eventTypeId,
      userIds.map((userId) => ({ userId, addedByUserId: null, addedAt }))
    );
  }

  setVerifiedEmails(userId: number, emails: string[]): void {
    this.verifiedEmails.set(userId, [...emails]);
  }

  setAttendees(bookingId: number, attendees: NotetakerAttendeeRecord[]): void {
    this.attendees.set(bookingId, attendees.map(copyAttendee));
  }

  setReferences(bookingId: number, references: NotetakerBookingReferenceRecord[]): void {
    this.references.set(bookingId, references.map(copyReference));
  }

  setWebPushSubscriptions(userId: number, subscriptions: string[]): void {
    this.webPushSubscriptions.set(userId, [...subscriptions]);
  }

  removeTranscript(transcriptId: string): void {
    this.transcripts.delete(transcriptId);
    this.webhookDispatchedTranscriptIds.delete(transcriptId);
    this.passages.delete(transcriptId);
    this.summaries.delete(transcriptId);
  }
}

export class InMemoryBookingNotetakerRepository implements IBookingNotetakerRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  private toContext(seed: InMemoryBookingSeed): NotetakerBookingContext {
    const choice = this.store.choices.get(seed.id);
    const sharing = this.resolveSharing(seed);
    return {
      ...copySeed(seed),
      ...sharing,
      sharingMode: this.resolveSharingMode(seed, sharing),
      choice: choice ? copyChoice(choice) : null,
    };
  }

  private resolveSharingMode(
    seed: InMemoryBookingSeed,
    sharing: NotetakerSharingTeam
  ): NotetakerSharingModeDto {
    if (seed.sharingMode !== undefined) return seed.sharingMode;
    if (seed.eventTypeId !== null) {
      return this.store.eventTypeSettings.get(seed.eventTypeId)?.sharingMode ?? "HOSTS_ONLY";
    }
    return sharing.teamId !== null ? "TEAM" : "HOSTS_ONLY";
  }

  // Without an event type the chosen team can only come from the ad-hoc metadata; a team missing
  // from the store counts as deleted, like the batched team lookup in the Prisma repository.
  private resolveSharing(seed: InMemoryBookingSeed): NotetakerSharingTeam {
    if (seed.eventTypeId === null) {
      const { sharingTeamId } = readAdHocBookingMetadata(seed.metadata);
      const teamName = sharingTeamId !== null ? this.store.teams.get(sharingTeamId) : undefined;
      if (sharingTeamId !== null && teamName !== undefined) {
        return deriveNotetakerSharingTeam({
          eventTypeTeam: null,
          eventTypeUserId: seed.userId,
          chosenTeam: { id: sharingTeamId, name: teamName },
        });
      }
    }
    return {
      teamId: seed.teamId ?? null,
      teamName: seed.teamName ?? null,
      organizationId: seed.organizationId ?? null,
      sharingOwnerUserId: seed.sharingOwnerUserId ?? null,
    };
  }

  private bookingsByRecurringEventId(recurringEventId: string): InMemoryBookingSeed[] {
    return Array.from(this.store.bookings.values())
      .filter((booking) => booking.recurringEventId === recurringEventId)
      .sort((a, b) => compareNumbers(a.id, b.id));
  }

  async findByBookingId(bookingId: number): Promise<BookingNotetakerRecord | null> {
    const choice = this.store.choices.get(bookingId);
    return choice ? copyChoice(choice) : null;
  }

  async findByBookingUidIncludeBooking(bookingUid: string): Promise<NotetakerBookingContext | null> {
    for (const seed of Array.from(this.store.bookings.values())) {
      if (seed.uid === bookingUid) return this.toContext(seed);
    }
    return null;
  }

  async findByBookingIdIncludeBooking(bookingId: number): Promise<NotetakerBookingContext | null> {
    const seed = this.store.bookings.get(bookingId);
    return seed ? this.toContext(seed) : null;
  }

  async upsert(data: {
    bookingId: number;
    enabled: boolean;
    pendingDispatch: boolean;
    source: NotetakerChoiceSourceDto;
    appliedToSeries: boolean;
    setByUserId: number | null;
    setAt: Date;
    notifiedAttendeeEmails?: string[];
  }): Promise<BookingNotetakerRecord> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    const existing = this.store.choices.get(data.bookingId);
    if (!existing) {
      const created: BookingNotetakerRecord = {
        bookingId: data.bookingId,
        enabled: data.enabled,
        pendingDispatch: data.pendingDispatch,
        source: data.source,
        appliedToSeries: data.appliedToSeries,
        rejoinBlocked: false,
        setByUserId: data.setByUserId,
        setAt: data.setAt,
        attendeesNotifiedAt: null,
        notifiedAttendeeEmails: [...(data.notifiedAttendeeEmails ?? [])],
      };
      this.store.choices.set(data.bookingId, created);
      return copyChoice(created);
    }
    existing.enabled = data.enabled;
    existing.pendingDispatch = data.pendingDispatch;
    existing.source = data.source;
    existing.appliedToSeries = data.appliedToSeries;
    existing.setByUserId = data.setByUserId;
    existing.setAt = data.setAt;
    if (data.notifiedAttendeeEmails !== undefined) {
      existing.notifiedAttendeeEmails = [...data.notifiedAttendeeEmails];
    }
    return copyChoice(existing);
  }

  // No await before the write: the check and the mutation must be one synchronous step so
  // concurrent callers cannot both win, mirroring the conditional update in the Prisma repository.
  async enableIfDisabled(data: {
    bookingId: number;
    source: NotetakerChoiceSourceDto;
    appliedToSeries: boolean;
    setByUserId: number | null;
    setAt: Date;
  }): Promise<boolean> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    const existing = this.store.choices.get(data.bookingId);
    if (!existing) {
      this.store.choices.set(data.bookingId, {
        bookingId: data.bookingId,
        enabled: true,
        pendingDispatch: true,
        source: data.source,
        appliedToSeries: data.appliedToSeries,
        rejoinBlocked: false,
        setByUserId: data.setByUserId,
        setAt: data.setAt,
        attendeesNotifiedAt: null,
        notifiedAttendeeEmails: [],
      });
      return true;
    }
    if (existing.enabled || existing.rejoinBlocked) return false;
    existing.enabled = true;
    existing.pendingDispatch = true;
    existing.source = data.source;
    existing.appliedToSeries = data.appliedToSeries;
    existing.setByUserId = data.setByUserId;
    existing.setAt = data.setAt;
    return true;
  }

  async disable(bookingId: number): Promise<void> {
    const choice = this.store.choices.get(bookingId);
    if (!choice) return;
    choice.enabled = false;
    choice.pendingDispatch = false;
  }

  // No await before the write, as in enableIfDisabled: concurrent callers must not both win.
  async disableIfEnabled(bookingId: number): Promise<boolean> {
    const choice = this.store.choices.get(bookingId);
    if (!choice || !choice.enabled) return false;
    choice.enabled = false;
    choice.pendingDispatch = false;
    return true;
  }

  async clearPendingDispatch(bookingId: number): Promise<boolean> {
    const choice = this.store.choices.get(bookingId);
    if (!choice || !choice.pendingDispatch) return false;
    choice.pendingDispatch = false;
    return true;
  }

  async setPendingDispatch(bookingId: number, pendingDispatch: boolean): Promise<void> {
    const choice = this.store.choices.get(bookingId);
    if (!choice) return;
    choice.pendingDispatch = pendingDispatch;
  }

  async setRejoinBlocked(bookingId: number, rejoinBlocked: boolean): Promise<void> {
    const choice = this.store.choices.get(bookingId);
    if (!choice) return;
    choice.rejoinBlocked = rejoinBlocked;
  }

  async findEnabledIncludeBooking(params: {
    bookingStatuses: NotetakerBookingStatus[];
    startTimeLte: Date;
    endTimeGt?: Date;
    pendingDispatch?: boolean;
    limit: number;
  }): Promise<NotetakerBookingContext[]> {
    const matches: InMemoryBookingSeed[] = [];
    for (const choice of Array.from(this.store.choices.values())) {
      if (!choice.enabled) continue;
      const booking = this.store.bookings.get(choice.bookingId);
      if (!booking) continue;
      if (!params.bookingStatuses.includes(booking.status)) continue;
      if (booking.startTime.getTime() > params.startTimeLte.getTime()) continue;
      if (params.endTimeGt !== undefined && booking.endTime.getTime() <= params.endTimeGt.getTime()) continue;
      if (params.pendingDispatch !== undefined && choice.pendingDispatch !== params.pendingDispatch) continue;
      matches.push(booking);
    }
    matches.sort(
      (a, b) => compareNumbers(a.startTime.getTime(), b.startTime.getTime()) || compareNumbers(a.id, b.id)
    );
    return matches.slice(0, params.limit).map((booking) => this.toContext(booking));
  }

  async createAdHocBooking(data: {
    uid: string;
    userId: number;
    title: string;
    startTime: Date;
    endTime: Date;
    location: string;
    metadata: Record<string, string>;
  }): Promise<{ id: number; uid: string }> {
    for (const existing of Array.from(this.store.bookings.values())) {
      if (existing.uid === data.uid) {
        throw new Error(`InMemoryNotetakerStore: booking uid ${data.uid} already exists`);
      }
    }
    const id = Math.max(0, ...Array.from(this.store.bookings.keys())) + 1;
    const user = this.store.getUser(data.userId);
    this.store.addBooking({
      id,
      uid: data.uid,
      userId: data.userId,
      status: "ACCEPTED",
      startTime: data.startTime,
      endTime: data.endTime,
      title: data.title,
      location: data.location,
      metadata: { ...data.metadata },
      recurringEventId: null,
      eventTypeId: null,
      attendeeEmails: [],
      references: [],
      eventTypeHosts: [],
      organizer: { id: data.userId, name: user.name, email: user.email, locale: null },
    });
    this.store.bookingCreatedAt.set(id, new Date());
    return { id, uid: data.uid };
  }

  // The seeds keep no reference links, so the booking's location stands in for them.
  async existsByMeetingUrlsAndEventTypeIds(params: {
    meetingUrls: string[];
    eventTypeIds: number[];
  }): Promise<boolean> {
    return Array.from(this.store.bookings.values()).some(
      (booking) =>
        booking.eventTypeId !== null &&
        params.eventTypeIds.includes(booking.eventTypeId) &&
        booking.location !== null &&
        params.meetingUrls.includes(booking.location)
    );
  }

  async existsByMeetingAndOrganizationIds(params: {
    bookingId: number;
    meetingUrls: string[];
    startTime: Date;
    endTime: Date;
    organizationIds: number[];
  }): Promise<boolean> {
    const { bookingId, meetingUrls, startTime, endTime, organizationIds } = params;
    const inOrganizations = (userId: number | null) => {
      const organizationId = userId === null ? undefined : this.store.userOrganizationIds.get(userId);
      return organizationId !== undefined && organizationIds.includes(organizationId);
    };
    for (const booking of Array.from(this.store.bookings.values())) {
      const sharesMeeting =
        booking.status !== "CANCELLED" &&
        booking.status !== "REJECTED" &&
        booking.startTime < endTime &&
        booking.endTime > startTime &&
        [booking.location, ...booking.references.map((reference) => reference.meetingUrl)].some(
          (url) => url !== null && meetingUrls.includes(url)
        );
      if (booking.id !== bookingId && !sharesMeeting) continue;
      if (inOrganizations(booking.userId)) return true;
      if ((this.store.calendarParticipantUserIds.get(booking.id) ?? []).some(inOrganizations)) return true;
      if (
        booking.eventTypeId !== null &&
        (await this.isEventTypeInOrganizations({ eventTypeId: booking.eventTypeId, organizationIds }))
      ) {
        return true;
      }
    }
    return false;
  }

  async isEventTypeInOrganizations(params: {
    eventTypeId: number;
    organizationIds: number[];
  }): Promise<boolean> {
    const eventType = this.store.eventTypes.get(params.eventTypeId);
    if (!eventType) return false;
    const ownerOrganizationId =
      eventType.userId === null ? undefined : this.store.userOrganizationIds.get(eventType.userId);
    return [ownerOrganizationId, eventType.teamId, eventType.organizationId].some(
      (id) => typeof id === "number" && params.organizationIds.includes(id)
    );
  }

  async findHostOrganizationId(bookingId: number): Promise<number | null> {
    const userId = this.store.bookings.get(bookingId)?.userId ?? null;
    return userId === null ? null : (this.store.userOrganizationIds.get(userId) ?? null);
  }

  async countAdHocByUserIdSince(params: { userId: number; since: Date }): Promise<number> {
    return Array.from(this.store.bookings.values()).filter(
      (booking) =>
        booking.userId === params.userId &&
        this.isAdHoc(booking) &&
        (this.store.bookingCreatedAt.get(booking.id) ?? booking.startTime).getTime() >= params.since.getTime()
    ).length;
  }

  async findAcceptedAdHocByUserIdIncludeLatestSession(params: {
    userId: number;
    endTimeAfter: Date;
  }): Promise<NotetakerAdHocBookingWithLatestSessionRecord[]> {
    return Array.from(this.store.bookings.values())
      .filter(
        (booking) =>
          booking.userId === params.userId &&
          booking.status === "ACCEPTED" &&
          booking.endTime.getTime() > params.endTimeAfter.getTime() &&
          this.isAdHoc(booking)
      )
      .sort((a, b) => compareNumbers(a.id, b.id))
      .map((booking) => {
        const choice = this.store.choices.get(booking.id);
        const [latestSession] = Array.from(this.store.sessions.values())
          .filter((session) => session.bookingId === booking.id)
          .sort(compareLatestSessionFirst);
        return {
          bookingUid: booking.uid,
          location: booking.location,
          choice: choice ? { enabled: choice.enabled, pendingDispatch: choice.pendingDispatch } : null,
          latestSessionStatus: latestSession?.status ?? null,
        };
      });
  }

  // The owner comes from the seed organizer; its time zone from setUser, else "UTC".
  async findMeetingForWebhook(bookingId: number): Promise<NotetakerMeetingForWebhookRecord | null> {
    const seed = this.store.bookings.get(bookingId);
    if (!seed) return null;
    const organizer = seed.userId !== null ? seed.organizer : null;
    return {
      booking: {
        id: seed.id,
        uid: seed.uid,
        title: seed.title,
        startTime: seed.startTime,
        endTime: seed.endTime,
        status: seed.status,
        location: seed.location,
        metadata: seed.metadata,
      },
      owner: organizer
        ? {
            name: organizer.name,
            email: organizer.email,
            timeZone: this.store.users.get(organizer.id)?.timeZone ?? "UTC",
            locale: organizer.locale,
          }
        : null,
      contacts: (this.store.meetingContacts.get(bookingId) ?? []).map((contact) => ({
        email: contact.email,
        name: contact.name,
      })),
    };
  }

  private isAdHoc(booking: InMemoryBookingSeed): boolean {
    return readAdHocBookingMetadata(booking.metadata).isAdHoc;
  }

  async findByRecurringEventIdFromStartTime(params: {
    recurringEventId: string;
    startTimeGte: Date;
  }): Promise<NotetakerSeriesBookingRecord[]> {
    return this.bookingsByRecurringEventId(params.recurringEventId)
      .filter((booking) => booking.startTime.getTime() >= params.startTimeGte.getTime())
      .sort(
        (a, b) => compareNumbers(a.startTime.getTime(), b.startTime.getTime()) || compareNumbers(a.id, b.id)
      )
      .map((booking) => {
        const choice = this.store.choices.get(booking.id);
        return {
          bookingId: booking.id,
          bookingUid: booking.uid,
          startTime: booking.startTime,
          endTime: booking.endTime,
          status: booking.status,
          choice: choice ? copyChoice(choice) : null,
        };
      });
  }

  async appendNotifiedAttendeeEmails(bookingId: number, emails: string[], at: Date): Promise<void> {
    const choice = this.store.choices.get(bookingId);
    if (!choice) return;
    choice.notifiedAttendeeEmails.push(...emails);
    choice.attendeesNotifiedAt = at;
  }

  async findNotifiedAttendeeEmailsByRecurringEventId(recurringEventId: string): Promise<string[]> {
    const seen = new Set<string>();
    for (const booking of this.bookingsByRecurringEventId(recurringEventId)) {
      const choice = this.store.choices.get(booking.id);
      if (!choice) continue;
      for (const email of choice.notifiedAttendeeEmails) seen.add(email);
    }
    return Array.from(seen);
  }

  async findAttendeesByBookingId(bookingId: number): Promise<NotetakerAttendeeRecord[]> {
    const seed = this.store.bookings.get(bookingId);
    if (!seed) return [];
    const given = this.store.attendees.get(bookingId);
    if (given) return given.map(copyAttendee);
    return seed.attendeeEmails.map((email) => ({ email, name: email, locale: null, timeZone: "UTC" }));
  }

  async findReferencesByBookingIdAndType(params: {
    bookingId: number;
    type: string;
  }): Promise<NotetakerBookingReferenceRecord[]> {
    const given = this.store.references.get(params.bookingId) ?? [];
    return given.filter((reference) => reference.type === params.type).map(copyReference);
  }

  async findSharingGrant(bookingId: number): Promise<NotetakerSharingGrantRecord | null> {
    const grant = this.store.sharingGrants.get(bookingId);
    return grant ? copyGrant(grant) : null;
  }

  async createSharingGrant(data: {
    bookingId: number;
    grantedByUserId: number | null;
  }): Promise<NotetakerSharingGrantRecord> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    if (this.store.sharingGrants.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: sharing grant for booking ${data.bookingId} already exists`);
    }
    const grant: NotetakerSharingGrantRecord = {
      bookingId: data.bookingId,
      grantedByUserId: data.grantedByUserId,
      grantedAt: new Date(),
    };
    this.store.sharingGrants.set(data.bookingId, grant);
    return copyGrant(grant);
  }

  async deleteSharingGrant(bookingId: number): Promise<boolean> {
    return this.store.sharingGrants.delete(bookingId);
  }

  async findVerifiedEmailsByUserId(userId: number): Promise<string[]> {
    return [...(this.store.verifiedEmails.get(userId) ?? [])];
  }

  async findWebPushSubscriptionsByUserIds(userIds: number[]): Promise<NotetakerWebPushSubscriptionRecord[]> {
    const result: NotetakerWebPushSubscriptionRecord[] = [];
    Array.from(new Set(userIds)).forEach((userId) => {
      const subscriptions = this.store.webPushSubscriptions.get(userId);
      if (!subscriptions || subscriptions.length === 0) return;
      // The last entry stands for the highest id, which is the row the Prisma repository keeps.
      result.push({ userId, subscription: subscriptions[subscriptions.length - 1] });
    });
    return result;
  }

  async setAppliedToSeries(bookingId: number, appliedToSeries: boolean): Promise<void> {
    const choice = this.store.choices.get(bookingId);
    if (!choice) return;
    choice.appliedToSeries = appliedToSeries;
  }

  async createSharingGrantIfMissing(data: {
    bookingId: number;
    grantedByUserId: number | null;
  }): Promise<boolean> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    // No await between the check and the write, so concurrent calls give exactly one true.
    if (this.store.sharingGrants.has(data.bookingId)) return false;
    this.store.sharingGrants.set(data.bookingId, {
      bookingId: data.bookingId,
      grantedByUserId: data.grantedByUserId,
      grantedAt: new Date(),
    });
    return true;
  }

  async findByEventTypeIdsIncludeResultsSession(params: {
    eventTypeIds: number[];
    cursor: { startTime: Date; id: number } | null;
    limit: number;
  }): Promise<NotetakerBookingWithResultsSessionRecord[]> {
    if (params.eventTypeIds.length === 0) return [];
    const eventTypeIds = new Set(params.eventTypeIds);
    const records: NotetakerBookingWithResultsSessionRecord[] = [];
    for (const { seed, record } of this.findWithResultsSession(
      (seed) => seed.eventTypeId !== null && eventTypeIds.has(seed.eventTypeId),
      params.cursor,
      params.limit
    )) {
      // The predicate guarantees an event type; the null check narrows the type.
      if (seed.eventTypeId === null) continue;
      records.push({ ...record, eventTypeId: seed.eventTypeId });
    }
    return records;
  }

  async findAdHocBySharingTeamIdsIncludeResultsSession(params: {
    teamIds: number[];
    cursor: { startTime: Date; id: number } | null;
    limit: number;
  }): Promise<NotetakerAdHocBookingWithResultsSessionRecord[]> {
    if (params.teamIds.length === 0) return [];
    // Raw string equality, like the Prisma JSON path filter, rather than the lenient metadata reader.
    const wantedTeamIds = new Set(params.teamIds.map(String));
    const sharingTeamIdOf = (seed: InMemoryBookingSeed): number | null => {
      const metadata = seed.metadata;
      if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return null;
      const record = metadata as Record<string, unknown>;
      const rawTeamId = record[NOTETAKER_AD_HOC_SHARING_TEAM_KEY];
      if (record[NOTETAKER_AD_HOC_KEY] !== "true" || typeof rawTeamId !== "string") return null;
      return wantedTeamIds.has(rawTeamId) ? Number(rawTeamId) : null;
    };

    const records: NotetakerAdHocBookingWithResultsSessionRecord[] = [];
    for (const { seed, record } of this.findWithResultsSession(
      (seed) => seed.eventTypeId === null && sharingTeamIdOf(seed) !== null,
      params.cursor,
      params.limit
    )) {
      const sharingTeamId = sharingTeamIdOf(seed);
      if (sharingTeamId === null) continue;
      records.push({
        ...record,
        sharingTeamId,
        sharingTeamName: this.store.teams.get(sharingTeamId) ?? null,
      });
    }
    return records;
  }

  private findWithResultsSession(
    matches: (seed: InMemoryBookingSeed) => boolean,
    cursor: { startTime: Date; id: number } | null,
    limit: number
  ): { seed: InMemoryBookingSeed; record: Omit<NotetakerBookingWithResultsSessionRecord, "eventTypeId"> }[] {
    const transcriptSessionIds = new Set<string>();
    for (const transcript of Array.from(this.store.transcripts.values())) {
      transcriptSessionIds.add(transcript.sessionId);
    }

    const rows: { seed: InMemoryBookingSeed; sessions: NotetakerSessionRecord[] }[] = [];
    for (const seed of Array.from(this.store.bookings.values())) {
      if (!matches(seed)) continue;
      if (cursor !== null) {
        const startMs = seed.startTime.getTime();
        const cursorMs = cursor.startTime.getTime();
        if (startMs > cursorMs || (startMs === cursorMs && seed.id >= cursor.id)) continue;
      }
      const sessions = Array.from(this.store.sessions.values())
        .filter((session) => session.bookingId === seed.id && transcriptSessionIds.has(session.id))
        .sort(compareLatestSessionFirst);
      if (!sessions.some((session) => session.colleagueSharingDisclosed)) continue;
      rows.push({ seed, sessions });
    }
    rows.sort(
      (a, b) =>
        compareNumbers(b.seed.startTime.getTime(), a.seed.startTime.getTime()) ||
        compareNumbers(b.seed.id, a.seed.id)
    );

    return rows.slice(0, limit).map(({ seed, sessions }) => {
      const latest = sessions[0];
      const transcript = Array.from(this.store.transcripts.values()).find(
        (candidate) => candidate.sessionId === latest.id
      );
      const summary = transcript ? this.store.summaries.get(transcript.id) : undefined;
      return {
        seed,
        record: {
          bookingId: seed.id,
          bookingUid: seed.uid,
          title: seed.title,
          startTime: seed.startTime,
          organizerUserId: seed.userId,
          organizerName: seed.organizer?.name ?? null,
          attendeeEmails: [...seed.attendeeEmails],
          resultsSession: {
            id: latest.id,
            colleagueSharingDisclosed: latest.colleagueSharingDisclosed,
            resultsDeletedAt: latest.resultsDeletedAt,
            summaryStatus: summary ? summary.status : null,
          },
        },
      };
    });
  }
}

export class InMemoryEventTypeNotetakerSettingsRepository implements IEventTypeNotetakerSettingsRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  async findByEventTypeId(eventTypeId: number): Promise<EventTypeNotetakerSettingsRecord | null> {
    const settings = this.store.eventTypeSettings.get(eventTypeId);
    return settings ? copySettings(settings) : null;
  }

  async upsert(data: {
    eventTypeId: number;
    enabledByDefault: boolean;
  }): Promise<EventTypeNotetakerSettingsRecord> {
    if (!this.store.eventTypes.has(data.eventTypeId)) {
      throw new Error(`InMemoryNotetakerStore: event type ${data.eventTypeId} does not exist`);
    }
    const existing = this.store.eventTypeSettings.get(data.eventTypeId);
    const settings: EventTypeNotetakerSettingsRecord = {
      eventTypeId: data.eventTypeId,
      enabledByDefault: data.enabledByDefault,
      updatedAt: new Date(),
      sharingMode: existing?.sharingMode ?? "HOSTS_ONLY",
      sharingSetByUserId: existing?.sharingSetByUserId ?? null,
      sharingSetAt: existing?.sharingSetAt ?? null,
      sharingTeamId: existing?.sharingTeamId ?? null,
    };
    this.store.eventTypeSettings.set(data.eventTypeId, settings);
    return copySettings(settings);
  }

  async findByEventTypeIdIncludeEventType(eventTypeId: number): Promise<NotetakerEventTypeContext | null> {
    const seed = this.store.eventTypes.get(eventTypeId);
    if (!seed) return null;
    const settings = this.store.eventTypeSettings.get(eventTypeId);
    const sharingTeam = this.deriveSharingTeam(seed);
    return {
      ...copyEventTypeSeed(seed),
      title: seed.title ?? "",
      teamName: seed.teamName ?? null,
      organizationId: seed.organizationId ?? null,
      effectiveSharingTeamId: sharingTeam.teamId,
      // A seed without a team name reports null here as it does in teamName, not the "" the derivation needs.
      effectiveSharingTeamName: seed.teamId !== null ? (seed.teamName ?? null) : sharingTeam.teamName,
      sharingOwnerUserId: sharingTeam.sharingOwnerUserId,
      settings: settings ? copySettings(settings) : null,
    };
  }

  async updateSharing(data: {
    eventTypeId: number;
    sharingMode: NotetakerSharingModeDto;
    sharingSetByUserId: number | null;
    sharingSetAt: Date;
    memberUserIds?: number[];
    sharingTeamId?: number | null;
    change: Omit<
      NotetakerSharingChangeRecord,
      "id" | "eventTypeId" | "createdAt" | "previousTeamName" | "newTeamName"
    > & { previousTeamName?: string | null; newTeamName?: string | null };
  }): Promise<void> {
    if (!this.store.eventTypes.has(data.eventTypeId)) {
      throw new Error(`InMemoryNotetakerStore: event type ${data.eventTypeId} does not exist`);
    }
    const existing = this.store.eventTypeSettings.get(data.eventTypeId);
    this.store.eventTypeSettings.set(data.eventTypeId, {
      eventTypeId: data.eventTypeId,
      enabledByDefault: existing?.enabledByDefault ?? false,
      updatedAt: new Date(),
      sharingMode: data.sharingMode,
      sharingSetByUserId: data.sharingSetByUserId,
      sharingSetAt: data.sharingSetAt,
      sharingTeamId:
        data.sharingTeamId !== undefined ? data.sharingTeamId : (existing?.sharingTeamId ?? null),
    });

    if (data.memberUserIds !== undefined) {
      const wanted = new Set(data.memberUserIds);
      const current = this.store.sharingMembers.get(data.eventTypeId) ?? [];
      const kept = current.filter((member) => wanted.has(member.userId));
      const keptIds = new Set(kept.map((member) => member.userId));
      const addedAt = new Date();
      for (const userId of data.memberUserIds) {
        if (keptIds.has(userId)) continue;
        keptIds.add(userId);
        kept.push({ userId, addedByUserId: data.sharingSetByUserId, addedAt });
      }
      this.store.sharingMembers.set(data.eventTypeId, kept);
    }

    this.store.sharingChanges.push({
      ...data.change,
      addedUserNames: [...data.change.addedUserNames],
      removedUserNames: [...data.change.removedUserNames],
      previousTeamName: data.change.previousTeamName ?? null,
      newTeamName: data.change.newTeamName ?? null,
      id: this.store.nextId(),
      eventTypeId: data.eventTypeId,
      createdAt: new Date(),
    });
  }

  async findSharingMembersIncludeUser(eventTypeId: number): Promise<NotetakerSharingMemberRecord[]> {
    const members = [...(this.store.sharingMembers.get(eventTypeId) ?? [])].sort(
      (a, b) => compareNumbers(a.addedAt.getTime(), b.addedAt.getTime()) || compareNumbers(a.userId, b.userId)
    );
    return members.map((member) => {
      const user = this.store.getUser(member.userId);
      return {
        userId: member.userId,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
        addedAt: member.addedAt,
      };
    });
  }

  async hasSharingMember(params: { eventTypeId: number; userId: number }): Promise<boolean> {
    return (this.store.sharingMembers.get(params.eventTypeId) ?? []).some(
      (member) => member.userId === params.userId
    );
  }

  async findSharingChangesByEventTypeIdSince(params: {
    eventTypeId: number;
    since: Date;
    limit: number;
  }): Promise<NotetakerSharingChangeRecord[]> {
    return this.store.sharingChanges
      .filter(
        (change) =>
          change.eventTypeId === params.eventTypeId && change.createdAt.getTime() >= params.since.getTime()
      )
      .sort(
        (a, b) => compareNumbers(b.createdAt.getTime(), a.createdAt.getTime()) || compareStrings(b.id, a.id)
      )
      .slice(0, params.limit)
      .map((change) => ({
        ...change,
        addedUserNames: [...change.addedUserNames],
        removedUserNames: [...change.removedUserNames],
      }));
  }

  async findByTeamIdsAndSharingModeIncludeEventType(params: {
    teamIds: number[];
    sharingMode: NotetakerSharingModeDto;
  }): Promise<NotetakerSharedEventTypeRecord[]> {
    if (params.teamIds.length === 0) return [];
    const teamIds = new Set(params.teamIds);
    const result: NotetakerSharedEventTypeRecord[] = [];
    for (const seed of Array.from(this.store.eventTypes.values())) {
      const settings = this.store.eventTypeSettings.get(seed.id);
      if (!settings || settings.sharingMode !== params.sharingMode) continue;
      const shared = this.toSharedEventType(seed, settings.sharingMode);
      if (shared && teamIds.has(shared.teamId)) result.push(shared);
    }
    return result.sort((a, b) => compareNumbers(a.eventTypeId, b.eventTypeId));
  }

  async findBySharingMemberUserIdIncludeEventType(params: {
    userId: number;
  }): Promise<NotetakerSharedEventTypeRecord[]> {
    const result: NotetakerSharedEventTypeRecord[] = [];
    for (const [eventTypeId, members] of Array.from(this.store.sharingMembers.entries())) {
      if (!members.some((member) => member.userId === params.userId)) continue;
      const seed = this.store.eventTypes.get(eventTypeId);
      if (!seed) continue;
      const sharingMode = this.store.eventTypeSettings.get(eventTypeId)?.sharingMode ?? "HOSTS_ONLY";
      const shared = this.toSharedEventType(seed, sharingMode);
      if (shared) result.push(shared);
    }
    return result.sort((a, b) => compareNumbers(a.eventTypeId, b.eventTypeId));
  }

  async findTeamsByIds(params: { teamIds: number[] }): Promise<{ teamId: number; teamName: string }[]> {
    const result: { teamId: number; teamName: string }[] = [];
    for (const teamId of Array.from(new Set(params.teamIds))) {
      const teamName = this.store.teams.get(teamId);
      if (teamName !== undefined && !this.store.organizationIds.has(teamId))
        result.push({ teamId, teamName });
    }
    return result.sort(
      (a, b) => compareStrings(a.teamName, b.teamName) || compareNumbers(a.teamId, b.teamId)
    );
  }

  async findTeamsAndOrganizationsByIds(params: {
    teamIds: number[];
  }): Promise<{ teamId: number; teamName: string; isOrganization: boolean }[]> {
    const result: { teamId: number; teamName: string; isOrganization: boolean }[] = [];
    for (const teamId of Array.from(new Set(params.teamIds))) {
      const teamName = this.store.teams.get(teamId);
      if (teamName === undefined) continue;
      result.push({ teamId, teamName, isOrganization: this.store.organizationIds.has(teamId) });
    }
    return result.sort(
      (a, b) =>
        Number(b.isOrganization) - Number(a.isOrganization) ||
        compareStrings(a.teamName, b.teamName) ||
        compareNumbers(a.teamId, b.teamId)
    );
  }

  private deriveSharingTeam(seed: InMemoryEventTypeSeed): NotetakerSharingTeam {
    const chosenTeamId = this.store.eventTypeSettings.get(seed.id)?.sharingTeamId ?? null;
    const chosenTeamName = chosenTeamId !== null ? this.store.teams.get(chosenTeamId) : undefined;
    return deriveNotetakerSharingTeam({
      eventTypeTeam:
        seed.teamId !== null
          ? { id: seed.teamId, name: seed.teamName ?? "", parentId: seed.organizationId ?? null }
          : null,
      eventTypeUserId: seed.userId,
      chosenTeam:
        chosenTeamId !== null && chosenTeamName !== undefined
          ? { id: chosenTeamId, name: chosenTeamName }
          : null,
    });
  }

  private toSharedEventType(
    seed: InMemoryEventTypeSeed,
    sharingMode: NotetakerSharingModeDto
  ): NotetakerSharedEventTypeRecord | null {
    const sharingTeam = this.deriveSharingTeam(seed);
    if (sharingTeam.teamId === null) return null;
    return {
      eventTypeId: seed.id,
      eventTypeTitle: seed.title ?? "",
      teamId: sharingTeam.teamId,
      teamName: sharingTeam.teamName ?? "",
      organizationId: sharingTeam.organizationId,
      sharingOwnerUserId: sharingTeam.sharingOwnerUserId,
      sharingMode,
    };
  }
}

export class InMemoryNotetakerSessionRepository implements INotetakerSessionRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  private sessionsOfBookingLatestFirst(bookingId: number): NotetakerSessionRecord[] {
    return Array.from(this.store.sessions.values())
      .filter((session) => session.bookingId === bookingId)
      .sort(compareLatestSessionFirst);
  }

  async create(data: NotetakerSessionCreateInput): Promise<NotetakerSessionRecord> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    const session: NotetakerSessionRecord = {
      id: this.store.nextId(),
      bookingId: data.bookingId,
      status: data.status ?? "SCHEDULED",
      outcomeReason: data.outcomeReason ?? null,
      platform: data.platform,
      meetingUrl: data.meetingUrl,
      botProvider: data.botProvider,
      externalRef: null,
      displayName: data.displayName,
      scheduledStartAt: data.scheduledStartAt,
      dispatchedAt: data.dispatchedAt ?? new Date(),
      joinRequestedAt: null,
      admittedAt: null,
      noticePostedAt: null,
      endedAt: data.endedAt ?? null,
      startedLate: data.startedLate ?? false,
      rejoinAttempted: false,
      interruptedAtMs: null,
      lastHeartbeatAt: null,
      lastEventSequence: 0,
      stopRequestedAt: null,
      stopRequestedByUserId: null,
      resultsDeletedAt: null,
      colleagueSharingDisclosed: data.colleagueSharingDisclosed ?? false,
      createdAt: new Date(),
    };
    this.store.sessions.set(session.id, session);
    return copySession(session);
  }

  async findById(id: string): Promise<NotetakerSessionRecord | null> {
    const session = this.store.sessions.get(id);
    return session ? copySession(session) : null;
  }

  async findLatestByBookingId(bookingId: number): Promise<NotetakerSessionRecord | null> {
    const latest = this.sessionsOfBookingLatestFirst(bookingId)[0];
    return latest ? copySession(latest) : null;
  }

  async findLiveByMeetingUrlExcludingBooking(params: {
    meetingUrl: string;
    excludeBookingId: number;
  }): Promise<NotetakerSessionRecord | null> {
    const live = Array.from(this.store.sessions.values())
      .filter(
        (session) =>
          session.meetingUrl === params.meetingUrl &&
          session.bookingId !== params.excludeBookingId &&
          NOTETAKER_LIVE_SESSION_STATUSES.includes(session.status)
      )
      .sort(compareLatestSessionFirst)[0];
    return live ? copySession(live) : null;
  }

  async findEarliestByBookingId(bookingId: number): Promise<NotetakerSessionRecord | null> {
    const earliest = Array.from(this.store.sessions.values())
      .filter((session) => session.bookingId === bookingId)
      .sort(
        (a, b) => compareNumbers(a.createdAt.getTime(), b.createdAt.getTime()) || compareStrings(a.id, b.id)
      )[0];
    return earliest ? copySession(earliest) : null;
  }

  async findLatestWithTranscriptByBookingId(
    bookingId: number
  ): Promise<{ session: NotetakerSessionRecord; transcript: NotetakerTranscriptRecord } | null> {
    const transcriptsBySessionId = new Map<string, NotetakerTranscriptRecord>();
    for (const transcript of Array.from(this.store.transcripts.values())) {
      transcriptsBySessionId.set(transcript.sessionId, transcript);
    }
    for (const session of this.sessionsOfBookingLatestFirst(bookingId)) {
      const transcript = transcriptsBySessionId.get(session.id);
      if (transcript) return { session: copySession(session), transcript: copyTranscript(transcript) };
    }
    return null;
  }

  async findByBookingIdAndStatusIn(
    bookingId: number,
    statuses: NotetakerSessionStatusDto[]
  ): Promise<NotetakerSessionRecord | null> {
    const match = this.sessionsOfBookingLatestFirst(bookingId).find((session) =>
      statuses.includes(session.status)
    );
    return match ? copySession(match) : null;
  }

  async updateIfStatusIn(
    id: string,
    fromStatuses: NotetakerSessionStatusDto[],
    data: NotetakerSessionUpdateInput
  ): Promise<boolean> {
    const session = this.store.sessions.get(id);
    if (!session || !fromStatuses.includes(session.status)) return false;
    applyDefined(session, data);
    return true;
  }

  async update(id: string, data: NotetakerSessionUpdateInput): Promise<void> {
    const session = this.store.sessions.get(id);
    if (!session) return;
    applyDefined(session, data);
  }

  async deleteById(id: string): Promise<boolean> {
    if (!this.store.sessions.delete(id)) return false;
    for (const transcript of Array.from(this.store.transcripts.values())) {
      if (transcript.sessionId === id) this.store.removeTranscript(transcript.id);
    }
    return true;
  }

  async findByStatusInIncludeBooking(params: {
    statuses: NotetakerSessionStatusDto[];
    limit: number;
  }): Promise<(NotetakerSessionRecord & { bookingStatus: NotetakerBookingStatus })[]> {
    const rows: { session: NotetakerSessionRecord; booking: InMemoryBookingSeed }[] = [];
    for (const session of Array.from(this.store.sessions.values())) {
      if (!params.statuses.includes(session.status)) continue;
      const booking = this.store.bookings.get(session.bookingId);
      if (booking) rows.push({ session, booking });
    }
    rows.sort(
      (a, b) =>
        compareNumbers(a.booking.startTime.getTime(), b.booking.startTime.getTime()) ||
        compareStrings(a.session.id, b.session.id)
    );
    return rows
      .slice(0, params.limit)
      .map(({ session, booking }) => ({ ...copySession(session), bookingStatus: booking.status }));
  }

  async setResultsDeletedAtByIds(ids: string[], at: Date): Promise<number> {
    let updated = 0;
    for (const id of Array.from(new Set(ids))) {
      const session = this.store.sessions.get(id);
      if (!session) continue;
      session.resultsDeletedAt = at;
      updated += 1;
    }
    return updated;
  }
}

export class InMemoryNotetakerTranscriptRepository implements INotetakerTranscriptRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  private sortedPassages(transcriptId: string): NotetakerPassageRecord[] {
    return Array.from(this.store.passages.get(transcriptId)?.values() ?? []).sort((a, b) =>
      compareNumbers(a.index, b.index)
    );
  }

  async findBySessionId(sessionId: string): Promise<NotetakerTranscriptRecord | null> {
    for (const transcript of Array.from(this.store.transcripts.values())) {
      if (transcript.sessionId === sessionId) return copyTranscript(transcript);
    }
    return null;
  }

  async findById(id: string): Promise<NotetakerTranscriptRecord | null> {
    const transcript = this.store.transcripts.get(id);
    return transcript ? copyTranscript(transcript) : null;
  }

  async findIdsByBookingId(bookingId: number): Promise<{ id: string; sessionId: string }[]> {
    return Array.from(this.store.transcripts.values())
      .filter((transcript) => transcript.bookingId === bookingId)
      .sort(
        (a, b) => compareNumbers(a.createdAt.getTime(), b.createdAt.getTime()) || compareStrings(a.id, b.id)
      )
      .map((transcript) => ({ id: transcript.id, sessionId: transcript.sessionId }));
  }

  async createIfMissing(data: { sessionId: string; bookingId: number }): Promise<NotetakerTranscriptRecord> {
    for (const transcript of Array.from(this.store.transcripts.values())) {
      if (transcript.sessionId === data.sessionId) return copyTranscript(transcript);
    }
    if (!this.store.sessions.has(data.sessionId)) {
      throw new Error(`InMemoryNotetakerStore: session ${data.sessionId} does not exist`);
    }
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    const transcript: NotetakerTranscriptRecord = {
      id: this.store.nextId(),
      sessionId: data.sessionId,
      bookingId: data.bookingId,
      language: null,
      completeness: "PARTIAL",
      durationMs: 0,
      passageCount: 0,
      speakerNamesAvailable: null,
      createdAt: new Date(),
    };
    this.store.transcripts.set(transcript.id, transcript);
    return copyTranscript(transcript);
  }

  async insertPassages(transcriptId: string, passages: NotetakerPassageRecord[]): Promise<number> {
    if (passages.length === 0) return 0;
    if (!this.store.transcripts.has(transcriptId)) {
      throw new Error(`InMemoryNotetakerStore: transcript ${transcriptId} does not exist`);
    }
    let stored = this.store.passages.get(transcriptId);
    if (!stored) {
      stored = new Map<number, NotetakerPassageRecord>();
      this.store.passages.set(transcriptId, stored);
    }
    let inserted = 0;
    for (const passage of passages) {
      if (stored.has(passage.index)) continue;
      stored.set(passage.index, copyPassage(passage));
      inserted += 1;
    }
    return inserted;
  }

  async countPassages(transcriptId: string): Promise<number> {
    return this.store.passages.get(transcriptId)?.size ?? 0;
  }

  async findPassagesPage(params: {
    transcriptId: string;
    cursor: number | null;
    limit: number;
  }): Promise<NotetakerPassageRecord[]> {
    const { cursor } = params;
    return this.sortedPassages(params.transcriptId)
      .filter((passage) => cursor === null || passage.index > cursor)
      .slice(0, params.limit)
      .map(copyPassage);
  }

  async findAllPassages(transcriptId: string): Promise<NotetakerPassageRecord[]> {
    return this.sortedPassages(transcriptId).map(copyPassage);
  }

  async findLastPassageEndMs(transcriptId: string): Promise<number | null> {
    const passages = this.sortedPassages(transcriptId);
    if (passages.length === 0) return null;
    let max = passages[0].endMs;
    for (const passage of passages) {
      if (passage.endMs > max) max = passage.endMs;
    }
    return max;
  }

  async update(
    id: string,
    data: Partial<
      Pick<
        NotetakerTranscriptRecord,
        "language" | "completeness" | "durationMs" | "passageCount" | "speakerNamesAvailable"
      >
    >
  ): Promise<NotetakerTranscriptRecord> {
    const transcript = this.store.transcripts.get(id);
    if (!transcript) {
      throw new Error(`InMemoryNotetakerStore: transcript ${id} does not exist`);
    }
    applyDefined(transcript, data);
    return copyTranscript(transcript);
  }

  async updatePassageSpeakersBySpeakerKey(params: {
    transcriptId: string;
    speakerKey: string;
    resolvedSpeakerKey: string;
    speakerName: string;
  }): Promise<number> {
    let updated = 0;
    for (const passage of Array.from(this.store.passages.get(params.transcriptId)?.values() ?? [])) {
      if (passage.speakerKey !== params.speakerKey) continue;
      passage.speakerKey = params.resolvedSpeakerKey;
      passage.speakerName = params.speakerName;
      passage.unknownSpeakerNumber = null;
      updated += 1;
    }
    return updated;
  }

  async claimWebhookDispatch(id: string, _at: Date): Promise<boolean> {
    if (!this.store.transcripts.has(id) || this.store.webhookDispatchedTranscriptIds.has(id)) return false;
    this.store.webhookDispatchedTranscriptIds.add(id);
    return true;
  }

  async isWebhookDispatched(id: string): Promise<boolean> {
    return this.store.webhookDispatchedTranscriptIds.has(id);
  }

  async deleteById(id: string): Promise<void> {
    this.store.removeTranscript(id);
  }

  async deleteByBookingId(bookingId: number): Promise<number> {
    const ids = Array.from(this.store.transcripts.values())
      .filter((transcript) => transcript.bookingId === bookingId)
      .map((transcript) => transcript.id);
    for (const id of ids) {
      this.store.removeTranscript(id);
    }
    return ids.length;
  }
}

export class InMemoryNotetakerSummaryRepository implements INotetakerSummaryRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  private require(transcriptId: string): NotetakerSummaryRecord {
    const summary = this.store.summaries.get(transcriptId);
    if (!summary) {
      throw new Error(`InMemoryNotetakerStore: summary for transcript ${transcriptId} does not exist`);
    }
    return summary;
  }

  async findByTranscriptId(transcriptId: string): Promise<NotetakerSummaryRecord | null> {
    const summary = this.store.summaries.get(transcriptId);
    return summary ? copySummary(summary) : null;
  }

  async upsertPending(transcriptId: string): Promise<NotetakerSummaryRecord> {
    if (!this.store.transcripts.has(transcriptId)) {
      throw new Error(`InMemoryNotetakerStore: transcript ${transcriptId} does not exist`);
    }
    const existing = this.store.summaries.get(transcriptId);
    if (existing) {
      existing.status = "PENDING";
      existing.failureCode = null;
      return copySummary(existing);
    }
    const summary: NotetakerSummaryRecord = {
      id: this.store.nextId(),
      transcriptId,
      status: "PENDING",
      language: null,
      overview: null,
      keyPoints: [],
      decisions: [],
      topics: [],
      formatVersion: 1,
      actionItems: [],
      model: null,
      attempts: 0,
      failureCode: null,
      generatedAt: null,
    };
    this.store.summaries.set(transcriptId, summary);
    return copySummary(summary);
  }

  async incrementAttempts(transcriptId: string): Promise<number> {
    const summary = this.require(transcriptId);
    summary.attempts += 1;
    return summary.attempts;
  }

  async saveResult(
    transcriptId: string,
    data: Pick<
      NotetakerSummaryRecord,
      | "status"
      | "language"
      | "overview"
      | "keyPoints"
      | "decisions"
      | "actionItems"
      | "topics"
      | "formatVersion"
      | "model"
      | "generatedAt"
    >
  ): Promise<NotetakerSummaryRecord> {
    const summary = this.require(transcriptId);
    summary.status = data.status;
    summary.language = data.language;
    summary.overview = data.overview;
    summary.keyPoints = [...data.keyPoints];
    summary.decisions = [...data.decisions];
    summary.topics = data.topics.map((topic) => ({ ...topic, details: [...topic.details] }));
    summary.formatVersion = data.formatVersion;
    summary.actionItems = data.actionItems.map((item) => ({ ...item }));
    summary.model = data.model;
    summary.generatedAt = data.generatedAt;
    return copySummary(summary);
  }

  async setStatus(
    transcriptId: string,
    status: NotetakerSummaryStatusDto,
    failureCode: string | null
  ): Promise<void> {
    const summary = this.require(transcriptId);
    summary.status = status;
    summary.failureCode = failureCode;
  }
}

export class InMemoryNotetakerActivityRepository implements INotetakerActivityRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  async create(data: Omit<NotetakerActivityRecord, "id" | "createdAt">): Promise<NotetakerActivityRecord> {
    if (!this.store.bookings.has(data.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${data.bookingId} does not exist`);
    }
    const activity: NotetakerActivityRecord = {
      ...data,
      // Prisma JSON-normalises detail on write; mirror it so tests cannot assert on shapes production never returns.
      detail: cloneDetail(data.detail),
      id: this.store.nextId(),
      createdAt: new Date(),
    };
    this.store.activities.push(activity);
    return copyActivity(activity);
  }

  async findByBookingId(params: { bookingId: number; limit: number }): Promise<NotetakerActivityRecord[]> {
    return this.store.activities
      .filter((activity) => activity.bookingId === params.bookingId)
      .sort(
        (a, b) => compareNumbers(b.createdAt.getTime(), a.createdAt.getTime()) || compareStrings(b.id, a.id)
      )
      .slice(0, params.limit)
      .map(copyActivity);
  }

  async findDistinctActorUserIdsByBookingIdAndAction(params: {
    bookingId: number;
    action: NotetakerStoredActivityActionDto;
  }): Promise<number[]> {
    const seen = new Set<number>();
    for (const activity of this.store.activities) {
      if (activity.bookingId !== params.bookingId || activity.action !== params.action) continue;
      if (activity.actorUserId !== null) seen.add(activity.actorUserId);
    }
    return Array.from(seen);
  }

  async existsByBookingIdAndActionAndActorUserId(params: {
    bookingId: number;
    action: NotetakerStoredActivityActionDto;
    actorUserId: number;
  }): Promise<boolean> {
    return this.store.activities.some(
      (activity) =>
        activity.bookingId === params.bookingId &&
        activity.action === params.action &&
        activity.actorUserId === params.actorUserId
    );
  }
}

export class InMemoryNotetakerMeetingContactRepository implements INotetakerMeetingContactRepository {
  constructor(private readonly store: InMemoryNotetakerStore) {}

  async listByBookingId(bookingId: number): Promise<NotetakerMeetingContactRecord[]> {
    return (this.store.meetingContacts.get(bookingId) ?? []).map((contact) => ({ ...contact }));
  }

  async replaceForSource(params: {
    bookingId: number;
    source: NotetakerMeetingContactSource;
    contacts: { email: string; name: string | null }[];
  }): Promise<void> {
    if (!this.store.bookings.has(params.bookingId)) {
      throw new Error(`InMemoryNotetakerStore: booking ${params.bookingId} does not exist`);
    }
    const kept = (this.store.meetingContacts.get(params.bookingId) ?? []).filter(
      (contact) => contact.source !== params.source
    );
    const emails = new Set(kept.map((contact) => contact.email));
    for (const contact of params.contacts) {
      // Mirrors the (bookingId, email) unique key with skipDuplicates.
      if (emails.has(contact.email)) continue;
      emails.add(contact.email);
      kept.push({ email: contact.email, name: contact.name, source: params.source });
    }
    this.store.meetingContacts.set(params.bookingId, kept);
  }
}

export function createInMemoryNotetakerRepositories(): {
  store: InMemoryNotetakerStore;
  bookingNotetakerRepository: InMemoryBookingNotetakerRepository;
  eventTypeNotetakerSettingsRepository: InMemoryEventTypeNotetakerSettingsRepository;
  sessionRepository: InMemoryNotetakerSessionRepository;
  transcriptRepository: InMemoryNotetakerTranscriptRepository;
  summaryRepository: InMemoryNotetakerSummaryRepository;
  activityRepository: InMemoryNotetakerActivityRepository;
  meetingContactRepository: InMemoryNotetakerMeetingContactRepository;
} {
  const store = new InMemoryNotetakerStore();
  return {
    store,
    bookingNotetakerRepository: new InMemoryBookingNotetakerRepository(store),
    eventTypeNotetakerSettingsRepository: new InMemoryEventTypeNotetakerSettingsRepository(store),
    sessionRepository: new InMemoryNotetakerSessionRepository(store),
    transcriptRepository: new InMemoryNotetakerTranscriptRepository(store),
    summaryRepository: new InMemoryNotetakerSummaryRepository(store),
    activityRepository: new InMemoryNotetakerActivityRepository(store),
    meetingContactRepository: new InMemoryNotetakerMeetingContactRepository(store),
  };
}

export type { InMemoryBookingSeed, InMemoryEventTypeSeed, InMemoryUser };
