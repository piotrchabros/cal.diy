import { WEBAPP_URL } from "@calcom/lib/constants";
import { ErrorWithCode } from "@calcom/lib/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatTranscript } from "../tools/notetakerTools";
import { callTool, connectTestClient, fakeCaller, TEST_USER } from "./mcpTestClient";

const getVideoDownload = vi.fn();

vi.mock("@calcom/features/notetaker/di/NotetakerResultsService.container", () => ({
  getNotetakerResultsService: () => ({ getVideoDownload }),
}));

const pastBooking = (uid: string) => ({
  uid,
  title: `Meeting ${uid}`,
  status: "ACCEPTED",
  startTime: new Date("2026-12-10T09:00:00Z"),
  endTime: new Date("2026-12-10T09:30:00Z"),
  location: "https://meet.google.com/abc-defg-hij",
  eventType: null,
  user: { name: "Ada Lovelace", email: "ada@example.com" },
  attendees: [],
  isRecorded: false,
});

const transcript = {
  id: "transcript-1",
  language: "en",
  completeness: "COMPLETE",
  durationMs: 1_800_000,
  passageCount: 2,
};

const summary = {
  formatVersion: 2,
  status: "READY",
  language: "en",
  overview: "Agreed on the plan.",
  keyPoints: [],
  decisions: ["Ship in January"],
  topics: [],
  actionItems: [{ text: "Send the offer", owner: "Ada" }],
  generatedAt: "2026-12-10T10:00:00Z",
};

function notetakerState(overrides: Record<string, unknown> = {}) {
  return {
    bookingUid: "booking-1",
    featureEnabled: true,
    viewerRole: "HOST",
    eligibility: { eligible: true, platform: "GOOGLE_MEET", reason: null },
    choice: {
      enabled: true,
      source: "HOST",
      appliedToSeries: false,
      setByName: "Ada",
      setAt: "2026-12-09T00:00:00Z",
    },
    status: "READY",
    canToggle: false,
    canStop: false,
    isRecurring: false,
    isAdHoc: false,
    isCalendarMeeting: false,
    session: {
      id: "session-1",
      status: "READY",
      outcomeReason: null,
      startedLate: false,
      joinRequestedAt: null,
      admittedAt: null,
      endedAt: null,
      interruptedAtMs: null,
      resultsDeletedAt: null,
    },
    transcript,
    summary,
    videoAvailable: true,
    sharedWithAttendees: false,
    ...overrides,
  };
}

