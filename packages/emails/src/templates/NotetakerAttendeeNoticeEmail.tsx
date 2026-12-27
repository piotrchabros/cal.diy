import { COMPANY_NAME } from "@calcom/lib/constants";
import type { NotetakerRecordedMediaDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { TFunction } from "i18next";
import { V2BaseEmailHtml } from "../components/V2BaseEmailHtml";
import { getNotetakerAttendeeNoticeTexts } from "../lib/notetakerAttendeeNoticeTexts";

interface NotetakerAttendeeNoticeEmailProps {
  language: TFunction;
  recipientName: string | null;
  bookingTitle: string;
  bookingDate: string;
  hostName: string;
  isPending: boolean;
  recordedMedia?: NotetakerRecordedMediaDto;
}

export const NotetakerAttendeeNoticeEmail = (
  props: NotetakerAttendeeNoticeEmailProps & Partial<React.ComponentProps<typeof V2BaseEmailHtml>>
) => {
  const {
    language,
    recipientName,
    bookingTitle,
    bookingDate,
    hostName,
    isPending,
    recordedMedia,
    ...baseProps
  } = props;
  const texts = getNotetakerAttendeeNoticeTexts({
    t: language,
    bookingTitle,
    bookingDate,
    hostName,
    isPending,
    recordedMedia,
  });

  return (
    <V2BaseEmailHtml {...baseProps} subject={texts.subject}>
      <p
        style={{
          fontSize: "32px",
          fontWeight: "600",
          lineHeight: "38.5px",
          marginBottom: "40px",
          color: "black",
        }}>
        {texts.title}
      </p>
      {recipientName !== null && (
        <p style={{ fontWeight: 400, lineHeight: "24px" }}>
          {language("hi_user_name", { name: recipientName })},
        </p>
      )}
      <p style={{ fontWeight: 400, lineHeight: "24px" }}>{texts.body}</p>
      <p style={{ fontWeight: 400, lineHeight: "24px" }}>{texts.howToObject}</p>
      <p style={{ fontWeight: 400, lineHeight: "24px", marginTop: "32px", marginBottom: "8px" }}>
        {language("happy_scheduling")},
      </p>
      <p style={{ fontWeight: 400, lineHeight: "24px", marginTop: "0px" }}>
        {language("the_calcom_team", { companyName: COMPANY_NAME })}
      </p>
    </V2BaseEmailHtml>
  );
};
