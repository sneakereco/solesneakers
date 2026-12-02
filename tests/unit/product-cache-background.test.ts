import { generateMetadata } from "@/app/(store)/store/[productId]/page";
let mockRefresh: () => Promise<unknown>;
let mockSignal: AbortSignal;
jest.mock("next/server", () => ({ connection: async () => {} }));
jest.mock("@/lib/storefront/retain-product-cache-work", () => ({
  retainProductCacheWork: () => {},
}));
jest.mock("next/cache", () => ({
  unstable_cache: (read: () => Promise<unknown>) => () => {
    mockRefresh = read;
    return Promise.resolve({ category: "sneakers", name: "Cached", variants: [] });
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
jest.mock("@/repositories/product-repo", () => ({
  ProductRepository: jest.fn().mockImplementation(() => ({
    getById: (_id: string, opts: { signal: AbortSignal }) => {
      mockSignal = opts.signal;
      return new Promise(() => {});
    },
  })),
}));
it("gives a stale refresh a fresh finite budget after the requesting page has returned", async () => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await generateMetadata({
      params: Promise.resolve({ productId: "10000000-0000-4000-8000-000000000001" }),
    });
    await jest.advanceTimersByTimeAsync(20_000);
    const failure = expect(mockRefresh()).rejects.toMatchObject({ name: "TimeoutError" });
    await jest.advanceTimersByTimeAsync(14_999);
    expect(mockSignal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await failure;
    expect(mockSignal.aborted).toBe(true);
  } finally {
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});