describe("notetaker MCP tools", () => {
  beforeEach(() => {
    getVideoDownload.mockReset();
  });

  it("offers only read tools to a client without write scopes", async () => {
    const client = await connectTestClient({
      caller: fakeCaller({}),
      scopes: ["READ_NOTETAKER", "READ_RECORDING"],
    });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "export_meeting_notes",
      "get_meeting_notes",
      "get_notetaker_event_type_default",
      "get_recording_video_url",
      "get_transcript",
      "list_meetings_shared_with_me",
      "list_notetaker_calendar_auto_join",
      "list_recorded_meetings",
    ]);
  });

  it("formats transcript passages with time and speaker", () => {
    const text = formatTranscript([
      {
        index: 0,
        speakerName: "Ada",
        unknownSpeakerNumber: null,
        startMs: 65_000,
        endMs: 70_000,
        text: "Hello",
        language: "en",
      },
      {
        index: 1,
        speakerName: null,
        unknownSpeakerNumber: 2,
        startMs: 3_725_000,
        endMs: 3_730_000,
        text: "Hi",
        language: "en",
      },
      {
        index: 2,
        speakerName: null,
        unknownSpeakerNumber: null,
        startMs: 0,
        endMs: 1,
        text: "…",
        language: null,
      },
    ]);

    expect(text).toBe("[01:05] Ada: Hello\n[1:02:05] Speaker 2: Hi\n[00:00] Unknown speaker: …");
  });

  it("get_transcript pages through the passages procedure", async () => {
    const listPassages = vi.fn().mockResolvedValue({
      passages: [
        {
          index: 0,
          speakerName: "Ada",
          unknownSpeakerNumber: null,
          startMs: 1000,
          endMs: 2000,
          text: "Let's start",
          language: "en",
        },
      ],
      nextCursor: 1,
    });
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { listPassages } }) });

    const result = await callTool(client, "get_transcript", { bookingUid: "booking-1", limit: 1 });

    expect(listPassages).toHaveBeenCalledWith({ bookingUid: "booking-1", cursor: undefined, limit: 1 });
    expect(result.json()).toEqual({
      bookingUid: "booking-1",
      transcript: "[00:01] Ada: Let's start",
      passageCount: 1,
      nextCursor: 1,
    });
  });

  it("get_meeting_notes returns the summary and transcript state", async () => {
    const getState = vi.fn().mockResolvedValue(notetakerState());
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { getState } }) });

    const result = await callTool(client, "get_meeting_notes", { bookingUid: "booking-1" });

    expect(result.json()).toEqual(
      expect.objectContaining({
        bookingUid: "booking-1",
        status: "READY",
        notetakerEnabled: true,
        summary,
        transcript,
        videoAvailable: true,
        resultsDeleted: false,
      })
    );
  });

  it("list_recorded_meetings keeps only bookings with readable notes", async () => {
    const get = vi.fn().mockResolvedValue({
      bookings: [pastBooking("recorded"), pastBooking("not-recorded"), pastBooking("failing")],
    });
    const getState = vi.fn(async ({ bookingUid }: { bookingUid: string }) => {
      if (bookingUid === "recorded") return notetakerState({ bookingUid });
      if (bookingUid === "not-recorded") {
        return notetakerState({ bookingUid, session: null, transcript: null, summary: null });
      }
      throw ErrorWithCode.Factory.NotFound("gone");
    });
    const client = await connectTestClient({
      caller: fakeCaller({ bookings: { get }, notetaker: { getState } }),
    });

    const result = await callTool(client, "list_recorded_meetings", { limit: 3 });

    expect(get).toHaveBeenCalledWith({ filters: { statuses: ["past"] }, limit: 3, offset: 0 });
    const body = result.json() as { meetings: { uid: string; summaryStatus: string }[]; nextOffset: number };
    expect(body.meetings.map((meeting) => meeting.uid)).toEqual(["recorded"]);
    expect(body.meetings[0].summaryStatus).toBe("READY");
    expect(body.nextOffset).toBe(3);
  });

  it("export_meeting_notes defaults to Markdown", async () => {
    const exportNotes = vi.fn().mockResolvedValue({
      filename: "notes.md",
      mimeType: "text/markdown",
      encoding: "utf8",
      content: "# Notes",
    });
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { export: exportNotes } }) });

    const result = await callTool(client, "export_meeting_notes", { bookingUid: "booking-1" });

    expect(exportNotes).toHaveBeenCalledWith({ bookingUid: "booking-1", format: "markdown" });
    expect(result.json()).toEqual(expect.objectContaining({ content: "# Notes" }));
  });

  it("export_meeting_notes refuses PDF, which a chat cannot read", async () => {
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { export: vi.fn() } }) });

    const result = await callTool(client, "export_meeting_notes", { bookingUid: "booking-1", format: "pdf" });

    expect(result.isError).toBe(true);
  });

  it("get_recording_video_url returns the download link for the signed-in user", async () => {
    getVideoDownload.mockResolvedValue({ status: "AVAILABLE", url: "https://storage.example/video?sig=1" });
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const result = await callTool(client, "get_recording_video_url", { bookingUid: "booking-1" });

    expect(getVideoDownload).toHaveBeenCalledWith({ bookingUid: "booking-1", userId: TEST_USER.id });
    expect(result.json()).toEqual({
      status: "AVAILABLE",
      downloadUrl: "https://storage.example/video?sig=1",
      appUrl: `${WEBAPP_URL}/api/notetaker/video/booking-1`,
    });
  });

  it("get_recording_video_url reports a video still being processed", async () => {
    getVideoDownload.mockResolvedValue({ status: "PROCESSING" });
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const result = await callTool(client, "get_recording_video_url", { bookingUid: "booking-1" });

    expect(result.json()).toEqual(expect.objectContaining({ status: "PROCESSING" }));
  });

  it("get_recording_video_url answers a forbidden booking as not found", async () => {
    getVideoDownload.mockRejectedValue(ErrorWithCode.Factory.Forbidden("not yours"));
    const client = await connectTestClient({ caller: fakeCaller({}) });

    const result = await callTool(client, "get_recording_video_url", { bookingUid: "booking-1" });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("No recording found for booking booking-1");
  });

  it("set_notetaker_enabled passes the choice and returns the new state", async () => {
    const setEnabled = vi.fn().mockResolvedValue(notetakerState({ canToggle: true }));
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { setEnabled } }) });

    const result = await callTool(client, "set_notetaker_enabled", {
      bookingUid: "booking-1",
      enabled: true,
    });

    expect(setEnabled).toHaveBeenCalledWith({
      bookingUid: "booking-1",
      enabled: true,
      scope: "THIS_BOOKING",
    });
    expect(result.json()).toEqual(expect.objectContaining({ notetakerEnabled: true, canToggle: true }));
  });

  it("send_notetaker_to_meeting requires the user's confirmation of the recording notice", async () => {
    const dispatchToMeeting = vi.fn().mockResolvedValue({ bookingUid: "ad-hoc-1", reused: false });
    const client = await connectTestClient({ caller: fakeCaller({ notetaker: { dispatchToMeeting } }) });

    const refused = await callTool(client, "send_notetaker_to_meeting", {
      meetingUrl: "https://meet.google.com/abc-defg-hij",
    });
    const sent = await callTool(client, "send_notetaker_to_meeting", {
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      userConfirmedRecordingNotice: true,
    });

    expect(refused.isError).toBe(true);
    expect(dispatchToMeeting).toHaveBeenCalledTimes(1);
    expect(dispatchToMeeting).toHaveBeenCalledWith({
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      title: undefined,
      durationMinutes: undefined,
      contactEmails: undefined,
      sharingTeamId: null,
      acknowledgedNotice: true,
    });
    expect(sent.json()).toEqual({ bookingUid: "ad-hoc-1", reused: false });
  });
});
