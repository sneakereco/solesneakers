import "server-only";
import { z } from "zod";
import { factFields } from "../CommerceFacts/contract";
import scalars from "../CommerceFacts/fact-scalar-schemas.json";
import { analyticsInstantMicros, formatAnalyticsMicros } from "../EventDelivery/instant";
import { REPORT_FILTER_VALUES } from "../ReportContract/types";
import { dimensions, safeSlug } from "../VisitorMeasurement/contract";
import { MAX_POSTHOG_QUERY_ROWS } from "./query-contract";

export const MAX_BEHAVIOR_EVIDENCE_BYTES = 2 * 1024 * 1024;
export const MAX_BEHAVIOR_PROJECTION_ROWS = MAX_POSTHOG_QUERY_ROWS;

const count = z.number().int().nonnegative();
const providerCount = z
  .union([
    count,
    z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/)
      .transform(Number),
  ])
  .pipe(count);
const device = z.enum(REPORT_FILTER_VALUES.device);
const dimension = z.string().refine((value) => safeSlug(value) === value);
const dimensionAxis = z.enum(dimensions);
const mode = z.enum(["discovery", "purchase_session"]);
export type BehaviorSegmentMode = z.infer<typeof mode>;

const dimensionsSchema = z.strictObject({
  source: dimension,
  channel: dimension,
  campaign: dimension,
  placement: dimension,
});

const sessionCounts = z.strictObject({
  visitors: count,
  sessions: count,
  viewed: count,
  added: count,
  checkout: count,
  usableCheckouts: count,
});
const sessionDevice = sessionCounts.extend({ device });
const validSessionCounts = (group: z.infer<typeof sessionCounts>) =>
  group.visitors <= group.sessions &&
  (group.sessions === 0 || group.visitors > 0) &&
  group.viewed <= group.sessions &&
  group.added <= group.viewed &&
  group.checkout <= group.added &&
  group.checkout <= group.usableCheckouts &&
  group.usableCheckouts <= group.sessions;

const uniqueBy = <T>(records: T[], key: (record: T) => string) =>
  new Set(records.map(key)).size === records.length;

const sessionsSchema = z
  .strictObject({
    totals: sessionCounts,
    devices: z.array(sessionDevice).max(device.options.length),
    invalidEvents: count,
  })
  .refine(
    ({ totals, devices }) =>
      validSessionCounts(totals) &&
      uniqueBy(devices, (group) => group.device) &&
      devices.every(
        (group) =>
          validSessionCounts(group) &&
          group.sessions > 0 &&
          group.visitors <= totals.visitors,
      ) &&
      totals.visitors <= devices.reduce((sum, group) => sum + group.visitors, 0) &&
      (["sessions", "viewed", "added", "checkout", "usableCheckouts"] as const).every(
        (metric) =>
          totals[metric] === devices.reduce((sum, group) => sum + group[metric], 0),
      ),
  );

const acquisitionGroupsSchema = z
  .array(
    z.strictObject({
      axis: dimensionAxis,
      key: dimension,
      sessions: count.positive(),
    }),
  )
  .max(MAX_BEHAVIOR_PROJECTION_ROWS - 1)
  .refine(
    (groups) =>
      uniqueBy(groups, ({ axis, key }) => `${axis}:${key}`) &&
      new Set(
        dimensions.map((name) =>
          groups.reduce(
            (sum, group) => sum + (group.axis === name ? group.sessions : 0),
            0,
          ),
        ),
      ).size === 1,
  );

const bucket = z
  .strictObject({
    period: z.iso.date(),
    visitors: count.positive(),
    sessions: count.positive(),
  })
  .refine((record) => record.visitors <= record.sessions);
const bucketSeries = z
  .array(bucket)
  .max(MAX_BEHAVIOR_PROJECTION_ROWS)
  .refine((buckets) => uniqueBy(buckets, (record) => record.period));

const uuid = z.string().regex(new RegExp(scalars.id.pattern));
const sessionUuid = uuid.refine((value) => value[14] === "7");
const productCounts = z
  .strictObject({
    productId: uuid,
    variantId: uuid.nullable(),
    views: count,
    viewedSessions: count,
    additions: count,
    selections: count,
    unavailable: count,
    stockouts: count,
  })
  .refine(
    (group) =>
      group.viewedSessions <= group.views &&
      (group.variantId === null || (group.views === 0 && group.stockouts === 0)),
  );
