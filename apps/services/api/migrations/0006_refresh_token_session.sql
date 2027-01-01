ALTER TABLE `refresh_tokens` ADD `session_id` text REFERENCES sessions(id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `idx_refresh_tokens_session_id` ON `refresh_tokens` (`session_id`);--> statement-breakpoint
-- ADR-008 C §13: bind each live session's current token to its session, so the
-- first rotation after this migration already records a replaceable token.
-- Tokens replaced before this migration cannot be bound and stay NULL.
UPDATE `refresh_tokens` SET `session_id` = (
  SELECT `sessions`.`id` FROM `sessions`
  WHERE `sessions`.`refresh_token_hash` = `refresh_tokens`.`token_hash`
  ORDER BY `sessions`.`last_used_at` DESC LIMIT 1
) WHERE `session_id` IS NULL;
