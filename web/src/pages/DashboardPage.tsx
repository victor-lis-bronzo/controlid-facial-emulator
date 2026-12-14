import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { fmt } from '../lib/format.ts';
import { useFcgi } from '../hooks/useFcgi.ts';
import { useDeviceInfo } from '../hooks/useDeviceInfo.ts';
import { licenseLabel } from '../lib/device.ts';
import { Badge, Meter } from '../components/ui.tsx';

interface DashboardCounts {
  users: number;
  groups: number;
  timeZones: number;
  portals: number;
  accessRules: number;
  accessLogsTotal: number;
}

interface AccessLogRow {
  id: number;
  time: string;
  event: string;
  user_id: string;
  portal_id: string;
}

const EVENT_LABELS: Record<string, string> = {
  '7': 'Autorizado',
  '6': 'Negado',
  '3': 'Não identificado',
};

function formatLogTime(epochSeconds: string): string {
  const millis = Number(epochSeconds) * 1000;
  if (!Number.isFinite(millis)) return epochSeconds;
  return new Date(millis).toLocaleString('pt-BR');
}

interface CountCardDef {
  key: keyof Omit<DashboardCounts, 'accessLogsTotal'>;
  label: string;
  path: string;
}

const COUNT_CARDS: CountCardDef[] = [
  { key: 'users', label: 'Usuários', path: '/admin/users' },
  { key: 'groups', label: 'Grupos', path: '/admin/groups' },
  { key: 'timeZones', label: 'Horários', path: '/admin/time-zones' },
  { key: 'portals', label: 'Portais', path: '/admin/portals' },
  { key: 'accessRules', label: 'Regras de Acesso', path: '/admin/access-rules' },
];

interface Integration {
  monitor: boolean;
  push: boolean;
  online: boolean;
}

