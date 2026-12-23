import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Database,
  FileText,
  GitPullRequest,
  MonitorSmartphone,
  Radar,
  Server,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { useNightFeed } from '../../lib/NightFeed';
import { ago, clock, isActive, plural, statusLabel } from '../../lib/nightShift';
import '../../styles/workflow.css';

/** How a node is doing right now. */
type Tone = 'live' | 'ok' | 'idle' | 'warn' | 'off';

interface FlowNode {
  id: string;
  x: number;
  y: number;
  icon: LucideIcon;
  kind: string;
  title: string;
  line: string;
  tone: Tone;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
}

const W = 1600;
const H = 420;
const NODE_W = 204;
const NODE_H = 84;
const ONLINE_MS = 90_000;
const TONE_LABEL: Record<Tone, string> = { live: 'Working', ok: 'Ready', idle: 'Waiting', warn: 'Needs you', off: 'Offline' };

const EDGES: FlowEdge[] = [
  { from: 'you', to: 'web', label: 'keys' },
  { from: 'web', to: 'db' },
  { from: 'db', to: 'control', label: 'plan' },
  { from: 'db', to: 'worker0', label: 'claim' },
  { from: 'db', to: 'worker1', label: 'claim' },
  { from: 'worker0', to: 'github', label: 'push, PR' },
  { from: 'worker1', to: 'github' },
  { from: 'worker0', to: 'sonar' },
  { from: 'worker1', to: 'sonar', label: 'verify' },
  { from: 'github', to: 'brief' },
  { from: 'sonar', to: 'brief' },
];

