import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StopSafely } from '../components/dashboard/StopSafely';
import { ExampleMorning } from '../components/dashboard/ExampleMorning';
import { StatePanel } from '../components/ui/StatePanel';
import { PageHead } from '../components/layout/PageHead';
import { NightLog } from '../components/dashboard/NightLog';
import { WorkflowMap } from '../components/dashboard/WorkflowMap';
import { WorkerFace } from '../components/brand/WorkerFace';
import { LimitsCard, NightsCard, WaitingCard, WeekTiles } from '../components/dashboard/Overview';
import { PassRateCard, PullRequestCard, SpendCard } from '../components/dashboard/Widgets';
import { Wave } from '../components/ui/Motion';
import { useAuth } from '../context/AuthContext';
import { allBlocked, clock, duration, fileName, greeting, headline, isActive, nightSpan, shortDate, type ShiftSummary, type ShiftTask } from '../lib/nightShift';
import { useNightDetail, useNightFeed } from '../lib/NightFeed';
import '../styles/dashboard.css';

const FirstNight: React.FC<{ repoCount: number; prescanStatus: string | null }> = ({ repoCount, prescanStatus }) => {
  const scanned = prescanStatus !== null && prescanStatus !== 'failed';
  const steps = [
    { title: 'Connect a repository', body: 'You’ll need access to a GitHub repository, a SonarQube Cloud token, and an API key from OpenAI, Anthropic or Google.', done: repoCount > 0, to: '/setup', action: 'Open setup' },
    {
      title: 'Run a pre-scan',
      body: prescanStatus === 'failed' ? 'The last pre-scan failed. Open it to see what to fix.' : 'Check your tests and access, and count the issues that are safe to fix.',
      done: scanned,
      to: '/prescan',
      action: 'Run pre-scan',
    },
    { title: 'Start the shift', body: 'Set a time limit and a budget, then close your laptop. A dry run changes nothing, if you’d like to try one first.', done: false, to: '/night-shifts/new', action: 'Start night shift' },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <>
    <ol className="first">
      {steps.map((s, i) => (
        <li key={s.title} data-state={s.done ? 'done' : i === next ? 'next' : 'later'}>
          <span className="n" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
          <strong>{s.title}{s.done && <span className="sr-only"> (done)</span>}</strong>
          <p>{s.body}</p>
          {i === next && <Link to={s.to} className="btn btn-primary">{s.action}</Link>}
        </li>
      ))}
    </ol>
    <ExampleMorning />
    </>
  );
};

function nightSentence(shift: ShiftSummary, tasks: ShiftTask[], now: number): string {
  if (isActive(shift)) {
    if (shift.status === 'pausing') return 'Finishing the current step, then stopping. Nothing already fixed is lost.';
    return `${duration(Date.parse(shift.endsAt) - now)} left. It’s safe to close this tab.`;
  }
  if (shift.status === 'failed') return shift.errorSummary ? `Stopped early: ${shift.errorSummary}` : 'This shift stopped early.';
  const spare = Date.parse(shift.endsAt) - nightSpan(shift).end;
  const retried = tasks.filter((t) => t.status === 'done' && t.attemptCount > 1).length;
  const extra = retried ? `, with ${retried} fixed on the second try` : '';
  return spare > 60_000 ? `Finished ${duration(spare)} early${extra}.` : `Used the full window${extra}.`;
}

