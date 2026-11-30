import React from 'react';
import { type User } from 'firebase/auth';
import { Globe, LogOut, Plus, ShieldCheck, HardDrive } from 'lucide-react';
import { loginWithGoogle, logout, connectGoogleDrive, getAuthErrorMessage } from '../firebase';

interface NavbarProps {
  user: User | null;
  loadingAuth: boolean;
  onOpenCreateModal: () => void;
  siteCount: number;
  driveConnected: boolean;
  onAuthError?: (message: string) => void;
}

export const GoogleLogoIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
    />
  </svg>
);

export const Navbar: React.FC<NavbarProps> = ({
  user,
  loadingAuth,
  onOpenCreateModal,
  siteCount,
  driveConnected,
  onAuthError
}) => {
  const [loggingIn, setLoggingIn] = React.useState(false);
  const [connectingDrive, setConnectingDrive] = React.useState(false);

  const handleLogin = async () => {
    try {
      setLoggingIn(true);
      await loginWithGoogle();
    } catch (error) {
      console.error('Login error:', error);
      onAuthError?.(getAuthErrorMessage(error));
    } finally {
      setLoggingIn(false);
    }
  };

  const handleConnectDrive = async () => {
    try {
      setConnectingDrive(true);
      await connectGoogleDrive();
    } catch (error) {
      console.error('Drive connect error:', error);
      onAuthError?.(getAuthErrorMessage(error));
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-800 bg-slate-900/90 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        {/* Zone 1: Wordmark Brand */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-500 via-indigo-600 to-cyan-400 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
            <Globe className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
                HostDeploy
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                Web & Drive Hosting
              </span>
            </div>
          </div>
        </div>

        {/* Zone 2: Navigation & Quick Stats */}
        <div className="hidden md:flex items-center gap-6 text-sm text-slate-400">
          <span className="flex items-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Storan Google Drive Masing-masing
          </span>
          <span className="text-slate-700">|</span>
          <span className="text-xs text-slate-400 font-mono">
            {user ? `${siteCount} Laman Dihoskan` : 'Akses Awam Pantas'}
          </span>
        </div>

        {/* Zone 3: Primary Actions */}
        <div className="flex items-center gap-2.5 shrink-0">
          {loadingAuth ? (
            <div className="w-8 h-8 rounded-full border-2 border-slate-700 border-t-indigo-500 animate-spin" />
          ) : user ? (
            <div className="flex items-center gap-2.5">
              {driveConnected ? (
                <span
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 rounded-xl whitespace-nowrap"
                  title="Google Drive peribadi anda disambung"
                >
                  <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                  Drive Disambung
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectDrive}
                  disabled={connectingDrive}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/25 rounded-xl transition whitespace-nowrap"
                  title="Sambung semula sesi Google Drive untuk memuat naik atau memadam fail"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  {connectingDrive ? 'Menyambung...' : 'Sambung Drive'}
                </button>
              )}

              <button
                onClick={onOpenCreateModal}
                className="hidden sm:inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl transition shadow-lg shadow-indigo-600/20 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Deploy Fail Baharu
              </button>

              {/* User profile dropdown info */}
              <div className="flex items-center gap-2 pl-2 border-l border-slate-800">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Pengguna'}
                    className="w-8 h-8 rounded-full ring-2 ring-indigo-500/30 object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-indigo-700 text-white flex items-center justify-center font-bold text-xs">
                    {user.email ? user.email.slice(0, 2).toUpperCase() : 'U'}
                  </div>
                )}
                <div className="hidden lg:block text-left max-w-[140px] truncate">
                  <div className="text-xs font-semibold text-slate-200 truncate">
                    {user.displayName || 'Pengguna Google'}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate font-mono">
                    {user.email}
                  </div>
                </div>
                <button
                  onClick={handleLogout}
                  title="Log Keluar"
                  className="p-2 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={handleLogin}
              disabled={loggingIn}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-900 bg-white hover:bg-slate-100 rounded-xl transition shadow-lg whitespace-nowrap"
            >
              {loggingIn ? (
                <div className="w-4 h-4 border-2 border-slate-400 border-t-slate-900 rounded-full animate-spin" />
              ) : (
                <GoogleLogoIcon className="w-4 h-4" />
              )}
              Log Masuk dengan Google
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
