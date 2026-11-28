import { NextRequest } from "next/server";
import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import { POST as verify } from "@/app/api/auth/2fa/challenge/verify/route";
import { POST as start } from "@/app/api/auth/2fa/challenge/start/route";
import { POST as enroll } from "@/app/api/auth/2fa/enroll/route";
import { POST as verifyEnrollment } from "@/app/api/auth/2fa/verify-enrollment/route";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ProfileRepository } from "@/repositories/profile-repo";
import { createAdminSessionToken } from "@/lib/http/admin-session";

jest.mock("@/lib/supabase/server");
jest.mock("@/repositories/profile-repo");
jest.mock("@/lib/http/admin-session", () => ({
  createAdminSessionToken: jest.fn(() => Promise.resolve("encrypted-admin-token")),
}));
const staff = "10000000-0000-4000-8000-000000000001";
const factor = "20000000-0000-4000-8000-000000000002";
const cases = [
  ["challenge/verify", verify, { code: "123456" }],
  ["challenge/start", start, {}],
  ["enroll", enroll, {}],
  ["verify-enrollment", verifyEnrollment, { code: "123456", factorId: factor }],
] as const;
let supabase: ReturnType<typeof makeClient>;
function makeClient() {
  return {
    auth: {
      getUser: jest.fn(() =>
        Promise.resolve({
          data: { user: { id: staff } },
          error: null as unknown,
        }),
      ),
      mfa: {
        listFactors: jest.fn(() =>
          Promise.resolve({
            data: { totp: [{ id: factor }] },
            error: null,
          }),
        ),
        challenge: jest.fn(() =>
          Promise.resolve({ data: { id: "challenge" }, error: null }),
        ),
        verify: jest.fn(() => Promise.resolve({ data: {}, error: null as unknown })),
        enroll: jest.fn(() =>
          Promise.resolve({ data: { id: factor, totp: {} }, error: null }),
        ),
      },
    },
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  supabase = makeClient();
  jest.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
  jest
    .mocked(ProfileRepository)
    .mockImplementation(
      () => ({ getByUserId: () => Promise.resolve({ role: "admin" }) }) as never,
    );
});
afterEach(() => jest.restoreAllMocks());

it.each(cases)(
  "%s requests reauthentication for a missing session before checking a code",
  async (path, handler, body) => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthSessionMissingError(),
    } as never);
    const response = await handler(
      new NextRequest(`https://shop.test/api/auth/2fa/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: "Your sign-in session expired. Sign in again to continue.",
    });
    expect(supabase.auth.mfa.challenge).not.toHaveBeenCalled();
  },
);

it.each(cases)(
  "%s reports temporary auth unavailability without blaming the code",
  async (path, handler, body) => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthApiError("PRIVATE_PROVIDER_MESSAGE", 503, "unexpected_failure"),
    } as never);
    const response = await handler(
      new NextRequest(`https://shop.test/api/auth/2fa/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "Authentication is temporarily unavailable. Please try again.",
    });
    expect(supabase.auth.mfa.challenge).not.toHaveBeenCalled();
  },
);

it("issues an admin cookie only after successful MFA verification", async () => {
  const response = await verify(
    new NextRequest("https://shop.test/api/auth/2fa/challenge/verify", {
      method: "POST",
      body: JSON.stringify({ code: "123456" }),
    }),
  );
  expect(response.status).toBe(200);
  expect(supabase.auth.mfa.verify).toHaveBeenCalledWith({
    factorId: factor,
    challengeId: "challenge",
    code: "123456",
  });
  expect(createAdminSessionToken).toHaveBeenCalledWith(staff);
  expect(response.cookies.get("admin_session")?.value).toBe("encrypted-admin-token");
});

it("does not issue an admin cookie when Supabase rejects the code", async () => {
  supabase.auth.mfa.verify.mockResolvedValue({
    data: {},
    error: { message: "Invalid code" },
  });
  const response = await verify(
    new NextRequest("https://shop.test/api/auth/2fa/challenge/verify", {
      method: "POST",
      body: JSON.stringify({ code: "123456" }),
    }),
  );
  expect(response.status).toBe(400);
  expect(response.cookies.get("admin_session")).toBeUndefined();
  expect(createAdminSessionToken).not.toHaveBeenCalled();
});
