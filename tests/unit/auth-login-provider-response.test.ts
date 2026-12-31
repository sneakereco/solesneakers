import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as verifyOtp } from "@/app/api/auth/otp/verify/route";

jest.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ getAll: () => [], set: jest.fn() }),
}));
jest.mock("@/lib/http/admin-session", () => ({
  createAdminSessionToken: jest.fn(),
}));

const cases = [
  ["login", login, { email: "staff@example.test", password: "test-password" }],
  ["otp/verify", verifyOtp, { email: "staff@example.test", code: "123456" }],
] as const;
const requestId = "6fc54888-d380-4cf0-b4d4-9b516dbcf28d";

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it.each(cases)(
  "%s treats provider HTML as unavailable without exposing it",
  async (path, handler, body) => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response("<!doctype html><html>PRIVATE_UPSTREAM_BODY</html>", {
          status: 403,
          headers: { "Content-Type": "text/html" },
        }),
      ),
    );
    const response = await handler(
      new NextRequest(`https://shop.test/api/auth/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "x-request-id": requestId },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "Authentication is temporarily unavailable. Please try again.",
    });
    expect(response.cookies.get("admin_session")).toBeUndefined();
    // Passwords and one-time codes must never be replayed automatically.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const logs = console.error as jest.Mock;
    const entries = logs.mock.calls.map(([line]) => JSON.parse(line));
    expect(entries).toContainEqual(
      expect.objectContaining({
        event: "auth_provider_response",
        status: 403,
        responseFormat: "html",
        requestId,
      }),
    );
    expect(JSON.stringify(entries)).not.toMatch(
      /PRIVATE_UPSTREAM_BODY|staff@example|test-password|123456/,
    );
  },
);

it.each(cases)(
  "%s handles malformed provider JSON without exposing a parser error",
  async (path, handler, body) => {
    jest.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response("PRIVATE_INVALID_JSON", {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const response = await handler(
      new NextRequest(`https://shop.test/api/auth/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toMatch(
      /PRIVATE_INVALID_JSON|Unexpected token/,
    );
  },
);

it.each(cases)("%s preserves JSON credential rejections", async (path, handler, body) => {
  jest.spyOn(globalThis, "fetch").mockImplementation(() =>
    Promise.resolve(
      Response.json(
        {
          code: "invalid_credentials",
          msg: "Invalid login credentials",
        },
        { status: 400, headers: { "X-Supabase-Api-Version": "2024-01-01" } },
      ),
    ),
  );
  const response = await handler(
    new NextRequest(`https://shop.test/api/auth/${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(path === "login" ? 401 : 400);
  expect(await response.json()).toMatchObject({
    ok: false,
    error: "Invalid login credentials",
  });
});
