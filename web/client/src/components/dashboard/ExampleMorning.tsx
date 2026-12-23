import React from 'react';
import { Check, CheckCircle2, TriangleAlert } from 'lucide-react';

const FILES: Array<[string, number, number, string, 'fixed' | 'needs_you']> = [
  ['invoices.ts', 0, 21, 'Remove unused imports', 'fixed'],
  ['session.ts', 22, 25, 'Use optional chaining', 'fixed'],
  ['ledger.ts', 48, 27, 'Tests failed on both attempts', 'needs_you'],
  ['webhooks.ts', 76, 24, 'Remove a value that is never read', 'fixed'],
];

/** Shows a new user what they are setting up for. Clearly marked as an example, and not interactive. */
export const ExampleMorning: React.FC = () => (
  <section className="w mt-5 mb-8" aria-labelledby="example">
    <div className="w-head">
      <h2 id="example">What you’ll wake up to</h2>
      <span className="chip">Example</span>
    </div>
    <div className="mt-4 grid gap-5 lg:grid-cols-[1.6fr_1fr]" role="img" aria-label="Example night: three files fixed, one needs a decision, and a pull request ready to review">
      <div className="log" style={{ marginTop: 0 }}>
        <div className="log-strip">
          <p>11 PM to 5 AM</p>
          <div className="log-track">
            {FILES.map(([name, left, width, , kind], i) => <a key={name} style={{ left: `${left}%`, width: `${width}%`, background: kind === 'fixed' ? 'var(--color-fill)' : 'var(--color-coral)', '--n': i } as React.CSSProperties} />)}
          </div>
        </div>
        <ul className="log-rows">
          {FILES.map(([name, , , what, kind]) => (
            <li key={name}>
              <a data-kind={kind}>
                <span className="log-mark">{kind === 'fixed' ? <Check /> : <TriangleAlert />}</span>
                <span className="log-what"><strong>{name}</strong><small>{what}</small></span>
              </a>
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-3xl bg-raise p-5">
        <p className="font-medium">session.ts</p>
        <p className="text-sm text-mute">Use optional chaining</p>
        <pre className="mt-3 overflow-hidden rounded-xl bg-panel p-3 font-code text-xs leading-6"><span className="text-bad">- if (user &amp;&amp; user.id)</span>{'\n'}<span className="text-good">+ if (user?.id)</span></pre>
        <p className="mt-3 flex items-center gap-2 text-sm text-good"><CheckCircle2 className="h-4 w-4" />Tests passed. You decide whether to merge.</p>
      </div>
    </div>
  </section>
);
