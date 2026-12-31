import "server-only";
import { z } from "zod";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/db/database.types";
import type {
  AdminShippingContext,
  AttemptState,
  LabelAddress,
  LabelPurchaseResult,
  Parcel,
  PurchaseEvidence,
  ShippingIssue,
  ShippingQuote,
  StoredLabelPurchaseResult,
  ShippingCandidate,
  ShippingGroupSummary,
} from "@/lib/shipping/admin/contracts";
import { shippingIssueMessages } from "@/lib/shipping/admin/provider-errors";

const addressSchema = z.object({
  name: z.string(),
  company: z.string().nullable().optional(),
  phone: z.string(),
  line1: z.string(),
  line2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  country: z.string(),
});
export const adminShippingContextSchema = z.object({
  primaryOrderId: z.uuid(),
  orderIds: z.array(z.uuid()).min(1),
  revision: z.number().int().nonnegative(),
  original: addressSchema,
  recipient: addressSchema,
  origin: addressSchema,
  recipientEmail: z.string(),
  carrierConfig: z.array(z.string()),
  attention: z.array(z.string()),
  members: z
    .array(
      z.object({
        orderId: z.uuid(),
        revision: z.number().int().nonnegative(),
        recipient: addressSchema,
        original: addressSchema,
        recipientEmail: z.string(),
        attention: z.array(z.string()),
      }),
    )
    .optional(),
});
const groupSchema = z.object({
  primaryOrderId: z.uuid(),
  orderIds: z.array(z.uuid()),
  revision: z.number().int().nonnegative(),
  canRestore: z.boolean(),
  attention: z.array(z.string()),
  items: z
    .array(
      z.object({
        orderId: z.uuid(),
        name: z.string(),
        quantity: z.number(),
        sizeLabel: z.string().nullable(),
      }),
    )
    .optional(),
});
const candidateSchema = z.object({
  orderId: z.uuid(),
  createdAt: z.string(),
  itemCount: z.number().nonnegative(),
  revision: z.number().int().nonnegative(),
});
const issueSchema = z.object({
  side: z.enum([
    "sender",
    "recipient",
    "package",
    "rate",
    "carrier",
    "provider",
    "unknown",
  ]),
  field: z
    .enum([
      "name",
      "company",
      "phone",
      "line1",
      "line2",
      "city",
      "state",
      "postalCode",
      "country",
      "weight",
      "length",
      "width",
      "height",
    ])
    .optional(),
  code: z.custom<ShippingIssue["code"]>(
    (value) => typeof value === "string" && Object.hasOwn(shippingIssueMessages, value),
  ),
  message: z.string(),
});
export const purchaseEvidenceSchema = z.object({
  transactionId: z.string().nullable(),
  rateId: z.string().nullable(),
  providerStatus: z.string(),
  trackingNumber: z.string().nullable(),
  trackingUrl: z.string().nullable(),
  labelUrl: z.string().nullable(),
  carrier: z.string().nullable(),
  costCents: z.number().int().nonnegative().nullable(),
  issues: z.array(issueSchema),
});
const resultSchema = z.object({
  attemptId: z.uuid(),
  state: z.enum(["submitting", "failed", "unknown", "purchased", "succeeded"]),
  evidence: purchaseEvidenceSchema.nullable(),
});
const quoteSchema = z.object({
  id: z.uuid(),
  context: adminShippingContextSchema,
  parcel: z.object({
    weight: z.number().positive(),
    length: z.number().positive(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  shipmentId: z.string().min(1),
  rateIds: z.array(z.string().min(1)).min(1),
  expiresAt: z.string(),
});
const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;
export class AdminShippingError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = "AdminShippingError";
  }
}
function check(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  const code = /^shipping_[a-z_]{1,64}$/.test(error.message ?? "")
    ? error.message!
    : "shipping_operation_failed";
  throw new AdminShippingError(
    code,
    error.code === "42501"
      ? 403
      : error.code === "P0002"
        ? 404
        : error.code === "PT409" || error.code === "40001" || error.code === "23505"
          ? 409
          : error.code === "22023"
            ? 400
            : 503,
  );
}
export class AdminShippingRepository {
  constructor(private readonly db: AdminSupabaseClient) {}
  async readGroup(orderId: string, actorId: string): Promise<ShippingGroupSummary> {
    const { data, error } = await this.db.rpc("read_admin_shipping_group", {
      p_order_id: orderId,
      p_actor_id: actorId,
    });
    check(error);
    return groupSchema.parse(data);
  }
  async listCandidates(input: {
    actorId: string;
    orderId: string;
    query: string;
    page: number;
  }): Promise<{ orders: ShippingCandidate[]; hasMore: boolean; ambiguous: boolean }> {
    const { data, error } = await this.db.rpc("list_admin_shipping_candidates", {
      p_actor_id: input.actorId,
      p_order_id: input.orderId,
      p_query: input.query,
      p_page: input.page,
    });
    check(error);
    return z
      .object({
        orders: z.array(candidateSchema),
        hasMore: z.boolean(),
        ambiguous: z.boolean(),
      })
      .parse(data);
  }
  async attachCompanion(input: {
    actorId: string;
    orderId: string;
    primaryOrderId: string;
    expectedRevision: number;
  }): Promise<ShippingGroupSummary> {
    const { data, error } = await this.db.rpc("attach_admin_shipping_companion", {
      p_actor_id: input.actorId,
      p_order_id: input.orderId,
      p_primary_order_id: input.primaryOrderId,
      p_expected_revision: input.expectedRevision,
    });
    check(error);
    return groupSchema.parse(data);
  }
  async restoreCompanion(input: {
    actorId: string;
    orderId: string;
    expectedRevision: number;
  }): Promise<ShippingGroupSummary> {
    const { data, error } = await this.db.rpc("restore_admin_shipping_companion", {
      p_actor_id: input.actorId,
      p_order_id: input.orderId,
      p_expected_revision: input.expectedRevision,
    });
    check(error);
    return groupSchema.parse(data);
  }
  async readContext(orderId: string, actorId: string): Promise<AdminShippingContext> {
    const { data, error } = await this.db.rpc("read_admin_shipping_context", {
      p_order_id: orderId,
      p_actor_id: actorId,
    });
    check(error);
    return adminShippingContextSchema.parse(data);
  }
  async readAttempt(
    orderId: string,
    actorId: string,
  ): Promise<StoredLabelPurchaseResult | null> {
    const { data, error } = await this.db.rpc("read_admin_shipping_label_attempt", {
      p_order_id: orderId,
      p_actor_id: actorId,
    });
    check(error);
    return data === null
      ? null
      : resultSchema.extend({ quoteId: z.uuid(), rateId: z.string().min(1) }).parse(data);
  }
  async readQuote(quoteId: string, actorId: string): Promise<ShippingQuote> {
    const { data, error } = await this.db.rpc("read_admin_shipping_quote", {
      p_quote_id: quoteId,
      p_actor_id: actorId,
    });
    check(error);
    return quoteSchema.parse(data);
  }
  async finalizePurchase(
    attemptId: string,
    evidence: PurchaseEvidence,
  ): Promise<LabelPurchaseResult> {
    const { data, error } = await this.db.rpc("finalize_admin_shipping_label_purchase", {
      p_attempt_id: attemptId,
      p_evidence: json(evidence),
    });
    check(error);
    return resultSchema.parse(data);
  }
  async saveAddress(input: {
    orderId: string;
    actorId: string;
    expectedRevision: number;
    address: LabelAddress;
    affectedOrderIds: string[];
    reviewedContext: AdminShippingContext;
  }): Promise<AdminShippingContext> {
    const { data, error } = await this.db.rpc("save_admin_shipping_address", {
      p_order_id: input.orderId,
      p_actor_id: input.actorId,
      p_expected_revision: input.expectedRevision,
      p_address: json(input.address),
      p_affected_order_ids: input.affectedOrderIds,
      p_reviewed_context: json(input.reviewedContext),
    });
    check(error);
    return adminShippingContextSchema.parse(data);
  }
  async saveQuote(input: {
    actorId: string;
    context: AdminShippingContext;
    parcel: Parcel;
    shipmentId: string;
    rateIds: string[];
  }): Promise<ShippingQuote> {
    const { data, error } = await this.db.rpc("save_admin_shipping_quote", {
      p_actor_id: input.actorId,
      p_context: json(input.context),
      p_parcel: json(input.parcel),
      p_shipment_id: input.shipmentId,
      p_rate_ids: input.rateIds,
    });
    check(error);
    return quoteSchema.parse(data);
  }
  async beginPurchase(input: {
    actorId: string;
    quoteId: string;
    rateId: string;
    expectedRevision: number;
  }): Promise<{ attemptId: string; quote: ShippingQuote }> {
    const { data, error } = await this.db.rpc("begin_admin_shipping_label_purchase", {
      p_actor_id: input.actorId,
      p_quote_id: input.quoteId,
      p_rate_id: input.rateId,
      p_expected_revision: input.expectedRevision,
    });
    check(error);
    return z.object({ attemptId: z.uuid(), quote: quoteSchema }).parse(data);
  }
  async recordEvidence(
    attemptId: string,
    state: AttemptState,
    evidence: PurchaseEvidence,
  ): Promise<LabelPurchaseResult> {
    const { data, error } = await this.db.rpc("record_admin_shipping_label_evidence", {
      p_attempt_id: attemptId,
      p_state: state,
      p_evidence: json(evidence),
    });
    check(error);
    return resultSchema.parse(data);
  }
  async recordDiagnostic(input: {
    orderId: string;
    actorId: string;
    stage: "validation" | "rates" | "purchase" | "recovery";
    issues: ShippingIssue[];
    attemptId?: string;
    shipmentId?: string;
    rateId?: string;
    transactionId?: string;
  }): Promise<void> {
    const { error } = await this.db.rpc("record_admin_shipping_diagnostic", {
      p_actor_id: input.actorId,
      p_order_id: input.orderId,
      p_stage: input.stage,
      p_details: json({
        attemptId: input.attemptId,
        shipmentId: input.shipmentId,
        rateId: input.rateId,
        transactionId: input.transactionId,
        issues: input.issues.map(({ code, side, field }) => ({ code, side, field })),
      }),
    });
    check(error);
  }
}
