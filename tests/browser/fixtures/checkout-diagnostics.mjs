import assert from "node:assert/strict";

// Diagnostics are an expected, non-financial same-origin request. Record them
// explicitly rather than relaxing either fixture's unexpected-request guard.
export function acceptCheckoutDiagnostic(route, observations) {
  const request = route.request();
  assert.equal(request.method(), "POST", "Unexpected checkout diagnostic method");
  assert.ok(
    Buffer.byteLength(request.postData() ?? "") <= 2048,
    "Oversized checkout diagnostic",
  );
  observations.push(request.postDataJSON());
  return route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" } });
}
