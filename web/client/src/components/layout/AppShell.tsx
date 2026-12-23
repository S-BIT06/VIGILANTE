import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  CircleHelp,
  FileText,
  FolderGit2,
  GitPullRequest,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  MoonStar,
  ScanSearch,
  Search,
  Settings2,
  Sun,
  Terminal,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';
import { useNightFeed } from '../../lib/NightFeed';
import { ago, allBlocked, duration, isActive, moonPhase, nightSpan, shortDate } from '../../lib/nightShift';
import { Wordmark } from '../brand/OwlMark';
import { Dissolve, Dock, SlideNav } from '../ui/Motion';
import { switchTheme, useTheme } from '../../lib/theme';
import { Intro, introPlayed, shouldPlayIntro } from './Intro';
import { MoonCard, MoonRing } from './MoonCard';
import { PageHeadSlot } from './PageHead';
import { QuickFind } from './QuickFind';
import '../../styles/shell.css';
import '../../styles/motion.css';

interface NotificationItem {
  id: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

const SIGNED_OUT_PATHS = ['/login', '/signup', '/forgot-password', '/reset-password', '/verify-email'];

const NAV: Array<{ to: string; label: string; icon: LucideIcon; also?: string[] }> = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutGrid },
  { to: '/night-shifts', label: 'Night shifts', icon: MoonStar },
  { to: '/pull-requests', label: 'Pull requests', icon: GitPullRequest },
  { to: '/reports', label: 'Morning brief', icon: FileText },
  { to: '/repositories', label: 'Repositories', icon: FolderGit2, also: ['/setup', '/prescan'] },
  { to: '/developer-mode', label: 'Developer mode', icon: Terminal },
  { to: '/settings', label: 'Settings', icon: Settings2 },
  { to: '/help', label: 'Help', icon: CircleHelp },
];

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const { pathname } = useLocation();
  if (!user || SIGNED_OUT_PATHS.includes(pathname)) return <SignedOutFrame>{children}</SignedOutFrame>;
  return <SignedInFrame>{children}</SignedInFrame>;
};

const SignedOutFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="auth">
    <div className="auth-frame">
      <aside className="auth-side">
        <Link to="/login" className="wordmark" style={{ padding: 0 }}>
          <Wordmark />
        </Link>
        {/* A quarter moon, two thirds of the way through the night. */}
        <MoonRing phase={0.2} progress={0.66} />
        <div>
          <h2>Close the laptop. Wake up to pull requests.</h2>
          <p>Vigilante fixes small code issues overnight, tests each one, and leaves the merging to you.</p>
        </div>
      </aside>
      <main id="main-content" tabIndex={-1} className="auth-main outline-none">
        <Link to="/login" className="wordmark">
          <Wordmark />
        </Link>
        {children}
      </main>
    </div>
  </div>
);

const DAILY = ['/dashboard', '/night-shifts', '/pull-requests', '/reports', '/repositories'];
const TOOLS: Array<{ to: string; label: string; icon: LucideIcon }> = [
  { to: '/night-shifts/new', label: 'Start night shift', icon: MoonStar },
  { to: '/prescan', label: 'Pre-scan', icon: ScanSearch },
  { to: '/developer-mode', label: 'Developer mode', icon: Terminal },
  { to: '/settings', label: 'Settings', icon: Settings2 },
];

/** Tonight's moon, small: the ring fills as the shift runs. */
const RailMoon: React.FC = () => {
  const { data, now } = useNightFeed();
  const shift = data?.shifts[0];
  if (!shift) return null;
  const active = isActive(shift);
  const { start, end } = nightSpan(shift);
  const label = active ? `On shift, ${duration(end - now)} left` : `Latest shift, ${shortDate(shift.startedAt)}`;
  return (
      <Link to={`/night-shifts/${shift.id}`} aria-label={label} data-tip={label}><MoonRing phase={moonPhase(active ? now : end)} progress={active ? Math.min(1, Math.max(0, (now - start) / (end - start))) : 1} /></Link>
  );
};

const SignedInFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, unreadNotifications, refreshSession, logout, logoutAll } = useAuth();
  const { data } = useNightFeed();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const theme = useTheme();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pop, setPop] = useState<'bell' | 'me' | null>(null);
  const [finding, setFinding] = useState(false);
  const [notes, setNotes] = useState<NotificationItem[] | null>(null);
  const toolsRef = useRef<HTMLDivElement | null>(null);
  const [intro, setIntro] = useState(shouldPlayIntro);
  useEffect(() => {
    if (!intro) return undefined;
    introPlayed();
    const timer = window.setTimeout(() => setIntro(false), 4800);
    return () => window.clearTimeout(timer);
  }, [intro]);

  useEffect(() => {
    setMenuOpen(false);
    setPop(null);
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinding(true);
      } else if (e.key === 'Escape') {
        setPop(null);
        setMenuOpen(false);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!toolsRef.current?.contains(e.target as Node)) setPop(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, []);

  // Keyboard users land in the drawer when it opens, and back on its button when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (menuOpen === wasOpen.current) return undefined;
    wasOpen.current = menuOpen;
    // The drawer can't take focus until it has become visible.
    const timer = window.setTimeout(() => {
      document.querySelector<HTMLElement>(menuOpen ? '#side .nav a' : '.only-narrow')?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [menuOpen]);

  const openBell = async () => {
    if (pop === 'bell') {
      setPop(null);
      return;
    }
    setPop('bell');
    try {
      setNotes((await apiRequest<{ notifications: NotificationItem[] }>('/api/notifications')).notifications);
    } catch {
      setNotes([]);
    }
  };
  const markAllRead = async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST', body: '{}' });
    setNotes((prev) => prev?.map((n) => ({ ...n, readAt: new Date().toISOString() })) ?? null);
    await refreshSession();
  };
  const deleteAccount = async () => {
    if (!window.confirm('Permanently delete your Vigilante account and all repositories, keys, shifts, and reports?')) return;
    await apiRequest('/api/auth/account', { method: 'DELETE' });
    await refreshSession();
    navigate('/');
  };

  const badges: Record<string, { n: number; tone?: string; label: string }> = {
    '/pull-requests': { n: data?.prs.filter((p) => p.status === 'ready').length ?? 0, label: 'ready to review' },
    '/night-shifts': { n: data ? allBlocked(data.shifts).length : 0, tone: 'coral', label: 'need you' },
  };
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const name = user!.displayName;
  const logOut = async () => {
    await logout();
    navigate('/');
  };
  const tab = (to: string) => under(to) && pathname !== '/night-shifts/new' ? true : to === '/repositories' && pathname === '/setup';

  return (
    <div className="shell" data-intro={intro || undefined}>
      {intro && <Intro />}
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 btn btn-primary">
        Skip to main content
      </a>

      <aside className="side" data-open={menuOpen} id="side">
        <Link to="/dashboard" className="wordmark" aria-label="Vigilante, dashboard">
          <Wordmark />
        </Link>
        <nav className="nav" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, also }) => {
            const badge = badges[to];
            return (
              <Link key={to} to={to} aria-current={[to, ...(also ?? [])].some(under) ? 'page' : undefined}>
                <Icon aria-hidden="true" strokeWidth={1.75} />
                {label}
                {badge?.n > 0 && (
                  <b data-tone={badge.tone}>
                    {badge.n}
                    <span className="sr-only"> {badge.label}</span>
                  </b>
                )}
              </Link>
            );
          })}
        </nav>
        {/* The brief has its own, larger moon. */}
        {pathname !== '/reports' && <MoonCard />}
      </aside>
      {menuOpen && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 min-[1100px]:hidden" onClick={() => setMenuOpen(false)} />}

      <div className="shell-main">
        <header className="top">
          <button type="button" className="icon-btn only-narrow" aria-label="Open menu" aria-expanded={menuOpen} aria-controls="side" onClick={() => setMenuOpen(true)}>
            <Menu className="h-5 w-5" />
          </button>
          <Link to="/dashboard" className="brand" aria-label="Vigilante, dashboard"><Wordmark /></Link>
          <Dock className="contents" across>
          <SlideNav className="tabs" label="Main" watch={pathname} notch>
            {NAV.filter((n) => DAILY.includes(n.to)).map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} aria-current={tab(to) ? 'page' : undefined}>
                <Icon aria-hidden="true" strokeWidth={1.75} />
                {label}
                {badges[to]?.n > 0 && <b data-tone={badges[to].tone}>{badges[to].n}<span className="sr-only"> {badges[to].label}</span></b>}
              </Link>
            ))}
          </SlideNav>
          </Dock>
          <div className="top-tools" ref={toolsRef}>
            <button type="button" className="icon-btn only-narrow" aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'} onClick={(e) => switchTheme(theme === 'dark' ? 'light' : 'dark', e.currentTarget)}>
              {theme === 'dark' ? <Sun className="h-5 w-5" strokeWidth={1.75} /> : <Moon className="h-5 w-5" strokeWidth={1.75} />}
            </button>
            <button type="button" className="icon-btn" aria-label="Search" title="Search (Ctrl+K)" onClick={() => setFinding(true)}>
              <Search className="h-5 w-5" strokeWidth={1.75} />
            </button>
            <div className="relative">
              <button
                type="button"
                className={`icon-btn ${unreadNotifications > 0 ? 'dot' : ''}`}
                aria-label={unreadNotifications > 0 ? `Notifications, ${unreadNotifications} unread` : 'Notifications'}
                aria-expanded={pop === 'bell'}
                onClick={openBell}
              >
                <Bell className="h-5 w-5" strokeWidth={1.75} />
              </button>
              {pop === 'bell' && (
                <section className="pop" aria-label="Notifications">
                  <div className="flex items-center justify-between px-3 py-2">
                    <h2 className="font-medium">Notifications</h2>
                    {notes?.some((n) => !n.readAt) && (
                      <button type="button" onClick={markAllRead} className="text-xs text-brand-hi hover:underline">Mark all read</button>
                    )}
                  </div>
                  <div className="max-h-80 overflow-y-auto">
                    {notes === null && <p className="px-3 pb-3 text-sm text-mute">Loading</p>}
                    {notes?.length === 0 && <p className="px-3 pb-3 text-sm text-mute">Nothing new. You’ll hear when a night finishes or needs you.</p>}
                    {notes?.map((n) => (
                      <div key={n.id} className={`rounded-xl px-3 py-2.5 ${n.readAt ? 'text-mute' : 'bg-panel'}`}>
                        <p className="text-sm font-medium">{n.title}</p>
                        <p className="text-xs text-mute">{n.body}</p>
                        <p className="text-xs text-mute">{ago(n.createdAt, Date.now())}</p>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
            <div className="relative">
              <button type="button" className="me" aria-expanded={pop === 'me'} aria-label={`Account, ${name}`} onClick={() => setPop(pop === 'me' ? null : 'me')}>
                {user!.githubAvatarUrl ? (
                  <img src={user!.githubAvatarUrl} alt="" className="me-pic" />
                ) : (
                  <span className="me-pic" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
                )}
                <span className="me-text">
                  <strong>{name}</strong>
                  <small>{user!.githubUsername ? `@${user!.githubUsername}` : user!.email}</small>
                </span>
              </button>
              {pop === 'me' && (
                <div className="pop" style={{ width: '15rem' }}>
                  <Link to="/settings" className="pop-item"><Settings2 aria-hidden="true" />Account settings</Link>
                  <button type="button" className="pop-item" onClick={() => void logOut()}><LogOut aria-hidden="true" />Log out</button>
                  <button type="button" className="pop-item" onClick={async () => { await logoutAll(); navigate('/'); }}><LogOut aria-hidden="true" />Log out of all devices</button>
                  <button type="button" className="pop-item text-bad" onClick={deleteAccount}><Trash2 aria-hidden="true" />Delete account and data</button>
                </div>
              )}
            </div>
          </div>
        </header>
        <div className="body">
          <Dock className="rail">
            <SlideNav as="div" className="rail-group" label="Theme" watch={theme}>
              <button type="button" aria-label="Light theme" data-tip="Light" aria-pressed={theme === 'light'} onClick={(e) => switchTheme('light', e.currentTarget)}><Sun aria-hidden="true" strokeWidth={1.75} /></button>
              <button type="button" aria-label="Dark theme" data-tip="Dark" aria-pressed={theme === 'dark'} onClick={(e) => switchTheme('dark', e.currentTarget)}><Moon aria-hidden="true" strokeWidth={1.75} /></button>
            </SlideNav>
            <SlideNav className="rail-group" label="Tools" watch={pathname} notch>
              <RailMoon />
              {TOOLS.map(({ to, label, icon: Icon }) => <Link key={to} to={to} aria-label={label} data-tip={label} aria-current={pathname === to ? 'page' : undefined}><Icon aria-hidden="true" strokeWidth={1.75} /></Link>)}
            </SlideNav>
            <div className="rail-group">
              <Link to="/help" aria-label="Help" data-tip="Help" aria-current={pathname === '/help' ? 'page' : undefined}><CircleHelp aria-hidden="true" strokeWidth={1.75} /></Link>
              <button type="button" aria-label="Log out" data-tip="Log out" onClick={() => void logOut()}><LogOut aria-hidden="true" strokeWidth={1.75} /></button>
            </div>
          </Dock>
          <Dissolve className="content" on={pathname}>
        <div className="top-slot" ref={setSlot} />
        <PageHeadSlot.Provider value={slot}>
          <main id="main-content" tabIndex={-1} className="outline-none">{children}</main>
        </PageHeadSlot.Provider>
          </Dissolve>
        </div>
      </div>
      <QuickFind open={finding} onClose={() => setFinding(false)} />
    </div>
  );
};
