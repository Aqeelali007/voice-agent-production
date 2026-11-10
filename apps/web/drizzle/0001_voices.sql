CREATE TABLE `voices` (
	`provider` text NOT NULL,
	`voice_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`provider`, `voice_id`)
);
