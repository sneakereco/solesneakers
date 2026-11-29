import { day, request } from "./commerce-fixture";
import { makeAudienceFixture } from "./audience-fixture";
import {
  behaviorEndpoints,
  compileBehaviorQuery,
} from "../../../Source/Features/Reporting/queries/native-behavior";
import {
  decodeBehaviorEvidence,
  IncompleteBehaviorProjectionError,
  MAX_BEHAVIOR_EVIDENCE_BYTES,
  MAX_BEHAVIOR_PROJECTION_ROWS,
} from "../../../Source/Features/Reporting/behavior-evidence";

const fixture = () => {
  const f = makeAudienceFixture("2026-06-11T00:00:00.000Z");
  const scope = f.deps.dataset!;
  const execute = (
    name: Parameters<typeof compileBehaviorQuery>[0],
    extra = "",
    options?: Parameters<typeof compileBehaviorQuery>[3],
  ) => {
    const query = compileBehaviorQuery(name, request("products", extra), scope, options);
    const definition = behaviorEndpoints(scope).find((def) => def.name === name)!;
    return f.executeDefinition(definition, query);
  };
  function purchase(
    eventId: string,
    sid: string,
    purchasedAt: string,
    dataset = "sole-staging",
  ) {
    f.db.prepare("insert into events values (?,?,?,?,?)").run(
      eventId,
      "purchase_confirmed",
      purchasedAt,
      f.sid(1),
      JSON.stringify({
        environment: "staging",
        storefront: "sole",
        schema_version: 2,
        dataset_id: dataset,
        $session_id: sid,
      }),
    );
  }
  return { ...f, scope, execute, purchase };
};

it("executes all seven versioned projections with only native event and identity tables available", () => {
  const f = fixture();
  f.journey();
  f.db.exec(
    "drop table analytics_financial_export; drop table analytics_purchase_link_export; drop table analytics_behavior_export;",
  );
  f.event(8, "sole_analytics_native_probe");
  expect(behaviorEndpoints(f.scope).map(({ name, version }) => [name, version])).toEqual([
    ["sole_behavior_sessions", 1],
    ["sole_behavior_purchase_evidence", 1],
    ["sole_behavior_acquisition", 1],
    ["sole_behavior_acquisition_series", 1],
    ["sole_behavior_product_activity", 1],
    ["sole_behavior_active", 1],
    ["sole_behavior_visitor_series", 1],
  ]);
  const result = decodeBehaviorEvidence({
    sessions: f.execute("sole_behavior_sessions"),
    purchases: f.execute("sole_behavior_purchase_evidence"),
    acquisition: {
      mode: "discovery",
      raw: f.execute("sole_behavior_acquisition", "source=instagram", {
        mode: "discovery",
      }),
    },
    acquisitionSeries: {
      mode: "purchase_session",
      raw: f.execute("sole_behavior_acquisition_series", "bucket=week"),
    },
    products: f.execute("sole_behavior_product_activity"),
    active: f.execute("sole_behavior_active", "", {
      now: new Date("2026-06-10T12:05:00.000Z"),
    }),
    visitorSeries: f.execute("sole_behavior_visitor_series"),
  });
  expect(result.sessions).toEqual({
    totals: {
      visitors: 1,
      sessions: 2,
      viewed: 2,
      added: 1,
      checkout: 1,
      usableCheckouts: 2,
    },
    devices: [
      {
        device: "mobile",
        visitors: 1,
        sessions: 2,
        viewed: 2,
        added: 1,
        checkout: 1,
        usableCheckouts: 2,
      },
    ],
    invalidEvents: 0,
  });
  expect(result.purchases).toEqual([]);
  expect(result.acquisition).toEqual({
    mode: "discovery",
    groups: [
      { axis: "campaign", key: "unknown", sessions: 2 },
      { axis: "channel", key: "unknown", sessions: 2 },
      { axis: "placement", key: "unknown", sessions: 2 },
      { axis: "source", key: "instagram", sessions: 2 },
    ],
    invalidEvents: 0,
  });
  expect(result.acquisitionSeries?.buckets).toEqual([
    { period: "2026-06-08", visitors: 1, sessions: 2 },
  ]);
  expect(result.active).toEqual({ visitors: 1, invalidEvents: 0 });
  expect(result.visitorSeries).toEqual([
    { period: "2026-06-10", visitors: 1, sessions: 2 },
  ]);
  expect(result.products?.groups).toEqual([
    {
      productId: f.pid,
      variantId: null,
      views: 3,
      viewedSessions: 2,
      additions: 2,
      selections: 0,
      unavailable: 0,
      stockouts: 0,
    },
    {
      productId: f.pid,
      variantId: f.vid,
      views: 0,
      viewedSessions: 0,
      additions: 2,
      selections: 0,
      unavailable: 0,
      stockouts: 0,
    },
  ]);
});

