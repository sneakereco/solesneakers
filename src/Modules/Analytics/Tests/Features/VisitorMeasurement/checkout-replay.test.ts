import {
  sanitizeReplayRecord,
  filterReplaySnapshot,
} from "@/Modules/Analytics/Source/Features/VisitorMeasurement/replay-record";
import { sanitizeReplayStyle } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/replay-layout";

const origin = "https://soles-stg.vercel.app";
const projectKey = "phc_test0123456789012345678901";
const distinctId = "123e4567-e89b-42d3-a456-426614174000";
const timestamp = 1730000000000;

test("replay metadata uses the fixed checkout URL and has no referrer", () => {
  expect(
    sanitizeReplayRecord(
      {
        type: 4,
        timestamp,
        data: {
          href: "/checkout?token=private#private",
          width: 800,
          height: 600,
          referrer: "private",
        },
      },
      origin + "/checkout",
    ),
  ).toEqual({
    type: 4,
    timestamp,
    data: { href: origin + "/checkout", width: 800, height: 600 },
  });
});

test("a mutation keeps its topology with fixed masked text and discards private attributes", () => {
  expect(
    sanitizeReplayRecord(
      {
        type: 3,
        timestamp,
        data: {
          source: 0,
          texts: [{ id: 3, value: "private name" }],
          attributes: [{ id: 2, attributes: { title: "private attribute" } }],
          removes: [],
          adds: [
            {
              parentId: 2,
              nextId: null,
              node: {
                type: 2,
                id: 3,
                tagName: "a",
                attributes: {
                  href: "https://example.com/private",
                  style: "background:url(/private)",
                },
                childNodes: [{ type: 3, id: 4, textContent: "private address" }],
              },
            },
          ],
        },
      },
      origin + "/checkout",
    ),
  ).toEqual({
    type: 3,
    timestamp,
    data: {
      source: 0,
      texts: [{ id: 3, value: "***" }],
      attributes: [],
      removes: [],
      adds: [
        {
          parentId: 2,
          nextId: null,
          node: {
            type: 2,
            id: 3,
            tagName: "a",
            attributes: {},
            childNodes: [{ type: 3, id: 4, textContent: "***" }],
          },
        },
      ],
    },
  });
});

test("plugin records, script bodies, custom events, and stylesheet edits are excluded", () => {
  for (const record of [
    { type: 6, data: { plugin: "rrweb/network@1", payload: "private" } },
    { type: 5, data: { tag: "$pageview", payload: "private" } },
    { type: 3, data: { source: 8, adds: [{ rule: "private" }] } },
  ]) {
    expect(
      sanitizeReplayRecord({ ...record, timestamp }, origin + "/checkout"),
    ).toBeNull();
  }
  const snapshot = sanitizeReplayRecord(
    {
      type: 2,
      timestamp,
      data: {
        initialOffset: { top: 0, left: 0 },
        node: {
          type: 2,
          id: 1,
          tagName: "script",
          attributes: { src: "private" },
          childNodes: [{ type: 3, id: 2, textContent: "PRIVATE_FRAMEWORK_PAYLOAD" }],
        },
      },
    },
    origin + "/checkout",
  );
  expect(JSON.stringify(snapshot)).not.toContain("private");
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE_FRAMEWORK_PAYLOAD");
});

test("responsive layout records preserve bounded geometry and visibility while excluding CSS content", () => {
  const safe = sanitizeReplayRecord(
    {
      type: 3,
      timestamp,
      data: {
        source: 0,
        texts: [],
        attributes: [
          {
            id: 7,
            attributes: {
              style:
                "display:grid;width:412px;column-gap:24px;grid-template-columns:140px 248px;background-image:url(/private);--secret:permitted;content:private",
              href: "/private",
              hidden: null,
            },
          },
        ],
        removes: [],
        adds: [],
      },
    },
    origin + "/checkout",
  );
  expect(safe?.data).toEqual({
    source: 0,
    texts: [],
    attributes: [
      {
        id: 7,
        attributes: {
          style:
            "display:grid;width:412px;column-gap:24px;grid-template-columns:140px 248px",
          hidden: null,
        },
      },
    ],
    removes: [],
    adds: [],
  });
});

test("both replay passes preserve fixed placeholder paint and discard other paint", () => {
  const paint = "background-color:#e5e7eb;outline:1px solid #9ca3af;outline-offset:-1px";
  const projected = sanitizeReplayStyle(
    "width:412px;" +
      paint +
      ";background-color:#ff4a77;outline:2px dotted #ff4a77;outline-offset:-5px;background-image:url(/private);--secret:private",
  );
  expect(projected).toBe("width:412px;" + paint);
  expect(sanitizeReplayStyle(projected)).toBe(projected);
  expect(sanitizeReplayStyle("background-color:#ff4a77;outline:2px dotted red")).toBe("");
});

test("only replay snapshots with isolated identifiers can pass the send filter", () => {
  const properties = {
    token: projectKey,
    distinct_id: distinctId,
    $session_id: "123e4567-e89b-42d3-a456-426614174001",
    $window_id: "123e4567-e89b-42d3-a456-426614174002",
    $snapshot_data: [
      { timestamp, type: 4, data: { href: "private", width: 800, height: 600 } },
    ],
    $set: { email: "private" },
  };
  const record = {
    event: "$snapshot",
    uuid: distinctId,
    timestamp: new Date(timestamp),
    properties,
  };
  const context = { projectKey, distinctId, checkoutUrl: origin + "/checkout" };
  expect(filterReplaySnapshot({ ...record, event: "$pageview" }, context)).toBeNull();
  expect(
    filterReplaySnapshot(
      { ...record, properties: { ...properties, distinct_id: "linked-account" } },
      context,
    ),
  ).toBeNull();
  const safe = filterReplaySnapshot(record, context);
  expect(safe?.properties).toMatchObject({
    distinct_id: distinctId,
    $process_person_profile: false,
    $snapshot_host: "soles-stg.vercel.app",
    $snapshot_data: [{ type: 4, data: { href: origin + "/checkout" } }],
  });
  expect(JSON.stringify(safe)).not.toContain("private");
});
