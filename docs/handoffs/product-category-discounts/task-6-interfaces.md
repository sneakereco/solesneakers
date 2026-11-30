# Task6 downstream interfaces and constraints

Read task-6-brief.md first and plan-context.md for binding requirements. These are contracts from completed earlier owners, not a replacement specification.

## Sale commands

Current source: ManageSales/sale-contract.ts, manage-sales.ts, sale-http.ts, schedule.ts; routes /api/admin/inventory/sales. GET list accepts status all/scheduled/active/ended/stopped plus page/limit, returns sales/total. POST create takes mutationId/expectedPricingRevision/draft, PATCH saleId takes action update with mutationId/expectedRevision/expectedPricingRevision/draft or action stop with mutationId/expectedRevision. Preview takes draft/page/limit and optional saleId/expectedRevision. Mutation GET by mutationId returns the original actor-scoped result or404. Actor identity/AAL2 staff authority comes from the verified server, not client input.

Preserve same mutation UUID and unchanged command across uncertain retries; replay resolves before stale revisions. Preview editing replaces the original rule preserving ID/createdAt. Count explanations must distinguish category membership, purchasable products, proposed positive-saving winners, exclusions and existing winning variants, including a draft rounding to zero. Existing exclusions persist if products move out/return. Names count Unicode code points and render as JSX text.

Scheduling parser rejects Eastern gaps/overlaps. Unchanged scheduled/active edit fields must retain their exact original UTC values (including microseconds), not a minute-truncated datetime-local reconstruction. Terminal stopped/ended history is readable; no resume action.

## Discovery projections

ProductPrice consumes a versionless VariantPrice and optional from. Public StorefrontProduct.pricing is a nullable minimum qualifying row, priceVaries flags unequal qualifying net prices, variant.pricing contains eligible rows; public list may carry priceBatch with catalog boundary before range/page. Regular inventory values remain in sale_price_cents. Inventory searchMode preserves regular paths.

Public current pricing intentionally hides ordinary-invisible products even for service-role callers. Inventory includes unpublished/archived rows. If current winning price is required there, use a narrow service-role-only current inventory projection calling the same canonical private evaluator and a verified admin adapter. Never broaden public visibility or query once per product. Resolve the precise helper/RPC shape with root if necessary. ProductPreview price rows have variant IDs, not size labels; use authorized inventory facts to label all sizes. No public unit costs.

## Editor integration

The product action fixes its scope; category scope must be explicit, independent of inventory page/search/condition. Exclusion selection needs paginated category search, not only currently loaded inventory. Reuse existing authorized inventory actions/readers when suitable. If the current preview interface cannot supply the needed search or size labels, propose the smallest adapter rather than an unrelated refactor.

Reuse existing ModalPortal, ActionButton and async/admin feedback. Follow the existing modal keyboard/focus return behavior. Keep the agreed page/sidebar structure and regular-price write semantics. No hosted change or sales activation is authorized by implementing this UI.
