-- Keyword index for recall. Trigram tokenization matches substrings, so Korean and identifier-like
-- tokens (v1.9, #149) are searchable. Terms shorter than three characters fall back to LIKE in code.
CREATE VIRTUAL TABLE `notes_fts` USING fts5(
  title, content, summary,
  content='notes', content_rowid='rowid', tokenize='trigram'
);
--> statement-breakpoint
CREATE TRIGGER `notes_fts_ai` AFTER INSERT ON `notes` BEGIN
  INSERT INTO notes_fts(rowid, title, content, summary) VALUES (new.rowid, new.title, new.content, new.summary);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_ad` AFTER DELETE ON `notes` BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content, summary) VALUES ('delete', old.rowid, old.title, old.content, old.summary);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_au` AFTER UPDATE OF title, content, summary ON `notes` BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content, summary) VALUES ('delete', old.rowid, old.title, old.content, old.summary);
  INSERT INTO notes_fts(rowid, title, content, summary) VALUES (new.rowid, new.title, new.content, new.summary);
END;
--> statement-breakpoint
INSERT INTO `workspaces` (`id`, `slug`, `name`, `kind`, `color`, `description`)
VALUES ('ws_personal', 'personal', 'Personal', 'personal', 'violet', 'Everything that is not tied to an employer or client.');
