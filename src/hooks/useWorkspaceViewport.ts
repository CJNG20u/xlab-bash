import { useEffect, useRef } from 'react';

export function useWorkspaceViewport(active: boolean) {
  const workspace = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = workspace.current;
    const viewport = window.visualViewport;
    if (!active || !element || !viewport) return;

    const resize = () => {
      // Keep the shell docked above the native keyboard. Let the browser handle page zoom.
      const atDefaultScale = viewport.scale === 1;
      element.style.setProperty('--workspace-height', atDefaultScale ? `${viewport.height}px` : '100dvh');
      element.style.setProperty('--workspace-offset', atDefaultScale ? `${viewport.offsetTop}px` : '0px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, [active]);

  return workspace;
}
