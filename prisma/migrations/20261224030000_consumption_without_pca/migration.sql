-- SPEC-finance FC7, FQ21, FQ25 (the accountant's opinion of 2026-12-16): with the PCA off, home consumption now posts on
-- 7183 Production autoconsommée (the seed's fallback of 7140). Those recorded before posted nothing and finance's posting
-- cursor (FN7) has passed them: each live one with a value and no entry is logged again, unchanged, so the next posting
-- run reads it and posts it, as 20261124160000_exploitant_consumption did. One still worth 0 stays « à valoriser » (FQ31).
DO $$
DECLARE
  r RECORD;
  v BIGINT;
BEGIN
  FOR r IN
    SELECT latest."organizationId", latest."entityId", latest.data
    FROM (
      SELECT DISTINCT ON (c."organizationId", c."entityId") c."organizationId", c."entityId", c.data
      FROM "Change" c
      WHERE c.entity = 'sale'
      ORDER BY c."organizationId", c."entityId", c.version DESC
    ) latest
    WHERE latest.data->>'takenBy' IS NOT NULL -- a deleted sale's last change has no data
      AND (latest.data->>'amountCentimes')::numeric > 0
      AND NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j."sourceModule" = 'sales' AND j."sourceId" = latest."entityId"::text)
    ORDER BY latest."organizationId", latest."entityId"
  LOOP
    INSERT INTO "SyncVersion" ("organizationId", version) VALUES (r."organizationId", 1)
      ON CONFLICT ("organizationId") DO UPDATE SET version = "SyncVersion".version + 1
      RETURNING version INTO v;
    INSERT INTO "Change" ("organizationId", version, entity, "entityId", data) VALUES (r."organizationId", v, 'sale', r."entityId", r.data);
  END LOOP;
END $$;
