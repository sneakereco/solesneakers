# Checkout incident investigation — November 28, 2026, 4:40–4:50 PM Eastern

Status: read-only investigation. Reported incidents are not captured as identifiable checkout failures in the available server logs. The precise browser failure remains unproven.

## Report and scope

The user reported two recent customers unable to place an order. One saw a white screen after trying to pay, then returned to the payment screen. The other only reported that the site was not working. The approximate window is 4:40–4:50 PM Eastern; Safari is likely, but the payment method, browser version, device, and customer identities are unknown.

Queries used production Vercel project soles-pro (prj_ROOpjgDuPj2405JzeR1yG4iRtFMf), team sneakereco, and Supabase production project jxwulwjbtjtcqmyrzqiv. Latest deployment remains dpl_GmTZgxR1fdHcKsDTZxHDbabCkc3M at commit dba8d4c622529a15ab7106bdcc1dcef8678a0851, matching local HEAD. The earlier proposed fixes have not been deployed.

Exact window: 2026-11-28T21:40:00Z–2026-11-28T21:50:00Z. Evidence was rechecked at approximately 4:51 PM Eastern to allow for ingestion. A wider 4:35–4:50 PM window was also examined.

## Observed evidence

| Signal in exact window                                         | Observed result                                            |
| -------------------------------------------------------------- | ---------------------------------------------------------- |
| /api/cart/validate                                             | 15 requests, all HTTP 200                                  |
| /api/checkout/quote                                            | 4 requests, all HTTP 200                                   |
| /api/checkout/review, /submit, /prepare, /payment-permit, /pay | No requests returned by edge-request or function summaries |
| /checkout/processing and other /checkout subroutes             | No requests returned                                       |
| Server-to-Square /v2/orders/calculate                          | 3 calls, all HTTP 200                                      |
| Server-to-Square /v2/payments                                  | No calls returned                                          |
| New order records                                              | 0                                                          |
| New checkout_payment_attempts records                          | 0                                                          |
| Vercel runtime full-text query for checkout                    | No matching logs                                           |

Vercel request query ID: 2962847757. Outgoing Square query ID: 435963944. The wider-window request query (1542966999) shows three checkout page requests and nine quote requests, with checkout page loads at approximately 4:35 and 4:39 PM. These are request counts, not identified people.

Runtime records in and around the exact window show unrelated product-cache socket errors and an admin-cookie warning, rather than a checkout exception. Missing favicon, meta.json, and Apple touch-icon requests returned 404 in the wider window; those records do not explain the payment report.

The broader 1:00–4:47 PM attempt query found only one successful card attempt at about 1:20 PM and one verified card decline at about 3:17 PM. The 3:17 PM decline predates the reported incidents and must not be presented as their explanation.

HTTP 200 on quote/cart requests does not establish that the browser rendered correctly or that every business-level result was successful. Absence of a server payment dispatch does not rule out attempted browser tokenization, Apple Pay approval, or another provider UI interaction.

## What the source establishes

- src/components/checkout/SquarePaymentMethods.tsx:1307 opens the payment overlay before early validation and provider operations.
- Its catch at line 1335 updates local React state. A CheckoutCancelled result closes the overlay and returns to checkout at lines 1340–1347 without reporting a server incident. Other errors are displayed locally; the catch does not forward them to an API.
- The provider tokenization wrapper at line 1484 runs in the browser. A tokenization/approval failure can occur before /api/checkout/submit and before an order or payment attempt exists.
- The normal card/Afterpay path at line 1796 calls payment review before tokenization. No review request in the window means the logs do not support claiming that those customers reached that normal card/Afterpay tokenization step. Payment method is unknown, so the failing stage cannot be narrowed further.
- CheckoutPaymentDialog.tsx:87 switches the native dialog between modal and non-modal operation when provider UI needs focus. Its full-screen progress backdrop is opaque. This is a relevant Safari rendering boundary, but no actual Safari rendering fault was reproduced.
- reportUnavailable at SquarePaymentMethods.tsx:400 invokes the shared log function in the browser. It does not send that record to Vercel.
- src/Modules/Analytics/Source/Features/VisitorMeasurement/client.ts:136 disables autocapture, exception capture, and session recording. There is no observed browser exception record to recover from that configuration.

## Conclusion and next diagnostic step

The reports are consistent with a failure or cancellation in the browser before payment submission reached the application server. Available evidence does not identify the two individual customers, confirm their payment methods, establish a Safari defect, or prove which browser/provider operation failed.

The confirmed observability gap is that early payment interactions, cancellations, and local failures are not collected centrally. Restoring server console.info output alone will not capture these incidents. A focused next step is a Safari reproduction plus bounded checkout-step diagnostics that distinguish click, validation, review, tokenization, cancellation, submission, and result. Any collection must retain the project's privacy and consent rules and exclude card data, payment tokens, addresses, arbitrary provider messages, and session credentials.

No application code, configuration, database records, payments, or deployments were changed or initiated for this investigation.
