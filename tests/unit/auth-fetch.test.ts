import { createAuthFetch } from "@/lib/supabase/auth-fetch";

afterEach(() => jest.restoreAllMocks());

it.each([
  ["https://project.supabase.co/storage/v1/object/public/photo.png", 200, "image/png"],
  ["https://project.supabase.co/rest/v1/profiles", 500, "text/html"],
  ["https://other.example/auth/v1/token", 403, "text/html"],
  ["https://project.supabase.co/auth/v1/logout", 204, ""],
  ["https://project.supabase.co/auth/v1/token", 200, "application/json; charset=utf-8"],
])("preserves the response for %s (%s)", async (url, status, type) => {
  const response = new Response(status === 204 ? null : "unchanged", {
    status,
    headers: { "Content-Type": type },
  });
  jest.spyOn(globalThis, "fetch").mockResolvedValue(response);
  expect(await createAuthFetch("https://project.supabase.co")(url)).toBe(response);
  expect(response.bodyUsed).toBe(false);
});
