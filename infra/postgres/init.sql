-- Runs once, when the Docker volume is first created (local development only).
-- The app connects as `app`, which is not a superuser, so row-level security applies to it.
-- `app` owns the tables it migrates, so tenant tables also use FORCE ROW LEVEL SECURITY.
CREATE ROLE app LOGIN PASSWORD 'app';
CREATE DATABASE voice_agents OWNER app;

\connect voice_agents
-- Extensions need a superuser; the knowledge tables (Phase 5) use pgvector.
CREATE EXTENSION IF NOT EXISTS vector;
