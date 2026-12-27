import {
  sendNotetakerAdmitPromptEmail,
  sendNotetakerAttendeeNoticeEmail,
  sendNotetakerFailedEmail,
  sendNotetakerResultsReadyEmail,
  sendNotetakerSharedEmail,
  sendNotetakerTurnedOffEmail,
} from "@calcom/emails/notetaker-email-service";
import type { ISimpleLogger } from "@calcom/features/di/shared/services/logger.service";
import { sendNotification as sendWebPush } from "@calcom/features/notifications/sendNotification";
import type { OrganizationUrlService } from "@calcom/features/organizations/services/OrganizationUrlService";
import { getTranslation } from "@calcom/i18n/server";
import type { NotetakerOutcomeReasonDto } from "@calcom/lib/dto/NotetakerStateDto";
import { ErrorWithCode } from "@calcom/lib/errors";
import { z } from "zod";
import { isCalendarMeetingBookingMetadata } from "../lib/calendarMeeting";
import type { NotetakerConfig } from "../lib/config";
import { getNotetakerRecordedMedia } from "../lib/config";
import { getNotetakerHostName } from "../lib/hostName";
import { resolveNotetakerVideoRecorded } from "../lib/recordingPolicy";
import type { NotetakerSendNotificationPayload } from "../lib/tasker/types";
import type { INotetakerUserLookup, NotetakerUserRecord } from "../lib/userLookup";
import type {
  IBookingNotetakerRepository,
  NotetakerAttendeeRecord,
  NotetakerBookingContext,
} from "../repositories/interfaces/IBookingNotetakerRepository";
import type { INotetakerActivityRepository } from "../repositories/interfaces/INotetakerActivityRepository";
import type { INotetakerCalendarMeetingRepository } from "../repositories/interfaces/INotetakerCalendarMeetingRepository";
import type {
  INotetakerSessionRepository,
  NotetakerSessionRecord,
} from "../repositories/interfaces/INotetakerSessionRepository";
import type { INotetakerSummaryRepository } from "../repositories/interfaces/INotetakerSummaryRepository";
import type { INotetakerTranscriptRepository } from "../repositories/interfaces/INotetakerTranscriptRepository";

const webPushSubscriptionSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ auth: z.string(), p256dh: z.string() }),
});

type NotetakerTranslator = Awaited<ReturnType<typeof getTranslation>>;
type SessionNotificationParams = { bookingId: number; sessionId: string | null };

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Unknown error";
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const NOTETAKER_ADMIT_PROMPT_PUSH_TYPE = "NOTETAKER_ADMIT_PROMPT";

export interface INotetakerNotificationServiceDeps {
  bookingNotetakerRepository: IBookingNotetakerRepository;
  activityRepository: INotetakerActivityRepository;
  sessionRepository: INotetakerSessionRepository;
  transcriptRepository: INotetakerTranscriptRepository;
  summaryRepository: INotetakerSummaryRepository;
  userRepository: INotetakerUserLookup;
  calendarMeetingRepository: Pick<INotetakerCalendarMeetingRepository, "listActiveParticipantUserIds">;
  organizationUrlService: Pick<OrganizationUrlService, "getBaseUrl" | "getBaseUrlForUser">;
  logger: ISimpleLogger;
  config: Pick<
    NotetakerConfig,
    | "admitPromptEmailsEnabled"
    | "attendeeEmailHostSenderOrganizationIds"
    | "botProvider"
    | "enabledPlatforms"
    | "recallRecording"
  >;
}

// Log lines and error messages in this file carry ids and codes only: never an email
// address, a meeting title, a user record, or anything read from a transcript or summary.
export class NotetakerNotificationService {
  constructor(private readonly deps: INotetakerNotificationServiceDeps) {}

