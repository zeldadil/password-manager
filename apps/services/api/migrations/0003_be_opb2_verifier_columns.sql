ALTER TABLE `users` ADD `verifier_secret` blob NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `server_salt` blob NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `verifier_hash` blob NOT NULL;