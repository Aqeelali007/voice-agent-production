import { env } from "../env";

/** The app's SQLite file, relative to apps/web. Set DATABASE_FILE to keep it elsewhere (e.g. outside OneDrive). */
export const DATABASE_FILE = env("DATABASE_FILE") ?? "app.sqlite";
