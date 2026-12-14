-- The chat policy now defaults to the decision model. Switch every existing Teams row to it, keeping other chat and triage fields.
-- json_set cannot write through a `chat` or `triage` that is present but not an object (null, a string), so each is reset to {} first.
-- Rows whose config is not valid JSON are skipped, so one broken row cannot fail the migration and block the deploy. Running it again changes nothing.
UPDATE `integrations`
SET `config` = json_set(
  json_set(
    json_set(`config`, '$.chat', json(CASE WHEN json_type(`config`, '$.chat') = 'object' THEN json_extract(`config`, '$.chat') ELSE '{}' END)),
    '$.chat.triage', json(CASE WHEN json_type(`config`, '$.chat.triage') = 'object' THEN json_extract(`config`, '$.chat.triage') ELSE '{}' END)
  ),
  '$.chat.triage.mode', 'model'
)
WHERE `provider` = 'teams' AND json_valid(`config`);
