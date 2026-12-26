'use client';

import { useApp } from '../context.js';
import { EmptyState, PageHeading, Panel } from '../ui.jsx';
import { MemorySearch } from './workspace.jsx';

export function MemoryView() {
  const { agents, demo } = useApp();
  const roles = [...new Set(agents.map((a) => a.role).filter(Boolean))];
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / AGENT MEMORY" title="What the team" accent="remembers." text="Memory is kept per role. After every finished task and meeting the core stores a note; before each task the top 3 come back into the prompt. Firing keeps the role’s memory for the next hire." />
      <Panel eyebrow="SEARCH" title="Search a role’s memory">
        {demo ? <EmptyState title="Not in the offline demo" text="Memory search runs in the core (pgvector)." /> : <MemorySearch initialRole={roles[0] ?? ''} roles={roles} />}
      </Panel>
    </>
  );
}
