# Product and category discount qualification

Work item [Sole Sneakers #79](https://github.com/sneakereco/solesneakers/issues/79). The migration installs the operator switch with sales disabled on a new database. A deployment and activation are separate decisions.

## Jacob’s staging walkthrough

Use an owned staging catalog with two in-stock ordinary products in the same category. The example uses two $10 products and a quantity of two. Choose a third browser session for the shopper so staff privileges and carts stay separate.

1. With the switch off, open the public product, cart, and an existing order. Confirm regular prices and the historical charged total. Record the deployment SHA and the product IDs.
2. After the staging operator enables sales, sign in as authorized staff. Open **Admin → Inventory**, choose the category in **Discount category scope**, and select **Discount category**. Enter a name and **20** in **Discount (%)**. Leave the start blank for immediate activation. Search for the second product under **Exclude category products** and select it. Choose **Preview discount**. Check the included product shows $8 and the excluded product stays $10. Choose **Save discount**.
3. Open the store, search, and both product pages as the shopper. Confirm the included size shows $8 and the exclusion shows $10. On the included product’s inventory row, choose **Discount**, enter a **30%** product discount, preview, and save. Reopen the product. Confirm $7. Add two of that size to the cart and proceed to checkout. Check $20 regular, $6 savings, and $14 net merchandise before shipping and tax. Repeat on mobile.
4. With an authorized Square sandbox order, prepare the order at $14 net. Stop the product discount and category discount from **Inventory** using **Stop → Stop discount**. The accepted, unexpired order keeps its $14 merchandise subtotal. A newly prepared order after expiration must review and accept the new $20 merchandise subtotal. Check the order detail and receipt against the charged snapshot.
5. Schedule a new test discount with start and end in Eastern time. Keep the storefront tab open through both boundaries. Confirm the visible price and selected size update without adding merchandise at an expired rate. Check an excluded product throughout.
6. Sign out and try opening the staff inventory controls as a customer. The staff mutation routes require an authorized admin and MFA. In the owned browser fixture, the save response is deliberately lost after commit. **Check save** resolves the original request and produces one rule. The staff session cannot change a different actor’s request.

## Deploy, activate, and roll back

1. Apply the reviewed migrations through the existing environment release process. Deploy the sale-aware storefront, cart, checkout, staff UI, order readers and email code. Before serving discounts, inspect a pre-migration order, a regular-price item and an accepted order with a saved discount snapshot.
2. The database operator can read the switch and exact revision in the selected environment with this read-only query. Record the target, SHA, current revision and intended change in the release receipt.

   ```sql
   select sales_enabled, revision::text
   from pricing_private.pricing_state
   where singleton;
   ```

3. With operator authorization, call the restricted RPC using the observed revision as a decimal string. This example uses a psql bind variable so an operator pastes the revision explicitly. Execute only against the authorized environment.

   ```sql
   \prompt 'Observed pricing revision: ' observed_revision
   select public.set_inventory_sales_enabled(true, :'observed_revision'::bigint);
   ```

   The result contains `salesEnabled` and a new decimal `pricingRevision`. A stale write returns `PT409 pricing_revision_changed`. Read the current state and assess the intervening change before retrying. If the connection drops, read the state before issuing another command.

4. Activation applies existing eligible rules to new prices. Review the staff rule list first. Create any actual sale through the staff workflow under its own authorization.
5. To disable sales, read the latest revision, repeat the command using `false`, then verify regular-price quotes, retained accepted reservations and historical receipts. Keep snapshot-capable order readers available. Before an app rollback, verify the rollback version can read existing discounted order lines and resume accepted orders. If it cannot, keep the compatible app deployed with sales disabled.

## Evidence to record after functional sign-off

| Boundary                   | Check                                                                                                                                                                                                                                                                                                                 | Evidence status                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Unit and integration       | `npm run test:jest:unit -- --runInBand` and `npm run test:jest:integration -- --runInBand`. Include HTTP authorization, schedule parsing, checkout calculations and historical rendering.                                                                                                                             | Pending                        |
| Owned PostgreSQL           | `npm run test:checkout:db`. Verify fresh and populated runs include pricing, sale commands, activation, reservations, catalog pricing and the deliberate stock fault.                                                                                                                                                 | Pending                        |
| Chromium                   | `npm run test:checkout:browser`. The discount flow uses real staff and shopper components backed by owned Postgres. HTTP glue, tax and payment provider are fixtures. The price-freshness suite separately builds and starts production Next and exercises the shopper routes and schedule boundaries.                | Pending                        |
| Repository gates           | Formatting, lint, typecheck, build and diff checks on the reviewed SHA. Record the CI URL and four database and four browser shard results.                                                                                                                                                                           | Pending                        |
| Hosted shipping and pickup | With separate staging authorization, buy discounted multi-quantity lines in Square sandbox. Check calculate/create order net, tax and total against each other and the saved order. Include a supported wallet return and accepted-order recovery after stopping a sale. Record safe IDs, amounts and deployment SHA. | Pending operator qualification |
| Release                    | Record the release decision, activation revision, environment, timestamp, operator and post-activation observations.                                                                                                                                                                                                  | Pending                        |
