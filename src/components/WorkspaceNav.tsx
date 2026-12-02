import { FolderOpen, House, Server, Settings, Terminal } from 'lucide-react';

export type WorkspaceDestination = 'agents' | 'hosts' | 'terminal' | 'files' | 'settings';

const destinations = [
  { id: 'agents', label: 'Home', Icon: House },
  { id: 'hosts', label: 'Hosts', Icon: Server },
  { id: 'terminal', label: 'Terminal', Icon: Terminal },
  { id: 'files', label: 'Files', Icon: FolderOpen },
  { id: 'settings', label: 'Settings', Icon: Settings },
] as const;

export function WorkspaceNav({ current, select }: {
  current: WorkspaceDestination;
  select: (destination: WorkspaceDestination) => void;
}) {
  return (
    <nav aria-label="Workspace" className="workspace-nav grid shrink-0 grid-cols-5 gap-1 border-t border-zinc-800 bg-black px-1 pb-safe md:flex md:gap-2 md:border-0 md:p-0">
      {destinations.map(({ id, label, Icon }) => (
        <button key={id} type="button" aria-current={current === id ? 'page' : undefined}
          onClick={() => select(id)}
          className="my-1 flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium text-zinc-400 hover:bg-zinc-900 md:my-0 md:min-h-10 md:flex-row md:px-3">
          <Icon className="size-5 md:size-4" aria-hidden="true" />
          {label}
        </button>
      ))}
    </nav>
  );
}
