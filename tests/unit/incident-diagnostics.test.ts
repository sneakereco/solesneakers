import { errorDiagnostics } from "@/Modules/Checkout/Source/Features/Operations/error-diagnostics";
import { sanitizeLifecycleEvent } from "@/Modules/Checkout/Source/Features/Operations/lifecycle-event";

it.each(["catalog_read", "catalog_metadata_taxonomy", "public_product_read"])(
  "retains %s without private metadata",
  (event) => {
    const safe = sanitizeLifecycleEvent({
      event,
      level: "error",
      route: "/store?q=PRIVATE",
      error: "PRIVATE",
      metadata: { email: "PRIVATE" },
    });
    expect(safe).toMatchObject({ event, route: "/store" });
    expect(JSON.stringify(safe)).not.toContain("PRIVATE");
  },
);
it.each([
  [{ code: "PGRST103", message: "PRIVATE" }, "catalog_range_invalid"],
  [new Error("UNAUTHORIZED"), "auth_session_rejected"],
  [new Error("AUTH_UNAVAILABLE"), "auth_unavailable"],
  [{ message: "TypeError: fetch failed", details: "PRIVATE" }, "network_unavailable"],
])("classifies bounded incidents", (error, errorCode) => {
  expect(errorDiagnostics(error)).toMatchObject({ errorCode });
  expect(JSON.stringify(errorDiagnostics(error))).not.toContain("PRIVATE");
});
