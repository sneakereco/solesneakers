import {
  saleDraftSchema,
  saleRecordSchema,
} from "../../../Source/Features/ManageSales/sale-contract";

test.each([
  ["2026-11-28T12:00", "2026-11-28T17:00:00.000Z"],
  ["2026-07-04T12:00", "2026-07-04T16:00:00.000Z"],
  ["2028-02-29T12:00:10.000900", "2028-02-29T17:00:10.000900Z"],
])("converts Eastern wall time %s to %s", async (local, iso) => {
  const { parseEasternSchedule } = await import(
    "../../../Source/Features/ManageSales/schedule"
  );
  expect(parseEasternSchedule(local)).toEqual({ ok: true, iso });
});

test.each([
  ["2026-03-08T02:30", "nonexistent"],
  ["2026-11-01T01:30", "ambiguous"],
  ["2026-02-29T12:00", "invalid"],
  ["2026-11-28T12:00Z", "invalid"],
  ["2026-11-28T24:00", "invalid"],
  ["9999-12-31T23:00", "invalid"],
])("rejects %s as %s", async (local, reason) => {
  const { parseEasternSchedule } = await import(
    "../../../Source/Features/ManageSales/schedule"
  );
  expect(parseEasternSchedule(local)).toEqual({ ok: false, reason });
});

test("orders and preserves PostgreSQL microseconds in draft and stored sale ranges", () => {
  const startsAt = "2026-11-28T17:00:00.000100+00:00";
  const endsAt = "2026-11-28T17:00:00.000900Z";
  const draft = {
    name: "<script>0</script>",
    scope: { kind: "category", category: "sneakers" },
    percentage: 10,
    startsAt,
    endsAt,
    excludedProductIds: [],
  };
  expect(saleDraftSchema.parse(draft)).toEqual(draft);
  const record = {
    ...draft,
    id: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    createdAt: startsAt,
    stoppedAt: null,
    status: "scheduled",
  };
  expect(saleRecordSchema.parse(record)).toEqual(record);
  expect(saleDraftSchema.safeParse({ ...draft, endsAt: startsAt }).success).toBe(false);
  expect(
    saleDraftSchema.safeParse({ ...draft, endsAt: "2026-11-28T17:00:00.0001Z" }).success,
  ).toBe(false);
  expect(
    saleDraftSchema.safeParse({ ...draft, startsAt: endsAt, endsAt: startsAt }).success,
  ).toBe(false);
  expect(
    saleDraftSchema.safeParse({ ...draft, endsAt: "2026-11-28T17:00:00.0009001Z" })
      .success,
  ).toBe(false);
});
