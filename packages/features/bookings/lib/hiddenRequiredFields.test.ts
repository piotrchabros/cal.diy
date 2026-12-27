import type { eventTypeBookingFields } from "@calcom/prisma/zod-utils";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import getBookingResponsesSchema from "./getBookingResponsesSchema";

// A booking page can hide a field and leave it marked as required; the booker cannot fill it in then.
const bookingFields = [
  { name: "name", type: "name", required: true },
  { name: "email", type: "email", required: true, hidden: false },
  { name: "attendeePhoneNumber", type: "phone", required: true, hidden: true },
  { name: "nip", type: "number", required: true, hidden: true, label: "NIP" },
  { name: "title", type: "text", required: true, hidden: true },
  { name: "notes", type: "textarea", required: false },
] as z.infer<typeof eventTypeBookingFields> & z.BRAND<"HAS_SYSTEM_FIELDS">;

const booker = { name: "Test", email: "test@example.com" };

describe("fields that are hidden and required", () => {
  it.each([
    ["missing", {}],
    ["empty", { attendeePhoneNumber: "", nip: "", title: "" }],
  ])("do not block a booking when %s", async (_label, hiddenValues) => {
    const schema = getBookingResponsesSchema({ bookingFields, view: "booking" });
    expect((await schema.safeParseAsync({ ...booker, ...hiddenValues })).success).toBe(true);
  });

  it("block a booking once they are visible", async () => {
    const visible = bookingFields.map((field) => ({ ...field, hidden: false })) as typeof bookingFields;
    const schema = getBookingResponsesSchema({ bookingFields: visible, view: "booking" });
    expect((await schema.safeParseAsync(booker)).success).toBe(false);
  });
});
