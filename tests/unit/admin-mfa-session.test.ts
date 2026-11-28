import { NextRequest } from "next/server";
import { protectAdminRoute } from "@/proxy/auth";
import { ProfileRepository } from "@/repositories/profile-repo";
import { verifyAdminSessionToken } from "@/lib/http/admin-session";

jest.mock("@/repositories/profile-repo");
jest.mock("@/lib/http/admin-session", () => ({ verifyAdminSessionToken: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest
    .mocked(ProfileRepository)
    .mockImplementation(
      () => ({ getByUserId: () => Promise.resolve({ role: "admin" }) }) as never,
    );
});
afterEach(() => jest.restoreAllMocks());

function client(enrolled = true) {
  return {
    auth: {
      getUser: () => Promise.resolve({ data: { user: { id: "staff" } }, error: null }),
      signOut: jest.fn(() => Promise.resolve({ error: null })),
      mfa: {
        listFactors: jest.fn(() =>
          Promise.resolve({
            data: {
              totp: enrolled ? [{ id: "factor", status: "verified" }] : [],
              all: [],
            },
            error: null,
          }),
        ),
        getAuthenticatorAssuranceLevel: () =>
          Promise.resolve({
            data: { currentLevel: "aal2", nextLevel: "aal2" },
            error: null,
          }),
      },
    },
  };
}

it.each([
  [true, "/auth/2fa/challenge"],
  [false, "/auth/2fa/setup"],
] as const)(
  "preserves a staff login while routing missing-cookie pages through MFA (enrolled=%s)",
  async (enrolled, path) => {
    const supabase = client(enrolled);
    const response = await protectAdminRoute(
      new NextRequest("https://shop.test/admin"),
      "fixture",
      supabase as never,
    );
    expect(response?.status).toBe(307);
    expect(new URL(response!.headers.get("location")!).pathname).toBe(path);
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  },
);

it("denies missing-cookie admin APIs without revoking the pending MFA login", async () => {
  const supabase = client();
  const response = await protectAdminRoute(
    new NextRequest("https://shop.test/api/admin/orders"),
    "fixture",
    supabase as never,
  );
  expect(response?.status).toBe(403);
  expect(await response!.json()).toMatchObject({ error: "MFA required" });
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
  expect(supabase.auth.mfa.listFactors).not.toHaveBeenCalled();
});

it("keeps a failed MFA-factor lookup unavailable without signing the user out", async () => {
  const supabase = client();
  supabase.auth.mfa.listFactors.mockResolvedValue({
    data: null,
    error: { status: 503 },
  } as never);
  const response = await protectAdminRoute(
    new NextRequest("https://shop.test/admin"),
    "fixture",
    supabase as never,
  );
  expect(response?.status).toBe(503);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

it("still rejects an invalid admin token", async () => {
  const supabase = client();
  jest.mocked(verifyAdminSessionToken).mockResolvedValue(null);
  const response = await protectAdminRoute(
    new NextRequest("https://shop.test/admin", {
      headers: { cookie: "admin_session=invalid" },
    }),
    "fixture",
    supabase as never,
  );
  expect(new URL(response!.headers.get("location")!).pathname).toBe("/auth/login");
  expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
});

it("still denies a valid admin token when MFA has not completed", async () => {
  const supabase = client();
  jest.mocked(verifyAdminSessionToken).mockResolvedValue({ sub: "staff" } as never);
  supabase.auth.mfa.getAuthenticatorAssuranceLevel = () =>
    Promise.resolve({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
  const response = await protectAdminRoute(
    new NextRequest("https://shop.test/admin", {
      headers: { cookie: "admin_session=valid" },
    }),
    "fixture",
    supabase as never,
  );
  expect(new URL(response!.headers.get("location")!).pathname).toBe(
    "/auth/2fa/challenge",
  );
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});