  async send(params: NotetakerSendNotificationPayload): Promise<void> {
    switch (params.kind) {
      case "RESULTS_READY":
        return this.sendResultsReady(params);
      case "ATTENDEE_NOTICE":
        return this.sendAttendeeNotice(params.bookingId);
      case "ADMIT_PROMPT":
        return this.sendAdmitPrompt(params);
      case "FAILED":
        return this.sendFailed(params);
      case "TURNED_OFF":
        return this.sendTurnedOff(params.bookingId);
      case "SHARED_WITH_ATTENDEES":
        return this.sendSharedWithAttendees(params.bookingId);
      default: {
        const unhandled: never = params.kind;
        // Thrown rather than skipped so a kind enqueued without a handler fails its task visibly.
        throw ErrorWithCode.Factory.InternalServerError(
          `NotetakerNotificationService: no handler for notification kind ${String(unhandled)}`
        );
      }
    }
  }

  private async findSessionTarget(
    label: "results notification" | "admit prompt" | "failed notice",
    params: SessionNotificationParams
  ): Promise<{ booking: NotetakerBookingContext; session: NotetakerSessionRecord } | null> {
    const { bookingId, sessionId } = params;
    const { bookingNotetakerRepository, sessionRepository, logger } = this.deps;

    const booking = await bookingNotetakerRepository.findByBookingIdIncludeBooking(bookingId);
    if (!booking) {
      logger.warn(`Notetaker ${label} skipped: booking not found`, { bookingId, sessionId });
      return null;
    }
    if (sessionId === null) {
      logger.warn(`Notetaker ${label} skipped: no session id`, { bookingId });
      return null;
    }
    const session = await sessionRepository.findById(sessionId);
    if (!session) {
      logger.warn(`Notetaker ${label} skipped: session not found`, { bookingId, sessionId });
      return null;
    }
    if (session.bookingId !== booking.id) {
      logger.warn(`Notetaker ${label} skipped: session belongs to another booking`, {
        bookingId,
        sessionId,
      });
      return null;
    }
    return { booking, session };
  }

  private async sendAdmitPrompt(params: SessionNotificationParams): Promise<void> {
    const { bookingId, sessionId } = params;
    const { logger } = this.deps;

    const target = await this.findSessionTarget("admit prompt", params);
    if (!target) return;
    const { booking, session } = target;

    // The prompt is stale once the bot was admitted or has failed.
    if (session.status !== "WAITING_TO_BE_ADMITTED") {
      logger.info("Notetaker admit prompt skipped: session is no longer waiting to be admitted", {
        bookingId,
        sessionId,
        status: session.status,
      });
      return;
    }

    const recipients = await this.resolveHostRecipients(booking);
    if (recipients.length === 0) {
      logger.warn("Notetaker admit prompt skipped: no recipient", { bookingId, sessionId });
      return;
    }

    const baseUrl = await this.getBookingBaseUrl(booking);
    const notetakerUrl = `${baseUrl}/booking/${booking.uid}/notetaker`;
    const translators = new Map<number, NotetakerTranslator>();
    let failureCount = 0;
    const admitPromptEmailsEnabled = this.deps.config.admitPromptEmailsEnabled;
    if (!admitPromptEmailsEnabled) {
      logger.info(
        "Notetaker admit prompt emails skipped: disabled by NOTETAKER_ADMIT_PROMPT_EMAILS_ENABLED",
        {
          bookingId,
          sessionId,
        }
      );
    }
    for (let i = 0; i < recipients.length; i++) {
      const user = recipients[i];
      try {
        const locale = user.locale ?? "en";
        const t = await getTranslation(locale, "common");
        // Stored before the send so a host whose email fails still gets the push.
        translators.set(user.id, t);
        if (!admitPromptEmailsEnabled) continue;
        await sendNotetakerAdmitPromptEmail({
          t,
          locale,
          timeZone: user.timeZone,
          to: { email: user.email, name: user.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          notetakerUrl,
          logoHref: baseUrl,
          organizationId: booking.organizationId,
        });
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker admit prompt email", {
          bookingId,
          sessionId,
          userId: user.id,
          error: getErrorMessage(error),
        });
      }
    }

