jest.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: jest
    .fn()
    .mockImplementation(() => Promise.resolve({ rpc: currentPrices })),
}));

const getVariantsForCart = jest.fn();
const currentPrices = jest.fn();
const orderLines = jest.fn();

jest.mock("@/repositories/product-repo", () => ({
  ProductRepository: jest.fn().mockImplementation(() => ({ getVariantsForCart })),
}));

const orderId = "44444444-4444-4444-8444-444444444444",
  productId = "11111111-1111-4111-8111-111111111111",
  variantId = "22222222-2222-4222-8222-222222222222";
const observe = jest.fn(),
  validateToken = jest.fn(),
  orderQuery = jest.fn();
jest.mock("@/lib/auth/session", () => ({ observeServerSession: () => observe() }));
jest.mock("@/Modules/Orders/Source/Features/OrderStatus/financial-evidence", () => ({
  readGuardedPaymentHistory: jest.fn().mockResolvedValue("ready"),
}));
jest.mock("@/services/order-access-token-service", () => ({
  OrderAccessTokenService: jest.fn().mockImplementation(() => ({ validateToken })),
}));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => (table === "orders" ? { maybeSingle: orderQuery } : { in: orderLines }),
      }),
    }),
  }),
}));
import { reconcileValidation } from "@/Modules/Cart/Source/Features/ValidateBasket/reconcile-validation";
import { needsBasketReview } from "@/Modules/Cart/Source/Contracts/Basket";
import { POST } from "../../src/app/api/cart/validate/route";
import { readGuardedPaymentHistory } from "@/Modules/Orders/Source/Features/OrderStatus/financial-evidence";

const priceBatch = (prices: unknown[]) => ({
  evaluatedAt: "2026-11-28T22:00:00Z",
  pricingRevision: "12",
  nextChangeAt: null,
  prices,
});
const undiscounted = (id: string, cents: number) => ({
  productId,
  variantId: id,
  regularUnitCents: cents,
  unitPriceCents: cents,
  savingsUnitCents: 0,
  appliedSale: null,
});
const salePrice = {
  ...undiscounted(variantId, 20_000),
  unitPriceCents: 16_000,
  savingsUnitCents: 4_000,
  appliedSale: {
    id: "55555555-5555-4555-8555-555555555555",
    revision: 1,
    name: "Holiday sale",
    percentage: 20,
  },
};
const storedLine = (price: ReturnType<typeof undiscounted> | typeof salePrice) => ({
  product_id: price.productId,
  variant_id: price.variantId,
  quantity: 1,
  unit_price: price.unitPriceCents / 100,
  line_total: price.unitPriceCents / 100,
  pricing_snapshot: { ...price, version: 1 },
});
const liveVariant = {
  productId,
  variantId,
  sizeLabel: "10",
  brand: "Sole",
  name: "Runner",
  titleDisplay: "Runner",
  priceCents: 20_000,
  stock: 3,
  isActive: true,
  isOutOfStock: false,
  imageUrl: null,
};
const selectedLine = { productId, variantId, quantity: 1 };
const validate = (items = [selectedLine], order?: { orderId: string }) =>
  POST(
    new Request("https://fixture.invalid/api/cart/validate", {
      method: "POST",
      body: JSON.stringify({ items, ...(order && { order }) }),
    }) as never,
  );
