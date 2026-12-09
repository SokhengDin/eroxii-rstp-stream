import { useState, useEffect } from 'react';
import { Info, Users, Plus, Eye, EyeOff, Video, Activity } from 'lucide-react';
import ConfirmButton from '../components/ConfirmButton';
import { apiFetch, maskRtspUrl } from '../utils/api';

const STREAMS_REFRESH_MS = 10_000;

function Stat({ label, value }) {
  return (
    <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-gray-700">{label}</span>
        <span className="text-2xl font-bold text-blue-600 tabular-nums">{value}</span>
      </div>
    </div>
  );
}

function Settings({ isAdmin = false }) {
  // User management state
  const [users, setUsers] = useState([]);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [userError, setUserError] = useState('');
  const [userLoading, setUserLoading] = useState(false);

  useEffect(() => {
    if (isAdmin) fetchUsers();
  }, [isAdmin]);

  const fetchUsers = async () => {
    try {
      const res = await apiFetch('/api/users');
      const data = await res.json();
      setUsers(Array.isArray(data) ? data : []);
    } catch {}
  };

  const addUser = async (e) => {
    e.preventDefault();
    setUserError('');
    setUserLoading(true);
    try {
      const res = await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: newUsername, password: newPassword }),
      });
      const data = await res.json();
      if (data.success) {
        setNewUsername('');
        setNewPassword('');
        fetchUsers();
      } else {
        setUserError(data.message || 'Failed to create user');
      }
    } catch {
      setUserError('Unable to connect to server');
    } finally {
      setUserLoading(false);
    }
  };

  const deleteUser = async (username) => {
    setUserError('');
    try {
      const res = await apiFetch(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setUserError(data.message || `Could not remove ${username}`);
      }
    } catch {
      setUserError('Unable to connect to server');
    }
    fetchUsers();
  };

  // Camera management state
  const [cameras, setCameras] = useState([]);
  const [newCamName, setNewCamName] = useState('');
  const [newCamUrl, setNewCamUrl] = useState('');
  const [camError, setCamError] = useState('');
  const [camLoading, setCamLoading] = useState(false);

  useEffect(() => {
    if (isAdmin) fetchCameras();
  }, [isAdmin]);

  const fetchCameras = async () => {
    try {
      const res = await apiFetch('/api/cameras');
      const data = await res.json();
      setCameras(Array.isArray(data) ? data : []);
    } catch {}
  };

  const addCamera = async (e) => {
    e.preventDefault();
    setCamError('');
    setCamLoading(true);
    try {
      const res = await apiFetch('/api/cameras', {
        method: 'POST',
        body: JSON.stringify({ name: newCamName, rtspUrl: newCamUrl }),
      });
      const data = await res.json();
      if (data.success) {
        setNewCamName('');
        setNewCamUrl('');
        fetchCameras();
      } else {
        setCamError(data.message || 'Failed to add camera');
      }
    } catch {
      setCamError('Unable to connect to server');
    } finally {
      setCamLoading(false);
    }
  };

  const deleteCamera = async (id) => {
    setCamError('');
    try {
      const res = await apiFetch(`/api/cameras/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setCamError(data.message || 'Could not remove the camera');
      }
    } catch {
      setCamError('Unable to connect to server');
    }
    fetchCameras();
  };

  const [streams, setStreams] = useState([]);

  useEffect(() => {
    if (!isAdmin) return;
    const load = async () => {
      try {
        const res = await apiFetch('/api/streams');
        if (res.ok) setStreams(await res.json());
      } catch {}
    };
    load();
    const timer = setInterval(load, STREAMS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isAdmin]);

  const streamFor    = (camera) => streams.find((st) => String(st.port) === String(camera.wsPort));
  const runningCount = streams.filter((st) => st.active).length;
  const viewerCount  = streams.reduce((sum, st) => sum + (st.viewers || 0), 0);

  return (
    <div className="flex-1 flex flex-col bg-gray-50 min-h-0">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-4 md:px-8 py-4 md:py-6">
        <h1 className="text-lg md:text-2xl font-bold text-gray-900">Settings</h1>
        <p className="text-sm text-gray-500 mt-1">Cameras, users and live stream status</p>
      </div>

      {/* Content Area */}
      <div className="flex-1 overflow-y-auto p-3 md:p-6 space-y-4">

        {/* Camera Configuration */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
          <div className="px-5 py-3.5 border-b border-gray-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-50 rounded-lg">
                <Activity className="w-5 h-5 text-purple-600" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-gray-900">Camera Overview</h2>
                <p className="text-sm text-gray-500">Live status, refreshed every 10 seconds</p>
              </div>
            </div>
          </div>

          <div className="p-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
              <Stat label="Cameras" value={cameras.length} />
              <Stat label="Streams running" value={runningCount} />
              <Stat label="Viewers now" value={viewerCount} />
            </div>

            <div className="bg-yellow-50 rounded-lg p-4 border border-yellow-200">
              <h4 className="text-sm font-semibold text-yellow-900 mb-2">Common RTSP URL Formats</h4>
              <ul className="text-xs text-yellow-800 space-y-1.5">
                <li className="flex items-start gap-2">
                  <span className="font-medium min-w-[80px]">Hikvision:</span>
                  <span>rtsp://user:pass@ip:554/Streaming/Channels/101</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-medium min-w-[80px]">Dahua:</span>
                  <span>rtsp://user:pass@ip:554/cam/realmonitor?channel=1</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-medium min-w-[80px]">Generic:</span>
                  <span>rtsp://user:pass@ip:554/stream</span>
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* System Information */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
          <div className="px-5 py-3.5 border-b border-gray-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-50 rounded-lg">
                <Info className="w-5 h-5 text-green-600" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-gray-900">System Information</h2>
                <p className="text-sm text-gray-500">Application details and version info</p>
              </div>
            </div>
          </div>

          <div className="p-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <div className="flex flex-col">
                  <span className="text-xs text-gray-500 mb-1">Application</span>
                  <span className="text-sm font-semibold text-gray-900">Eroxii RTSP Stream</span>
                </div>
              </div>
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <div className="flex flex-col">
                  <span className="text-xs text-gray-500 mb-1">Version</span>
                  <span className="text-sm font-semibold text-gray-900">1.0.0</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Camera Management — admin only */}
        {isAdmin && (
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
            <div className="px-5 py-3.5 border-b border-gray-200">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-50 rounded-lg">
                  <Video className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-gray-900">Camera Management</h2>
                  <p className="text-sm text-gray-500">Add or remove RTSP camera streams</p>
                </div>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {cameras.length > 0 ? (
                <ul className="space-y-2">
                  {cameras.map(c => (
                    <li key={c.id} className="flex items-center justify-between gap-2 px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-lg">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-800 truncate">{c.name}</p>
                        <p className="text-xs text-gray-400 truncate" title="Password hidden">{maskRtspUrl(c.rtspUrl)}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {streamFor(c)?.active ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-green-100 text-green-700">
                            <Eye className="w-3.5 h-3.5" />
                            {streamFor(c).viewers}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-gray-100 text-gray-500">Idle</span>
                        )}
                        <ConfirmButton title="Remove camera" onConfirm={() => deleteCamera(c.id)} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-400 text-center py-2">No cameras added yet</p>
              )}

              <form onSubmit={addCamera} className="space-y-3 pt-2 border-t border-gray-100">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Add Camera</p>
                <input
                  type="text"
                  value={newCamName}
                  onChange={e => setNewCamName(e.target.value)}
                  placeholder="Camera name (e.g. Front Door)"
                  required
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <input
                  type="text"
                  value={newCamUrl}
                  onChange={e => setNewCamUrl(e.target.value)}
                  placeholder="rtsp://user:pass@192.168.1.x:554/stream"
                  required
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {camError && <p className="text-sm text-red-600">{camError}</p>}
                <button
                  type="submit"
                  disabled={camLoading}
                  className="flex items-center gap-2 px-4 py-2.5 bg-blue-500 text-white text-sm font-medium rounded-lg hover:bg-blue-600 disabled:opacity-50 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  {camLoading ? 'Adding…' : 'Add Camera'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* User Management — admin only */}
        {isAdmin && (
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
            <div className="px-5 py-3.5 border-b border-gray-200">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-indigo-50 rounded-lg">
                  <Users className="w-5 h-5 text-indigo-600" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-gray-900">User Management</h2>
                  <p className="text-sm text-gray-500">Add or remove viewer accounts</p>
                </div>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {/* Existing users */}
              {users.length > 0 ? (
                <ul className="space-y-2">
                  {users.map(u => (
                    <li key={u.username} className="flex items-center justify-between px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-lg">
                      <span className="text-sm font-medium text-gray-800 truncate">{u.username}</span>
                      <ConfirmButton title="Remove user" onConfirm={() => deleteUser(u.username)} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-400 text-center py-2">No additional users yet</p>
              )}

              {/* Add user form */}
              <form onSubmit={addUser} className="space-y-3 pt-2 border-t border-gray-100">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Add User</p>
                <div>
                  <input
                    type="text"
                    value={newUsername}
                    onChange={e => setNewUsername(e.target.value)}
                    placeholder="Username"
                    required
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    placeholder="Password"
                    required
                    className="w-full px-4 py-2.5 pr-10 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(v => !v)}
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {userError && (
                  <p className="text-sm text-red-600">{userError}</p>
                )}
                <button
                  type="submit"
                  disabled={userLoading}
                  className="flex items-center gap-2 px-4 py-2.5 bg-indigo-500 text-white text-sm font-medium rounded-lg hover:bg-indigo-600 disabled:opacity-50 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  {userLoading ? 'Adding…' : 'Add User'}
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default Settings;
