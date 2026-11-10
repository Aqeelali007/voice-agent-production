import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * Voices added to the library by reference: only the provider's id and a name are stored. Sarvam's stock
 * voices aren't stored; they come from packages/voice-catalog.
 */
export const voices = sqliteTable(
  "voices",
  {
    provider: text("provider", { enum: ["cartesia"] }).notNull(),
    voiceId: text("voice_id").notNull(),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.provider, table.voiceId] })],
);
