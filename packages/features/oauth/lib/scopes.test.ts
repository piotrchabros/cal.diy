import { describe, expect, it } from "vitest";
import { MCP_DEFAULT_SCOPES, parseScopeParam, resolveRequestedScopes } from "./scopes";

describe("parseScopeParam", () => {
  it("returns no scopes for a missing or empty parameter", () => {
    expect(parseScopeParam(undefined)).toEqual([]);
    expect(parseScopeParam(null)).toEqual([]);
    expect(parseScopeParam("")).toEqual([]);
  });

  it("splits space separated scopes (RFC 6749)", () => {
    expect(parseScopeParam("READ_BOOKING READ_NOTETAKER")).toEqual(["READ_BOOKING", "READ_NOTETAKER"]);
  });

  it("splits comma separated scopes and drops duplicates", () => {
    expect(parseScopeParam("READ_BOOKING,READ_PROFILE, READ_BOOKING")).toEqual([
      "READ_BOOKING",
      "READ_PROFILE",
    ]);
  });
});

describe("resolveRequestedScopes", () => {
  it("gives a dynamically registered client that asks for nothing every MCP scope", () => {
    expect(resolveRequestedScopes({ requested: [], isDynamicallyRegistered: true })).toEqual({
      ok: true,
      scopes: [...MCP_DEFAULT_SCOPES],
    });
  });

  it("keeps an empty request empty for a client created in Cal", () => {
    expect(resolveRequestedScopes({ requested: [], isDynamicallyRegistered: false })).toEqual({
      ok: true,
      scopes: [],
    });
  });

  it("keeps only what was asked for", () => {
    expect(
      resolveRequestedScopes({
        requested: ["READ_NOTETAKER", "READ_RECORDING"],
        isDynamicallyRegistered: true,
      })
    ).toEqual({ ok: true, scopes: ["READ_NOTETAKER", "READ_RECORDING"] });
  });

  it("reports unknown scopes", () => {
    expect(
      resolveRequestedScopes({ requested: ["READ_BOOKING", "ADMIN"], isDynamicallyRegistered: true })
    ).toEqual({ ok: false, unknownScopes: ["ADMIN"] });
  });
});
