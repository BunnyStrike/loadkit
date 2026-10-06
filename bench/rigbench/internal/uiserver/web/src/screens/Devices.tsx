import { useEffect, useState } from 'react';
import { apiGet } from '../api/client';
import { Device } from '../api/schemas';
import { ErrorState, EmptyState } from '../components/States';

export function Devices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet('/api/devices', Device.array()).then(setDevices).catch((e) => setError(e.message));
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!devices) return <EmptyState message="Loading devices…" />;
  if (devices.length === 0) {
    // A missing registry is the normal state on a fresh machine, not an error.
    return <EmptyState message="No registered devices. Use `scripts/rig link <alias> <host>` to add one." />;
  }

  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="text-left text-muted">
          <tr><th>Alias</th><th>Host</th><th>Board</th><th>OS</th><th>Session</th><th>Device id</th></tr>
        </thead>
        <tbody>
          {devices.map((d) => (
            <tr key={d.alias} className="border-t border-line">
              <td className="py-2">{d.alias}</td>
              <td><code className="text-xs">{d.host}</code></td>
              <td>{d.board}</td>
              <td>{d.os}</td>
              <td>{d.session}</td>
              <td><code className="text-xs">{d.device_id}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
