import type { NotetakerVideoDownloadResult } from "@calcom/features/notetaker/bot/INotetakerRecordingMediaGateway";
import { WEBAPP_URL } from "@calcom/lib/constants";
import type { NotetakerStateDto } from "@calcom/lib/dto/NotetakerStateDto";
import type { NotetakerPassageDto } from "@calcom/lib/dto/NotetakerTranscriptDto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { AccessScope } from "@calcom/prisma/enums";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context/createMcpContext";
import { toBookingSummary } from "./calendarTools";
import { registerScopedTool } from "./registerScopedTool";

const MAX_PASSAGES_PAGE = 500;
const DEFAULT_PASSAGES_PAGE = 200;
const MAX_RECORDED_MEETINGS_PAGE = 20;

const bookingUidSchema = z.string().min(1).max(128).describe("The booking's uid, from list_bookings");

function formatTimestamp(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

function speakerLabel(passage: NotetakerPassageDto): string {
  if (passage.speakerName) return passage.speakerName;
  if (passage.unknownSpeakerNumber !== null) return `Speaker ${passage.unknownSpeakerNumber}`;
  return "Unknown speaker";
}

export function formatTranscript(passages: NotetakerPassageDto[]): string {
  return passages
    .map((passage) => `[${formatTimestamp(passage.startMs)}] ${speakerLabel(passage)}: ${passage.text}`)
    .join("\n");
}

function toNotesState(state: NotetakerStateDto) {
  return {
    bookingUid: state.bookingUid,
    viewerRole: state.viewerRole,
    notetakerEnabled: state.choice?.enabled ?? false,
    status: state.status,
    outcomeReason: state.session?.outcomeReason ?? null,
    canToggle: state.canToggle,
    canStop: state.canStop,
    eligibility: state.eligibility,
    transcript: state.transcript,
    summary: state.summary,
    videoAvailable: state.videoAvailable ?? false,
    resultsDeleted: Boolean(state.session?.resultsDeletedAt),
  };
}

// A booking without a notetaker session has nothing to read, so it is left out of the list.
function hasMeetingResults(state: NotetakerStateDto): boolean {
  return Boolean(state.session && !state.session.resultsDeletedAt && (state.transcript || state.summary));
}

async function getVideoDownload(params: {
  bookingUid: string;
  userId: number;
}): Promise<NotetakerVideoDownloadResult> {
  // Loaded on use, like the tRPC handlers do, so listing tools does not build the notetaker services.
  const { getNotetakerResultsService } = await import(
    "@calcom/features/notetaker/di/NotetakerResultsService.container"
  );
  try {
    return await getNotetakerResultsService().getVideoDownload(params);
  } catch (error) {
    // Forbidden answers like NotFound so the tool does not reveal which bookings have a recording.
    if (error instanceof ErrorWithCode && error.code === ErrorCode.Forbidden) {
      throw ErrorWithCode.Factory.NotFound(`No recording found for booking ${params.bookingUid}`);
    }
    throw error;
  }
}

export function registerNotetakerTools(server: McpServer, context: McpContext): void {
  const { caller, user } = context;

  registerScopedTool(
    server,
    context,
    {
      name: "list_recorded_meetings",
      title: "List recorded meetings",
      description:
        "Lists the user's past bookings that the notetaker recorded, newest first, with the state of their transcript, summary and video. Use get_meeting_notes or get_transcript to read one.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_RECORDED_MEETINGS_PAGE)
          .default(10)
          .describe("How many past bookings to check"),
        offset: z.number().int().min(0).default(0).describe("How many past bookings to skip"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ limit, offset }) => {
      const { bookings } = await caller.viewer.bookings.get({
        filters: { statuses: ["past"] },
        limit,
        offset,
      });
      // A booking the notetaker cannot read (another provider, deleted results) must not hide the others.
      const states = await Promise.allSettled(
        bookings.map((booking) => caller.viewer.notetaker.getState({ bookingUid: booking.uid }))
      );
      const meetings = bookings.flatMap((booking, index) => {
        const settled = states[index];
        if (settled.status !== "fulfilled" || !hasMeetingResults(settled.value)) return [];
        const state = settled.value;
        return [
          {
            ...toBookingSummary(booking),
            notetakerStatus: state.status,
            transcript: state.transcript,
            summaryStatus: state.summary?.status ?? null,
            videoAvailable: state.videoAvailable ?? false,
          },
        ];
      });
      return {
        meetings,
        nextOffset: bookings.length === limit ? offset + limit : null,
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "list_meetings_shared_with_me",
      title: "List meetings shared with me",
      description:
        "Lists meetings whose notes colleagues shared with the user, through a team or by name. Use get_meeting_notes or get_transcript to read one.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: {
        cursor: z.string().max(100).optional().describe("nextCursor from the previous page"),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ cursor, limit }) => caller.viewer.notetaker.listSharedWithMe({ cursor, limit })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_meeting_notes",
      title: "Get meeting notes",
      description:
        "Returns the notetaker's state for a booking and, once the meeting was recorded, its summary: overview, key points, decisions, topics and action items, plus transcript metadata and whether a video exists.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: { bookingUid: bookingUidSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ bookingUid }) => toNotesState(await caller.viewer.notetaker.getState({ bookingUid }))
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_transcript",
      title: "Get meeting transcript",
      description:
        "Returns one page of a recorded meeting's transcript as lines of '[time] Speaker: text', where time is counted from the start of the recording. Pass nextCursor back as cursor to read the next page; it is null on the last page.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: {
        bookingUid: bookingUidSchema,
        cursor: z.number().int().min(0).optional().describe("nextCursor from the previous page"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_PASSAGES_PAGE)
          .default(DEFAULT_PASSAGES_PAGE)
          .describe("How many passages to return"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ bookingUid, cursor, limit }) => {
      const { passages, nextCursor } = await caller.viewer.notetaker.listPassages({
        bookingUid,
        cursor,
        limit,
      });
      return {
        bookingUid,
        transcript: formatTranscript(passages),
        passageCount: passages.length,
        nextCursor,
      };
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "export_meeting_notes",
      title: "Export meeting notes",
      description:
        "Exports a recorded meeting's summary and full transcript as one Markdown or HTML document. Prefer this over paging get_transcript when the whole meeting is needed.",
      scope: AccessScope.READ_NOTETAKER,
      inputSchema: {
        bookingUid: bookingUidSchema,
        format: z.enum(["markdown", "html"]).default("markdown"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ bookingUid, format }) => caller.viewer.notetaker.export({ bookingUid, format })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "get_recording_video_url",
      title: "Get recording video link",
      description:
        "Returns a link to download the video of a recorded meeting. downloadUrl works without signing in but expires within minutes, so give it to the user rather than storing it; appUrl always works for a signed-in user.",
      scope: AccessScope.READ_RECORDING,
      inputSchema: { bookingUid: bookingUidSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ bookingUid }) => {
      const result = await getVideoDownload({ bookingUid, userId: user.id });
      const appUrl = `${WEBAPP_URL}/api/notetaker/video/${encodeURIComponent(bookingUid)}`;
      switch (result.status) {
        case "AVAILABLE":
          return { status: result.status, downloadUrl: result.url, appUrl };
        case "PROCESSING":
          return { status: result.status, message: "The video is still being processed. Try again later." };
        case "UNAVAILABLE":
          return { status: result.status, message: "This meeting has no video recording." };
      }
    }
  );

  registerScopedTool(
    server,
    context,
    {
      name: "set_notetaker_enabled",
      title: "Turn the notetaker on or off",
      description:
        "Turns the notetaker on or off for an upcoming booking the user hosts. For a recurring booking, scope ALL_FUTURE_OCCURRENCES applies the choice to the rest of the series. Returns the new notetaker state.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: {
        bookingUid: bookingUidSchema,
        enabled: z.boolean(),
        scope: z.enum(["THIS_BOOKING", "ALL_FUTURE_OCCURRENCES"]).default("THIS_BOOKING"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (input) => toNotesState(await caller.viewer.notetaker.setEnabled(input))
  );

  registerScopedTool(
    server,
    context,
    {
      name: "stop_notetaker",
      title: "Stop the notetaker",
      description:
        "Makes the notetaker leave a meeting it is in now. What it recorded so far is kept and summarised. Returns the new notetaker state.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: { bookingUid: bookingUidSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ bookingUid }) => toNotesState(await caller.viewer.notetaker.stop({ bookingUid }))
  );

  registerScopedTool(
    server,
    context,
    {
      name: "send_notetaker_to_meeting",
      title: "Send the notetaker to a meeting",
      description:
        "Sends the notetaker to a Google Meet or Microsoft Teams meeting that is not a Cal booking, by its link. The participants will see a recording bot: before calling, tell the user that the meeting will be recorded and transcribed and that they must inform the participants, and call only after they confirm. Returns the bookingUid to read the notes with later.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: {
        meetingUrl: z.string().trim().min(1).max(2048).describe("The Google Meet or Teams link"),
        title: z.string().trim().min(1).max(200).optional(),
        durationMinutes: z.number().int().min(15).max(240).optional(),
        contactEmails: z
          .array(z.string().trim().toLowerCase().email().max(320))
          .max(20)
          .optional()
          .describe("Emails of the people met, stored with the notes; they receive no email"),
        userConfirmedRecordingNotice: z
          .literal(true)
          .describe("true once the user confirmed the participants will be told about the recording"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ meetingUrl, title, durationMinutes, contactEmails }) =>
      caller.viewer.notetaker.dispatchToMeeting({
        meetingUrl,
        title,
        durationMinutes,
        contactEmails,
        // Sharing with a team is a choice the user makes in the app, where the team is visible.
        sharingTeamId: null,
        acknowledgedNotice: true,
      })
  );

  registerScopedTool(
    server,
    context,
    {
      name: "regenerate_meeting_summary",
      title: "Regenerate meeting summary",
      description:
        "Asks for a new summary of a recorded meeting the user hosts, for example after a failed one. The summary is written in the background: read it later with get_meeting_notes.",
      scope: AccessScope.WRITE_NOTETAKER,
      inputSchema: { bookingUid: bookingUidSchema },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ bookingUid }) => caller.viewer.notetaker.regenerateSummary({ bookingUid })
  );
}
