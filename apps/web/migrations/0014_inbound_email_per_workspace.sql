-- Inbound email moves from one global row to one row per workspace, keyed `inbound_email:<workspaceId>`.
-- The old row's workspaceId of null meant the default workspace, which is ws_personal for the owner.
INSERT INTO `settings` (`key`, `value`, `updated_at`)
SELECT
  'inbound_email:' || coalesce(json_extract(`value`, '$.workspaceId'), 'ws_personal'),
  json_object(
    'allow', json(CASE WHEN json_type(`value`, '$.allow') = 'array' THEN json_extract(`value`, '$.allow') ELSE '[]' END),
    'containerId', json_extract(`value`, '$.containerId')
  ),
  `updated_at`
FROM `settings`
WHERE `key` = 'inbound_email' AND json_valid(`value`)
ON CONFLICT (`key`) DO NOTHING;
--> statement-breakpoint
-- The old `inbound_email` row stays, because the Worker deployed before this one still reads and writes it until the
-- new Worker replaces it. These triggers copy any such write into the per-workspace row, so a save made between the
-- migration and the deploy is not lost. A later release drops both triggers and the old row.
CREATE TRIGGER IF NOT EXISTS `inbound_email_legacy_insert` AFTER INSERT ON `settings`
WHEN NEW.`key` = 'inbound_email' AND json_valid(NEW.`value`)
BEGIN
  INSERT OR REPLACE INTO `settings` (`key`, `value`, `updated_at`) VALUES (
    'inbound_email:' || coalesce(json_extract(NEW.`value`, '$.workspaceId'), 'ws_personal'),
    json_object(
      'allow', json(CASE WHEN json_type(NEW.`value`, '$.allow') = 'array' THEN json_extract(NEW.`value`, '$.allow') ELSE '[]' END),
      'containerId', json_extract(NEW.`value`, '$.containerId')
    ),
    NEW.`updated_at`
  );
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `inbound_email_legacy_update` AFTER UPDATE ON `settings`
WHEN NEW.`key` = 'inbound_email' AND json_valid(NEW.`value`)
BEGIN
  -- The old settings sent all mail to one workspace, so a changed destination leaves the previous one.
  DELETE FROM `settings`
  WHERE json_valid(OLD.`value`) AND `key` = 'inbound_email:' || coalesce(json_extract(OLD.`value`, '$.workspaceId'), 'ws_personal');
  INSERT OR REPLACE INTO `settings` (`key`, `value`, `updated_at`) VALUES (
    'inbound_email:' || coalesce(json_extract(NEW.`value`, '$.workspaceId'), 'ws_personal'),
    json_object(
      'allow', json(CASE WHEN json_type(NEW.`value`, '$.allow') = 'array' THEN json_extract(NEW.`value`, '$.allow') ELSE '[]' END),
      'containerId', json_extract(NEW.`value`, '$.containerId')
    ),
    NEW.`updated_at`
  );
END;
