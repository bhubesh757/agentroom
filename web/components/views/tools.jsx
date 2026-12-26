'use client';

import { useEffect, useState } from 'react';
import { Plus, Wrench } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { errorText, parseCommand } from '@/lib/api';

export function McpTools() {
  const { store, notify, demo } = useApp();
  const [tools, setTools] = useState(null);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const load = () => store.api?.tools().then(setTools).catch((e) => setLoadError(errorText(e)));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [store]);
  async function submit(e) {
    e.preventDefault();
    const argv = parseCommand(command);
    if (!/^[a-z][a-z0-9_-]{0,40}$/i.test(name.trim())) { setError('Name: letters, digits, - or _ (e.g. notes).'); return; }
    if (!argv.length) { setError('Command to start the MCP server, e.g. python services/mcp/notes_server.py'); return; }
    try {
      await store.api.addTool({ name: name.trim(), kind: 'mcp_stdio', command: argv });
      notify(`${name.trim()} registered: pick it when hiring`);
      setName(''); setCommand(''); setError('');
      load();
    } catch (err) { setError(errorText(err)); }
  }
  const builtins = (tools ?? []).filter((t) => t.kind === 'builtin');
  const servers = (tools ?? []).filter((t) => t.kind !== 'builtin');
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / MCP TOOLS" title="Tools," accent="agents may use." text="Built-in tools run sandboxed in each agent’s workspace. MCP servers you register run as stdio processes on the core host." />
      <section className="work-grid">
        <div>
          <InlineError text={loadError} />
          <Panel eyebrow="BUILT-IN" title={`${builtins.length} built-in tools`}>
            {demo ? <EmptyState title="Not in the offline demo" text="Start the core to see its tool catalog." /> : !tools ? <p className="panel-note">Loading…</p> : (
              <table className="data-table compact"><thead><tr><th>Tool</th><th>What it does</th></tr></thead><tbody>{builtins.map((t) => <tr key={t.name}><td><code>{t.name}</code></td><td className="muted-cell">{t.description ?? ''}</td></tr>)}</tbody></table>
            )}
          </Panel>
          <Panel eyebrow="MCP SERVERS" title={`${servers.length} registered`} className="spaced">
            {servers.length === 0 ? <EmptyState icon={Wrench} title="No MCP servers yet" text="Register one on the right. The example notes server lives in services/mcp/notes_server.py." /> : (
              <table className="data-table compact"><thead><tr><th>Name</th><th>Command</th></tr></thead><tbody>{servers.map((t) => <tr key={t.name}><td><code>{t.name}</code></td><td className="mono">{(t.command ?? []).join(' ')}</td></tr>)}</tbody></table>
            )}
          </Panel>
        </div>
        <aside className="side-stack">
          <Panel eyebrow="REGISTER" title="Add an MCP server">
            <form className="stack-form" onSubmit={submit} aria-label="Register MCP server">
              <label htmlFor="mcp-name">Name</label>
              <input id="mcp-name" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="notes" />
              <label htmlFor="mcp-cmd">Command</label>
              <input id="mcp-cmd" className="field mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="python services/mcp/notes_server.py" />
              <InlineError text={error} />
              <button className="button primary-button" type="submit" disabled={demo}><Plus size={13} /> Register</button>
              <p className="panel-note">Commands run on the core host, so registering is only allowed when the core sets AGENTROOM_ALLOW_MCP_STDIO=1 (on in dev mode).</p>
            </form>
          </Panel>
          <Panel eyebrow="THE OTHER WAY ROUND" title="Use AgentRoom from Claude Code">
            <p className="panel-note">services/mcp/agentroom_mcp.py is an MCP server for Claude Code or Codex: list and hire agents, assign tasks, decide approvals. Run it with AGENTROOM_URL and AGENTROOM_TOKEN (a session token) in its environment.</p>
          </Panel>
        </aside>
      </section>
    </>
  );
}
