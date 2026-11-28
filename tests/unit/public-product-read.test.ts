import { createClient } from "@supabase/supabase-js";
import { StorefrontService } from "@/services/storefront-service";
import { readPublicProduct } from "@/lib/storefront/read-public-product";
import { createSupabasePublicClient } from "@/lib/supabase/public";

jest.mock("@/lib/supabase/public");
beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function install(fetcher: typeof fetch) {
  const client = createClient("https://fixture.supabase.co", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetcher },
  });
  jest.mocked(createSupabasePublicClient).mockReturnValue(client as never);
  return client;
}
it("recovers once from an SDK transport failure", async () => {
  const fetcher = jest
    .fn()
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockResolvedValueOnce(Response.json(null));
  install(fetcher);
  await expect(readPublicProduct("public")).resolves.toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("propagates a persistent failure after one retry", async () => {
  const fetcher = jest.fn().mockRejectedValue(new TypeError("fetch failed"));
  install(fetcher);
  await expect(readPublicProduct("public")).rejects.toMatchObject({
    message: "TypeError: fetch failed",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("does not retry database/authorization errors", async () => {
  const fetcher = jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ code: "42501", message: "PRIVATE" }, { status: 403 }),
      ),
    );
  install(fetcher);
  await expect(readPublicProduct("public")).rejects.toMatchObject({ code: "42501" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("passes cancellation through the service and repository to the real SDK fetch", async () => {
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  const client = install(async (_input, init) => {
    signal = init?.signal as AbortSignal;
    return new Promise((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
    );
  });
  const read = new StorefrontService(client as never).getProductById("public", {
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  await expect(read).rejects.toBeDefined();
  expect(signal?.aborted).toBe(true);
});
it("aborts a hanging background read within its own deadline", async () => {
  jest.useFakeTimers();
  let signal: AbortSignal | undefined;
  const fetcher = jest.fn(async (_input, init) => {
    signal = init?.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
    );
  });
  install(fetcher);
  const read = readPublicProduct("public");
  const rejection = expect(read).rejects.toMatchObject({ name: "TimeoutError" });
  await jest.advanceTimersByTimeAsync(15_000);
  await rejection;
  expect(signal?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
