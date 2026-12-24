import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './store/AuthContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Users from './pages/Users';
import Confessions from './pages/Confessions';
import Requests from './pages/Requests';
import Chats from './pages/Chats';
import Settings from './pages/Settings';
import Verifications from './pages/Verifications';
import Staff from './pages/Staff';
import Sponsorships from './pages/Sponsorships';

const AdminProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { isAuthenticated, loading, authError, retryAuth, logout } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--color-background)] flex flex-col items-center justify-center gap-3 p-4">
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm font-semibold text-[var(--color-on-surface-variant)]">
          Verifying admin session...
        </p>
      </div>
    );
  }
  if (authError) {
    return (
      <div className="min-h-screen bg-[var(--color-background)] flex items-center justify-center p-4">
        <div className="neo-outset bg-[var(--color-surface)] p-6 rounded-3xl max-w-sm w-full text-center space-y-4">
          <p className="text-sm font-bold text-[var(--color-on-surface)]">{authError}</p>
          <div className="flex gap-2 justify-center">
            <button
              onClick={retryAuth}
              className="neo-button px-4 py-2 rounded-xl text-xs font-bold text-[var(--color-primary)] bg-[var(--color-primary-fixed)] cursor-pointer"
            >
              Retry
            </button>
            <button
              onClick={logout}
              className="neo-button px-4 py-2 rounded-xl text-xs font-bold text-[var(--color-on-surface-variant)] cursor-pointer"
            >
              Sign in again
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;
  return <>{children}</>;
};

export function AdminModule() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="login" element={<Login />} />
        <Route
          path="/"
          element={
            <AdminProtectedRoute>
              <Layout />
            </AdminProtectedRoute>
          }
        >
          <Route index element={<Dashboard />} />
          <Route path="users" element={<Users />} />
          <Route path="confessions" element={<Confessions />} />
          <Route path="requests" element={<Requests />} />
          <Route path="chats" element={<Chats />} />
          <Route path="verifications" element={<Verifications />} />
          <Route path="sponsorships" element={<Sponsorships />} />
          <Route path="staff" element={<Staff />} />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}

export default AdminModule;