const productsSchema = z.strictObject({
  groups: z
    .array(productCounts)
    .max(MAX_BEHAVIOR_PROJECTION_ROWS - 1)
    .refine((groups) =>
      uniqueBy(groups, (group) => `${group.productId}:${group.variantId ?? ""}`),
    ),
  signals: z
    .strictObject({
      stockouts: count,
      unavailable: count,
      selections: count,
      searches: count,
      noResults: count,
    })
    .refine(({ noResults, searches }) => noResults <= searches),
  invalidEvents: count,
});

const instant = factFields.effectiveAt.refine((value) => value.endsWith("Z"));
const purchase = z
  .strictObject({
    eventId: uuid,
    sessionId: sessionUuid,
    purchasedAt: instant,
    enteredAt: instant,
    viewedAt: instant.nullable(),
    addedAt: instant.nullable(),
    checkoutAt: instant.nullable(),
    usableCheckoutAt: instant.nullable(),
    productId: uuid.nullable(),
    firstProductViewAt: instant.nullable(),
    device,
    discovery: dimensionsSchema,
    purchaseSession: dimensionsSchema,
  })
  .refine((candidate) => {
    const {
      sessionId,
      enteredAt,
      purchasedAt,
      viewedAt,
      addedAt,
      checkoutAt,
      usableCheckoutAt,
      productId,
      firstProductViewAt,
    } = candidate;
    if (!sessionUuid.safeParse(sessionId).success) return false;
    const times = [
      enteredAt,
      purchasedAt,
      viewedAt,
      addedAt,
      checkoutAt,
      usableCheckoutAt,
      firstProductViewAt,
    ];
    if (times.some((time) => time !== null && !instant.safeParse(time).success))
      return false;
    const entered = analyticsInstantMicros(enteredAt);
    const purchased = analyticsInstantMicros(purchasedAt);
    const uuidEntered = BigInt("0x" + sessionId.replaceAll("-", "").slice(0, 12)) * 1000n;
    const ordered = (first: string | null, second: string | null) =>
      second === null ||
      (first !== null && analyticsInstantMicros(first) <= analyticsInstantMicros(second));
    return (
      entered === uuidEntered &&
      purchased >= entered &&
      purchased < entered + 86_400_000_000n &&
      times
        .slice(2)
        .every(
          (time) =>
            time === null || (ordered(enteredAt, time) && ordered(time, purchasedAt)),
        ) &&
      ordered(viewedAt, addedAt) &&
      ordered(addedAt, checkoutAt) &&
      (checkoutAt === null ||
        (usableCheckoutAt !== null && ordered(usableCheckoutAt, checkoutAt))) &&
      (productId === null) === (firstProductViewAt === null)
    );
  });

const purchasesSchema = z
  .array(purchase)
  .max(MAX_BEHAVIOR_PROJECTION_ROWS)
  .refine((candidates) => {
    const eventSignatures = new Map<string, string>();
    const productProjection = Boolean(candidates[0]?.productId);
    return (
      uniqueBy(candidates, ({ eventId, productId }) => `${eventId}:${productId ?? ""}`) &&
      candidates.every(({ productId, firstProductViewAt: _firstView, ...event }) => {
        if ((productId !== null) !== productProjection) return false;
        const signature = JSON.stringify(event);
        const previous = eventSignatures.get(event.eventId);
        eventSignatures.set(event.eventId, signature);
        return previous === undefined || previous === signature;
      })
    );
  });

const fitsEvidenceSize = (evidence: unknown) =>
  Buffer.byteLength(JSON.stringify(evidence)) <= MAX_BEHAVIOR_EVIDENCE_BYTES;

const behaviorEvidenceObject = z.strictObject({
  version: z.literal(1),
  sessions: sessionsSchema.nullable(),
  acquisition: z
    .strictObject({
      mode,
      groups: acquisitionGroupsSchema,
      invalidEvents: count,
    })
    .nullable(),
  acquisitionSeries: z.strictObject({ mode, buckets: bucketSeries }).nullable(),
  products: productsSchema.nullable(),
  purchases: purchasesSchema.nullable(),
  active: z.strictObject({ visitors: count, invalidEvents: count }).nullable(),
  visitorSeries: bucketSeries.nullable(),
});
export const behaviorEvidenceSchema = behaviorEvidenceObject.refine(fitsEvidenceSize);
export type BehaviorEvidence = z.infer<typeof behaviorEvidenceSchema>;

