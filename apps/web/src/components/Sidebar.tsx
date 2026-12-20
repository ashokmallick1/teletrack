import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  PhoneCall,
  Users,
  Smartphone,
  UserCheck,
  BarChart3,
  Monitor,
  Settings,
  ShieldAlert,
  ChevronRight,
  PhoneForwarded,
  Trophy,
  MapPin,
  Download,
  X
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen = false, onClose }) => {
  const { user, activeMembership } = useAuth();
  const isSuperAdmin = Boolean(user?.isSuperAdmin);
  const isOrgAdmin =
    isSuperAdmin || activeMembership?.role === 'ORG_OWNER' || activeMembership?.role === 'ORG_ADMIN';

  const navItems = [
    { label: 'Dashboard', path: '/', icon: LayoutDashboard },
    { label: 'Field & TrackHR', path: '/tracking', icon: MapPin },
    { label: 'Power Dialer', path: '/dialer', icon: PhoneForwarded },
    { label: 'Call History', path: '/calls', icon: PhoneCall },
    { label: 'Productivity & Desktop', path: '/productivity', icon: Monitor },
    { label: 'TV Leaderboard', path: '/tv-leaderboard', icon: Trophy },
    { label: 'Employees', path: '/employees', icon: Users },
    { label: 'Devices', path: '/devices', icon: Smartphone },
    { label: 'Download Apps', path: '/downloads', icon: Download },
    { label: 'Leads & CRM', path: '/leads', icon: UserCheck },
    { label: 'Analytics & Reports', path: '/reports', icon: BarChart3 },
    ...(isOrgAdmin ? [{ label: 'Settings', path: '/settings', icon: Settings }] : []),
    ...(isSuperAdmin ? [{ label: 'Super Admin', path: '/super-admin', icon: ShieldAlert }] : [])
  ];

  const content = (
    <aside
      aria-label="Primary navigation"
      className="w-64 bg-slate-900 border-r border-slate-800 text-slate-300 flex flex-col shrink-0 h-screen sticky top-0"
    >
      <div className="h-16 flex items-center justify-between px-6 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-bold shadow-md shadow-blue-500/20">
            T
          </div>
          <div>
            <span className="font-bold text-white tracking-tight text-base">TeleTrack</span>
            <span className="text-xs text-blue-400 font-semibold ml-1.5 px-1.5 py-0.5 rounded bg-blue-950 border border-blue-800/60">
              PRO
            </span>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={onClose}
            className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav className="flex-1 py-6 px-3 space-y-1 overflow-y-auto">
        <p className="px-3 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
          Management
        </p>
        {navItems.map(item => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              onClick={onClose}
              className={({ isActive }) =>
                `flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:bg-slate-800/80 hover:text-white'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <div className="flex items-center gap-3">
                    <Icon className={`h-5 w-5 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                    <span>{item.label}</span>
                  </div>
                  {isActive && <ChevronRight className="h-4 w-4 text-blue-200" />}
                </>
              )}
            </NavLink>
          );
        })}
      </nav>

      <div className="p-4 m-3 rounded-xl bg-slate-800/60 border border-slate-700/50">
        <p className="text-xs font-medium text-slate-200 mb-1">TeleTrack Agent Hub</p>
        <p className="text-xs text-slate-400 leading-relaxed">
          Manage Android, Windows, macOS, and Linux clients from Download Apps.
        </p>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block shrink-0">{content}</div>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm"
            onClick={onClose}
            aria-hidden="true"
          />
          <div className="relative z-10">{content}</div>
        </div>
      )}
    </>
  );
};
