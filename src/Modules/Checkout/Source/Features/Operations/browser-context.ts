// Advisory only. A missing marker cannot rule out an embedded browser.
// Never retain the complete user agent or use this as an authorization check.
export function checkoutBrowserContext(agent: string) {
  return {
    browserFamily: /CriOS|Chrome|Chromium|Edg\//i.test(agent)
      ? "chromium"
      : /Firefox|FxiOS/i.test(agent)
        ? "firefox"
        : /Safari/i.test(agent)
          ? "safari"
          : "other",
    browserContainer: /\bInstagram\b/i.test(agent) ? "instagram" : "unidentified",
  } as const;
}
