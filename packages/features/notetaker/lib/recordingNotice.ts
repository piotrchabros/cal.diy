import type { NotetakerRecordedMediaDto } from "@calcom/lib/dto/NotetakerStateDto";

const RECORDED_MEDIA_KEYS = {
  AUDIO: "notetaker_media_audio",
  AUDIO_AND_VIDEO: "notetaker_media_audio_and_video",
} as const;

/** The translation key naming what is recorded, or null when the bot keeps a transcript only. */
export function getNotetakerRecordedMediaKey(
  recordedMedia: NotetakerRecordedMediaDto | undefined
): (typeof RECORDED_MEDIA_KEYS)[keyof typeof RECORDED_MEDIA_KEYS] | null {
  if (recordedMedia === undefined || recordedMedia === "NONE") return null;
  return RECORDED_MEDIA_KEYS[recordedMedia];
}
