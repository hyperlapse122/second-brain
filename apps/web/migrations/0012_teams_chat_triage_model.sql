-- json_set cannot write through a `chat` or `triage` that is present but not an object (null, a string), so each is reset to {} first.
-- SQLite JSON functions raise "malformed JSON" on an invalid config, which would fail the whole statement, so json_valid filters those rows.
UPDATE `integrations`
SET `config` = json_set(
  json_set(
    json_set(`config`, '$.chat', json(CASE WHEN json_type(`config`, '$.chat') = 'object' THEN json_extract(`config`, '$.chat') ELSE '{}' END)),
    '$.chat.triage', json(CASE WHEN json_type(`config`, '$.chat.triage') = 'object' THEN json_extract(`config`, '$.chat.triage') ELSE '{}' END)
  ),
  '$.chat.triage.mode', 'model'
)
WHERE `provider` = 'teams' AND json_valid(`config`);
