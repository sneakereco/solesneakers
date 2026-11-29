import type { readPublicProduct } from "@/lib/storefront/read-public-product";

const traceFlag = process.env.PUBLIC_PRODUCT_READ_TRACE;
let info: jest.SpyInstance;
let warn: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  info = jest.spyOn(console, "info").mockImplementation(() => {});
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  error = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  if (traceFlag === undefined) delete process.env.PUBLIC_PRODUCT_READ_TRACE;
  else process.env.PUBLIC_PRODUCT_READ_TRACE = traceFlag;
  jest.restoreAllMocks();
  jest.useRealTimers();
});
async function loadReader(enabled = true): Promise<typeof readPublicProduct> {
  process.env.PUBLIC_PRODUCT_READ_TRACE = enabled ? "1" : "";
  jest.resetModules();
  return (await import("@/lib/storefront/read-public-product")).readPublicProduct;
}
function records() {
  return [...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]
    .flatMap(([line]) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    })
    .filter((entry) => entry.event === "public_product_read");
}
const starts = () =>
  records().filter(
    (entry) => entry.cacheReadStage === "before_headers" && entry.outcome === "observe",
  );

it("is off by default and leaves the real SDK response usable", async () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json([])));
  const read = await loadReader(false);
  await expect(read("ordinary")).resolves.toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(records()).toEqual([]);
});
it("correlates start, headers and successful settlement through the real SDK", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json([])));
  const read = await loadReader();
  await expect(read("ordinary")).resolves.toBeNull();
  expect(starts()).toHaveLength(1);
  const id = starts()[0].cacheReadId;
  expect(id).toMatch(/^[a-f0-9-]{36}$/i);
  expect(records()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        cacheReadId: id,
        cacheReadStage: "before_headers",
        outcome: "observe",
      }),
      expect.objectContaining({
        cacheReadId: id,
        cacheReadStage: "after_headers",
        outcome: "observe",
      }),
      expect.objectContaining({
        cacheReadId: id,
        cacheReadStage: "complete",
        outcome: "completed",
        abortSource: "none",
      }),
    ]),
  );
  expect(records()).toHaveLength(3);
});
it("keeps overlapping read stages isolated", async () => {
  let unblock!: (response: Response) => void;
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          unblock = resolve;
        }),
    )
    .mockImplementation(() => Promise.resolve(Response.json([])));
  const read = await loadReader();
  const pending = read("blocked");
  await read("healthy");
  try {
    const start = starts();
    expect(start).toHaveLength(2);
    expect(start[0].cacheReadId).not.toBe(start[1].cacheReadId);
    expect(records().filter((entry) => entry.outcome === "completed")).toEqual([
      expect.objectContaining({ cacheReadId: start[1].cacheReadId }),
    ]);
  } finally {
    unblock(Response.json([]));
    await pending;
  }
  expect(records().filter((entry) => entry.outcome === "completed")).toHaveLength(2);
});
it("identifies deadline cancellation after headers without duplicating the failure", async () => {
  jest.useFakeTimers();
  jest.spyOn(globalThis, "fetch").mockImplementation((_input, init) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            init!.signal!.addEventListener(
              "abort",
              () => controller.error(init!.signal!.reason),
              { once: true },
            );
          },
        }),
      ),
    ),
  );
  const read = await loadReader();
  const operation = read("blocked-body");
  const rejected = expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
  await jest.advanceTimersByTimeAsync(15000);
  await rejected;
  expect(records().filter((entry) => entry.outcome === "failed")).toEqual([
    expect.objectContaining({
      cacheReadStage: "after_headers",
      abortSource: "deadline",
      errorCode: "timeout",
    }),
  ]);
});
it("distinguishes explicit parent cancellation even with a timeout-shaped reason", async () => {
  const parent = new AbortController();
  jest.spyOn(globalThis, "fetch").mockImplementation(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), {
          once: true,
        });
      }),
  );
  const read = await loadReader();
  const operation = read("parent", parent.signal);
  const reason = new DOMException("PRIVATE reason", "TimeoutError");
  const rejected = expect(operation).rejects.toBe(reason);
  parent.abort(reason);
  await rejected;
  expect(records().filter((entry) => entry.outcome === "failed")).toEqual([
    expect.objectContaining({ abortSource: "parent" }),
  ]);
  expect(JSON.stringify(records())).not.toContain("PRIVATE");
});
it("resets the observed stage for a network retry within the same fill", async () => {
  jest.useFakeTimers();
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError("fetch failed"));
            },
          }),
        ),
      ),
    )
    .mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), {
            once: true,
          });
        }),
    );
  const read = await loadReader();
  const operation = read("retry");
  const rejected = expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
  await jest.advanceTimersByTimeAsync(15000);
  await rejected;
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(starts()).toHaveLength(1);
  expect(records().filter((entry) => entry.outcome === "failed")).toEqual([
    expect.objectContaining({
      cacheReadId: starts()[0].cacheReadId,
      cacheReadStage: "before_headers",
      abortSource: "deadline",
    }),
  ]);
});
it("bounds trace admission while preserving unsampled errors and allowing later reads", async () => {
  jest.useFakeTimers({ now: 0 });
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json([])));
  const read = await loadReader();
  for (let i = 0; i < 101; i++) await read("ordinary");
  expect(starts()).toHaveLength(100);
  expect(records().filter((entry) => entry.outcome === "completed")).toHaveLength(100);
  fetcher.mockImplementationOnce(() =>
    Promise.resolve(
      Response.json({ code: "42501", message: "PRIVATE" }, { status: 403 }),
    ),
  );
  await expect(read("denied")).rejects.toMatchObject({ code: "42501" });
  expect(records().filter((entry) => entry.outcome === "failed")).toHaveLength(1);
  expect(JSON.stringify(records())).not.toContain("PRIVATE");
  await jest.advanceTimersByTimeAsync(599999);
  await read("ordinary");
  expect(starts()).toHaveLength(100);
  await jest.advanceTimersByTimeAsync(1);
  await read("ordinary");
  expect(starts()).toHaveLength(101);
});
it("drops late observations after a timed-out read has been disposed", async () => {
  jest.useFakeTimers();
  let unblock!: (response: Response) => void;
  jest.spyOn(globalThis, "fetch").mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        unblock = resolve;
      }),
  );
  const read = await loadReader();
  const operation = read("ignores-abort");
  const rejected = expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
  await jest.advanceTimersByTimeAsync(15000);
  await rejected;
  unblock(Response.json([]));
  await jest.advanceTimersByTimeAsync(0);
  expect(records().filter((entry) => entry.outcome === "failed")).toEqual([
    expect.objectContaining({
      cacheReadStage: "before_headers",
      abortSource: "deadline",
    }),
  ]);
  expect(records().filter((entry) => entry.outcome === "completed")).toHaveLength(0);
  expect(
    records().filter((entry) => entry.cacheReadStage === "after_headers"),
  ).toHaveLength(0);
});
it("never lets a failing trace sink change the product result", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json([])));
  info.mockImplementation(() => {
    throw new Error("sink failed");
  });
  const read = await loadReader();
  await expect(read("ordinary")).resolves.toBeNull();
});
