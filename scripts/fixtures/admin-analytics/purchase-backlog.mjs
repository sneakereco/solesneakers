import assert from "node:assert/strict";

export async function checkPurchaseBacklog(db) {
  await db.query("begin");
  try {
    await db.query("set local statement_timeout = '30s'");
    await db.query(`insert into public.analytics_datasets(dataset_id, environment, activated_at)
      values ('purchase-backlog', 'staging', '2018-01-01Z'),
        ('purchase-backlog-other', 'production', '2018-01-01Z')`);
    await db.query(`insert into public.analytics_fact_versions(dataset_id, fact_id, revision, kind, effective_at, recorded_at, fact)
      select 'purchase-backlog', 'inventory:' || gen_random_uuid(), 1, 'inventory', now(), now(), '{}'
      from generate_series(1, 25000)`);
    await db.query(`insert into public.analytics_publication_outbox(dataset_id, fact_id, revision, next_attempt_at)
      select dataset_id, fact_id, revision, now() - interval '2 days'
      from public.analytics_fact_versions where dataset_id = 'purchase-backlog'`);
    await db.query(`insert into public.analytics_fact_versions(dataset_id, fact_id, revision, kind, effective_at, recorded_at, fact)
      select dataset_id, 'order:' || gen_random_uuid(), 1, 'order', now(), now(), '{}'
      from (values ('purchase-backlog'), ('purchase-backlog'), ('purchase-backlog-other')) as d(dataset_id)`);
    const { rows: inserted } =
      await db.query(`insert into public.analytics_publication_outbox(dataset_id, fact_id, revision)
      select dataset_id, fact_id, revision from public.analytics_fact_versions
      where dataset_id in ('purchase-backlog', 'purchase-backlog-other') and kind = 'order'
      returning dataset_id, id`);
    const started = performance.now();
    const {
      rows: [{ batch }],
    } = await db.query(
      "select public.analytics_claim_purchase_batch('purchase-backlog', 50, 30) as batch",
    );
    const elapsed = Math.round(performance.now() - started);
    assert.equal(batch.exhausted, 0);
    assert.deepEqual(
      batch.jobs.map((job) => job.publication_id).sort(),
      inserted
        .filter((job) => job.dataset_id === "purchase-backlog")
        .map((job) => job.id)
        .sort(),
    );
    const {
      rows: [{ pending }],
    } = await db.query(
      "select count(*)::int as pending from public.analytics_publication_outbox where dataset_id = 'purchase-backlog' and status = 'pending'",
    );
    assert.equal(pending, 25_000);
    console.log(
      "PASS purchase claim bypassed 25,000 older finance jobs in " + elapsed + " ms",
    );
  } finally {
    await db.query("rollback");
  }
}
