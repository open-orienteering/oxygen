import { describe, it, expect } from "vitest";
import {
  isNetworkClassError,
  isNotFoundError,
} from "../session-recovery";


describe("isNetworkClassError", () => {
  it("detects Failed to fetch / NetworkError messages without a tRPC code", () => {
    expect(isNetworkClassError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkClassError(new Error("NetworkError when attempting to fetch"))).toBe(
      true,
    );
    expect(isNetworkClassError(new Error("Load failed"))).toBe(true);
  });

  it("rejects real tRPC procedure errors that carry a code", () => {
    expect(
      isNetworkClassError({ message: "Event not found", data: { code: "NOT_FOUND" } }),
    ).toBe(false);
    expect(
      isNetworkClassError({ message: "Forbidden", data: { code: "FORBIDDEN" } }),
    ).toBe(false);
  });

  it("rejects unrelated errors", () => {
    expect(isNetworkClassError(null)).toBe(false);
    expect(isNetworkClassError(new Error("something else"))).toBe(false);
  });

  it("treats HTML-as-JSON parse failures as session-class (IAP login page)", () => {
    expect(
      isNetworkClassError(
        new SyntaxError(`Unexpected token '<', "<html><hea"... is not valid JSON`),
      ),
    ).toBe(true);
  });
});

describe("isNotFoundError", () => {
  it("matches NOT_FOUND data.code only", () => {
    expect(isNotFoundError({ data: { code: "NOT_FOUND" } })).toBe(true);
    expect(isNotFoundError({ data: { code: "BAD_REQUEST" } })).toBe(false);
    expect(isNotFoundError(new TypeError("Failed to fetch"))).toBe(false);
  });
});
