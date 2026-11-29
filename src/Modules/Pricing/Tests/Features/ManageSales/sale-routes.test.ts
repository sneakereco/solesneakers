/** @jest-environment node */
jest.mock("@/lib/auth/session", () => ({
  requireAdminApi: jest.fn(),
  AuthError: class extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message);
    }
  },
}));
jest.mock("next/headers", () => ({ cookies: jest.fn() }));
jest.mock("@/lib/http/admin-session", () => ({ verifyAdminSessionToken: jest.fn() }));
jest.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: jest.fn() }));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: jest.fn(),
}));

import { GET, POST } from "@/app/api/admin/inventory/sales/route";
import { PATCH } from "@/app/api/admin/inventory/sales/[saleId]/route";
import { POST as preview } from "@/app/api/admin/inventory/sales/preview/route";
import { GET as recover } from "@/app/api/admin/inventory/sales/mutations/[mutationId]/route";
import { AuthError, requireAdminApi } from "@/lib/auth/session";
import { verifyAdminSessionToken } from "@/lib/http/admin-session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";

const actor = "11111111-1111-4111-8111-111111111111";
const saleId = "22222222-2222-4222-8222-222222222222";
const mutationId = "33333333-3333-4333-8333-333333333333";
const draft = {
  name: "<script>alert(1)</script>",
  scope: { kind: "category", category: "accessories" },
  percentage: 20,
  startsAt: null,
  endsAt: null,
  excludedProductIds: [],
};
const startsAt = "2026-11-28T17:00:00.000100+00:00";
const sale = {
  ...draft,
  startsAt,
  createdAt: startsAt,
  stoppedAt: null,
  id: saleId,
  revision: 1,
  status: "active",
};
const proposal = {
  pricingRevision: "9007199254740993",
  evaluatedAt: startsAt,
  membershipProductCount: 0,
  purchasableProductCount: 0,
  discountedVariantCount: 0,
  excludedProductCount: 0,
  betterSaleVariantCount: 0,
  page: 1,
  limit: 25,
  total: 0,
  products: [],
};
const create = { draft, mutationId, expectedPricingRevision: proposal.pricingRevision };
const claims = jest.fn();
const rpc = jest.fn();
const reply = jest.fn();
const base = "https://example.com/api/admin/inventory/sales";
const saleParams = { params: Promise.resolve({ saleId }) };
const mutationParams = { params: Promise.resolve({ mutationId }) };
function request(path = "", method = "GET", body?: unknown) {
  return new Request(base + path, {
    method,
    headers: { "Content-Type": "application/json", "x-request-id": "sale-request" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAdminApi).mockResolvedValue({ user: { id: actor } } as never);
  jest
    .mocked(cookies)
    .mockResolvedValue({ get: () => ({ value: "staff-cookie" }) } as never);
  jest.mocked(verifyAdminSessionToken).mockResolvedValue({ v: 1, sub: actor });
  jest
    .mocked(createSupabaseServerClient)
    .mockResolvedValue({ auth: { getClaims: claims } } as never);
  claims.mockResolvedValue({
    data: { claims: { sub: actor, aal: "aal2" } },
    error: null,
  });
  jest.mocked(createSupabaseAdminClient).mockReturnValue({ rpc } as never);
  rpc.mockReturnValue({ abortSignal: reply });
  reply.mockResolvedValue({ data: sale, error: null });
});

test.each(["anonymous", "customer", "missing mfa", "wrong actor"])(
  "%s cannot read staff data, preview, or mutate sales",
  async (mode) => {
    if (mode === "anonymous" || mode === "customer") {
      jest
        .mocked(requireAdminApi)
        .mockRejectedValue(new AuthError("Denied", mode === "anonymous" ? 401 : 403));
    } else {
      claims.mockResolvedValue({
        data: {
          claims: {
            sub: mode === "wrong actor" ? saleId : actor,
            aal: mode === "missing mfa" ? "aal1" : "aal2",
          },
        },
        error: null,
      });
    }
    const responses = await Promise.all([
      GET(request()),
      POST(request("", "POST", create)),
      PATCH(
        request("/" + saleId, "PATCH", {
          action: "stop",
          mutationId,
          expectedRevision: 1,
        }),
        saleParams,
      ),
      preview(request("/preview", "POST", { draft })),
      recover(request("/mutations/" + mutationId), mutationParams),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(mode === "anonymous" ? 401 : 403);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(rpc).not.toHaveBeenCalled();
  },
);

test("create and recovery use the verified actor and keep markup as literal JSON", async () => {
  const response = await POST(request("", "POST", create));
  expect(response.status).toBe(201);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("x-request-id")).toBe("sale-request");
  expect(await response.json()).toEqual(sale);
  expect(rpc).toHaveBeenCalledWith("apply_inventory_sale_mutation", {
    p_actor_id: actor,
    p_mutation_id: mutationId,
    p_action: "create",
    p_draft: draft,
    p_expected_pricing_revision: proposal.pricingRevision,
  });
  const recovered = await recover(request("/mutations/" + mutationId), mutationParams);
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toEqual(sale);
  expect(rpc).toHaveBeenLastCalledWith("read_inventory_sale_mutation", {
    p_actor_id: actor,
    p_mutation_id: mutationId,
  });
});

test("read-only preview forwards edit identity and returns a refresh conflict after pricing changes", async () => {
  reply.mockResolvedValueOnce({ data: proposal, error: null }).mockResolvedValueOnce({
    data: null,
    error: {
      code: "PT409",
      message: "pricing_revision_changed",
      details: "private diagnostic",
    },
  });
  const shown = await preview(
    request("/preview", "POST", { draft, saleId, expectedRevision: 1 }),
  );
  expect(shown.status).toBe(200);
  expect(await shown.json()).toEqual(proposal);
  expect(rpc).toHaveBeenCalledWith("preview_inventory_sale", {
    p_draft: draft,
    p_sale_id: saleId,
    p_expected_revision: 1,
    p_page: 1,
    p_limit: 25,
  });
  const response = await PATCH(
    request("/" + saleId, "PATCH", {
      ...create,
      action: "update",
      expectedRevision: 1,
    }),
    saleParams,
  );
  expect(response.status).toBe(409);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual(
    expect.objectContaining({
      code: "pricing_revision_changed",
      error: expect.stringMatching(/refresh.*preview/i),
    }),
  );
});

test("strict schemas reject actor/store spoofing, invalid actions, and unbounded inventory filters", async () => {
  const invalid = [
    POST(request("", "POST", { ...create, actorId: saleId })),
    POST(request("", "POST", { ...create, storeId: saleId })),
    PATCH(
      request("/" + saleId, "PATCH", { ...create, action: "stop", expectedRevision: 1 }),
      saleParams,
    ),
    preview(request("/preview", "POST", { draft, saleId })),
    preview(request("/preview", "POST", { draft, limit: 101 })),
    GET(request("?status=all&search=example&condition=new")),
    GET(request("?limit=2&limit=3")),
  ];
  for (const response of await Promise.all(invalid)) expect(response.status).toBe(422);
  expect(rpc).not.toHaveBeenCalled();
});

test("history list remains private and mutation recovery reports an unknown result", async () => {
  reply
    .mockResolvedValueOnce({ data: { sales: [sale], total: 1 }, error: null })
    .mockResolvedValueOnce({ data: null, error: null });
  const listed = await GET(request("?status=ended&page=2&limit=5"));
  expect(listed.headers.get("cache-control")).toContain("no-store");
  expect(await listed.json()).toEqual({ sales: [sale], total: 1 });
  expect(rpc).toHaveBeenCalledWith("list_inventory_sales", {
    p_status: "ended",
    p_page: 2,
    p_limit: 5,
  });
  expect(
    (await recover(request("/mutations/" + mutationId), mutationParams)).status,
  ).toBe(404);
});
