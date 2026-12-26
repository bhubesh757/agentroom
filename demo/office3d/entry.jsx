// Offline 3D demo entry: Bhubesh's app in demo mode, replaying an event log embedded in the page.
// No backend, no network (except Google Fonts from the CSS). Bundled by build.mjs.
import { createRoot } from 'react-dom/client';
import AgentRoomApp from '@/components/app.jsx';
import { createDemoStore } from '@/lib/store.js';

const events = window.__AGENTROOM_EVENTS__ ?? [];
const store = createDemoStore(events);
createRoot(document.getElementById('root')).render(<AgentRoomApp store={store} demo initialView="office" />);
