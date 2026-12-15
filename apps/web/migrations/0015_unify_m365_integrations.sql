-- One Microsoft 365 sign-in now feeds mail and Teams chats, so the `teams` provider is gone.
-- A Teams row's partner is the oldest m365 row of the same workspace, tenant, and Entra app.
-- json_valid keeps a malformed config from failing the whole statement, as in 0012.

-- Move each partnered Teams row's mirrored chats to its partner. Chat external ids (`teams:…`) never collide with mail ones;
-- a chat that two Teams rows of one partner both mirrored stays behind once and is cleared below.
UPDATE OR IGNORE `integration_items`
SET `integration_id` = (
  SELECT m.`id` FROM `integrations` t JOIN `integrations` m
    ON m.`provider` = 'm365' AND m.`workspace_id` = t.`workspace_id` AND json_valid(m.`config`)
   AND json_extract(m.`config`, '$.tenantId') = json_extract(t.`config`, '$.tenantId')
   AND json_extract(m.`config`, '$.clientId') = json_extract(t.`config`, '$.clientId')
  WHERE t.`id` = `integration_items`.`integration_id` AND t.`provider` = 'teams' AND json_valid(t.`config`)
  ORDER BY m.`created_at` LIMIT 1
)
WHERE `integration_id` IN (
  SELECT t.`id` FROM `integrations` t JOIN `integrations` m
    ON m.`provider` = 'm365' AND m.`workspace_id` = t.`workspace_id` AND json_valid(m.`config`)
   AND json_extract(m.`config`, '$.tenantId') = json_extract(t.`config`, '$.tenantId')
   AND json_extract(m.`config`, '$.clientId') = json_extract(t.`config`, '$.clientId')
  WHERE t.`provider` = 'teams' AND json_valid(t.`config`)
);
--> statement-breakpoint
-- Every m365 row's cursor moves under `mail`. The oldest m365 row of a workspace, tenant, and app also takes its
-- oldest Teams partner's chat cursor and chat policy.
UPDATE `integrations`
SET
  `cursor` = json_object(
    'mail', json(CASE WHEN json_valid(`integrations`.`cursor`) THEN `integrations`.`cursor` ELSE '{}' END),
    'chat', json(COALESCE((
      SELECT CASE WHEN json_valid(t.`cursor`) THEN t.`cursor` ELSE '{}' END FROM `integrations` t
      WHERE t.`provider` = 'teams' AND t.`workspace_id` = `integrations`.`workspace_id` AND json_valid(t.`config`)
        AND json_extract(t.`config`, '$.tenantId') = json_extract(`integrations`.`config`, '$.tenantId')
        AND json_extract(t.`config`, '$.clientId') = json_extract(`integrations`.`config`, '$.clientId')
        AND `integrations`.`id` = (
          SELECT m2.`id` FROM `integrations` m2
          WHERE m2.`provider` = 'm365' AND m2.`workspace_id` = t.`workspace_id` AND json_valid(m2.`config`)
            AND json_extract(m2.`config`, '$.tenantId') = json_extract(t.`config`, '$.tenantId')
            AND json_extract(m2.`config`, '$.clientId') = json_extract(t.`config`, '$.clientId')
          ORDER BY m2.`created_at` LIMIT 1
        )
      ORDER BY t.`created_at` LIMIT 1
    ), '{}'))
  ),
  `config` = COALESCE((
    SELECT json_set(`integrations`.`config`, '$.chat', json(json_extract(t.`config`, '$.chat'))) FROM `integrations` t
    WHERE t.`provider` = 'teams' AND t.`workspace_id` = `integrations`.`workspace_id` AND json_valid(t.`config`)
      AND json_type(t.`config`, '$.chat') = 'object'
      AND json_extract(t.`config`, '$.tenantId') = json_extract(`integrations`.`config`, '$.tenantId')
      AND json_extract(t.`config`, '$.clientId') = json_extract(`integrations`.`config`, '$.clientId')
      AND `integrations`.`id` = (
        SELECT m2.`id` FROM `integrations` m2
        WHERE m2.`provider` = 'm365' AND m2.`workspace_id` = t.`workspace_id` AND json_valid(m2.`config`)
          AND json_extract(m2.`config`, '$.tenantId') = json_extract(t.`config`, '$.tenantId')
          AND json_extract(m2.`config`, '$.clientId') = json_extract(t.`config`, '$.clientId')
        ORDER BY m2.`created_at` LIMIT 1
      )
    ORDER BY t.`created_at` LIMIT 1
  ), `integrations`.`config`)
WHERE `integrations`.`provider` = 'm365' AND json_valid(`integrations`.`config`)
  -- A cursor already split by source is left alone, so a second run changes nothing.
  AND (NOT json_valid(`integrations`.`cursor`) OR json_type(`integrations`.`cursor`, '$.mail') IS NOT 'object');
--> statement-breakpoint
-- What a partnered Teams row still holds is a duplicate of a chat its partner already has.
DELETE FROM `integration_items`
WHERE `integration_id` IN (
  SELECT t.`id` FROM `integrations` t JOIN `integrations` m
    ON m.`provider` = 'm365' AND m.`workspace_id` = t.`workspace_id` AND json_valid(m.`config`)
   AND json_extract(m.`config`, '$.tenantId') = json_extract(t.`config`, '$.tenantId')
   AND json_extract(m.`config`, '$.clientId') = json_extract(t.`config`, '$.clientId')
  WHERE t.`provider` = 'teams' AND json_valid(t.`config`)
);
--> statement-breakpoint
-- The partnered Teams rows now have nothing left: their chats and policy live on the m365 row.
DELETE FROM `integrations`
WHERE `provider` = 'teams' AND json_valid(`config`) AND EXISTS (
  SELECT 1 FROM `integrations` m
  WHERE m.`provider` = 'm365' AND m.`workspace_id` = `integrations`.`workspace_id` AND json_valid(m.`config`)
    AND json_extract(m.`config`, '$.tenantId') = json_extract(`integrations`.`config`, '$.tenantId')
    AND json_extract(m.`config`, '$.clientId') = json_extract(`integrations`.`config`, '$.clientId')
);
--> statement-breakpoint
-- A Teams row with no partner becomes an m365 row of its own: its chats keep their cursor, and mail starts fresh.
UPDATE `integrations`
SET `provider` = 'm365',
    `cursor` = json_object('mail', json('{}'), 'chat', json(CASE WHEN json_valid(`cursor`) THEN `cursor` ELSE '{}' END))
WHERE `provider` = 'teams';
