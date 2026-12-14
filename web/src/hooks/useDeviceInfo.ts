import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from './useFcgi.ts';
import { parseDeviceInfo, type DeviceInfo, type SystemInformation } from '../lib/device.ts';

/** Loads `system_information.fcgi` once and exposes the parsed identity. */
export function useDeviceInfo() {
  const { fcgiFetch } = useFcgi();
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setError(null);
      const raw = await fcgiFetch<SystemInformation>('/system_information.fcgi', { method: 'POST', body: '{}' });
      setInfo(parseDeviceInfo(raw));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar os dados da leitora');
    } finally {
      setLoading(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { info, loading, error, reload };
}
