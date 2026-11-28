import { StorefrontService } from "@/services/storefront-service";
import type { ProductFilters } from "@/repositories/product-repo";

const list = jest.fn();
const search = jest.fn();
jest.mock("@/repositories/product-repo", () => ({
  ProductRepository: jest
    .fn()
    .mockImplementation(() => ({ list, listCanonicalSearchProductIds: search })),
}));
const rangeError = { code: "PGRST103", message: "Requested range not satisfiable" };
const product = { id: "public", variants: [{ stock: 1, unit_cost_cents: 42 }] };
const result = (page: number, total: number, products: unknown[] = [product]) => ({
  products,
  page,
  total,
  limit: 20,
});
const filters: ProductFilters = {
  page: 9,
  limit: 20,
  category: ["accessories"],
  stockStatus: "in_stock",
  sizeIds: ["size"],
  tenantId: "tenant",
  q: "bag",
  sort: "newest",
};
beforeEach(() => {
  list.mockReset();
  search.mockReset().mockResolvedValue(["public"]);
});
const service = () => new StorefrontService({} as never);

it("keeps ordinary requests to one product read", async () => {
  list.mockResolvedValue(result(2, 80));
  expect(await service().listProducts({ ...filters, page: 2 })).toMatchObject({
    page: 2,
    total: 80,
  });
  expect(list).toHaveBeenCalledTimes(1);
});

it("recovers a range rejection using the same resolved filters and redacts private costs", async () => {
  list
    .mockRejectedValueOnce(rangeError)
    .mockResolvedValueOnce(result(1, 41))
    .mockResolvedValueOnce(result(3, 41));
  const response = await service().listProducts(filters);
  expect(response).toMatchObject({ page: 3, total: 41 });
  expect(JSON.stringify(response)).not.toContain("unit_cost");
  expect(list.mock.calls.map(([f]) => f.page)).toEqual([9, 1, 3]);
  for (const [f] of list.mock.calls)
    expect(f).toEqual({ ...filters, page: f.page, matchingProductIds: ["public"] });
  expect(search).toHaveBeenCalledTimes(1);
});

it("normalizes an empty collection to page one", async () => {
  list.mockRejectedValueOnce(rangeError).mockResolvedValueOnce(result(1, 0, []));
  expect(await service().listProducts(filters)).toEqual(result(1, 0, []));
  expect(list).toHaveBeenCalledTimes(2);
});

it("also clamps a successful excessive page (including price sorting)", async () => {
  list
    .mockResolvedValueOnce(result(9, 21, []))
    .mockResolvedValueOnce(result(1, 21))
    .mockResolvedValueOnce(result(2, 21));
  expect(await service().listProducts({ ...filters, sort: "price_asc" })).toMatchObject({
    page: 2,
    total: 21,
  });
  expect(list).toHaveBeenCalledTimes(3);
});

it("stops after three reads if the collection shrinks again", async () => {
  list
    .mockRejectedValueOnce(rangeError)
    .mockResolvedValueOnce(result(1, 41))
    .mockRejectedValueOnce(rangeError);
  expect(await service().listProducts(filters)).toMatchObject({ page: 1, total: 41 });
  expect(list).toHaveBeenCalledTimes(3);
});

it.each([1, 9])("propagates unrelated errors at page %i", async (page) => {
  const outage = { code: "08006" };
  list.mockRejectedValue(outage);
  await expect(service().listProducts({ ...filters, page })).rejects.toBe(outage);
  expect(list).toHaveBeenCalledTimes(1);
});

it("does not retry a first-page range error", async () => {
  list.mockRejectedValue(rangeError);
  await expect(service().listProducts({ ...filters, page: 1 })).rejects.toBe(rangeError);
  expect(list).toHaveBeenCalledTimes(1);
});
