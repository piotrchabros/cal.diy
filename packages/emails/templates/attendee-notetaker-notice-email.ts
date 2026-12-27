import { COMPANY_NAME, EMAIL_FROM_NAME } from "@calcom/lib/constants";
import type { EmailSenderScope } from "@calcom/lib/dto/OrganizationEmailSenderDto";
import type { NotetakerRecordedMediaDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { TFunction } from "i18next";
import { getNotetakerAttendeeNoticeTexts } from "../src/lib/notetakerAttendeeNoticeTexts";
import renderEmail from "../src/renderEmail";
import BaseEmail from "./_base-email";

// No field here may carry transcript text, summary text or a link: attendees have no access until a host shares.
export type NotetakerAttendeeNoticeEmailInput = {
  t: TFunction;
  locale: string;
  timeZone: string;
  to: { email: string; name: string | null };
  bookingTitle: string;
  bookingStartTime: Date;
  hostName: string;
  isPending: boolean;
  recordedMedia?: NotetakerRecordedMediaDto;
  logoHref?: string | null;
  organizationId?: number | null;
};

export default class AttendeeNotetakerNoticeEmail extends BaseEmail {
  input: NotetakerAttendeeNoticeEmailInput;

  constructor(input: NotetakerAttendeeNoticeEmailInput) {
    super();
    this.name = "SEND_NOTETAKER_ATTENDEE_NOTICE";
    this.input = input;
  }

  protected getSenderScope(): EmailSenderScope | null {
    return this.input.organizationId ? { organizationId: this.input.organizationId } : null;
  }

  // The guest is recorded as notified after the send, which must not happen when nothing was delivered.
  protected mustBeDelivered(): boolean {
    return true;
  }

  private getBookingDate(): string {
    const { locale, timeZone, bookingStartTime } = this.input;
    return new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(
      bookingStartTime
    );
  }

  private getTexts() {
    const { t, bookingTitle, hostName, isPending, recordedMedia } = this.input;
    return getNotetakerAttendeeNoticeTexts({
      t,
      bookingTitle,
      bookingDate: this.getBookingDate(),
      hostName,
      isPending,
      recordedMedia,
    });
  }

  protected async getNodeMailerPayload(): Promise<Record<string, unknown>> {
    const { t, to, bookingTitle, hostName, isPending, recordedMedia } = this.input;
    return {
      from: `${EMAIL_FROM_NAME} <${this.getMailerOptions().from}>`,
      to: to.name ? `${to.name} <${to.email}>` : to.email,
      subject: this.getTexts().subject,
      html: await renderEmail("NotetakerAttendeeNoticeEmail", {
        language: t,
        recipientName: to.name,
        bookingTitle,
        bookingDate: this.getBookingDate(),
        hostName,
        isPending,
        recordedMedia,
        logoHref: this.input.logoHref,
      }),
      text: this.getTextBody(),
    };
  }

  protected getTextBody(): string {
    const { t, to } = this.input;
    const { title, body, howToObject } = this.getTexts();
    const lines: string[] = [title];

    if (to.name !== null) lines.push(`${t("hi_user_name", { name: to.name })},`);
    lines.push(body);
    lines.push(howToObject);
    lines.push(`${t("happy_scheduling")},`, t("the_calcom_team", { companyName: COMPANY_NAME }));

    return lines.join("\n");
  }
}
