import { useState, useEffect } from 'react';
import { WifiOff } from 'lucide-react';
import Sidebar from './components/Sidebar';
import CameraDisplay from './pages/CameraDisplay';
import GateControl from './pages/GateControl';
import Settings from './pages/Settings';
import LoginPage from './pages/LoginPage';
import { authHeaders, clearSession } from './utils/api';

const HEALTH_INTERVAL_MS = 15_000;

function useServerOnline(enabled) {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const check = async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!cancelled) setOnline(res.ok);
      } catch {
        if (!cancelled) setOnline(false);
      }
    };
    check();
    const timer = setInterval(check, HEALTH_INTERVAL_MS);
    window.addEventListener('online', check);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('online', check);
    };
  }, [enabled]);

  return online;
}

function App() {
  const [authed, setAuthed]     = useState(() => !!localStorage.getItem('auth-token'));
  const [isAdmin, setIsAdmin]   = useState(() => localStorage.getItem('auth-is-admin') === 'true');
  const [username, setUsername] = useState(() => localStorage.getItem('auth-username') || '');
  const [currentPage, setCurrentPage] = useState(() => {
    try {
      return localStorage.getItem('app-current-page') || 'cameras';
    } catch {
      return 'cameras';
    }
  });

  const online = useServerOnline(authed);

  useEffect(() => {
    localStorage.setItem('app-current-page', currentPage);
  }, [currentPage]);

  const handleLoginSuccess = ({ isAdmin: admin, username: name }) => {
    localStorage.setItem('auth-is-admin', String(admin));
    localStorage.setItem('auth-username', name);
    setIsAdmin(admin);
    setUsername(name);
    setAuthed(true);
  };

  const handleLogout = () => {
    fetch('/api/logout', { method: 'POST', headers: authHeaders() }).catch(() => {});
    clearSession();
    setAuthed(false);
    setIsAdmin(false);
    setUsername('');
  };

  if (!authed) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  const page = currentPage === 'settings' && !isAdmin ? 'cameras' : currentPage;

  const renderPage = () => {
    switch (page) {
      case 'gate':
        return <GateControl />;
      case 'settings':
        return <Settings isAdmin={isAdmin} />;
      default:
        return <CameraDisplay isAdmin={isAdmin} />;
    }
  };

  return (
    <div className="flex w-screen h-[100dvh] overflow-hidden">
      <Sidebar
        currentPage={page}
        onPageChange={setCurrentPage}
        onLogout={handleLogout}
        isAdmin={isAdmin}
        username={username}
        online={online}
      />
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-gray-50 pb-16 md:pb-0">
        {!online && (
          <div className="flex items-center justify-center gap-2 px-4 py-2 bg-red-600 text-white text-sm font-medium flex-shrink-0">
            <WifiOff className="w-4 h-4 flex-shrink-0" />
            <span>Server unreachable. Video and gate control will resume when it is back.</span>
          </div>
        )}
        {renderPage()}
      </main>
    </div>
  );
}

export default App;