const providerProjection = z.strictObject({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
  hasMore: z.boolean(),
  truncated: z.boolean().optional(),
});

export class IncompleteBehaviorProjectionError extends RangeError {
  constructor() {
    super("Incomplete native behavior projection.");
    this.name = "IncompleteBehaviorProjectionError";
  }
}

function readProjection(
  raw: unknown,
  fields: readonly string[],
  max = MAX_BEHAVIOR_PROJECTION_ROWS,
) {
  const { columns, results, hasMore, truncated } = providerProjection.parse(raw);
  if (hasMore || truncated || results.length > max)
    throw new IncompleteBehaviorProjectionError();
  const expected = [...fields, "projection_rows"];
  if (
    columns.length !== expected.length ||
    expected.some((key) => !columns.includes(key)) ||
    results.some((row) => row.length !== columns.length)
  )
    throw new RangeError("Unexpected native behavior columns.");
  return results.map((values) => {
    const row = Object.fromEntries(
      columns.map((column, index) => [column, values[index]]),
    );
    if (providerCount.parse(row.projection_rows) !== results.length)
      throw new IncompleteBehaviorProjectionError();
    return row;
  });
}

const countAt = (row: Record<string, unknown>, field: string) =>
  providerCount.parse(row[field]);

function normalizeSessions(raw: unknown) {
  const records = readProjection(
    raw,
    [
      "segment",
      "visitors",
      "sessions",
      "viewed",
      "added",
      "checkout",
      "usable_checkouts",
      "invalid_events",
    ],
    5,
  ).map((row) => ({
    segment: row.segment,
    invalidEvents: countAt(row, "invalid_events"),
    counts: {
      visitors: countAt(row, "visitors"),
      sessions: countAt(row, "sessions"),
      viewed: countAt(row, "viewed"),
      added: countAt(row, "added"),
      checkout: countAt(row, "checkout"),
      usableCheckouts: countAt(row, "usable_checkouts"),
    },
  }));
  const totals = records.filter((row) => row.segment === "total");
  const devices = records.filter((row) => row.segment !== "total");
  if (totals.length !== 1 || devices.some((row) => row.invalidEvents !== 0))
    throw new IncompleteBehaviorProjectionError();
  return {
    totals: totals[0].counts,
    devices: devices.map((row) => ({ device: device.parse(row.segment), ...row.counts })),
    invalidEvents: totals[0].invalidEvents,
  };
}

function normalizeAcquisition(raw: unknown, segmentMode: BehaviorSegmentMode) {
  const records = readProjection(raw, [
    "axis",
    "segment_key",
    "sessions",
    "invalid_events",
  ]);
  const summaries = records.filter((row) => row.axis === "summary");
  const groups = records.filter((row) => row.axis !== "summary");
  if (
    summaries.length !== 1 ||
    summaries[0].segment_key !== null ||
    countAt(summaries[0], "sessions") !== 0 ||
    groups.some((row) => countAt(row, "invalid_events") !== 0)
  )
    throw new IncompleteBehaviorProjectionError();
  return {
    mode: segmentMode,
    groups: groups.map((row) => ({
      axis: dimensionAxis.parse(row.axis),
      key: dimension.parse(row.segment_key),
      sessions: countAt(row, "sessions"),
    })),
    invalidEvents: countAt(summaries[0], "invalid_events"),
  };
}

function normalizeSeries(raw: unknown) {
  return readProjection(raw, ["period", "visitors", "sessions"]).map((row) => ({
    period: row.period,
    visitors: countAt(row, "visitors"),
    sessions: countAt(row, "sessions"),
  }));
}

function normalizeProducts(raw: unknown) {
  const records = readProjection(raw, [
    "section",
    "product_id",
    "variant_id",
    "views",
    "viewed_sessions",
    "additions",
    "selections",
    "unavailable",
    "stockouts",
    "searches",
    "no_results",
    "invalid_events",
  ]);
  const summaries = records.filter((row) => row.section === "signals");
  const groups = records.filter((row) => row.section !== "signals");
  const [summary] = summaries;
  if (
    summaries.length !== 1 ||
    summary.product_id !== null ||
    summary.variant_id !== null ||
    ["views", "viewed_sessions", "additions"].some((key) => countAt(summary, key) !== 0)
  )
    throw new IncompleteBehaviorProjectionError();
  return {
    groups: groups.map((row) => {
      if (
        row.section !== (row.variant_id === null ? "product" : "variant") ||
        ["searches", "no_results", "invalid_events"].some(
          (key) => countAt(row, key) !== 0,
        )
      )
        throw new RangeError("Unexpected native product activity.");
      return {
        productId: row.product_id,
        variantId: row.variant_id,
        views: countAt(row, "views"),
        viewedSessions: countAt(row, "viewed_sessions"),
        additions: countAt(row, "additions"),
        selections: countAt(row, "selections"),
        unavailable: countAt(row, "unavailable"),
        stockouts: countAt(row, "stockouts"),
      };
    }),
    signals: {
      stockouts: countAt(summary, "stockouts"),
      unavailable: countAt(summary, "unavailable"),
      selections: countAt(summary, "selections"),
      searches: countAt(summary, "searches"),
      noResults: countAt(summary, "no_results"),
    },
    invalidEvents: countAt(summary, "invalid_events"),
  };
}

