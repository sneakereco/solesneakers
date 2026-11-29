export function fixtureQuotePricing(items, catalog) {
  let regularSubtotalCents = 0;
  let savingsCents = 0;
  let subtotalCents = 0;
  const prices = items.map(({ productId, variantId, quantity }) => {
    const line = catalog.find(
      (row) => row.productId === productId && row.variantId === variantId,
    );
    if (!line) throw new Error("Missing quote fixture variant");
    const price = line.pricing ?? {
      productId,
      variantId,
      regularUnitCents: line.priceCents,
      unitPriceCents: line.priceCents,
      savingsUnitCents: 0,
      appliedSale: null,
    };
    regularSubtotalCents += quantity * price.regularUnitCents;
    savingsCents += quantity * price.savingsUnitCents;
    subtotalCents += quantity * price.unitPriceCents;
    return price;
  });
  return { merchandise: { regularSubtotalCents, savingsCents, subtotalCents }, prices };
}
