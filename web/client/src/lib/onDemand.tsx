import React, { lazy, useState } from 'react';

const Missing: React.FC = () => (
  <div className="page">
    <div className="card p-6" role="alert">
      <h1 className="text-lg font-medium">This page didn’t load</h1>
      <p className="mt-1 text-sm text-mute">Check that Vigilante is still running, then try again.</p>
      <button type="button" className="btn btn-primary mt-4" onClick={() => window.location.reload()}>Reload</button>
    </div>
  </div>
);

const RELOADED = 'vigilante_reloaded';

/** After an update the old page files are gone. Reload once to pick up the new ones. If that fails too, say so. */
function reloadOnce(): Promise<{ default: React.ComponentType }> {
  try {
    if (window.sessionStorage.getItem(RELOADED) !== '1') {
      window.sessionStorage.setItem(RELOADED, '1');
      window.location.reload();
      return new Promise(() => undefined);
    }
  } catch {
    // Storage is blocked, so don't risk reloading forever.
  }
  return Promise.resolve({ default: Missing });
}

const loaders: Array<() => Promise<unknown>> = [];

/** A page that downloads when first opened. Once it is here it draws straight away, with no blank step in between. */
export function onDemand<P extends object>(load: () => Promise<React.ComponentType<P>>): React.FC<P> {
  let ready: React.ComponentType<P> | null = null;
  const get = () => load().then((page) => (ready = page));
  loaders.push(get);
  const Waiting = lazy<React.ComponentType<any>>(() => get().then((page) => {
    try {
      window.sessionStorage.removeItem(RELOADED);
    } catch {
      // Nothing to clear.
    }
    return { default: page as React.ComponentType<any> };
  }, reloadOnce)) as unknown as React.ComponentType<P>;
  return function OnDemand(props: P) {
    // Chosen once, so a page never restarts halfway through.
    const [Page] = useState(() => ready ?? Waiting);
    return <Page {...props} />;
  };
}

/** Fetches the remaining pages one at a time. A failure here is harmless: the page is asked for again when opened. */
export async function preloadPages() {
  for (const load of loaders) await load().catch(() => undefined);
}