function normalizeInstant(raw: unknown) {
  if (raw === null) return null;
  const text = z.string().max(40).parse(raw);
  // The Endpoint formats UTC before converting DateTime64 to text.
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(text)
    ? text.replace(" ", "T") + "Z"
    : text;
  return formatAnalyticsMicros(analyticsInstantMicros(iso));
}

function normalizePurchases(raw: unknown) {
  const dimensionFields = ["discovery", "session"].flatMap((prefix) =>
    dimensions.map((axis) => prefix + "_" + axis),
  );
  return readProjection(raw, [
    "event_id",
    "session_id",
    "purchased_at",
    "entered_at",
    "viewed_at",
    "added_at",
    "checkout_at",
    "usable_checkout_at",
    "device",
    ...dimensionFields,
    "product_id",
    "first_product_view_at",
  ]).map((row) => ({
    eventId: row.event_id,
    sessionId: row.session_id,
    purchasedAt: normalizeInstant(row.purchased_at),
    enteredAt: normalizeInstant(row.entered_at),
    viewedAt: normalizeInstant(row.viewed_at),
    addedAt: normalizeInstant(row.added_at),
    checkoutAt: normalizeInstant(row.checkout_at),
    usableCheckoutAt: normalizeInstant(row.usable_checkout_at),
    firstProductViewAt: normalizeInstant(row.first_product_view_at),
    productId: row.product_id,
    device: row.device,
    discovery: Object.fromEntries(
      dimensions.map((axis) => [axis, row["discovery_" + axis]]),
    ),
    purchaseSession: Object.fromEntries(
      dimensions.map((axis) => [axis, row["session_" + axis]]),
    ),
  }));
}

function normalizeActive(raw: unknown) {
  const [row] = readProjection(raw, ["visitors", "invalid_events"], 1);
  if (!row) throw new IncompleteBehaviorProjectionError();
  return {
    visitors: countAt(row, "visitors"),
    invalidEvents: countAt(row, "invalid_events"),
  };
}

type SegmentedInput = { mode: BehaviorSegmentMode; raw: unknown };
const hasProjection = (raw: unknown) => raw !== null && raw !== undefined;

export function decodeBehaviorEvidence(input: {
  sessions?: unknown;
  acquisition?: SegmentedInput | null;
  acquisitionSeries?: SegmentedInput | null;
  products?: unknown;
  purchases?: unknown;
  active?: unknown;
  visitorSeries?: unknown;
}): BehaviorEvidence {
  const normalized = {
    version: 1,
    sessions: hasProjection(input.sessions) ? normalizeSessions(input.sessions) : null,
    acquisition:
      input.acquisition && hasProjection(input.acquisition.raw)
        ? normalizeAcquisition(input.acquisition.raw, input.acquisition.mode)
        : null,
    acquisitionSeries:
      input.acquisitionSeries && hasProjection(input.acquisitionSeries.raw)
        ? {
            mode: input.acquisitionSeries.mode,
            buckets: normalizeSeries(input.acquisitionSeries.raw),
          }
        : null,
    products: hasProjection(input.products) ? normalizeProducts(input.products) : null,
    purchases: hasProjection(input.purchases)
      ? normalizePurchases(input.purchases)
      : null,
    active: hasProjection(input.active) ? normalizeActive(input.active) : null,
    visitorSeries: hasProjection(input.visitorSeries)
      ? normalizeSeries(input.visitorSeries)
      : null,
  };
  if (!fitsEvidenceSize(normalized)) throw new IncompleteBehaviorProjectionError();
  return behaviorEvidenceObject.parse(normalized);
}