/** Identity, face capacity and integration status of the reader (each part is best effort). */
function DeviceSummary() {
  const { fcgiFetch } = useFcgi();
  const { info } = useDeviceInfo();
  const [used, setUsed] = useState<number | null>(null);
  const [integration, setIntegration] = useState<Integration | null>(null);

  useEffect(() => {
    fcgiFetch<{ user_ids?: number[] }>('/user_list_images.fcgi', { method: 'POST', body: '{}' })
      .then((out) => setUsed((out.user_ids ?? []).length))
      .catch(() => setUsed(null));
    fcgiFetch<Record<string, Record<string, string> | undefined>>('/get_configuration.fcgi', {
      method: 'POST',
      body: JSON.stringify({
        monitor: ['hostname'],
        push_server: ['push_remote_address'],
        general: ['online'],
      }),
    })
      .then((config) =>
        setIntegration({
          monitor: (config.monitor?.hostname ?? '') !== '',
          push: (config.push_server?.push_remote_address ?? '') !== '',
          online: config.general?.online === '1',
        }),
      )
      .catch(() => setIntegration(null));
  }, [fcgiFetch]);

  if (!info) return null;

  const modes = integration
    ? [integration.monitor && 'Monitor', integration.push && 'Push'].filter(Boolean).join(' · ') || 'Nenhum'
    : '—';

  return (
    <div className="mb-6 space-y-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-white">{info.model}</h3>
            <p className="text-sm text-slate-400 mt-1">
              Linha {info.line} · firmware {info.version}
            </p>
          </div>
          <Badge tone="ok">Online</Badge>
        </div>
        <dl className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-slate-400">Serial</dt>
            <dd className="font-mono text-xs text-slate-200 mt-1">{info.serial}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-slate-400">Device ID</dt>
            <dd className="font-mono text-xs text-slate-200 mt-1">{info.deviceId}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-slate-400">Endereço</dt>
            <dd className="font-mono text-xs text-slate-200 mt-1">{info.ip}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-slate-400">Licença</dt>
            <dd className="text-slate-200 mt-1">{licenseLabel(info)}</dd>
          </div>
        </dl>
      </div>

      <div className="grid md:grid-cols-3 gap-4">
        <div className="md:col-span-2 rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300">Capacidade de faces</h3>
            <Link to="/admin/capacity" className="text-xs font-semibold text-sky-400 hover:text-sky-300">
              Gerenciar licença
            </Link>
          </div>
          <Meter used={used ?? 0} max={info.maxFaces} label="Uso de faces" />
          <p className="text-sm text-slate-300">
            {used === null ? '—' : fmt(used)} de {fmt(info.maxFaces)} faces cadastradas · licença {licenseLabel(info)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-2">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300">Integração</h3>
          <p className="text-sm text-slate-200">{modes}</p>
          <p className="text-xs text-slate-400">Online {integration?.online ? 'ligado' : 'desligado'}</p>
          <Link to="/admin/settings" className="text-xs font-semibold text-sky-400 hover:text-sky-300">
            Configurações
          </Link>
        </div>
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { fcgiFetch } = useFcgi();
  const navigate = useNavigate();

  const [counts, setCounts] = useState<DashboardCounts | null>(null);
  const [recentLogs, setRecentLogs] = useState<AccessLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [usersData, groupsData, timeZonesData, portalsData, accessRulesData, accessLogsData] =
        await Promise.all([
          fcgiFetch<{ users?: unknown[] }>('/load_objects.fcgi?object=users', {
            method: 'POST',
            body: JSON.stringify({ object: 'users' }),
          }),
          fcgiFetch<{ groups?: unknown[] }>('/load_objects.fcgi?object=groups', {
            method: 'POST',
            body: JSON.stringify({ object: 'groups' }),
          }),
          fcgiFetch<{ time_zones?: unknown[] }>('/load_objects.fcgi?object=time_zones', {
            method: 'POST',
            body: JSON.stringify({ object: 'time_zones' }),
          }),
          fcgiFetch<{ portals?: unknown[] }>('/load_objects.fcgi?object=portals', {
            method: 'POST',
            body: JSON.stringify({ object: 'portals' }),
          }),
          fcgiFetch<{ access_rules?: unknown[] }>('/load_objects.fcgi?object=access_rules', {
            method: 'POST',
            body: JSON.stringify({ object: 'access_rules' }),
          }),
          fcgiFetch<{ access_logs?: AccessLogRow[] }>('/load_objects.fcgi?object=access_logs', {
            method: 'POST',
            body: JSON.stringify({ object: 'access_logs' }),
          }),
        ]);

      const accessLogs = accessLogsData.access_logs || [];
      setCounts({
        users: (usersData.users || []).length,
        groups: (groupsData.groups || []).length,
        timeZones: (timeZonesData.time_zones || []).length,
        portals: (portalsData.portals || []).length,
        accessRules: (accessRulesData.access_rules || []).length,
        accessLogsTotal: accessLogs.length,
      });
      setRecentLogs([...accessLogs].sort((a, b) => b.id - a.id).slice(0, 10));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o dashboard');
    } finally {
      setLoading(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6">
        <h2 aria-label="Dashboard" className="text-2xl font-bold tracking-tight text-white">
          Início
        </h2>
        <p className="text-sm text-slate-400 mt-1">Visão geral da leitora</p>
      </div>

      {error && (
        <div className="mb-6 rounded-lg bg-rose-500/10 border border-rose-500/20 p-4 text-sm text-rose-400">
          {error}
        </div>
      )}

      <DeviceSummary />

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-400">Carregando...</div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {COUNT_CARDS.map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => navigate(card.path)}
              className="text-left rounded-xl border border-slate-800 bg-slate-900 p-4 shadow-sm hover:bg-slate-800/60 hover:border-sky-500/40 transition-colors cursor-pointer"
            >
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {card.label}
              </div>
              <div className="mt-1 text-2xl font-bold text-white">{counts?.[card.key] ?? 0}</div>
            </button>
          ))}

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Logs de Acesso
            </div>
            <div className="mt-1 text-2xl font-bold text-white">{counts?.accessLogsTotal ?? 0}</div>
          </div>
        </div>
      )}

      {!loading && (
        <div className="mt-8">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300 mb-3">
            Atividade Recente
          </h3>
          <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-hidden shadow-sm">
            {recentLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                Nenhum log de acesso registrado no momento.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 bg-slate-900/50 text-xs uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-6 py-3.5 font-semibold">Quando</th>
                      <th className="px-6 py-3.5 font-semibold">Evento</th>
                      <th className="px-6 py-3.5 font-semibold">Usuário</th>
                      <th className="px-6 py-3.5 font-semibold">Portal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {recentLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-6 py-4 text-slate-300">{formatLogTime(log.time)}</td>
                        <td className="px-6 py-4 text-white">
                          {EVENT_LABELS[log.event] ?? log.event}
                        </td>
                        <td className="px-6 py-4 font-mono text-xs text-slate-400">{log.user_id}</td>
                        <td className="px-6 py-4 font-mono text-xs text-slate-400">{log.portal_id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
