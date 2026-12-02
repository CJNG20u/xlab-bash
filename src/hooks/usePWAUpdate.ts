import { useEffect, useRef, useState } from 'react';

export function usePWAUpdate() {
  const [available, setAvailable] = useState(false);
  const registration = useRef<ServiceWorkerRegistration>(undefined);
  const hasController = useRef(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const workers = navigator.serviceWorker;
    hasController.current = Boolean(workers.controller);
    const changed = () => {
      if (hasController.current) setAvailable(true);
      hasController.current = Boolean(workers.controller);
    };
    const check = () => {
      if (document.visibilityState === 'visible') void registration.current?.update().catch(() => {});
    };
    workers.addEventListener('controllerchange', changed);
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 60_000);
    let disposed = false;
    const script = import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js';
    void workers.register(script, { updateViaCache: 'none' }).then(reg => {
      if (disposed) return;
      registration.current = reg;
      check();
    }).catch(() => {});
    return () => {
      disposed = true;
      workers.removeEventListener('controllerchange', changed);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, []);

  return { available, apply: () => window.location.reload() };
}
