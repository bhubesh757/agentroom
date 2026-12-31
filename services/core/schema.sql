-- AgentRoom v1.1 core schema (Postgres 17 + pgvector). Reference only: `python -m agentroom init-db` creates it.
-- Generated from agentroom/db.py (SQLAlchemy Core).
-- v1.1: users.role, floors.position, invites table, ix_events_tenant_type_agent. init-db upgrades a v1.0
-- database in place (see the ALTERs at the end; existing users become 'owner').

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE agent_memory (
	id BIGSERIAL NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	role_key VARCHAR(200) NOT NULL, 
	agent_id VARCHAR(32), 
	kind VARCHAR(16) NOT NULL, 
	text TEXT NOT NULL, 
	embedding VECTOR(768) NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_agent_memory_tenant_role ON agent_memory (tenant_id, role_key);

CREATE TABLE events (
	id BIGSERIAL NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32), 
	agent_id VARCHAR(32), 
	ts TIMESTAMP WITH TIME ZONE NOT NULL, 
	type VARCHAR(40) NOT NULL, 
	data JSONB NOT NULL, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_events_tenant_id_id ON events (tenant_id, id);
CREATE INDEX ix_events_tenant_type_agent ON events (tenant_id, type, agent_id);

CREATE TABLE orgs (
	id VARCHAR(32) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	plan VARCHAR(16) NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id)
);

CREATE TABLE api_keys (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	provider VARCHAR(32) NOT NULL, 
	base_url VARCHAR(500), 
	key_enc TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_api_keys_tenant_id ON api_keys (tenant_id);

CREATE TABLE connectors (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	kind VARCHAR(50) NOT NULL, 
	token_enc TEXT NOT NULL, 
	revoked BOOLEAN NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_connector_name UNIQUE (tenant_id, name), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_connectors_tenant_id ON connectors (tenant_id);

CREATE TABLE meetings (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32), 
	topic VARCHAR(300) NOT NULL, 
	attendees JSONB NOT NULL, 
	task_id VARCHAR(32), 
	status VARCHAR(16) NOT NULL, 
	summary TEXT, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_meetings_tenant_id ON meetings (tenant_id);

CREATE TABLE offices (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_offices_tenant_id ON offices (tenant_id);

CREATE TABLE skills (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	description TEXT NOT NULL, 
	body TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_skill_name UNIQUE (tenant_id, name), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_skills_tenant_id ON skills (tenant_id);

CREATE TABLE tasks (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32), 
	title VARCHAR(300) NOT NULL, 
	description TEXT NOT NULL, 
	assignees JSONB NOT NULL, 
	status VARCHAR(16) NOT NULL, 
	mission_id VARCHAR(32), 
	result TEXT, 
	error TEXT, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	updated_at TIMESTAMP WITH TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_tasks_tenant_id ON tasks (tenant_id);

CREATE TABLE missions (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32), 
	title VARCHAR(300) NOT NULL, 
	goal TEXT NOT NULL, 
	agent_ids JSONB NOT NULL, 
	plan JSONB NOT NULL, 
	status VARCHAR(16) NOT NULL, 
	summary TEXT, 
	error TEXT, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	updated_at TIMESTAMP WITH TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_missions_tenant_id ON missions (tenant_id);

CREATE TABLE tools_catalog (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	kind VARCHAR(16) NOT NULL, 
	command JSONB NOT NULL, 
	description TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_tool_name UNIQUE (tenant_id, name), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id)
);
CREATE INDEX ix_tools_catalog_tenant_id ON tools_catalog (tenant_id);

CREATE TABLE users (
	id VARCHAR(32) NOT NULL, 
	org_id VARCHAR(32) NOT NULL, 
	email VARCHAR(320) NOT NULL, 
	password_hash VARCHAR(300) NOT NULL, 
	role VARCHAR(16) DEFAULT 'owner' NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(org_id) REFERENCES orgs (id), 
	UNIQUE (email)
);
CREATE INDEX ix_users_org_id ON users (org_id);

CREATE TABLE floors (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	desks INTEGER NOT NULL, 
	position INTEGER DEFAULT '0' NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_floor_name UNIQUE (office_id, name), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id), 
	FOREIGN KEY(office_id) REFERENCES offices (id)
);
CREATE INDEX ix_floors_office_id ON floors (office_id);
CREATE INDEX ix_floors_tenant_id ON floors (tenant_id);

CREATE TABLE invites (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	email VARCHAR(320) NOT NULL, 
	code_hash VARCHAR(64) NOT NULL, 
	created_by VARCHAR(32) NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	expires_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	used_at TIMESTAMP WITH TIME ZONE, 
	used_by VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id), 
	UNIQUE (code_hash), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);
CREATE INDEX ix_invites_tenant_id ON invites (tenant_id);

CREATE TABLE agents (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	office_id VARCHAR(32) NOT NULL, 
	floor_id VARCHAR(32) NOT NULL, 
	floor VARCHAR(100) NOT NULL, 
	desk INTEGER, 
	name VARCHAR(200) NOT NULL, 
	role VARCHAR(200) NOT NULL, 
	role_key VARCHAR(200) NOT NULL, 
	avatar VARCHAR(100) NOT NULL, 
	llm JSONB NOT NULL, 
	skills JSONB NOT NULL, 
	tools JSONB NOT NULL, 
	connectors JSONB NOT NULL, 
	limits JSONB NOT NULL, 
	remembered_approvals JSONB NOT NULL, 
	status VARCHAR(16) NOT NULL, 
	workspace VARCHAR(500) NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	fired_at TIMESTAMP WITH TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id), 
	FOREIGN KEY(office_id) REFERENCES offices (id), 
	FOREIGN KEY(floor_id) REFERENCES floors (id)
);
CREATE INDEX ix_agents_role_key ON agents (role_key);
CREATE INDEX ix_agents_tenant_id ON agents (tenant_id);

CREATE TABLE agent_connectors (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	agent_id VARCHAR(32) NOT NULL, 
	connector_id VARCHAR(32) NOT NULL, 
	revoked BOOLEAN NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	revoked_at TIMESTAMP WITH TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id), 
	FOREIGN KEY(agent_id) REFERENCES agents (id), 
	FOREIGN KEY(connector_id) REFERENCES connectors (id)
);
CREATE INDEX ix_agent_connectors_agent_id ON agent_connectors (agent_id);
CREATE INDEX ix_agent_connectors_tenant_id ON agent_connectors (tenant_id);

CREATE TABLE approvals (
	id VARCHAR(32) NOT NULL, 
	tenant_id VARCHAR(32) NOT NULL, 
	agent_id VARCHAR(32) NOT NULL, 
	task_id VARCHAR(32), 
	tool VARCHAR(200) NOT NULL, 
	args JSONB NOT NULL, 
	status VARCHAR(16) NOT NULL, 
	remember BOOLEAN NOT NULL, 
	decided_by VARCHAR(320), 
	created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	decided_at TIMESTAMP WITH TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES orgs (id), 
	FOREIGN KEY(agent_id) REFERENCES agents (id)
);
CREATE INDEX ix_approvals_tenant_id ON approvals (tenant_id);

CREATE INDEX IF NOT EXISTS ix_agent_memory_embedding_hnsw ON agent_memory USING hnsw (embedding vector_cosine_ops);

-- v1.0 -> v1.1 in-place upgrade (what init-db runs when a column/index is missing):
-- ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'owner';
-- ALTER TABLE floors ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
-- CREATE INDEX IF NOT EXISTS ix_events_tenant_type_agent ON events (tenant_id, type, agent_id);
