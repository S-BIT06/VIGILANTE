import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { briefMarkdown, buildBrief, type BriefLine, type BriefSection, type ReportSummary } from '../lib/brief';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { useNightFeed } from '../lib/NightFeed';
import { duration, money, plural, shortDate } from '../lib/nightShift';
import '../styles/brief.css';

interface MorningReportRecord {
  id: string;
  shiftId: string;
  createdAt: string;
  summary: ReportSummary;
}

const Line: React.FC<{ line: BriefLine }> = ({ line }) => (
  <li>
    <Link to={line.to} title={[line.text, line.note].filter(Boolean).join(', ')}>
      {line.code && <code>{line.code}</code>}
      <span>{line.text}</span>
      {line.note && <small>{line.note}</small>}
    </Link>
    {line.pr?.url && <a href={line.pr.url} target="_blank" rel="noreferrer" className="brief-pr">{line.pr.label}</a>}
  </li>
);

const MOST = 8;

const Section: React.FC<{ section: BriefSection }> = ({ section }) => {
  const [all, setAll] = useState(false);
  const { key, title, lines, empty } = section;
  // Every line in a group usually shares its state, so say it once beside the title.
  const shared = lines.length > 1 && key !== 'blocked' && lines.every((l) => l.note === lines[0].note) ? lines[0].note : undefined;
  return (
    <section className="brief-sec" data-key={key} aria-labelledby={`b-${key}`}>
      <h3 id={`b-${key}`}>{title}{key !== 'today' && lines.length > 0 && <b>{lines.length}</b>}{shared && <small>{shared}</small>}</h3>
      {lines.length === 0 ? <p>{empty}</p> : <ul>{(all ? lines : lines.slice(0, MOST)).map((l) => <Line key={l.id} line={shared ? { ...l, note: undefined } : l} />)}</ul>}
      {lines.length > MOST && <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${lines.length - MOST} more`}</button>}
    </section>
  );
};

/** A standup report for one night: outcomes, what's in review, what's stuck, and what to do today. */
export const ReportsPage: React.FC = () => {
  const { data } = useNightFeed();
  const { user } = useAuth();
  const [copied, setCopied] = useState<string | null>(null);
  const [reports, setReports] = useState<MorningReportRecord[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ reports: MorningReportRecord[] }>('/api/reports');
      const at = (r: MorningReportRecord) => Date.parse(r.summary.startedAt ?? r.createdAt);
      setReports([...res.reports].sort((a, b) => at(b) - at(a)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The brief could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const report = reports[index];
  const s = report?.summary;
  const start = s ? Date.parse(s.startedAt ?? report.createdAt) : 0;
  const took = s?.completedAt ? Date.parse(s.completedAt) - start : 0;
  const brief = report && data ? buildBrief({ shiftId: report.shiftId, summary: report.summary, shifts: data.shifts, prs: data.prs }) : null;
  const section = (key: BriefSection['key']) => brief?.sections.find((x) => x.key === key);
  const other = section('other')?.lines ?? [];

  const copy = async () => {
    if (!brief || !s) return;
    try {
      await navigator.clipboard.writeText(briefMarkdown(brief, { name: user?.displayName ?? 'Vigilante', date: shortDate(start), repo: s.repoFullName }));
      setCopied('Copied');
    } catch {
      setCopied('Your browser blocked copying');
    }
    window.setTimeout(() => setCopied(null), 2500);
  };

  return (
    <div className="page">
      <PageHead>
        <h1 className="page-title"><Wave>Morning brief</Wave></h1>
        {report && (
          <div className="brief-nav">
            <button type="button" className="icon-btn" aria-label="Earlier night" disabled={index === reports.length - 1} onClick={() => setIndex(index + 1)}><ChevronLeft className="h-5 w-5" /></button>
            <span aria-live="polite">{shortDate(start)}</span>
            <button type="button" className="icon-btn" aria-label="Later night" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronRight className="h-5 w-5" /></button>
            <button type="button" className="btn btn-quiet" disabled={!brief} onClick={() => void copy()}>
              {copied === 'Copied' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              <span role="status">{copied ?? 'Copy for standup'}</span>
            </button>
          </div>
        )}
      </PageHead>

      <StatePanel
        loading={loading || (!data && !error)}
        error={error}
        onRetry={load}
        empty={reports.length === 0}
        emptyTitle="Your first brief arrives after your first night"
        emptyDescription="It takes a minute to read: what got fixed, and whether anything needs you."
        emptyAction={<Link to="/night-shifts/new" className="btn btn-primary">Start night shift</Link>}
      >
        {report && s && brief && (
          <article className="brief" key={report.id}>
            <header className="brief-hero">
              <div>
                <h2>{s.isDryRun ? `${plural(s.successes.length, 'issue')} could be fixed` : `${s.verifiedFixedOnBranchCount} of ${plural(s.beforeIssueCount, 'issue')} fixed`}</h2>
                <p>{s.repoFullName}. {took > 0 && `${duration(took)}, `}{money(s.totalCostUsd)}.{s.isDryRun && ' Dry run, so nothing changed.'}</p>
              </div>
              <span className="brief-health" data-health={brief.health}>{brief.status}</span>
            </header>
            <div className="brief-cols">
              <div>
                {(section('review')!.lines.length ? (['review', 'done'] as const) : (['done', 'review'] as const)).map((k) => (k === 'review' && s.isDryRun ? null : <Section key={k} section={section(k)!} />))}
              </div>
              <div>
                {!s.isDryRun && <Section section={section('blocked')!} />}
                {section('today') && <Section section={section('today')!} />}
              </div>
            </div>
            <footer className="brief-foot">
              {other.length > 0 && (
                <details className="brief-fold">
                  <summary>{plural(other.length, 'other file')}, skipped or closed<ChevronDown aria-hidden="true" /></summary>
                  <ul>{other.map((l) => <Line key={l.id} line={l} />)}</ul>
                </details>
              )}
              <Link to={`/night-shifts/${report.shiftId}`}>See the whole night</Link>
              <a href={`/api/reports/${report.id}/markdown`}><Download className="h-4 w-4" aria-hidden="true" />Download details</a>
            </footer>
          </article>
        )}
      </StatePanel>
    </div>
  );
};
