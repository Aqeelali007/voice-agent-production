import { env } from "../env"; // relative: drizzle.config.ts imports this file too

/** The local default matches docker-compose.yml; every deployment sets DATABASE_URL. */
export const DATABASE_URL =
  env("DATABASE_URL") ?? "postgres://app:app@localhost:5432/voice_agents";
