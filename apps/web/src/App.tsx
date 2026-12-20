import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Layout } from './components/Layout';
import { ErrorBoundary } from './components/ErrorBoundary';

// Route-level code splitting keeps initial bundle small (Leaflet & Recharts load on demand)
const Login = lazy(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Register = lazy(() => import('./pages/Register').then(m => ({ default: m.Register })));
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const CallHistory = lazy(() => import('./pages/CallHistory').then(m => ({ default: m.CallHistory })));
const Employees = lazy(() => import('./pages/Employees').then(m => ({ default: m.Employees })));
const Devices = lazy(() => import('./pages/Devices').then(m => ({ default: m.Devices })));
const Leads = lazy(() => import('./pages/Leads').then(m => ({ default: m.Leads })));
const Reports = lazy(() => import('./pages/Reports').then(m => ({ default: m.Reports })));
const Productivity = lazy(() => import('./pages/Productivity').then(m => ({ default: m.Productivity })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const SuperAdmin = lazy(() => import('./pages/SuperAdmin').then(m => ({ default: m.SuperAdmin })));
const PowerDialer = lazy(() => import('./pages/PowerDialer').then(m => ({ default: m.PowerDialer })));
const TvLeaderboard = lazy(() => import('./pages/TvLeaderboard').then(m => ({ default: m.TvLeaderboard })));
const FieldTracking = lazy(() => import('./pages/FieldTracking').then(m => ({ default: m.FieldTracking })));
const Downloads = lazy(() => import('./pages/Downloads').then(m => ({ default: m.Downloads })));

const PageFallback: React.FC = () => (
  <div className="min-h-[60vh] flex items-center justify-center">
    <div className="flex items-center gap-3 text-slate-500">
      <span className="h-3 w-3 rounded-full bg-blue-500 animate-ping" />
      <span className="text-sm font-medium">Loading view...</span>
    </div>
  </div>
);

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center text-white">
        <div className="flex items-center gap-3">
          <span className="h-4 w-4 rounded-full bg-blue-500 animate-ping"></span>
          <span className="text-sm font-semibold tracking-wide">Loading TeleTrack Cloud...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />

              {/* Dedicated Fullscreen Sales Floor TV Arena */}
              <Route
                path="/tv-leaderboard"
                element={
                  <ProtectedRoute>
                    <TvLeaderboard />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<Dashboard />} />
                <Route path="dialer" element={<PowerDialer />} />
                <Route path="calls" element={<CallHistory />} />
                <Route path="tracking" element={<FieldTracking />} />
                <Route path="productivity" element={<Productivity />} />
                <Route path="employees" element={<Employees />} />
                <Route path="devices" element={<Devices />} />
                <Route path="downloads" element={<Downloads />} />
                <Route path="leads" element={<Leads />} />
                <Route path="reports" element={<Reports />} />
                <Route path="settings" element={<Settings />} />
                <Route path="super-admin" element={<SuperAdmin />} />
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
};
export default App;
