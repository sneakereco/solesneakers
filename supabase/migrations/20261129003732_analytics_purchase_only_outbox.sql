-- After the direct-commerce and rollback cutover, only the initial order revision needs delivery.
create or replace function public.analytics_append_fact(p_fact jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    ds text := p_fact->>'datasetId';
    fid text := p_fact->>'factId';
    rev integer;
    existing public.analytics_fact_versions%rowtype;
    publication uuid;
    fact_digest text;
begin
    if p_fact is null or not extensions.jsonb_matches_schema(('{
      "type":"object","additionalProperties":false,
      "required":["datasetId","factId","revision","kind","effectiveAt","recordedAt","currency","buyerKey","orderId","payload"],
      "properties":{
        "datasetId":{"type":"string","pattern":"^[a-z0-9][a-z0-9_-]{0,63}$"},
        "factId":{"$ref":"#/definitions/factId"},
        "revision":{"type":"integer","minimum":1,"maximum":2147483647},"kind":{"type":"string"},
        "effectiveAt":{"$ref":"#/definitions/timestamp"},"recordedAt":{"$ref":"#/definitions/timestamp"},
        "currency":{"const":"USD"},"buyerKey":{"type":["string","null"],"pattern":"^sole-buyer:v1:[a-f0-9]{64}$"},
        "orderId":{"anyOf":[{"type":"null"},{"$ref":"#/definitions/id"}]},"payload":{"type":"object"}
      }}'::jsonb || jsonb_build_object('definitions',public.analytics_fact_scalar_schemas()))::json,p_fact) or not public.analytics_valid_payload(p_fact->>'kind',p_fact->'payload') then
      raise exception 'Invalid analytics fact' using errcode='23514';
    end if;

    rev := (p_fact->>'revision')::integer;
    -- Serializes concurrent writers for one logical fact, including its first revision.
    perform pg_advisory_xact_lock(hashtextextended(ds||':'||fid,0));
    select * into existing from public.analytics_fact_versions where dataset_id=ds and fact_id=fid and revision=rev;
    if found then
      if existing.fact <> p_fact then
        raise exception 'Conflicting analytics fact revision' using errcode='23505';
      end if;
      if rev = 1 and existing.kind = 'order' then
        select id into strict publication from public.analytics_publication_outbox
          where dataset_id = ds and fact_id = fid and revision = rev;
        return publication;
      end if;
      select id into publication from public.analytics_publication_outbox
        where dataset_id = ds and fact_id = fid and revision = rev;
      if found then
        return publication;
      end if;
    else
      select * into existing from public.analytics_fact_versions where dataset_id=ds and fact_id=fid order by revision desc limit 1;
      if found and (existing.kind <> p_fact->>'kind' or existing.effective_at <> (p_fact->>'effectiveAt')::timestamptz) then
        raise exception 'Changed analytics fact identity or effective time' using errcode='23514';
      end if;
      if not exists(select from public.analytics_datasets where dataset_id=ds and activated_at <= (p_fact->>'effectiveAt')::timestamptz) then
        raise exception 'Inactive analytics dataset' using errcode='23514';
      end if;
      insert into public.analytics_fact_versions(dataset_id,fact_id,revision,kind,effective_at,recorded_at,fact)
        values(ds,fid,rev,p_fact->>'kind',(p_fact->>'effectiveAt')::timestamptz,(p_fact->>'recordedAt')::timestamptz,p_fact);
      if rev = 1 and p_fact->>'kind' = 'order' then
        insert into public.analytics_publication_outbox(dataset_id, fact_id, revision)
          values(ds, fid, rev) returning id into publication;
        return publication;
      end if;
    end if;

    -- Preserve the UUID return contract for ledger-only revisions without a lookup row.
    -- The application does not use this opaque ID as a purchase or outbox identifier.
    fact_digest := md5('sole:analytics:fact:' || ds || ':' || fid || ':' || rev::text);
    return overlay(overlay(fact_digest placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid;
end;
$$;

-- Keep the manual source activation and atomic stock baseline available without provider proofs.
create function public.activate_analytics_dataset(p_environment text, p_at timestamptz)
returns jsonb language sql security definer set search_path = '' as $$
  select analytics_reporting.activate_analytics_dataset(p_environment, p_at);
$$;

revoke all on function public.activate_analytics_dataset(text, timestamptz) from public, anon, authenticated;
grant execute on function public.activate_analytics_dataset(text, timestamptz) to service_role;