it("renders explicit native HogQL projections without ambiguous wildcard fields", () => {
  const { scope } = fixture();
  for (const { name, sql } of behaviorEndpoints(scope)) {
    expect({
      name,
      wildcard: /(?:\bselect\s+(?:\w+\.)?|\bcount\s*\(\s*)\*/i.test(sql),
    }).toEqual({ name, wildcard: false });
  }
});

it("deduplicates minimal purchase events and bounds candidates by session and coverage time", () => {
  const f = fixture();
  f.journey();
  const confirmedAt = "2026-06-10T12:00:04.000Z";
  f.purchase(f.sid(500), f.sid(1), confirmedAt);
  f.purchase(f.sid(500), f.sid(1), confirmedAt);
  f.purchase(f.sid(501), f.sid(1), "2026-06-10T12:00:06.000Z");
  f.purchase(f.sid(502), f.sid(1), "2026-06-10T11:59:59.000Z");
  f.purchase(f.sid(503), f.sid(1).replace("-7000-", "-4000-"), confirmedAt);
  f.purchase(f.sid(504), f.sid(1), confirmedAt, "sole-production");
  f.purchase(f.sid(505), f.sid(99), confirmedAt);
  const section = (projection: "session" | "product", through?: string) =>
    decodeBehaviorEvidence({
      purchases: f.execute(
        "sole_behavior_purchase_evidence",
        "source=google&device=mobile",
        { projection, through },
      ),
    }).purchases;
  expect(section("session", "2026-06-10T12:00:06.000Z")).toEqual([
    {
      eventId: f.sid(500),
      sessionId: f.sid(1),
      purchasedAt: confirmedAt,
      enteredAt: day,
      viewedAt: "2026-06-10T12:00:01.000Z",
      addedAt: "2026-06-10T12:00:02.000Z",
      checkoutAt: "2026-06-10T12:00:03.000Z",
      usableCheckoutAt: "2026-06-10T12:00:03.000Z",
      productId: null,
      firstProductViewAt: null,
      device: "mobile",
      discovery: {
        source: "instagram",
        channel: "unknown",
        campaign: "unknown",
        placement: "unknown",
      },
      purchaseSession: {
        source: "google",
        channel: "unknown",
        campaign: "unknown",
        placement: "unknown",
      },
    },
  ]);
  expect(section("session")?.map((item) => item.eventId)).toEqual([
    f.sid(500),
    f.sid(501),
  ]);
  expect(
    section("product")?.map(({ productId, firstProductViewAt }) => ({
      productId,
      firstProductViewAt,
    })),
  ).toEqual([
    { productId: f.pid, firstProductViewAt: "2026-06-10T12:00:01.000Z" },
    { productId: f.pid, firstProductViewAt: "2026-06-10T12:00:01.000Z" },
  ]);
  expect(
    decodeBehaviorEvidence({
      purchases: f.execute("sole_behavior_purchase_evidence", "source=instagram"),
    }).purchases,
  ).toEqual([]);
});

it("keeps a missing projection unknown and checks pagination before accepting an observed zero", () => {
  const f = fixture();
  const raw = f.execute("sole_behavior_sessions");
  expect(decodeBehaviorEvidence({}).sessions).toBeNull();
  expect(decodeBehaviorEvidence({ sessions: raw }).sessions?.totals.sessions).toBe(0);
  expect(() => decodeBehaviorEvidence({ sessions: { ...raw, hasMore: true } })).toThrow();
  expect(() =>
    decodeBehaviorEvidence({ sessions: { ...raw, truncated: true } }),
  ).toThrow();
  f.event(1, "public_page_viewed");
  const observed = f.execute("sole_behavior_sessions");
  expect(() =>
    decodeBehaviorEvidence({
      sessions: { ...observed, results: observed.results.slice(0, 1) },
    }),
  ).toThrow();
});

it("rejects conflicting candidates for one stable UUID", () => {
  const f = fixture();
  f.event(1, "public_page_viewed");
  f.purchase(f.sid(500), f.sid(1), "2026-06-10T12:00:04.000Z");
  f.purchase(f.sid(500), f.sid(1), "2026-06-10T12:00:05.000Z");
  expect(() =>
    decodeBehaviorEvidence({
      purchases: f.execute("sole_behavior_purchase_evidence"),
    }),
  ).toThrow();
});

it("reports incomplete evidence when valid purchase tuples expand beyond the normalized byte limit", () => {
  const f = fixture();
  f.journey();
  const label = "summer-".repeat(9) + "a";
  const properties = Object.fromEntries(
    ["discovery", "session"].flatMap((prefix) =>
      ["source", "channel", "campaign", "placement"].map((name) => [
        `${prefix}_${name}`,
        label,
      ]),
    ),
  );
  f.db
    .prepare("update events set properties=json_patch(properties,?)")
    .run(JSON.stringify(properties));
  f.purchase(f.sid(500), f.sid(1), "2026-06-10T12:00:04.000Z");
  const single = f.execute("sole_behavior_purchase_evidence", "", {
    projection: "product",
  });
  const normalized = decodeBehaviorEvidence({ purchases: single }).purchases;
  expect(normalized).toHaveLength(1);
  expect(
    Buffer.byteLength(JSON.stringify(normalized?.[0])) * MAX_BEHAVIOR_PROJECTION_ROWS,
  ).toBeGreaterThan(MAX_BEHAVIOR_EVIDENCE_BYTES);
  const raw = {
    ...single,
    results: Array.from({ length: MAX_BEHAVIOR_PROJECTION_ROWS }, (_, index) => {
      const row = [...single.results[0]];
      row[single.columns.indexOf("event_id")] = f.sid(500 + index);
      row[single.columns.indexOf("projection_rows")] = MAX_BEHAVIOR_PROJECTION_ROWS;
      return row;
    }),
  };
  expect(Buffer.byteLength(JSON.stringify(raw))).toBeLessThan(
    MAX_BEHAVIOR_EVIDENCE_BYTES,
  );
  expect(() => decodeBehaviorEvidence({ purchases: raw })).toThrow(
    IncompleteBehaviorProjectionError,
  );
});

it("uses product activity filters independently of the session entry device", () => {
  const f = fixture();
  f.event(1, "public_page_viewed");
  f.event(1, "product_viewed", 2);
  f.db
    .prepare(
      "update events set properties=json_set(properties,'$.device','desktop') where event='product_viewed'",
    )
    .run();
  const eventId = f.sid(500);
  f.purchase(eventId, f.sid(1), "2026-06-10T12:00:04.000Z");
  const result = decodeBehaviorEvidence({
    sessions: f.execute("sole_behavior_sessions", "device=desktop"),
    products: f.execute("sole_behavior_product_activity", "device=desktop"),
    purchases: f.execute("sole_behavior_purchase_evidence", "device=desktop", {
      projection: "product",
    }),
  });
  expect(result.sessions?.totals.sessions).toBe(0);
  expect(result.products?.groups[0]?.viewedSessions).toBe(1);
  expect(result.purchases).toEqual([
    expect.objectContaining({
      eventId,
      productId: f.pid,
      firstProductViewAt: "2026-06-10T12:00:02.000Z",
    }),
  ]);
});
