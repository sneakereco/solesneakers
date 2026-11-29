import "server-only";
import type { DatasetScope } from "../../CommerceFacts/contract";
import type {
  ReportRequest,
  ProductRow,
  ProductBreakdownRow,
} from "../../ReportContract/types";
import { moneyValue } from "../../ReportContract/money";
import {
  rows,
  count,
  integer,
  rate,
  decimalText,
  attribution,
  observedCommerceMoney,
} from "./commerce-source";
import type { CompiledReportQueries, CsvExecution } from "../query-contract";

import { compileReportQuery } from "../report-query";
export function compileProductQueries(
  request: ReportRequest,
  scope: DatasetScope,
  mode?: CsvExecution,
): CompiledReportQueries {
  return {
    queries: {
      products: compileReportQuery("sole_analytics_products", request, scope, {
        limit: request.pageSize * 5,
        mode,
      }),
      ...(request.report === "overview"
        ? {}
        : {
            signals: compileReportQuery(
              "sole_analytics_inventory_demand",
              request,
              scope,
              { limit: 1 },
            ),
          }),
    },
  };
}
const names = [
  "axis",
  "item",
  "label",
  "pid",
  "brand",
  "brand_name",
  "category",
  "category_name",
  "size",
  "size_name",
  "orders",
  "sold",
  "net_units",
  "net",
  "missing",
  "unknown_units",
  "views",
  "viewed",
  "converted",
  "stock",
  "known_money",
  "additions",
  "selections",
  "requests",
  "stockouts",
  "total",
  "eligible_orders",
  "attributed_orders",
  "unassigned_orders",
  "unassigned_returns",
  "invalid_events",
];
export function readProductRows(
  raw: unknown,
  request: ReportRequest,
  behavior: boolean,
  commerceAvailable = true,
) {
  const records = rows(raw, names, request.pageSize * 5);
  const hasTaxonomy = !!(request.brandId || request.categoryId || request.sizeId);
  function page<T>(axis: string, fn: (r: Record<string, unknown>) => T) {
    const recordsForAxis = records.filter((r) => r.axis === axis);
    if (!recordsForAxis.length) throw new RangeError("Missing product axis.");
    return {
      rows: recordsForAxis.filter((r) => r.item !== null && r.item !== undefined).map(fn),
      totalCount: count(recordsForAxis[0].total),
      page: request.page,
      pageSize: request.pageSize,
    };
  }
  function metrics(r: Record<string, unknown>) {
    const tracked =
      behavior && r.axis === "product" && !request.variantId && !hasTaxonomy;
    const orders = count(r.orders),
      sold = count(r.sold),
      netUnits = count(r.unknown_units) ? null : integer(r.net_units),
      knownAmounts = count(r.known_money),
      missingAmounts = count(r.missing);
    return {
      confirmedOrders: commerceAvailable ? orders : orders || null,
      units: commerceAvailable ? sold : sold || null,
      netUnits: commerceAvailable || sold ? netUnits : netUnits || null,
      views: tracked ? count(r.views) : null,
      viewToPurchase: tracked
        ? rate(commerceAvailable ? count(r.converted) : null, count(r.viewed))
        : rate(null, null),
      netMerchandise: observedCommerceMoney(
        moneyValue(
          knownAmounts ? decimalText(r.net, true) : missingAmounts ? null : 0,
          missingAmounts,
        ),
        commerceAvailable,
        knownAmounts > 0,
      ),
    };
  }
  function product(r: Record<string, unknown>): ProductRow {
    const ref = (key: string) =>
      typeof r[key] === "string"
        ? { id: String(r[key]), label: String(r[key + "_name"] ?? "Unknown") }
        : null;
    if (typeof r.pid !== "string") throw new RangeError("Invalid product reference.");
    return {
      ...metrics(r),
      successfulAdditions: behavior && !hasTaxonomy ? count(r.additions) : null,
      variantSelections: behavior && !hasTaxonomy ? count(r.selections) : null,
      unavailableSizeRequests: behavior && !hasTaxonomy ? count(r.requests) : null,
      stockoutViews:
        behavior && !hasTaxonomy && r.axis === "product" && !request.variantId
          ? count(r.stockouts)
          : null,
      productId: r.pid,
      variantId: r.axis === "variant" ? String(r.item) : null,
      name: String(r.label ?? "Unknown product"),
      brand: ref("brand"),
      category: ref("category"),
      size: r.axis === "variant" ? ref("size") : null,
      availableUnits: r.stock === null || r.stock === undefined ? null : count(r.stock),
    };
  }
  function breakdown(r: Record<string, unknown>): ProductBreakdownRow {
    return { ...metrics(r), id: String(r.item), label: String(r.label ?? "Unknown") };
  }
  const orderCoverage = attribution(records[0]);
  return {
    invalidEvents: count(records[0].invalid_events),
    unassignedOrders: count(records[0].unassigned_orders),
    unassignedReturns: count(records[0].unassigned_returns),
    attribution: commerceAvailable || orderCoverage.eligibleOrders ? orderCoverage : null,
    products: page("product", product),
    variants: page("variant", product),
    brands: page("brand", breakdown),
    categories: page("category", breakdown),
    sizes: page("size", breakdown),
  };
}
export function readDemand(raw: unknown, request: ReportRequest, behavior: boolean) {
  const [r] = rows(
    raw,
    [
      "variants",
      "known",
      "units",
      "in_stock",
      "out_stock",
      "last_stock",
      "invalid_events",
      "stockouts",
      "unavailable",
      "selections",
      "searches",
      "no_results",
    ],
    1,
  );
  if (!r) throw new RangeError("Missing inventory coverage.");
  const recordedVariants = count(r.variants);
  const knownStockVariants = count(r.known);
  if (knownStockVariants > recordedVariants)
    throw new RangeError("Invalid inventory coverage.");
  const available = recordedVariants > 0 && recordedVariants === knownStockVariants;
  const applicable =
    behavior && !request.brandId && !request.categoryId && !request.sizeId;
  return {
    invalidEvents: count(r.invalid_events),
    inventory: {
      scope: "recorded-variants" as const,
      recordedVariants,
      missingStockVariants: recordedVariants - knownStockVariants,
      catalogVariants: null,
      asOf:
        r.last_stock === null || r.last_stock === undefined ? null : String(r.last_stock),
      availableUnits: available ? count(r.units) : null,
      inStockVariants: available ? count(r.in_stock) : null,
      outOfStockVariants: available ? count(r.out_stock) : null,
    },
    unmetDemand: {
      stockoutSignals: applicable && !request.variantId ? count(r.stockouts) : null,
      unavailableSizeSelections: applicable ? count(r.unavailable) : null,
      variantSelections: applicable ? count(r.selections) : null,
      searches:
        applicable && !request.productId && !request.variantId ? count(r.searches) : null,
      searchesWithNoResults:
        applicable && !request.productId && !request.variantId
          ? count(r.no_results)
          : null,
    },
  };
}