function edgePath(a: FlowNode, b: FlowNode): string {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  const bend = Math.max(60, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/**
 * The system as a fixed node graph: you, the web app, the queue, control, the workers (Omega with
 * Tirion), GitHub, SonarQube and the morning briefing, each with what it is doing now. It cannot be
 * moved or edited. While a night runs, work travels along the connectors and working nodes glow.
 */
export const WorkflowMap: React.FC = () => {
  const { data, live, now } = useNightFeed();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [k, setK] = useState(0.8);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const fit = () => setK(Math.min(1, el.clientWidth / W));
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shift = data?.shifts[0] ?? null;
  const running = Boolean(shift && isActive(shift));
  const counts = shift?.taskCounts;
  // The server sends the newest event first.
  const events = data?.latestDetail?.events ?? [];
  const latestStep = running ? events[0] : undefined;

  const nodes = useMemo<FlowNode[]>(() => {
    const workers = [...(data?.workers ?? [])].sort((a, b) => a.slotName.localeCompare(b.slotName));
    const prs = (data?.prs ?? []).filter((p) => !shift || p.shiftId === shift.id);
    const passed = events.filter((e) => e.eventType === 'verification').length;
    const failed = events.filter((e) => e.eventType === 'rejection').length;
    const inFlight = (counts?.fixing ?? 0) + (counts?.verifying ?? 0);
    const worker = (i: number, y: number): FlowNode => {
      const w = workers[i];
      const up = w ? now - new Date(w.lastHeartbeatAt).getTime() < ONLINE_MS : false;
      const busy = up && running && Boolean(w?.currentTaskId);
      // A standby worker records "standby" when it holds back and "failover" when it takes over.
      const role = w ? events.find((e) => e.title.startsWith(`Standby (${w.slotName})`) || e.title.startsWith(`Failover (${w.slotName})`)) : undefined;
      const standby = up && !busy && running && Boolean(role?.title.startsWith("Standby"));
      return {
        id: `worker${i}`,
        x: 860,
        y,
        icon: Bot,
        kind: 'Worker server',
        title: w ? w.slotName : `Worker ${String.fromCharCode(65 + i)}`,
        line: !w ? 'Not seen yet' : busy ? 'Fixing with Tirion' : standby ? 'Standby, takes over if needed' : up ? 'Online, waiting for work' : `Last seen ${ago(w.lastHeartbeatAt, now)}`,
        tone: !w ? 'off' : busy ? 'live' : standby ? 'idle' : up ? 'ok' : 'off',
      };
    };
    return [
      {
        id: 'you', x: 20, y: 168, icon: MonitorSmartphone, kind: 'You', title: 'Dashboard',
        line: live === 'live' ? 'Watching live' : live === 'reconnecting' ? 'Reconnecting…' : 'Connected',
        tone: live === 'reconnecting' ? 'warn' : live === 'live' ? 'live' : 'ok',
      },
      {
        id: 'web', x: 300, y: 168, icon: Server, kind: 'Control server', title: 'Web app',
        line: running ? 'Mirroring the night' : 'Keys encrypted, ready', tone: running ? 'live' : 'ok',
      },
      {
        id: 'db', x: 580, y: 168, icon: Database, kind: 'Control server', title: 'PostgreSQL',
        line: counts ? `${counts.queued} queued, ${inFlight} in flight` : 'Empty queue',
        tone: inFlight > 0 ? 'live' : counts?.queued ? 'ok' : 'idle',
      },
      {
        id: 'control', x: 860, y: 18, icon: Radar, kind: 'Control server', title: 'Control',
        line: shift ? `${statusLabel(shift.status)}${running ? `, ends ${clock(shift.endsAt)}` : ''}` : 'No night yet',
        tone: running ? 'live' : shift ? 'ok' : 'idle',
      },
      worker(0, 168),
      worker(1, 318),
      {
        id: 'github', x: 1130, y: 93, icon: GitPullRequest, kind: 'GitHub', title: 'Your fork',
        line: prs.length ? plural(prs.length, 'pull request') : 'No pull requests yet', tone: prs.length ? 'ok' : 'idle',
      },
      {
        id: 'sonar', x: 1130, y: 243, icon: ShieldCheck, kind: 'SonarQube Cloud', title: 'Quality gate',
        line: passed || failed ? `${passed} passed, ${failed} failed` : 'Waiting for a scan',
        tone: failed && !passed ? 'warn' : passed ? 'ok' : 'idle',
      },
      {
        id: 'brief', x: 1390, y: 168, icon: FileText, kind: 'Morning', title: 'Morning briefing',
        line: shift?.completedAt ? `Ready, ${clock(shift.completedAt)}` : running ? 'Written when the night ends' : 'After your first night',
        tone: shift?.completedAt ? 'ok' : 'idle',
      },
    ];
  }, [counts, data?.prs, data?.workers, events, live, now, running, shift]);

  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

  return (
    <section className="w wf-card" aria-labelledby="w-flow">
      <div className="w-head">
        <div>
          <h2 id="w-flow">How tonight flows</h2>
          <p className="w-note">
            {latestStep ? `${clock(latestStep.createdAt)}, ${latestStep.title}` : running ? 'Night running on the servers' : 'Runs on the servers, even with this page closed'}
          </p>
        </div>
        <span className="wf-status" data-on={running || undefined}>
          <i aria-hidden="true" />
          {running ? 'Working' : 'Idle'}
        </span>
      </div>

      <div ref={boxRef} className="wf-canvas" data-running={running || undefined} style={{ height: H * k }} role="img" aria-label={nodes.map((n) => `${n.title}: ${n.line}`).join('. ')}>
        <div className="wf-world" style={{ transform: `translateX(${Math.max(0, ((boxRef.current?.clientWidth ?? W * k) - W * k) / 2)}px) scale(${k})`, width: W, height: H }}>
          <svg className="wf-edges" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
            {EDGES.map((e, i) => {
              const a = byId[e.from];
              const b = byId[e.to];
              const d = edgePath(a, b);
              const flowing = running && a.tone !== 'off' && b.tone !== 'off';
              return (
                <g key={`${e.from}-${e.to}`}>
                  <path d={d} className="wf-edge" />
                  <path d={d} className={flowing ? 'wf-edge-flow' : 'wf-edge-idle'} />
                  {flowing &&
                    [0, 1].map((j) => (
                      <circle key={j} r={4.5} className="wf-packet">
                        <animateMotion dur="2.4s" begin={`${(i * 0.37 + j * 1.2) % 2.4}s`} repeatCount="indefinite" path={d} />
                      </circle>
                    ))}
                  {e.label && (
                    <text x={(a.x + NODE_W + b.x) / 2} y={(a.y + b.y) / 2 + NODE_H / 2 - 8} className="wf-edge-label" textAnchor="middle">
                      {e.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {nodes.map((n) => {
            const Icon = n.icon;
            return (
              <div key={n.id} className="wf-node" data-tone={n.tone} title={`${TONE_LABEL[n.tone]}: ${n.line}`} style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}>
                <span className="wf-port wf-port-in" aria-hidden="true" />
                <span className="wf-icon" aria-hidden="true"><Icon strokeWidth={1.75} /></span>
                <span className="wf-text">
                  <small>{n.kind}</small>
                  <strong>{n.title}</strong>
                  <em>{n.line}</em>
                </span>
                <span className="wf-dot" aria-hidden="true" />
                <span className="wf-port wf-port-out" aria-hidden="true" />
              </div>
            );
          })}
        </div>
        <div className="wf-legend" aria-hidden="true">
          {(['live', 'ok', 'idle', 'warn', 'off'] as Tone[]).map((t) => (
            <span key={t} data-tone={t}><i />{TONE_LABEL[t]}</span>
          ))}
        </div>
      </div>
    </section>
  );
};
