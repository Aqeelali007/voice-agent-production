import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import { DATABASE_FILE } from "./file";

// shortcut: one local SQLite file and no auth (SPEC-prototype.md); moves to Postgres with tenancy-auth.
const sqlite = new Database(DATABASE_FILE);
sqlite.pragma("foreign_keys = ON"); // SQLite leaves foreign keys off unless asked

export const db = drizzle(sqlite);
