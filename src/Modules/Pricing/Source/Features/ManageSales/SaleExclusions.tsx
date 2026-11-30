"use client";

import { useState, useEffect } from "react";
import { exclusionCandidates } from "./sale-client";
import { useInventoryDiscountPrices } from "./useInventoryDiscountPrices";

export function SelectedExclusions({
  ids,
  onRemove,
}: {
  ids: string[];
  onRemove?(id: string): void;
}) {
  const [requestedPage, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(ids.length / 15));
  const page = Math.min(requestedPage, pages);
  const selection = ids.slice((page - 1) * 15, page * 15);
  const names = useInventoryDiscountPrices(selection);
  return (
    <div>
      {ids.length === 0 && <p>No exclusions.</p>}
      {selection.map((id) => (
        <div key={id} className="flex flex-wrap gap-2">
          <span>{names?.products.find((product) => product.id === id)?.name ?? id}</span>
          {onRemove && (
            <button type="button" onClick={() => onRemove(id)}>
              Remove exclusion
            </button>
          )}
        </div>
      ))}
      {pages > 1 && (
        <div className="flex gap-2">
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous exclusions
          </button>
          <span>
            {page} / {pages}
          </span>
          <button disabled={page === pages} onClick={() => setPage(page + 1)}>
            Next exclusions
          </button>
        </div>
      )}
    </div>
  );
}

export function SaleExclusions({
  category,
  excluded,
  onChange,
  disabled,
}: {
  category: string;
  excluded: string[];
  onChange(value: string[]): void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([category, query, page, attempt]);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    data?: Awaited<ReturnType<typeof exclusionCandidates>>;
    error?: string;
  } | null>(null);
  const result = snapshot?.key === key ? snapshot.data : undefined;
  const error = snapshot?.key === key && snapshot.error;
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void exclusionCandidates(category, query, page, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setSnapshot({ key, data });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setSnapshot({ key, error: "Could not load category products." });
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [category, query, page, key]);
  return (
    <fieldset disabled={disabled} className="mt-4 grid gap-2">
      <legend>Exclude category products ({excluded.length} selected)</legend>
      {excluded.length > 0 && (
        <details>
          <summary>Selected exclusions</summary>
          <SelectedExclusions
            ids={excluded}
            onRemove={(id) => onChange(excluded.filter((row) => row !== id))}
          />
        </details>
      )}
      <label>
        Search by name or SKU
        <input
          className="block w-full border border-zinc-600 bg-zinc-950 p-2"
          type="search"
          maxLength={200}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
      </label>
      {error ? (
        <p role="status">
          {error}{" "}
          <button type="button" onClick={() => setAttempt(attempt + 1)}>
            Retry
          </button>
        </p>
      ) : !result ? (
        <p role="status">Loading products…</p>
      ) : (
        <>
          {result.products.length === 0 && <p>No matching category products.</p>}
          {result.products.map((product) => (
            <label key={product.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={excluded.includes(product.id)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...excluded, product.id]
                      : excluded.filter((id) => id !== product.id),
                  )
                }
              />{" "}
              {product.name}
            </label>
          ))}
          <div className="flex gap-3">
            <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous products
            </button>
            <span>
              Page {page} of {Math.max(1, Math.ceil(result.total / 15))}
            </span>
            <button
              type="button"
              disabled={page * 15 >= result.total}
              onClick={() => setPage(page + 1)}
            >
              Next products
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}
