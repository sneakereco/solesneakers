export type ReplayLayout = { style: string; hidden: boolean };

const placeholderPaint = new Map([
  ["background-color", "#e5e7eb"],
  ["outline", "1px solid #9ca3af"],
  ["outline-offset", "-1px"],
]);

// Preserve the rendered layout with bounded CSS primitives. No selectors,
// authored declarations, custom properties, functions, font names or URLs.
const keywords: Record<string, string> = {
  display:
    "none contents block inline inline-block flex inline-flex grid inline-grid table table-row table-cell table-row-group table-header-group table-footer-group list-item flow-root",
  position: "static relative absolute fixed sticky",
  "box-sizing": "border-box content-box",
  visibility: "visible hidden collapse",
  "overflow-x": "visible hidden clip scroll auto",
  "overflow-y": "visible hidden clip scroll auto",
  "flex-direction": "row row-reverse column column-reverse",
  "flex-wrap": "nowrap wrap wrap-reverse",
  "grid-auto-flow": "row column dense",
  "align-items": "normal stretch baseline center start end flex-start flex-end",
  "align-self": "auto normal stretch baseline center start end flex-start flex-end",
  "align-content":
    "normal stretch baseline center start end flex-start flex-end space-between space-around space-evenly",
  "justify-content":
    "normal stretch center start end flex-start flex-end space-between space-around space-evenly",
  "justify-items": "normal stretch center start end",
  "justify-self": "auto normal stretch center start end",
  "text-align": "left right center justify start end",
  "vertical-align": "baseline middle top bottom",
  "white-space": "normal nowrap pre pre-wrap pre-line break-spaces",
};

const lengthProperties = new Set(
  (
    "width min-width max-width height min-height max-height top right bottom left row-gap column-gap " +
    "margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left " +
    "border-top-width border-right-width border-bottom-width border-left-width font-size line-height flex-basis"
  ).split(" "),
);
const numberProperties = new Set(
  "flex-grow flex-shrink order grid-row-start grid-row-end grid-column-start grid-column-end z-index font-weight".split(
    " ",
  ),
);
const trackProperties = new Set([
  "grid-template-columns",
  "grid-template-rows",
  "grid-auto-columns",
  "grid-auto-rows",
]);
const allProperties = [
  ...Object.keys(keywords),
  ...lengthProperties,
  ...numberProperties,
  ...trackProperties,
];

const length =
  /^(?:-?\d{1,5}(?:\.\d{1,4})?(?:px|%|fr)|0|auto|none|normal|min-content|max-content)$/;
const numeric = /^(?:-?\d{1,4}(?:\.\d{1,4})?|auto|normal|span [1-9])$/;

function allowedValue(name: string, value: string): boolean {
  if (lengthProperties.has(name)) return length.test(value);
  if (numberProperties.has(name)) return numeric.test(value);
  if (trackProperties.has(name)) {
    const tracks = value.split(" ");
    return tracks.length <= 24 && tracks.every((track) => length.test(track));
  }
  return Object.hasOwn(keywords, name) && keywords[name].split(" ").includes(value);
}

export function sanitizeReplayStyle(style: unknown): string {
  if (typeof style !== "string" || style.length > 3600) return "";
  const declarations = new Map<string, string>();
  for (const declaration of style.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 1) continue;
    const name = declaration.slice(0, separator).trim();
    const value = declaration.slice(separator + 1).trim();
    if (allowedValue(name, value) || placeholderPaint.get(name) === value)
      declarations.set(name, value);
  }
  return Array.from(declarations, ([name, value]) => name + ":" + value).join(";");
}

export function readReplayLayout(element: Element): ReplayLayout {
  const styles = getComputedStyle(element);
  const declarations = allProperties.flatMap((name) => {
    const value = styles.getPropertyValue(name);
    return allowedValue(name, value) ? [name + ":" + value] : [];
  });
  // These are generated for the player's privacy shapes. Never read paint from the DOM.
  if (element.hasAttribute("data-checkout-replay-block"))
    for (const [name, value] of placeholderPaint) declarations.push(name + ":" + value);
  return { style: declarations.join(";"), hidden: element.hasAttribute("hidden") };
}
