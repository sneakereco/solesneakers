import "next/dist/server/node-environment-baseline";
import { AfterContext } from "next/dist/server/after/after-context";
import {
  workAsyncStorage,
  type WorkStore,
} from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { generateMetadata } from "@/app/(store)/store/[productId]/page";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const mockRefreshes = new WeakMap<object, Promise<void>>();
const mockLookups = new WeakMap<object, Promise<void>>();
jest.mock("next/server", () => ({
  connection: async () => {},
  after: jest.requireActual("next/dist/server/after/after").after,
}));
jest.mock("next/cache", () => ({
  unstable_cache: () => () => {
    const store = jest
      .requireActual("next/dist/server/app-render/work-async-storage.external")
      .workAsyncStorage.getStore();
    return (mockLookups.get(store) ?? Promise.resolve()).then(() => {
      store.pendingRevalidates.product = mockRefreshes.get(store);
      return { category: "sneakers", name: "Cached", variants: [] };
    });
  },
}));
jest.mock("@/components/store/ProductDetail", () => ({ ProductDetail: () => null }));
jest.mock(
  "@/Modules/SpecialtyProducts/Source/Features/Discovery/SpecialtyProductPage",
  () => ({ SpecialtyProductPage: () => null }),
);
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: jest.fn(),
}));
jest.mock("@/lib/supabase/public", () => ({ createSupabasePublicClient: () => ({}) }));
jest.mock("@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices", () => ({
  resolveProductOffer: () =>
    Promise.resolve({ batch: { prices: [] }, availableVariantIds: [] }),
}));

function requestLifetime(refresh: Promise<void>, lookup = Promise.resolve()) {
  const close: Array<() => void> = [];
  const retained: Promise<unknown>[] = [];
  const afterContext = new AfterContext({
    onTaskError: undefined,
    waitUntil: (promise) => {
      retained.push(promise);
    },
    onClose: (callback) => {
      close.push(callback);
    },
  });
  const store = {
    route: "/store/[productId]",
    isStaticGeneration: false,
    pendingRevalidates: {},
    pendingRevalidateWrites: [],
    pendingRevalidatedTags: [],
    afterContext,
  } as unknown as WorkStore;
  mockRefreshes.set(store, refresh);
  mockLookups.set(store, lookup);
  return {
    retained,
    run: (body: () => Promise<void>) =>
      workAsyncStorage.run(store, () =>
        workUnitAsyncStorage.run({ type: "request", phase: "render" } as never, body),
      ),
    finishResponse: () => {
      for (const callback of close) callback();
    },
  };
}

async function renderCachedProduct() {
  await generateMetadata({
    params: Promise.resolve({ productId: "10000000-0000-4000-8000-000000000001" }),
  });
}

it("retains a stale product refresh through both the read and cache write after the response", async () => {
  const read = deferred();
  const write = deferred();
  const lifetime = requestLifetime(read.promise.then(() => write.promise));
  try {
    await lifetime.run(async () => {
      await renderCachedProduct();
      lifetime.finishResponse();
      expect(lifetime.retained.length).toBeGreaterThan(0);
      let settled = false;
      const done = Promise.all(lifetime.retained).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      read.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      write.resolve();
      await done;
      expect(settled).toBe(true);
    });
  } finally {
    read.resolve();
    write.resolve();
    await Promise.all(lifetime.retained);
  }
});

it("finishes an unrelated request without waiting for another request's refresh", async () => {
  const first = deferred();
  const second = deferred();
  const a = requestLifetime(first.promise);
  const b = requestLifetime(second.promise);
  try {
    await Promise.all(
      [a, b].map((lifetime) =>
        lifetime.run(async () => {
          await renderCachedProduct();
          lifetime.finishResponse();
          expect(lifetime.retained.length).toBeGreaterThan(0);
        }),
      ),
    );
    let aSettled = false;
    const aDone = Promise.all(a.retained).then(() => {
      aSettled = true;
    });
    second.resolve();
    await Promise.all(b.retained);
    expect(aSettled).toBe(false);
    first.resolve();
    await aDone;
  } finally {
    first.resolve();
    second.resolve();
    await Promise.all([...a.retained, ...b.retained]);
  }
});

it("retains a refresh discovered after the client disconnects during cache lookup", async () => {
  const lookup = deferred();
  const refresh = deferred();
  const lifetime = requestLifetime(refresh.promise, lookup.promise);
  try {
    await lifetime.run(async () => {
      const rendering = renderCachedProduct();
      await new Promise((resolve) => setImmediate(resolve));
      lifetime.finishResponse();
      expect(lifetime.retained.length).toBeGreaterThan(0);
      let settled = false;
      const done = Promise.all(lifetime.retained).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      lookup.resolve();
      await rendering;
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      refresh.resolve();
      await done;
    });
  } finally {
    lookup.resolve();
    refresh.resolve();
    await Promise.all(lifetime.retained);
  }
});
