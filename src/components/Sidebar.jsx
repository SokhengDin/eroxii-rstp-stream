import { useState, useEffect } from 'react';
import { Video, DoorOpen, Settings, ChevronLeft, ChevronRight, LogOut, Wifi, WifiOff, UserCircle2 } from 'lucide-react';

const MENU = [
  { id: 'cameras',  label: 'Cameras',      icon: Video },
  { id: 'gate',     label: 'Gate Control', icon: DoorOpen },
  { id: 'settings', label: 'Settings',     icon: Settings, adminOnly: true },
];

const Sidebar = ({ currentPage, onPageChange, onLogout, isAdmin, username, online }) => {
  const [isExpanded, setIsExpanded] = useState(() => {
    try {
      const saved = localStorage.getItem('sidebar-expanded');
      return saved !== null ? JSON.parse(saved) : true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    localStorage.setItem('sidebar-expanded', JSON.stringify(isExpanded));
  }, [isExpanded]);

  const items       = MENU.filter((item) => !item.adminOnly || isAdmin);
  const StatusIcon  = online ? Wifi : WifiOff;
  const statusText  = online ? 'Server online' : 'Server offline';
  const statusColor = online ? 'text-green-600' : 'text-red-600';

  return (
    <>
      <div className={`hidden md:flex bg-white border-r border-gray-200 h-full flex-col flex-shrink-0 transition-all duration-300 ${isExpanded ? 'w-64' : 'w-20'}`}>
        <div className="p-6 flex items-center gap-3 border-b border-gray-200">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 shadow-sm">
            <img src="/images/logo.png" alt="eRoxii" className="w-7 h-7 object-contain" />
          </div>
          {isExpanded && (
            <div className="flex flex-col">
              <span className="font-bold text-gray-900 text-base">eRoxii</span>
              <span className="text-xs text-gray-500">Camera System</span>
            </div>
          )}
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {items.map((item) => {
            const Icon     = item.icon;
            const isActive = currentPage === item.id;
            return (
              <button
                key={item.id}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 ${
                  isActive ? 'bg-blue-50 text-blue-600 shadow-sm' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                }`}
                onClick={() => onPageChange(item.id)}
                title={!isExpanded ? item.label : ''}
              >
                <Icon className={`w-5 h-5 flex-shrink-0 ${isActive ? 'text-blue-600' : ''}`} />
                {isExpanded && <span className="font-medium text-sm">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-gray-200 space-y-1">
          <div className={`flex items-center gap-3 px-4 py-2 text-xs font-medium ${statusColor}`} title={statusText}>
            <StatusIcon className="w-5 h-5 flex-shrink-0" />
            {isExpanded && <span>{statusText}</span>}
          </div>
          {username && (
            <div className="flex items-center gap-3 px-4 py-2 text-xs text-gray-500 min-w-0" title={`Signed in as ${username}`}>
              <UserCircle2 className="w-5 h-5 flex-shrink-0" />
              {isExpanded && (
                <span className="truncate">
                  {username}{isAdmin && <span className="ml-1 text-blue-600 font-medium">(admin)</span>}
                </span>
              )}
            </div>
          )}
          <button
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-gray-600 hover:bg-red-50 hover:text-red-600 transition-all duration-200"
            onClick={onLogout}
            title={!isExpanded ? 'Sign out' : ''}
          >
            <LogOut className="w-5 h-5 flex-shrink-0" />
            {isExpanded && <span className="font-medium text-sm">Sign Out</span>}
          </button>
          <button
            className="w-full flex items-center justify-center p-3 rounded-xl text-gray-600 hover:bg-gray-50 transition-all duration-200"
            onClick={() => setIsExpanded(!isExpanded)}
            title={isExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            {isExpanded ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          </button>
        </div>
      </div>

      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t border-gray-200 flex pb-[env(safe-area-inset-bottom)]">
        {items.map((item) => {
          const Icon     = item.icon;
          const isActive = currentPage === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onPageChange(item.id)}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 h-16 text-[11px] font-medium ${
                isActive ? 'text-blue-600' : 'text-gray-500'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          onClick={onLogout}
          className="flex-1 flex flex-col items-center justify-center gap-0.5 h-16 text-[11px] font-medium text-gray-500"
        >
          <LogOut className="w-5 h-5" />
          <span>Sign out</span>
        </button>
      </nav>
    </>
  );
};

export default Sidebar;
