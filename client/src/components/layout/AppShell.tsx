import React, { useEffect, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  Bell,
  ChevronDown,
  LogOut,
  Menu,
  ShieldCheck,
  Terminal,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { GlobalStatus } from '@vigilante/shared';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';

interface AppShellProps {
  children: React.ReactNode;
}

const STATUS_META: Record<GlobalStatus, { label: string; dot: string; border: string }> = {
  idle: { label: 'Idle', dot: '#8F703B', border: '#3F3421' },
  running: { label: 'Running', dot: '#F5A642', border: '#D4A24C' },
  paused: { label: 'Paused', dot: '#9A968E', border: '#3F3421' },
  needs_you: { label: 'Needs you', dot: '#E05A5A', border: '#E05A5A' },
};

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const { user, globalStatus, unreadNotifications, refreshSession, logout, logoutAll } =
    useAuth();
  const navigate = useNavigate();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [notifList, setNotifList] = useState<
    Array<{ id: string; title: string; body: string; readAt: string | null; createdAt: string }>
  >([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setNotifOpen(false);
        setAccountOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openNotifications = async () => {
    const next = !notifOpen;
    setNotifOpen(next);
    setAccountOpen(false);
    if (next && user) {
      try {
        const res = await apiRequest<{
          notifications: Array<{
            id: string;
            title: string;
            body: string;
            readAt: string | null;
            createdAt: string;
          }>;
        }>('/api/notifications');
        setNotifList(res.notifications);
      } catch {
        setNotifList([]);
      }
    }
  };

  const markAllRead = async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST', body: '{}' });
    setNotifList((prev) => prev.map((n) => ({ ...n, readAt: new Date().toISOString() })));
    await refreshSession();
  };

  const handleDeleteAccount = async () => {
    const confirmed = window.confirm(
      'Permanently delete your Vigilante account and all repositories, keys, shifts, and reports?',
    );
    if (!confirmed) return;
    await apiRequest('/api/auth/account', { method: 'DELETE' });
    await refreshSession();
    navigate('/');
  };

  const statusMeta = STATUS_META[globalStatus];

  const signedInLinks = [
    { to: '/dashboard', label: 'Dashboard' },
    { to: '/repositories', label: 'Repositories' },
    { to: '/night-shifts', label: 'Night shifts' },
    { to: '/pull-requests', label: 'Pull requests' },
    { to: '/reports', label: 'Reports' },
    { to: '/settings', label: 'Settings' },
    { to: '/developer-mode', label: 'Developer mode' },
  ];

  return (
    <div className="relative z-10 flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:bg-[#D4A24C] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-[#000000]"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 border-b border-[#22201C] bg-[#000000]/88 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          {/* Brand Logo */}
          <Link
            to={user ? '/dashboard' : '/'}
            className="flex items-center gap-3 focus-visible:outline-[#FFD07B]"
          >
            <img
              src="/assets/vigilante-logo.png"
              alt="Vigilante"
              className="h-9 w-16 rounded-sm object-cover object-center border border-[#3F3421]/60"
            />
            <div className="hidden sm:block">
              <span className="font-display gold-gradient-text block text-sm font-bold tracking-[0.22em]">
                VIGILANTE
              </span>
              <span className="block text-[9px] font-mono-tabular uppercase tracking-[0.24em] text-[#8F703B]">
                Overnight Debugging Agent
              </span>
            </div>
          </Link>

          {/* Desktop Navigation */}
          {!user ? (
            <nav aria-label="Primary navigation" className="hidden items-center gap-6 md:flex">
              <Link to="/" className="text-xs uppercase tracking-[0.14em] text-[#9A968E] hover:text-[#FFD07B]">
                Home
              </Link>
              <a href="/#how-it-works" className="text-xs uppercase tracking-[0.14em] text-[#9A968E] hover:text-[#FFD07B]">
                How it works
              </a>
              <a href="/#features" className="text-xs uppercase tracking-[0.14em] text-[#9A968E] hover:text-[#FFD07B]">
                Features
              </a>
              <a href="/#faq" className="text-xs uppercase tracking-[0.14em] text-[#9A968E] hover:text-[#FFD07B]">
                FAQ
              </a>
              <Link to="/login" className="text-xs uppercase tracking-[0.14em] text-[#F5F2EB] hover:text-[#FFD07B]">
                Log in
              </Link>
              <Link
                to="/signup"
                className="chamfer-sm gold-btn px-4 py-2 text-xs uppercase tracking-[0.14em]"
              >
                Get started
              </Link>
            </nav>
          ) : (
            <nav aria-label="Workspace navigation" className="hidden items-center gap-1 lg:flex">
              {signedInLinks.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `px-3 py-1.5 text-xs uppercase tracking-[0.12em] transition-colors ${
                      isActive
                        ? 'border-b-2 border-[#D4A24C] text-[#FFD07B]'
                        : 'text-[#9A968E] hover:text-[#F5F2EB]'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
          )}

          {/* Right Controls: Status Pill, Notifications Bell, Account Menu (signed in) or Mobile Menu */}
          <div className="flex items-center gap-2 sm:gap-3">
            {user && (
              <>
                {/* Global Status Pill */}
                <Link
                  to="/night-shifts"
                  aria-label={`Agent status: ${statusMeta.label}`}
                  className="flex items-center gap-2 border bg-[#09090B] px-2.5 py-1 text-[11px] font-mono-tabular uppercase tracking-[0.14em] text-[#F5F2EB]"
                  style={{ borderColor: statusMeta.border }}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: statusMeta.dot }}
                  />
                  <span className="hidden sm:inline">{statusMeta.label}</span>
                </Link>

                {/* Notifications Bell */}
                <div className="relative">
                  <button
                    type="button"
                    aria-label="Notifications"
                    aria-expanded={notifOpen}
                    onClick={openNotifications}
                    className="relative flex h-9 w-9 items-center justify-center border border-[#22201C] bg-[#09090B] text-[#F5F2EB] hover:border-[#3F3421]"
                  >
                    <Bell className="h-4 w-4 text-[#D4A24C]" />
                    {unreadNotifications > 0 && (
                      <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center bg-[#F5A642] px-1 font-mono-tabular text-[10px] font-bold text-[#000000]">
                        {unreadNotifications}
                      </span>
                    )}
                  </button>

                  {notifOpen && (
                    <div
                      role="region"
                      aria-label="Notifications feed"
                      className="hud-panel chamfer-sm absolute right-0 mt-2 w-80 p-3 shadow-2xl"
                    >
                      <div className="flex items-center justify-between border-b border-[#22201C] pb-2">
                        <span className="font-mono-tabular text-[11px] uppercase tracking-[0.16em] text-[#8F703B]">
                          Notifications
                        </span>
                        {notifList.length > 0 && (
                          <button
                            type="button"
                            onClick={markAllRead}
                            className="text-[11px] text-[#D4A24C] hover:text-[#FFD07B]"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="mt-2 max-h-72 space-y-2 overflow-y-auto">
                        {notifList.length === 0 ? (
                          <p className="py-4 text-center text-xs text-[#9A968E]">
                            No notifications yet.
                          </p>
                        ) : (
                          notifList.map((n) => (
                            <div
                              key={n.id}
                              className={`border p-2.5 text-xs ${
                                n.readAt
                                  ? 'border-[#22201C] bg-[#09090B]/60 text-[#9A968E]'
                                  : 'border-[#3F3421] bg-[#111113] text-[#F5F2EB]'
                              }`}
                            >
                              <div className="font-semibold">{n.title}</div>
                              <p className="mt-0.5 text-[11px] text-[#9A968E]">{n.body}</p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Account Menu */}
                <div className="relative">
                  <button
                    type="button"
                    aria-expanded={accountOpen}
                    onClick={() => {
                      setAccountOpen((v) => !v);
                      setNotifOpen(false);
                    }}
                    className="flex items-center gap-2 border border-[#22201C] bg-[#09090B] px-2.5 py-1.5 text-xs text-[#F5F2EB] hover:border-[#3F3421]"
                  >
                    <UserIcon className="h-3.5 w-3.5 text-[#D4A24C]" />
                    <span className="hidden max-w-[120px] truncate sm:inline">
                      {user.githubUsername ? `@${user.githubUsername}` : user.displayName}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 text-[#8F703B]" />
                  </button>

                  {accountOpen && (
                    <div className="hud-panel chamfer-sm absolute right-0 mt-2 w-60 p-2">
                      <div className="border-b border-[#22201C] px-2.5 py-2 text-xs">
                        <div className="font-semibold text-[#F5F2EB]">{user.displayName}</div>
                        <div className="truncate font-mono-tabular text-[11px] text-[#9A968E]">
                          {user.email || `@${user.githubUsername}`}
                        </div>
                      </div>
                      <div className="mt-1 space-y-1">
                        <Link
                          to="/help"
                          onClick={() => setAccountOpen(false)}
                          className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-[#F5F2EB] hover:bg-[#111113]"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-[#D4A24C]" /> Help & Tour
                        </Link>
                        <Link
                          to="/settings"
                          onClick={() => setAccountOpen(false)}
                          className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-[#F5F2EB] hover:bg-[#111113]"
                        >
                          <Terminal className="h-3.5 w-3.5 text-[#D4A24C]" /> Account & Password
                        </Link>
                        <button
                          type="button"
                          onClick={async () => {
                            setAccountOpen(false);
                            await logout();
                            navigate('/');
                          }}
                          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[#F5F2EB] hover:bg-[#111113]"
                        >
                          <LogOut className="h-3.5 w-3.5 text-[#8F703B]" /> Log out
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setAccountOpen(false);
                            await logoutAll();
                            navigate('/');
                          }}
                          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[#9A968E] hover:bg-[#111113] hover:text-[#F5F2EB]"
                        >
                          <LogOut className="h-3.5 w-3.5 text-[#8F703B]" /> Log out of all devices
                        </button>
                        <button
                          type="button"
                          onClick={handleDeleteAccount}
                          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[#E05A5A] hover:bg-[#E05A5A]/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete account & data
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Mobile Hamburger */}
            <button
              type="button"
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen((v) => !v)}
              className="flex h-9 w-9 items-center justify-center border border-[#22201C] bg-[#09090B] text-[#F5F2EB] lg:hidden"
            >
              {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="border-t border-[#22201C] bg-[#09090B] px-4 py-4 lg:hidden">
            {!user ? (
              <div className="flex flex-col gap-3">
                <Link to="/" onClick={() => setMobileOpen(false)} className="text-xs uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Home
                </Link>
                <a href="/#how-it-works" onClick={() => setMobileOpen(false)} className="text-xs uppercase tracking-[0.14em] text-[#9A968E]">
                  How it works
                </a>
                <a href="/#features" onClick={() => setMobileOpen(false)} className="text-xs uppercase tracking-[0.14em] text-[#9A968E]">
                  Features
                </a>
                <a href="/#faq" onClick={() => setMobileOpen(false)} className="text-xs uppercase tracking-[0.14em] text-[#9A968E]">
                  FAQ
                </a>
                <Link to="/login" onClick={() => setMobileOpen(false)} className="text-xs uppercase tracking-[0.14em] text-[#F5F2EB]">
                  Log in
                </Link>
                <Link
                  to="/signup"
                  onClick={() => setMobileOpen(false)}
                  className="chamfer-sm gold-btn px-4 py-2 text-center text-xs uppercase tracking-[0.14em]"
                >
                  Get started
                </Link>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {signedInLinks.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      `py-1.5 text-xs uppercase tracking-[0.14em] ${
                        isActive ? 'text-[#FFD07B]' : 'text-[#9A968E]'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        )}
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
    </div>
  );
};