describe("POST /api/cart/validate", () => {
  beforeEach(() => {
    getVariantsForCart.mockReset();
    currentPrices.mockReset().mockImplementation((_name, { p_selection }) => ({
      data: priceBatch(
        p_selection.variantIds.map((id: string) =>
          undiscounted(id, id === variantId ? 1200 : 1700),
        ),
      ),
      error: null,
    }));
    orderLines.mockReset().mockResolvedValue({
      data: [{ ...storedLine(undiscounted(variantId, 1200)), pricing_snapshot: null }],
      error: null,
    });
  });
  it("returns a shortage without requesting public prices for a marked product", async () => {
    getVariantsForCart.mockResolvedValue([{ ...liveVariant, isOutOfStock: true }]);
    currentPrices.mockResolvedValue({ data: priceBatch([]), error: null });
    const response = await validate();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      removed: [{ reason: "out_of_stock" }],
      lineState: [{ availableQuantity: 0, availability: "unavailable" }],
    });
    expect(currentPrices).not.toHaveBeenCalled();
  });
  it.each([
    ["same observation", "12", "2026-11-28T22:00:01Z", 200],
    ["rule changed", "13", "2026-11-28T22:00:01Z", 503],
    ["scheduled boundary passed", "12", "2026-11-28T22:00:02Z", 503],
  ] as const)(
    "validates multi-batch carts atomically: %s",
    async (_case, revision, evaluatedAt, status) => {
      const items = Array.from({ length: 201 }, (_, index) => ({
        ...selectedLine,
        variantId: "22222222-2222-4222-8222-" + index.toString(16).padStart(12, "0"),
      }));
      getVariantsForCart.mockResolvedValue(
        items.map((item) => ({ ...liveVariant, variantId: item.variantId })),
      );
      let batchNumber = 0;
      currentPrices.mockImplementation((_name, { p_selection }) => {
        const batch = priceBatch(
          p_selection.variantIds.map((id: string) => undiscounted(id, 1200)),
        );
        return {
          data:
            ++batchNumber === 1
              ? { ...batch, nextChangeAt: "2026-11-28T22:00:02Z" }
              : { ...batch, pricingRevision: revision, evaluatedAt },
          error: null,
        };
      });
      const response = await validate(items);
      expect(response.status).toBe(status);
      expect(currentPrices).toHaveBeenCalledTimes(2);
      const body = await response.json();
      if (status === 200) expect(body.items).toHaveLength(items.length);
      else expect(body).not.toHaveProperty("items");
    },
  );
  it.each([
    ["verified account", "u", "u", false, false, false, 1],
    ["verified guest", null, null, true, false, false, 1],
    ["unrelated ID", "b", "u", false, false, false, 0],
    ["unverified guest", null, null, false, false, false, 0],
    ["expired hold", "u", "u", false, true, false, 0],
    ["unknown attempt", "u", "u", false, false, true, 0],
  ] as const)(
    "credits stock zero only for usable own hold: %s",
    async (_label, viewer, owner, guest, expired, unknown, expected) => {
      observe.mockResolvedValue(viewer ? { user: { id: viewer } } : null);
      validateToken.mockResolvedValue(guest);
      jest.mocked(readGuardedPaymentHistory).mockResolvedValue(unknown ? null : "ready");
      const expiresAt = new Date(Date.now() + (expired ? -60000 : 60000)).toISOString();
      orderQuery.mockResolvedValue({
        data: {
          tenant_id: "fixture-tenant",
          user_id: owner,
          status: "pending",
          checkout_attempt_guarded: true,
          expires_at: expiresAt,
          inventory_reservations: [
            {
              tenant_id: "fixture-tenant",
              variant_id: variantId,
              status: "active",
              quantity: 1,
              expires_at: expiresAt,
            },
          ],
          reservationCount: [{ count: 1 }],
        },
        error: null,
      });
      getVariantsForCart.mockResolvedValueOnce([
        {
          productId,
          variantId,
          sizeLabel: "10",
          brand: "",
          name: "Air Runner",
          titleDisplay: "Air Runner",
          priceCents: 1200,
          stock: 0,
          isActive: true,
          isOutOfStock: true,
          imageUrl: null,
        },
      ]);
      const response = await POST(
        new Request("https://fixture.invalid/api/cart/validate", {
          method: "POST",
          body: JSON.stringify({
            items: [{ productId, variantId, quantity: 1 }],
            order: {
              orderId,
              ...(guest ? { guestAccessToken: "synthetic-order-proof" } : {}),
            },
          }),
        }) as never,
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.contractVersion).toBe(2);
      expect(body.removed).toHaveLength(1);
      expect(body.lineState[0]).toMatchObject({
        requestedQuantity: 1,
        availableQuantity: expected,
        availability: expected ? "available" : "unavailable",
        ...(expected ? { facts: { imageUrl: "/images/logo.png" } } : {}),
      });
      if (!expected) expect(body.lineState[0].facts).toBeUndefined();
      expect(currentPrices).not.toHaveBeenCalled();
    },
  );
  it("reconciles credited and public stock with a second repriced line", async () => {
    const secondVariant = "33333333-3333-4333-8333-333333333333";
    const base = {
      productId,
      variantId,
      sizeLabel: "10",
      brand: "Sole",
      name: "Runner",
      titleDisplay: "Runner",
      priceCents: 1200,
      imageUrl: "/images/logo.png",
      quantity: 1,
      maxStock: 1,
    };
    const snapshot = [base, { ...base, variantId: secondVariant }];
    observe.mockResolvedValue({ user: { id: "u" } });
    jest.mocked(readGuardedPaymentHistory).mockResolvedValue("ready");
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    orderQuery.mockResolvedValue({
      data: {
        tenant_id: "fixture-tenant",
        user_id: "u",
        status: "pending",
        checkout_attempt_guarded: true,
        expires_at: expiresAt,
        inventory_reservations: [
          {
            tenant_id: "fixture-tenant",
            variant_id: variantId,
            status: "active",
            quantity: 1,
            expires_at: expiresAt,
          },
        ],
        reservationCount: [{ count: 1 }],
      },
      error: null,
    });
    getVariantsForCart.mockResolvedValueOnce(
      snapshot.map((row, i) => ({
        ...row,
        stock: 1,
        isActive: true,
        isOutOfStock: false,
        priceCents: i === 1 ? 1700 : 1200,
      })),
    );
    const response = await POST(
      new Request("https://fixture.invalid/api/cart/validate", {
        method: "POST",
        body: JSON.stringify({
          items: snapshot.map((row) => ({
            productId: row.productId,
            variantId: row.variantId,
            quantity: row.quantity,
          })),
          order: { orderId },
        }),
      }) as never,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items[0]).toMatchObject({ quantity: 1, maxStock: 1 });
    expect(body.lineState[0].availableQuantity).toBe(2);
    const result = reconcileValidation(snapshot, body);
    expect(result.kind).toBe("apply");
    if (result.kind === "apply") {
      expect(result.items[0]).toEqual({
        ...base,
        maxStock: 2,
        orderScoped: true,
        pricing: undiscounted(variantId, 1200),
      });
      expect(needsBasketReview(result.items[0])).toBe(true);
      expect(result.items[1]).toEqual({
        ...snapshot[1],
        priceCents: 1700,
        previousPriceCents: 1200,
        pricing: undiscounted(secondVariant, 1700),
      });
    }
  });
  it("refreshes legacy carts at the current net amount and asks for review when a sale stops", async () => {
    getVariantsForCart.mockResolvedValue([liveVariant]);
    currentPrices
      .mockResolvedValueOnce({ data: priceBatch([salePrice]), error: null })
      .mockResolvedValueOnce({
        data: priceBatch([undiscounted(variantId, 20_000)]),
        error: null,
      });
    const old = {
      ...selectedLine,
      sizeLabel: liveVariant.sizeLabel,
      name: liveVariant.name,
      titleDisplay: liveVariant.titleDisplay,
      brand: liveVariant.brand,
      maxStock: liveVariant.stock,
      imageUrl: "/images/logo.png",
      priceCents: 16_000,
    };
    const onSale = reconcileValidation([old], await (await validate()).json());
    expect(onSale).toMatchObject({
      kind: "apply",
      items: [{ priceCents: 16_000, pricing: salePrice }],
    });
    if (onSale.kind !== "apply") throw new Error("Expected a validated cart");
    const stopped = reconcileValidation(onSale.items, await (await validate()).json());
    expect(stopped).toMatchObject({
      kind: "apply",
      items: [
        {
          priceCents: 20_000,
          pricing: undiscounted(variantId, 20_000),
          previousPriceCents: 16_000,
        },
      ],
    });
  });
  it("uses an accepted price after the sale stops only for the verified owner", async () => {
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    orderQuery.mockResolvedValue({
      data: {
        tenant_id: "fixture-tenant",
        user_id: "owner",
        status: "pending",
        checkout_attempt_guarded: true,
        expires_at: expiresAt,
        inventory_reservations: [
          {
            tenant_id: "fixture-tenant",
            variant_id: variantId,
            status: "active",
            quantity: 1,
            expires_at: expiresAt,
          },
        ],
        reservationCount: [{ count: 1 }],
      },
      error: null,
    });
    observe
      .mockResolvedValueOnce({ user: { id: "owner" } })
      .mockResolvedValueOnce({ user: { id: "another-shopper" } });
    jest.mocked(readGuardedPaymentHistory).mockResolvedValue("ready");
    getVariantsForCart.mockResolvedValue([liveVariant]);
    orderLines.mockResolvedValueOnce({ data: [storedLine(salePrice)], error: null });
    currentPrices.mockResolvedValue({
      data: priceBatch([undiscounted(variantId, 20_000)]),
      error: null,
    });

    const owned = await (await validate([selectedLine], { orderId })).json();
    expect(owned.lineState[0]).toMatchObject({
      orderScoped: true,
      facts: { priceCents: 16_000, pricing: salePrice },
    });
    expect(currentPrices).not.toHaveBeenCalled();

    const unrelated = await (await validate([selectedLine], { orderId })).json();
    expect(unrelated.lineState[0]).toMatchObject({
      facts: { priceCents: 20_000, pricing: undiscounted(variantId, 20_000) },
    });
    expect(unrelated.lineState[0]).not.toHaveProperty("orderScoped");
    expect(orderLines).toHaveBeenCalledTimes(1);
  });
  it("retains unavailable handling for unpublished rows without requesting their prices", async () => {
    const unpublished = "33333333-3333-4333-8333-333333333333";
    getVariantsForCart.mockResolvedValue([
      liveVariant,
      { ...liveVariant, variantId: unpublished, isActive: false },
    ]);
    const response = await validate([
      selectedLine,
      { ...selectedLine, variantId: unpublished },
    ]);
    expect(response.status).toBe(200);
    expect(currentPrices).toHaveBeenCalledWith("resolve_current_prices", {
      p_selection: { variantIds: [variantId] },
    });
    const body = await response.json();
    expect(body.removed).toEqual([
      { productId, variantId: unpublished, reason: "out_of_stock" },
    ]);
  });
  it.each([
    ["missing", { data: priceBatch([]), error: null }],
    ["failed", { data: null, error: { message: "unavailable" } }],
    [
      "wrong product",
      {
        data: priceBatch([{ ...salePrice, productId: salePrice.appliedSale.id }]),
        error: null,
      },
    ],
  ])("fails closed when current pricing is %s", async (_label, result) => {
    getVariantsForCart.mockResolvedValue([liveVariant]);
    currentPrices.mockResolvedValue(result);
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await validate();
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("items");
    } finally {
      consoleError.mockRestore();
    }
  });
  it("reports an upstream outage without logging the provider response body", async () => {
    const providerError = new Error(
      "<html>Cloudflare 522 secret provider details</html>",
    );
    getVariantsForCart.mockRejectedValueOnce(providerError);
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(
      new Request("https://shop.example.com/api/cart/validate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": "request-1",
        },
        body: JSON.stringify({
          items: [
            {
              productId: "11111111-1111-4111-8111-111111111111",
              variantId: "22222222-2222-4222-8222-222222222222",
              quantity: 1,
            },
          ],
        }),
      }) as never,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Cart validation is temporarily unavailable",
      requestId: "request-1",
    });
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = String(consoleError.mock.calls[0]?.[0]);
    expect(logged).toContain("cart_validation_upstream_unavailable");
    expect(logged).not.toContain("Cloudflare 522 secret provider details");

    consoleError.mockRestore();
  });
});
