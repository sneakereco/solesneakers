import type { CaptureResult } from "posthog-js";
import { isUuid } from "./contract";
import { sanitizeReplayStyle, type ReplayLayout } from "./replay-layout";

// rrweb's wire discriminants in posthog-js 1.433.3. Every supported record is
// rebuilt from known fields before buffering and again before transmission.
const enum RecordType {
  DOM_CONTENT_LOADED = 0,
  LOAD = 1,
  FULL_SNAPSHOT = 2,
  INCREMENTAL = 3,
  METADATA = 4,
}

const enum Source {
  MUTATION = 0,
  MOUSE_MOVE = 1,
  MOUSE_INTERACTION = 2,
  SCROLL = 3,
  VIEWPORT_RESIZE = 4,
  INPUT = 5,
  TOUCH_MOVE = 6,
  DRAG = 12,
}

const elementTags = new Set(
  "html body main header footer nav section article aside form fieldset legend div span p br h1 h2 h3 h4 h5 h6 label a button input select textarea option optgroup ul ol li dl dt dd table caption thead tbody tfoot tr td th strong em small b i hr dialog details summary".split(
    " ",
  ),
);
const masked = "***";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function maskedText(value: unknown): string {
  return typeof value === "string" && value.trim() ? masked : "";
}

type ReplayNode = {
  type: number;
  id: number;
  childNodes?: ReplayNode[];
  tagName?: string;
  attributes?: Record<string, string | true>;
  textContent?: string;
  name?: string;
  publicId?: string;
  systemId?: string;
};

type LookupLayout = (id: number) => ReplayLayout | undefined;

function safeNode(
  value: unknown,
  lookupLayout?: LookupLayout,
  depth = 0,
): ReplayNode | null {
  const node = object(value);
  if (depth > 150 || typeof node.id !== "number") return null;
  const id = number(node.id);
  const children = () =>
    array(node.childNodes).flatMap(
      (child) => safeNode(child, lookupLayout, depth + 1) ?? [],
    );
  switch (node.type) {
    case 0:
      return { id, type: 0, childNodes: children() };
    case 1:
      return { id, type: 1, name: "html", publicId: "", systemId: "" };
    case 2: {
      const tagName = typeof node.tagName === "string" ? node.tagName : "";
      const supported = elementTags.has(tagName);
      const attributes: Record<string, string | true> = {};
      const rawAttributes = object(node.attributes);
      const live = supported ? lookupLayout?.(id) : undefined;
      const style = sanitizeReplayStyle(live?.style ?? rawAttributes.style);
      if (style && supported) attributes.style = style;
      if ((live?.hidden ?? rawAttributes.hidden === true) && supported)
        attributes.hidden = true;
      for (const dimension of ["rr_width", "rr_height"]) {
        const length = rawAttributes[dimension];
        if (typeof length === "string" && /^\d{1,5}(?:\.\d{1,8})?px$/.test(length))
          attributes[dimension] = length;
      }
      return {
        id,
        type: 2,
        tagName: supported ? tagName : "div",
        attributes,
        childNodes: supported ? children() : [],
      };
    }
    case 3:
      return { id, type: 3, textContent: maskedText(node.textContent) };
    default:
      return null;
  }
}

function coordinates(value: Record<string, unknown>) {
  return { id: number(value.id), x: number(value.x), y: number(value.y) };
}

function safeIncremental(value: Record<string, unknown>, lookupLayout?: LookupLayout) {
  const source = value.source;
  switch (source) {
    case Source.MUTATION:
      return {
        source,
        texts: array(value.texts).map((item) => {
          const text = object(item);
          return { id: number(text.id), value: maskedText(text.value) };
        }),
        attributes: array(value.attributes).flatMap((item) => {
          const { id, attributes } = object(item);
          const raw = object(attributes);
          const live = lookupLayout?.(number(id));
          const style = sanitizeReplayStyle(live?.style ?? raw.style);
          if (!live && !style && raw.hidden !== true && raw.hidden !== null) return [];
          return [
            {
              id: number(id),
              attributes: {
                style: style || null,
                hidden: (live?.hidden ?? raw.hidden === true) ? true : null,
              },
            },
          ];
        }),
        removes: array(value.removes).map((item) => {
          const { id, parentId } = object(item);
          return { id: number(id), parentId: number(parentId) };
        }),
        adds: array(value.adds).flatMap((item) => {
          const { parentId, nextId, node } = object(item);
          const safe = safeNode(node, lookupLayout);
          return safe
            ? [
                {
                  parentId: number(parentId),
                  nextId: nextId === null ? null : number(nextId),
                  node: safe,
                },
              ]
            : [];
        }),
      };
    case Source.MOUSE_MOVE:
    case Source.TOUCH_MOVE:
    case Source.DRAG:
      return {
        source,
        positions: array(value.positions).map((item) => {
          const position = object(item);
          return { ...coordinates(position), timeOffset: number(position.timeOffset) };
        }),
      };
    case Source.MOUSE_INTERACTION:
      return { source, ...coordinates(value), type: number(value.type) };
    case Source.SCROLL:
      return { source, ...coordinates(value) };
    case Source.VIEWPORT_RESIZE:
      return { source, width: number(value.width), height: number(value.height) };
    case Source.INPUT:
      return {
        source,
        id: number(value.id),
        text: maskedText(value.text),
        isChecked: value.isChecked === true,
      };
    default:
      return null;
  }
}

export function sanitizeReplayRecord(
  value: unknown,
  checkoutUrl: string,
  lookupLayout?: LookupLayout,
) {
  const { type, timestamp, data } = object(value);
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const fields = object(data);
  switch (type) {
    case RecordType.DOM_CONTENT_LOADED:
    case RecordType.LOAD:
      return { type, timestamp, data: {} };
    case RecordType.METADATA:
      return {
        type,
        timestamp,
        data: {
          href: checkoutUrl,
          width: number(fields.width),
          height: number(fields.height),
        },
      };
    case RecordType.FULL_SNAPSHOT: {
      const node = safeNode(fields.node, lookupLayout);
      const { top, left } = object(fields.initialOffset);
      return node
        ? {
            type,
            timestamp,
            data: { node, initialOffset: { top: number(top), left: number(left) } },
          }
        : null;
    }
    case RecordType.INCREMENTAL: {
      const safe = safeIncremental(fields, lookupLayout);
      return safe ? { type, timestamp, data: safe } : null;
    }
    default:
      return null;
  }
}

export function filterReplaySnapshot(
  event: CaptureResult | null,
  context: { projectKey: string; distinctId: string; checkoutUrl: string },
): CaptureResult | null {
  if (!event || event.event !== "$snapshot" || !isUuid(event.uuid)) return null;
  const p = event.properties;
  if (
    p.token !== context.projectKey ||
    p.distinct_id !== context.distinctId ||
    !isUuid(p.$session_id) ||
    !isUuid(p.$window_id)
  )
    return null;
  const records = array(p.$snapshot_data).flatMap(
    (record) => sanitizeReplayRecord(record, context.checkoutUrl) ?? [],
  );
  if (!records.length) return null;
  return {
    event: "$snapshot",
    uuid: event.uuid,
    timestamp: event.timestamp,
    properties: {
      token: context.projectKey,
      distinct_id: context.distinctId,
      $session_id: p.$session_id,
      $window_id: p.$window_id,
      $snapshot_data: records,
      $snapshot_bytes: new TextEncoder().encode(JSON.stringify(records)).length,
      $snapshot_host: new URL(context.checkoutUrl).hostname,
      $geoip_disable: true,
      $process_person_profile: false,
    },
  };
}
