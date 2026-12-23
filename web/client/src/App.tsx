import React, { Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NightFeedProvider } from './lib/NightFeed';
import { AppShell } from './components/layout/AppShell';
import { RouteTransition } from './components/layout/RouteTransition';
import { GuidedTourOverlay } from './components/ui/GuidedTourOverlay';
import { DashboardPage } from './pages/DashboardPage';
import { onDemand, preloadPages } from './lib/onDemand';
import { StatePanel } from './components/ui/StatePanel';

// The dashboard comes with the app. Other pages load on demand, and quietly in the background once it is up.
const SignupPage = onDemand(() => import('./pages/SignupPage').then((m) => m.SignupPage));
const LoginPage = onDemand(() => import('./pages/LoginPage').then((m) => m.LoginPage));
const VerifyEmailPage = onDemand(() => import('./pages/AuthFlowPages').then((m) => m.VerifyEmailPage));
const ForgotPasswordPage = onDemand(() => import('./pages/AuthFlowPages').then((m) => m.ForgotPasswordPage));
const ResetPasswordPage = onDemand(() => import('./pages/AuthFlowPages').then((m) => m.ResetPasswordPage));
const SetupAndReposPage = onDemand(() => import('./pages/SetupAndReposPage').then((m) => m.SetupAndReposPage));
const PreScanPage = onDemand(() => import('./pages/PreScanPage').then((m) => m.PreScanPage));
const StartShiftPage = onDemand(() => import('./pages/StartShiftPage').then((m) => m.StartShiftPage));
const LiveNightPage = onDemand(() => import('./pages/LiveNightPage').then((m) => m.LiveNightPage));
const TaskDetailPage = onDemand(() => import('./pages/TaskDetailPage').then((m) => m.TaskDetailPage));
const PullRequestsPage = onDemand(() => import('./pages/PullRequestsPage').then((m) => m.PullRequestsPage));
const ReportsPage = onDemand(() => import('./pages/ReportsPage').then((m) => m.ReportsPage));
const DeveloperModePage = onDemand(() => import('./pages/DeveloperModePage').then((m) => m.DeveloperModePage));
const SettingsPage = onDemand(() => import('./pages/SettingsPage').then((m) => m.SettingsPage));
const HelpPage = onDemand(() => import('./pages/HelpPage').then((m) => m.HelpPage));

const RequireAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="page">
        <StatePanel loading loadingLabel="Checking your session" />
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
};

const AppRoutes: React.FC<{
  onReplayTour: () => void;
}> = ({ onReplayTour }) => {
  return (
    <RouteTransition>
      <Suspense fallback={<div className="page" />}>
      <Routes>
        {/* Landing page is set aside (kept in pages/LandingPage.tsx); the dashboard is home. */}
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <DashboardPage />
            </RequireAuth>
          }
        />
        <Route
          path="/setup"
          element={
            <RequireAuth>
              <SetupAndReposPage mode="setup" />
            </RequireAuth>
          }
        />
        <Route
          path="/repositories"
          element={
            <RequireAuth>
              <SetupAndReposPage mode="repositories" />
            </RequireAuth>
          }
        />
        <Route
          path="/prescan"
          element={
            <RequireAuth>
              <PreScanPage />
            </RequireAuth>
          }
        />
        <Route
          path="/night-shifts"
          element={
            <RequireAuth>
              <LiveNightPage />
            </RequireAuth>
          }
        />
        <Route
          path="/night-shifts/new"
          element={
            <RequireAuth>
              <StartShiftPage />
            </RequireAuth>
          }
        />
        <Route
          path="/night-shifts/:shiftId"
          element={
            <RequireAuth>
              <LiveNightPage />
            </RequireAuth>
          }
        />
        <Route
          path="/night-shifts/:shiftId/tasks/:taskId"
          element={
            <RequireAuth>
              <TaskDetailPage />
            </RequireAuth>
          }
        />
        <Route
          path="/pull-requests"
          element={
            <RequireAuth>
              <PullRequestsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports"
          element={
            <RequireAuth>
              <ReportsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/developer-mode"
          element={
            <RequireAuth>
              <DeveloperModePage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsPage onReplayTour={onReplayTour} />
            </RequireAuth>
          }
        />
        <Route
          path="/help"
          element={
            <RequireAuth>
              <HelpPage onReplayTour={onReplayTour} />
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </RouteTransition>
  );
};

const AppFrame: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [tourVisible, setTourVisible] = useState(false);
  const signedIn = Boolean(user);

  // After the opening animation, so it never competes with it.
  useEffect(() => {
    if (!signedIn) return undefined;
    const timer = window.setTimeout(preloadPages, 5000);
    return () => window.clearTimeout(timer);
  }, [signedIn]);

  useEffect(() => {
    if (user && !user.tourCompleted) {
      setTourVisible(true);
    }
  }, [user]);

  return (
    <>
      {tourVisible && (
        <GuidedTourOverlay
          onClose={() => {
            setTourVisible(false);
            void refreshSession();
          }}
        />
      )}
      <AppShell>
        <AppRoutes onReplayTour={() => setTourVisible(true)} />
      </AppShell>
    </>
  );
};

export const App: React.FC = () => (
  <BrowserRouter>
    <AuthProvider>
      <NightFeedProvider>
        <AppFrame />
      </NightFeedProvider>
    </AuthProvider>
  </BrowserRouter>
);

export default App;
