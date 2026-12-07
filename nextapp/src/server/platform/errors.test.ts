import { describe, expect, it } from "vitest";
import { badRequest, conflict, decodeJSON, errNotFound, errorResponse, pathId } from "./errors";

const req = (body?: string, headers?: Record<string, string>) =>
  new Request("http://x/x", { method: body === undefined ? "GET" : "POST", body, headers });

describe("errorResponse", () => {
  it.each([
    ["domain", errNotFound, 404, "not_found"],
    ["wrapped", new Error("ctx", { cause: conflict("worker_busy", "busy") }), 409, "worker_busy"],
    ["plain", new Error("boom: secret detail"), 500, "internal"],
    ["not an error", "boom", 500, "internal"],
  ])("%s", async (_name, err, status, code) => {
    const res = errorResponse(req(), err);
    expect(res.status).toBe(status);
    expect(res.headers.get("content-type")).toBe("application/json");
    const text = await res.text();
    expect(text.endsWith("}\n")).toBe(true);
    const body = JSON.parse(text);
    expect(body.error).toBe(code);
    expect(body.message).toBeTruthy();
    if (status === 500) expect(body).toEqual({ error: "internal", message: "internal error" });
  });
});

describe("decodeJSON", () => {
  it("ok", async () => {
    expect(await decodeJSON(req(`{"a":1}`))).toEqual({ a: 1 });
  });
  it.each([
    ["bad", `{nope`],
    ["empty", ``],
    ["too large", `"${"x".repeat(1 << 20)}"`],
  ])("%s is 400", async (_name, body) => {
    await expect(decodeJSON(req(body))).rejects.toMatchObject({ status: 400, code: "bad_request", message: "invalid JSON body" });
  });
});

describe("pathId", () => {
  it.each([
    ["42", 42],
    ["+7", 7],
  ])("%s", (v, want) => expect(pathId(v, "id")).toBe(want));
  it.each(["0", "-3", "abc", "", undefined, "1.5", "99999999999999999999"])("%s rejected", (v) => {
    expect(() => pathId(v, "id")).toThrow(badRequest("invalid id"));
  });
});
