-- The chat policy now defaults to the decision model. Switch every existing Teams row to it, keeping other chat and triage fields.
-- json_set creates no missing parent objects, so build $.chat and $.chat.triage first. Setting the same value again changes nothing.
UPDATE `integrations`
SET `config` = json_set(
  json_set(
    json_set(`config`, '$.chat', json(CASE WHEN json_type(`config`, '$.chat') = 'object' THEN json_extract(`config`, '$.chat') ELSE '{}' END)),
    '$.chat.triage', json(CASE WHEN json_type(`config`, '$.chat.triage') = 'object' THEN json_extract(`config`, '$.chat.triage') ELSE '{}' END)
  ),
  '$.chat.triage.mode', 'model'
)
WHERE `provider` = 'teams';
