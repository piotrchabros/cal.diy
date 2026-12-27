import en from "@calcom/i18n/locales/en/common.json";
import pl from "@calcom/i18n/locales/pl/common.json";
import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { getNotetakerRecordedMediaKey } from "./recordingNotice";

const GOOGLE_MEET_CHAT_LIMIT = 500;

describe("getNotetakerRecordedMediaKey", () => {
  it("has no key when only the transcript is kept", () => {
    expect(getNotetakerRecordedMediaKey("NONE")).toBeNull();
    expect(getNotetakerRecordedMediaKey(undefined)).toBeNull();
  });
});

describe("recording notices", () => {
  it.each([
    ["en", en],
    ["pl", pl],
  ])("%s: name what is recorded and fit in a Google Meet chat message", async (lng, common) => {
    const i18n = createInstance();
    await i18n.init({ lng, ns: ["common"], defaultNS: "common", resources: { [lng]: { common } } });
    for (const recordedMedia of ["AUDIO", "AUDIO_AND_VIDEO"] as const) {
      const media = i18n.t(getNotetakerRecordedMediaKey(recordedMedia) ?? "");
      for (const key of ["notetaker_meeting_notice_recorded", "notetaker_meeting_notice_recorded_shared"]) {
        const notice = i18n.t(key, { media, hostName: "Aleksandra Konstantynopolitańska-Nowakowska" });
        expect(notice).toContain(media);
        expect(notice).not.toContain("{{");
        expect(notice.length).toBeLessThanOrEqual(GOOGLE_MEET_CHAT_LIMIT);
      }
    }
  });
});
