import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/db/database.types";
import { priceIdSchema, pricingRevisionSchema } from "../ResolvePrices/price-contract";
import {
  saleDraftSchema,
  salePreviewSchema,
  saleRecordSchema,
  saleStatusSchema,
  type SalePreview,
  type SaleRecord,
} from "./sale-contract";

type SaleDatabase = Pick<SupabaseClient<Database>, "rpc">;

const pageSchema = z.number().int().min(1).max(2_147_483_647);
const limitSchema = z.number().int().min(1).max(100);
const pagination = { page: pageSchema.default(1), limit: limitSchema.default(25) };
const revision = z.number().int().min(1).max(2_147_483_647);
const editableSale = {
  saleId: priceIdSchema.optional(),
  expectedRevision: revision.optional(),
};
const hasCompleteEdit = (input: { saleId?: string; expectedRevision?: number }) =>
  Boolean(input.saleId) === Boolean(input.expectedRevision);
const previewOptionsSchema = z
  .strictObject({ ...pagination, ...editableSale })
  .refine(hasCompleteEdit, "An edit preview requires an ID and revision");

const listStatusSchema = z.union([z.literal("all"), saleStatusSchema]).default("all");
const listOptionsSchema = z.strictObject({ status: listStatusSchema, ...pagination });
const pageParam = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number);
export const saleListQuerySchema = z.strictObject({
  status: listStatusSchema,
  page: pageParam.pipe(pageSchema).optional().default(1),
  limit: pageParam.pipe(limitSchema).optional().default(25),
});

export const salePreviewRequestSchema = previewOptionsSchema.safeExtend({
  draft: saleDraftSchema,
});

const saveInput = {
  mutationId: priceIdSchema,
  expectedPricingRevision: pricingRevisionSchema,
  draft: saleDraftSchema,
};
export const createSaleSchema = z.strictObject(saveInput);
export const changeSaleSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("update"),
    expectedRevision: revision,
    ...saveInput,
  }),
  z.strictObject({
    action: z.literal("stop"),
    expectedRevision: revision,
    mutationId: priceIdSchema,
  }),
]);

const mutationActor = { mutationId: priceIdSchema, actorId: priceIdSchema };
const saveSaleSchema = z
  .strictObject({ ...editableSale, ...saveInput, ...mutationActor })
  .refine(hasCompleteEdit, "An edit requires an ID and revision");
const stopSaleSchema = z.strictObject({
  ...mutationActor,
  saleId: priceIdSchema,
  expectedRevision: revision,
});
const readMutationSchema = z.strictObject(mutationActor);
const saleListSchema = z.strictObject({
  sales: z.array(saleRecordSchema),
  total: z.number().int().nonnegative(),
});

const conflicts = z.enum([
  "mutation_conflict",
  "pricing_revision_changed",
  "sale_revision_changed",
  "sale_inactive",
]);
export class SaleCommandError extends Error {
  constructor(
    readonly code: z.infer<typeof conflicts> | "invalid_sale" | "not_found",
    readonly status: 404 | 409 | 422,
  ) {
    super(code);
  }
}

async function readResult<T>(
  query: PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>,
  schema: z.ZodType<T>,
): Promise<T> {
  const { data, error } = await query;
  if (error) {
    const conflict = conflicts.safeParse(error.message);
    if (error.code === "PT409" && conflict.success)
      throw new SaleCommandError(conflict.data, 409);
    if (error.code === "PT404") throw new SaleCommandError("not_found", 404);
    if (error.code === "22023") throw new SaleCommandError("invalid_sale", 422);
    throw new Error("Inventory sale command failed");
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new Error("Unexpected inventory sale response");
  return result.data;
}

export async function listSales(
  db: SaleDatabase,
  options: z.input<typeof listOptionsSchema>,
  signal?: AbortSignal,
): Promise<{ sales: SaleRecord[]; total: number }> {
  const { status, page, limit } = listOptionsSchema.parse(options);
  const query = db.rpc("list_inventory_sales", {
    p_status: status,
    p_page: page,
    p_limit: limit,
  });
  return readResult(signal ? query.abortSignal(signal) : query, saleListSchema);
}

export async function previewSale(
  db: SaleDatabase,
  draft: z.input<typeof saleDraftSchema>,
  options: z.input<typeof previewOptionsSchema>,
  signal?: AbortSignal,
): Promise<SalePreview> {
  const { page, limit, saleId, expectedRevision } = previewOptionsSchema.parse(options);
  const query = db.rpc("preview_inventory_sale", {
    p_draft: saleDraftSchema.parse(draft),
    p_page: page,
    p_limit: limit,
    p_sale_id: saleId,
    p_expected_revision: expectedRevision,
  });
  return readResult(signal ? query.abortSignal(signal) : query, salePreviewSchema);
}

export async function saveSale(
  db: SaleDatabase,
  input: z.input<typeof saveSaleSchema>,
  signal?: AbortSignal,
): Promise<SaleRecord> {
  const parsed = saveSaleSchema.parse(input);
  const query = db.rpc("apply_inventory_sale_mutation", {
    p_actor_id: parsed.actorId,
    p_mutation_id: parsed.mutationId,
    p_action: parsed.saleId ? "update" : "create",
    ...(parsed.saleId
      ? { p_sale_id: parsed.saleId, p_expected_revision: parsed.expectedRevision }
      : {}),
    p_draft: parsed.draft,
    p_expected_pricing_revision: parsed.expectedPricingRevision,
  });
  return readResult(signal ? query.abortSignal(signal) : query, saleRecordSchema);
}

export async function stopSale(
  db: SaleDatabase,
  input: z.input<typeof stopSaleSchema>,
  signal?: AbortSignal,
): Promise<SaleRecord> {
  const { actorId, mutationId, saleId, expectedRevision } = stopSaleSchema.parse(input);
  const query = db.rpc("apply_inventory_sale_mutation", {
    p_actor_id: actorId,
    p_mutation_id: mutationId,
    p_action: "stop",
    p_sale_id: saleId,
    p_expected_revision: expectedRevision,
  });
  return readResult(signal ? query.abortSignal(signal) : query, saleRecordSchema);
}

export async function readSaleMutation(
  db: SaleDatabase,
  input: z.input<typeof readMutationSchema>,
  signal?: AbortSignal,
): Promise<SaleRecord | null> {
  const { actorId, mutationId } = readMutationSchema.parse(input);
  const query = db.rpc("read_inventory_sale_mutation", {
    p_actor_id: actorId,
    p_mutation_id: mutationId,
  });
  return readResult(
    signal ? query.abortSignal(signal) : query,
    saleRecordSchema.nullable(),
  );
}
