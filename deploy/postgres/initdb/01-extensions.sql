-- Runs once, on the first start of an empty data volume (postgres image entrypoint).
-- core's `python -m agentroom init-db` also runs CREATE EXTENSION IF NOT EXISTS; this is belt and braces.
CREATE EXTENSION IF NOT EXISTS vector;
