import { z } from "zod";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { priceIdSchema, variantPriceSchema } from "../ResolvePrices/price-contract";
import {
  salePreviewSchema,
  saleDraftSchema,
  saleRecordSchema,
  type SaleDraft,
  type SaleRecord,
} from "./sale-contract";

const root = "/api/admin/inventory/sales";
const listSchema = z.strictObject({
  sales: z.array(saleRecordSchema),
  total: z.number().int().nonnegative(),
});

export class SaleRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: "POST" | "PATCH"; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return withRequestDeadline(async (signal) => {
    const response = await fetch(root + path, {
      method: options.method ?? "GET",
      headers:
        options.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      const error = z
        .object({ error: z.string(), code: z.string().optional() })
        .safeParse(await response.json().catch(() => null));
      throw new SaleRequestError(
        response.status,
        error.success ? error.data.error : "Inventory sales are unavailable.",
        error.success ? error.data.code : undefined,
      );
    }
    return schema.parse(await response.json());
  }, options.signal);
}

export function listInventorySales(
  status: SaleRecord["status"] | "all",
  page: number,
  signal?: AbortSignal,
) {
  return request(
    "?" + new URLSearchParams({ status, page: String(page), limit: "25" }),
    listSchema,
    { signal },
  );
}
export function readInventorySale(id: string, signal?: AbortSignal) {
  return request("/" + encodeURIComponent(id), saleRecordSchema, { signal });
}

export function previewInventorySale(
  draft: SaleDraft,
  page: number,
  sale?: SaleRecord,
  signal?: AbortSignal,
) {
  const body = {
    draft,
    page,
    limit: 25,
    ...(sale ? { saleId: sale.id, expectedRevision: sale.revision } : {}),
  };
  return request("/preview", salePreviewSchema, { method: "POST", body, signal });
}

export type ClientSaleCommand =
  | {
      kind: "save";
      mutationId: string;
      saleId?: string;
      expectedRevision?: number;
      expectedPricingRevision: string;
      draft: SaleDraft;
    }
  | { kind: "stop"; mutationId: string; saleId: string; expectedRevision: number };

export function submitSale(
  command: ClientSaleCommand,
  signal?: AbortSignal,
): Promise<SaleRecord> {
  const { kind, saleId, ...fields } = command;
  if (!saleId)
    return request("", saleRecordSchema, { method: "POST", body: fields, signal });
  return request("/" + encodeURIComponent(saleId), saleRecordSchema, {
    method: "PATCH",
    body: { ...fields, action: kind === "stop" ? "stop" : "update" },
    signal,
  });
}

const pendingCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    mutationId: priceIdSchema,
    saleId: priceIdSchema.optional(),
    expectedRevision: z.number().int().positive().optional(),
    expectedPricingRevision: z.string().regex(/^[1-9]\d*$/),
    draft: saleDraftSchema,
  }),
  z.strictObject({
    kind: z.literal("stop"),
    mutationId: priceIdSchema,
    saleId: priceIdSchema,
    expectedRevision: z.number().int().positive(),
  }),
]);
function pendingKey(actorId: string) {
  return "inventory-sale-command:" + actorId;
}
export function pendingInventorySale(actorId: string): ClientSaleCommand | null {
  const stored = sessionStorage.getItem(pendingKey(actorId));
  return stored === null ? null : pendingCommand.parse(JSON.parse(stored));
}

export async function resolveInventoryMutation(
  actorId: string,
  command: ClientSaleCommand,
  signal?: AbortSignal,
) {
  const key = pendingKey(actorId);
  const existing = pendingInventorySale(actorId);
  if (existing && existing.mutationId !== command.mutationId)
    throw new SaleRequestError(
      409,
      "Check the pending sale request in Inventory sales first.",
    );
  if (existing) {
    const result = await recoverSaleMutation(existing.mutationId, signal);
    if (result) {
      sessionStorage.removeItem(key);
      return result;
    }
  } else {
    sessionStorage.setItem(key, JSON.stringify(command));
  }
  try {
    const result = await submitSale(existing ?? command, signal);
    sessionStorage.removeItem(key);
    return result;
  } catch (error) {
    if (error instanceof SaleRequestError && [404, 409, 422].includes(error.status))
      sessionStorage.removeItem(key);
    throw error;
  }
}

export async function recoverSaleMutation(
  mutationId: string,
  signal?: AbortSignal,
): Promise<SaleRecord | null> {
  try {
    return await request(
      "/mutations/" + encodeURIComponent(mutationId),
      saleRecordSchema,
      { signal },
    );
  } catch (error) {
    if (error instanceof SaleRequestError && error.status === 404) return null;
    throw error;
  }
}

const inventoryPriceSchema = z.object({
  id: priceIdSchema,
  name: z.string(),
  sizes: z.array(
    z.object({
      size: z.string(),
      price: variantPriceSchema,
      winningScope: z.enum(["product", "category"]).nullable(),
    }),
  ),
});
export type InventoryDiscountProduct = z.infer<typeof inventoryPriceSchema>;

export function readInventoryDiscountPrices(productIds: string[], signal?: AbortSignal) {
  return request("/prices", z.array(inventoryPriceSchema), {
    method: "POST",
    body: { productIds },
    signal,
  });
}

const candidatesSchema = z.object({
  products: z.array(z.object({ id: priceIdSchema, name: z.string() })),
  total: z.number().int().nonnegative(),
});
export function exclusionCandidates(
  category: string,
  search: string,
  page: number,
  signal: AbortSignal,
) {
  return request(
    "/products?" +
      new URLSearchParams({ category, q: search.trim(), page: String(page) }),
    candidatesSchema,
    { signal },
  );
}