    await this.sendAdmitPromptPushes({
      bookingId,
      sessionId: session.id,
      bookingTitle: booking.title,
      notetakerUrl,
      recipients,
      translators,
    });

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: ADMIT_PROMPT for booking ${bookingId} session ${sessionId} failed for ${failureCount} of ${recipients.length} recipients`
      );
    }
  }

  private async sendAdmitPromptPushes(params: {
    bookingId: number;
    sessionId: string;
    bookingTitle: string;
    notetakerUrl: string;
    recipients: NotetakerUserRecord[];
    translators: Map<number, NotetakerTranslator>;
  }): Promise<void> {
    const { bookingId, sessionId, bookingTitle, notetakerUrl, recipients, translators } = params;
    const { bookingNotetakerRepository, logger } = this.deps;

    const userIds: number[] = [];
    for (let i = 0; i < recipients.length; i++) userIds.push(recipients[i].id);

    let subscriptions: { userId: number; subscription: string }[];
    try {
      subscriptions = await bookingNotetakerRepository.findWebPushSubscriptionsByUserIds(userIds);
    } catch {
      // Swallowed because the emails have already gone, and a throw here would make the task retry and email everyone twice.
      logger.error("Failed to load the notetaker admit prompt push subscriptions", { bookingId, sessionId });
      return;
    }

    for (let i = 0; i < subscriptions.length; i++) {
      const row = subscriptions[i];
      const t = translators.get(row.userId);
      if (!t) continue;

      // The error is not bound: Node's JSON.parse message quotes the input, which is a subscription.
      let parsed: ReturnType<typeof webPushSubscriptionSchema.safeParse> | null = null;
      try {
        parsed = webPushSubscriptionSchema.safeParse(JSON.parse(row.subscription));
      } catch {
        parsed = null;
      }
      if (!parsed || !parsed.success) {
        logger.warn("Notetaker admit prompt push skipped: invalid subscription", {
          bookingId,
          sessionId,
          userId: row.userId,
        });
        continue;
      }

      try {
        await sendWebPush({
          subscription: parsed.data,
          title: t("notetaker_admit_push_title"),
          // A push body is plain text, so the default HTML escaping would show entities in the meeting title.
          body: t("notetaker_admit_push_body", {
            title: bookingTitle,
            interpolation: { escapeValue: false },
          }),
          url: notetakerUrl,
          type: NOTETAKER_ADMIT_PROMPT_PUSH_TYPE,
          requireInteraction: true,
        });
      } catch {
        logger.error("Failed to send the notetaker admit prompt push", {
          bookingId,
          sessionId,
          userId: row.userId,
        });
      }
    }
  }

  private async sendFailed(params: SessionNotificationParams): Promise<void> {
    const { bookingId, sessionId } = params;
    const { logger } = this.deps;

    const target = await this.findSessionTarget("failed notice", params);
    if (!target) return;
    const { booking, session } = target;

    if (session.status !== "FAILED") {
      logger.warn("Notetaker failed notice skipped: session is not failed", {
        bookingId,
        sessionId,
        status: session.status,
      });
      return;
    }

    const outcomeReason: NotetakerOutcomeReasonDto = session.outcomeReason ?? "INTERRUPTED";
    if (session.outcomeReason === null) {
      logger.warn("Notetaker failed session has no outcome reason", { bookingId, sessionId });
    }
    const canEnableAgain = booking.endTime.getTime() > Date.now() && booking.choice?.rejoinBlocked !== true;

    const recipients = await this.resolveHostRecipients(booking);
    if (recipients.length === 0) {
      logger.warn("Notetaker failed notice skipped: no recipient", { bookingId, sessionId });
      return;
    }

    const baseUrl = await this.getBookingBaseUrl(booking);
    const notetakerUrl = `${baseUrl}/booking/${booking.uid}/notetaker`;
    let failureCount = 0;
    for (let i = 0; i < recipients.length; i++) {
      const user = recipients[i];
      try {
        const locale = user.locale ?? "en";
        const t = await getTranslation(locale, "common");
        await sendNotetakerFailedEmail({
          t,
          locale,
          timeZone: user.timeZone,
          to: { email: user.email, name: user.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          notetakerUrl,
          outcomeReason,
          canEnableAgain,
          logoHref: baseUrl,
          organizationId: booking.organizationId,
        });
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker failed email", {
          bookingId,
          sessionId,
          userId: user.id,
          error: getErrorMessage(error),
        });
      }
    }

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: FAILED for booking ${bookingId} session ${sessionId} failed for ${failureCount} of ${recipients.length} recipients`
      );
    }
  }

  private async sendTurnedOff(bookingId: number): Promise<void> {
    const { bookingNotetakerRepository, logger } = this.deps;

    const booking = await bookingNotetakerRepository.findByBookingIdIncludeBooking(bookingId);
    if (!booking) {
      logger.warn("Notetaker turned-off notice skipped: booking not found", { bookingId });
      return;
    }
    if (booking.choice === null) {
      logger.warn("Notetaker turned-off notice skipped: no notetaker choice", { bookingId });
      return;
    }
    // A host turned it back on before the task ran, so the notice would be stale (cannot happen under the sync tasker).
    if (booking.choice.enabled) {
      logger.info("Notetaker turned-off notice skipped: notetaker was turned on again", { bookingId });
      return;
    }

    const recipients = await this.resolveHostRecipients(booking);
    if (recipients.length === 0) {
      logger.warn("Notetaker turned-off notice skipped: no recipient", { bookingId });
      return;
    }

    const baseUrl = await this.getBookingBaseUrl(booking);
    const notetakerUrl = `${baseUrl}/booking/${booking.uid}/notetaker`;
    let failureCount = 0;
    for (let i = 0; i < recipients.length; i++) {
      const user = recipients[i];
      try {
        const locale = user.locale ?? "en";
        const t = await getTranslation(locale, "common");
        await sendNotetakerTurnedOffEmail({
          t,
          locale,
          timeZone: user.timeZone,
          to: { email: user.email, name: user.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          notetakerUrl,
          logoHref: baseUrl,
          organizationId: booking.organizationId,
        });
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker turned-off email", {
          bookingId,
          userId: user.id,
          error: getErrorMessage(error),
        });
      }
    }

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: TURNED_OFF for booking ${bookingId} failed for ${failureCount} of ${recipients.length} recipients`
      );
    }
  }

  // A target that cannot be notified is logged and dropped instead of thrown:
  // retrying the task would never make it sendable.
  private async sendResultsReady(params: SessionNotificationParams): Promise<void> {
    const { bookingId, sessionId } = params;
    const { transcriptRepository, summaryRepository, logger } = this.deps;

    const target = await this.findSessionTarget("results notification", params);
    if (!target) return;
    const { booking, session } = target;
    const sessionStatus = session.status;
    if (sessionStatus !== "READY" && sessionStatus !== "ENDED_EARLY") {
      logger.warn("Notetaker results notification skipped: session has no results", {
        bookingId,
        sessionId,
        status: sessionStatus,
      });
      return;
    }
    if (session.resultsDeletedAt !== null) {
      logger.warn("Notetaker results notification skipped: results were deleted", { bookingId, sessionId });
      return;
    }

    const transcript = await transcriptRepository.findBySessionId(session.id);
    if (!transcript) {
      logger.warn("Notetaker results notification skipped: transcript not found", { bookingId, sessionId });
      return;
    }
    const summary = await summaryRepository.findByTranscriptId(transcript.id);
    const summaryStatus = summary?.status ?? null;

    const recipients = await this.resolveResultsRecipients(booking);
    if (recipients.length === 0) {
      logger.warn("Notetaker results notification skipped: no recipient", { bookingId, sessionId });
      return;
    }

    const baseUrl = await this.getBookingBaseUrl(booking);
    const resultsUrl = `${baseUrl}/booking/${booking.uid}/notetaker`;
    // Every recipient is attempted before failing, so one bad address does not cost the others their email.
    let failureCount = 0;
    for (let i = 0; i < recipients.length; i++) {
      const user = recipients[i];
      try {
        const locale = user.locale ?? "en";
        const t = await getTranslation(locale, "common");
        await sendNotetakerResultsReadyEmail({
          t,
          locale,
          timeZone: user.timeZone,
          to: { email: user.email, name: user.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          resultsUrl,
          sessionStatus,
          outcomeReason: session.outcomeReason,
          transcriptCompleteness: transcript.completeness,
          summaryStatus,
          logoHref: baseUrl,
          organizationId: booking.organizationId,
        });
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker results email", {
          bookingId,
          sessionId,
          userId: user.id,
          error: getErrorMessage(error),
        });
      }
    }

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: RESULTS_READY for booking ${bookingId} session ${sessionId} failed for ${failureCount} of ${recipients.length} recipients`
      );
    }
  }

  // A booking that no longer qualifies is logged and dropped instead of thrown:
  // retrying the task would never make it sendable.
  private async sendAttendeeNotice(bookingId: number): Promise<void> {
    const { bookingNotetakerRepository, logger } = this.deps;

    const booking = await bookingNotetakerRepository.findByBookingIdIncludeBooking(bookingId);
    if (!booking) {
      logger.warn("Notetaker attendee notice skipped: booking not found", { bookingId });
      return;
    }
    if (booking.choice === null || !booking.choice.enabled) {
      logger.warn("Notetaker attendee notice skipped: notetaker is not enabled", { bookingId });
      return;
    }
    if (booking.status === "CANCELLED" || booking.status === "REJECTED") {
      logger.warn("Notetaker attendee notice skipped: booking is not active", {
        bookingId,
        status: booking.status,
      });
      return;
    }
    // A calendar meeting can include outside guests who never dealt with Cal.diy; the bot's
    // in-meeting chat message is their notice instead.
    if (isCalendarMeetingBookingMetadata(booking.metadata)) {
      logger.info("Notetaker attendee notice skipped: calendar meeting", { bookingId });
      return;
    }

    const attendees = await bookingNotetakerRepository.findAttendeesByBookingId(booking.id);
    const recipients = await this.resolveNoticeRecipients(booking, attendees);
    if (recipients.length === 0) return;

    const hostName = getNotetakerHostName(booking.organizer);
    const isPending = booking.status !== "ACCEPTED";
    const baseUrl = await this.getBookingBaseUrl(booking);
    const senderOrganizationId = await this.getAttendeeEmailOrganizationId(booking);
    const recordedMedia = getNotetakerRecordedMedia(
      this.deps.config,
      await resolveNotetakerVideoRecorded({ booking, config: this.deps.config, bookingNotetakerRepository })
    );

    // Sent whatever the event type's email settings are, because it is a transparency notice.
    const sentEmails: string[] = [];
    let failureCount = 0;
    for (let i = 0; i < recipients.length; i++) {
      const attendee = recipients[i];
      try {
        const locale = attendee.locale ?? "en";
        const t = await getTranslation(locale, "common");
        await sendNotetakerAttendeeNoticeEmail({
          t,
          locale,
          timeZone: attendee.timeZone,
          to: { email: attendee.email, name: attendee.name.trim() === "" ? null : attendee.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          hostName,
          isPending,
          recordedMedia,
          logoHref: baseUrl,
          organizationId: senderOrganizationId,
        });
        sentEmails.push(attendee.email);
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker attendee notice", {
          bookingId,
          error: getErrorMessage(error),
        });
      }
    }

    // Recorded after the send and before the throw so a retry reaches only the people not yet told.
    if (sentEmails.length > 0) {
      await bookingNotetakerRepository.appendNotifiedAttendeeEmails(booking.id, sentEmails, new Date());
    }

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: ATTENDEE_NOTICE for booking ${bookingId} failed for ${failureCount} of ${recipients.length} recipients`
      );
    }
  }

  // A booking whose sharing or results are gone is logged and dropped instead of thrown:
  // the notice would point at something the reader cannot open, and a retry would not change that.
  private async sendSharedWithAttendees(bookingId: number): Promise<void> {
    const { bookingNotetakerRepository, sessionRepository, userRepository, logger } = this.deps;

    const booking = await bookingNotetakerRepository.findByBookingIdIncludeBooking(bookingId);
    if (!booking) {
      logger.warn("Notetaker shared notice skipped: booking not found", { bookingId });
      return;
    }
    const grant = await bookingNotetakerRepository.findSharingGrant(booking.id);
    if (!grant) {
      logger.info("Notetaker shared notice skipped: sharing was revoked", { bookingId });
      return;
    }
    const latest = await sessionRepository.findLatestWithTranscriptByBookingId(booking.id);
    if (!latest || latest.session.resultsDeletedAt !== null) {
      logger.info("Notetaker shared notice skipped: no results", { bookingId });
      return;
    }

    const allAttendees = await bookingNotetakerRepository.findAttendeesByBookingId(booking.id);
    const seen = new Set<string>();
    const attendees: NotetakerAttendeeRecord[] = [];
    for (let i = 0; i < allAttendees.length; i++) {
      const key = normalizeEmail(allAttendees[i].email);
      if (seen.has(key)) continue;
      seen.add(key);
      attendees.push(allAttendees[i]);
    }
    if (attendees.length === 0) {
      logger.warn("Notetaker shared notice skipped: no attendees", { bookingId });
      return;
    }

    let sharedByName = getNotetakerHostName(booking.organizer);
    if (grant.grantedByUserId !== null) {
      const users = await userRepository.findByIds({ ids: [grant.grantedByUserId] });
      for (let i = 0; i < users.length; i++) {
        if (users[i].id !== grant.grantedByUserId) continue;
        // Only the name is read: the lookup may be backed by a query that returns secret columns.
        const name = users[i].name?.trim();
        if (name) sharedByName = name;
        break;
      }
    }

    const baseUrl = await this.getBookingBaseUrl(booking);
    const senderOrganizationId = await this.getAttendeeEmailOrganizationId(booking);
    const notetakerUrl = `${baseUrl}/booking/${booking.uid}/notetaker`;
    let failureCount = 0;
    for (let i = 0; i < attendees.length; i++) {
      const attendee = attendees[i];
      try {
        const locale = attendee.locale ?? "en";
        const t = await getTranslation(locale, "common");
        await sendNotetakerSharedEmail({
          t,
          locale,
          timeZone: attendee.timeZone,
          to: { email: attendee.email, name: attendee.name.trim() === "" ? null : attendee.name },
          bookingTitle: booking.title,
          bookingStartTime: booking.startTime,
          sharedByName,
          notetakerUrl,
          logoHref: baseUrl,
          organizationId: senderOrganizationId,
        });
      } catch (error) {
        failureCount++;
        logger.error("Failed to send the notetaker shared email", {
          bookingId,
          error: getErrorMessage(error),
        });
      }
    }

    if (failureCount > 0) {
      throw ErrorWithCode.Factory.InternalServerError(
        `NotetakerNotificationService: SHARED_WITH_ATTENDEES for booking ${bookingId} failed for ${failureCount} of ${attendees.length} recipients`
      );
    }
  }

  // Host emails find the sender through the recipient's own account. An attendee has none, so on a personal
  // event type the host's organization is looked up, for the organizations that opted in.
  private async getAttendeeEmailOrganizationId(booking: NotetakerBookingContext): Promise<number | null> {
    if (booking.organizationId !== null) return booking.organizationId;

    const optedInIds = this.deps.config.attendeeEmailHostSenderOrganizationIds;
    if (optedInIds.length === 0) return null;

    const hostOrganizationId = await this.deps.bookingNotetakerRepository.findHostOrganizationId(booking.id);
    return hostOrganizationId !== null && optedInIds.includes(hostOrganizationId) ? hostOrganizationId : null;
  }

  // A personal event type has no organization of its own, so the organizer's organization stands in.
  private async getBookingBaseUrl(booking: NotetakerBookingContext): Promise<string> {
    const { organizationUrlService } = this.deps;
    if (booking.organizationId !== null) {
      return organizationUrlService.getBaseUrl({ organizationId: booking.organizationId });
    }
    return organizationUrlService.getBaseUrlForUser({ userId: booking.userId });
  }

  private async resolveNoticeRecipients(
    booking: NotetakerBookingContext,
    attendees: NotetakerAttendeeRecord[]
  ): Promise<NotetakerAttendeeRecord[]> {
    if (booking.choice === null) return [];

    const seen = new Set<string>();
    const own = booking.choice.notifiedAttendeeEmails;
    for (let i = 0; i < own.length; i++) seen.add(normalizeEmail(own[i]));

    if (booking.recurringEventId !== null) {
      const series = await this.deps.bookingNotetakerRepository.findNotifiedAttendeeEmailsByRecurringEventId(
        booking.recurringEventId
      );
      for (let i = 0; i < series.length; i++) seen.add(normalizeEmail(series[i]));
    }

    const recipients: NotetakerAttendeeRecord[] = [];
    for (let i = 0; i < attendees.length; i++) {
      const attendee = attendees[i];
      const key = normalizeEmail(attendee.email);
      if (seen.has(key)) continue;
      seen.add(key);
      recipients.push(attendee);
    }
    return recipients;
  }

  private async resolveHostUserIds(booking: NotetakerBookingContext): Promise<number[]> {
    const ids = await this.deps.activityRepository.findDistinctActorUserIdsByBookingIdAndAction({
      bookingId: booking.id,
      action: "ENABLED",
    });
    // No host enabled it by hand, so the choice was inherited from the event type: the organizer owns it.
    if (ids.length === 0 && booking.userId !== null) return [booking.userId];
    return ids;
  }

  private async resolveHostRecipients(booking: NotetakerBookingContext): Promise<NotetakerUserRecord[]> {
    return this.findRecipientsByIds(booking, await this.resolveHostUserIds(booking));
  }

  // Every Cal.diy user in a calendar meeting can read its results, so each is told they are ready.
  private async resolveResultsRecipients(booking: NotetakerBookingContext): Promise<NotetakerUserRecord[]> {
    const hostIds = await this.resolveHostUserIds(booking);
    if (!isCalendarMeetingBookingMetadata(booking.metadata))
      return this.findRecipientsByIds(booking, hostIds);

    const participantIds = await this.deps.calendarMeetingRepository.listActiveParticipantUserIds({
      bookingId: booking.id,
    });
    // The owner is a participant too; a repeated id would be reported as a missing recipient.
    const ids = new Set(hostIds);
    for (let i = 0; i < participantIds.length; i++) ids.add(participantIds[i]);
    return this.findRecipientsByIds(booking, Array.from(ids));
  }

  private async findRecipientsByIds(
    booking: NotetakerBookingContext,
    ids: number[]
  ): Promise<NotetakerUserRecord[]> {
    const { userRepository, logger } = this.deps;

    if (ids.length === 0) return [];

    const users = await userRepository.findByIds({ ids });
    const usersById = new Map<number, NotetakerUserRecord>();
    for (let i = 0; i < users.length; i++) {
      const user = users[i];
      // Copied field by field: the lookup may be backed by a query that returns secret columns.
      usersById.set(user.id, {
        id: user.id,
        name: user.name,
        email: user.email,
        locale: user.locale,
        timeZone: user.timeZone,
      });
    }

    const recipients: NotetakerUserRecord[] = [];
    for (let i = 0; i < ids.length; i++) {
      const user = usersById.get(ids[i]);
      if (!user) {
        logger.warn("Notetaker host notification recipient not found", {
          bookingId: booking.id,
          userId: ids[i],
        });
        continue;
      }
      // Keyed by id above, so a repeated id cannot produce a second email.
      usersById.delete(ids[i]);
      recipients.push(user);
    }
    return recipients;
  }
}