export const DashboardPage: React.FC = () => {
  const { data, error, stale, live, now, reload } = useNightFeed();
  const { user } = useAuth();
  const [pickedId, setPickedId] = useState<string | null>(null);

  const latest = data?.shifts[0] ?? null;
  const shown = data?.shifts.find((s) => s.id === pickedId) ?? latest;
  const isLatest = shown?.id === latest?.id;
  const pickedNight = useNightDetail(isLatest ? null : shown?.id ?? null);
  const tasks = (isLatest ? data?.latestDetail?.tasks : pickedNight?.detail?.tasks) ?? [];
  const readyPrs = data?.prs.filter((p) => p.status === 'ready') ?? [];
  const title = data ? headline({ latest, readyPrs: readyPrs.length, needsYou: allBlocked(data.shifts).length, repoCount: data.repoCount }) : null;

  // The tab title carries the answer too, so a background tab is still useful.
  useEffect(() => {
    if (!title) return undefined;
    const previous = document.title;
    document.title = `${title} | Vigilante`;
    return () => {
      document.title = previous;
    };
  }, [title]);

  if (!data) {
    return (
      <div className="page">
        <PageHead><div><h1 className="page-title">Dashboard</h1></div></PageHead>
        <StatePanel loading={!error} error={error} onRetry={reload} loadingLabel="Loading last night" />
      </div>
    );
  }

  const active = latest ? isActive(latest) : false;
  const working = data.latestDetail?.tasks.find((t) => t.status === 'fixing' || t.status === 'verifying');
  const name = user?.displayName.split(' ')[0];

  return (
    <div>
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>{latest && name ? `${greeting(now)}, ${name}` : title}</Wave></h1>
          {latest && (
            <p className="sub">
              {title}.
              {active && live !== 'off' && <span className="live ml-3" data-state={live}>{live === 'live' ? 'Live' : 'Reconnecting'}</span>}
            </p>
          )}
        </div>
        {latest && (active ? <StopSafely shift={latest} /> : <Link to="/night-shifts/new" className={`btn ${readyPrs.length ? 'btn-quiet' : 'btn-primary'}`}>Start night shift</Link>)}
      </PageHead>

      {stale && (
        <p role="status" className="notice">Couldn’t refresh, so this may be out of date.<button type="button" onClick={() => void reload()}>Try again</button></p>
      )}
      {!isLatest && pickedNight?.error && <p role="alert" className="notice">{pickedNight.error}</p>}

      <WorkflowMap />

      {!latest || !shown ? (
        <FirstNight repoCount={data.repoCount} prescanStatus={data.prescanStatus} />
      ) : (
        <div className="bento">
          <WaitingCard shifts={data.shifts} readyPrs={readyPrs} active={active} />
          <WeekTiles shifts={data.shifts} now={now} />
          <NightsCard shifts={data.shifts} selectedId={shown.id} onSelect={setPickedId} />

          <div className="w-side">
          <LimitsCard shift={shown} now={now}>
            <div className="who">
              {active && isLatest ? (
                <>
                  <WorkerFace who={working?.status === 'fixing' ? 'tirion' : 'omega'} />
                  <span aria-live="polite">
                    <strong>{working ? (working.status === 'verifying' ? `Omega is checking ${fileName(working.filePath)}` : `Tirion is fixing ${fileName(working.filePath)}`) : 'Omega is choosing the next file'}</strong>
                    <small>{nightSentence(shown, tasks, now)}</small>
                  </span>
                </>
              ) : (
                <>
                  <span className="flex -space-x-3"><WorkerFace who="omega" /><WorkerFace who="tirion" /></span>
                  <span><strong>{nightSentence(shown, tasks, now)}</strong><small>Tirion fixed, Omega checked</small></span>
                </>
              )}
            </div>
          </LimitsCard>
          <SpendCard shifts={data.shifts} />
          </div>

          <section className="w w-night" aria-labelledby="w-night">
            <div className="w-head flex-wrap">
              <div>
                <h2 id="w-night">{isLatest ? (active ? 'Tonight, file by file' : 'Latest night, file by file') : `${shortDate(shown.startedAt)}, file by file`}</h2>
                <p className="w-note">{shown.repoFullName}, {shortDate(shown.startedAt)} at {clock(shown.startedAt)}{shown.isDryRun && ' (dry run)'}</p>
              </div>
              <div className="flex gap-2">
                {!isLatest && <button type="button" className="chip" onClick={() => setPickedId(null)}>Back to latest</button>}
                <Link to={`/night-shifts/${shown.id}`} className="chip">Open night</Link>
              </div>
            </div>
            <NightLog key={shown.id} shift={shown} tasks={tasks} now={now} />
          </section>

          <PassRateCard shifts={data.shifts} />
          <PullRequestCard prs={data.prs} />
        </div>
      )}
    </div>
  );
};
