import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

interface AccessLogRow {
  id: number;
  time: string;
  event: string;
  user_id: string;
  portal_id: string;
  card_value?: string;
  qrcode_value?: string;
  pin_value?: string;
  confidence?: number;
}

interface Named {
  id: number;
  name: string;
}

const EVENT_LABELS: Record<string, string> = {
  '1': 'Equipamento inválido',
  '2': 'Parâmetros inválidos',
  '3': 'Não identificado',
  '4': 'Identificação pendente',
  '5': 'Tempo esgotado',
  '6': 'Acesso negado',
  '7': 'Acesso autorizado',
  '8': 'Aguardando segunda pessoa',
};

const PAGE_SIZE = 20;

function nameOf(list: Named[], id: string): string {
  if (!id || id === '0') return '—';
  return list.find((item) => String(item.id) === id)?.name ?? `#${id}`;
}

function credentialOf(log: AccessLogRow): string {
  if (log.card_value && log.card_value !== '0') return `Cartão ${log.card_value}`;
  if (log.qrcode_value) return `QR Code ${log.qrcode_value}`;
  if (log.pin_value) return 'PIN';
  if (log.confidence) return `Face (${log.confidence})`;
  return '—';
}

export function AccessLogsPage() {
  const { fcgiFetch } = useFcgi();
  const [logs, setLogs] = useState<AccessLogRow[]>([]);
  const [users, setUsers] = useState<Named[]>([]);
  const [portals, setPortals] = useState<Named[]>([]);
  const [eventFilter, setEventFilter] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = <T,>(object: string) =>
      fcgiFetch<Record<string, T[] | undefined>>(`/load_objects.fcgi?object=${object}`, {
        method: 'POST',
        body: JSON.stringify({ object }),
      }).then((data) => data[object] ?? []);
    try {
      setError(null);
      const [logRows, userRows, portalRows] = await Promise.all([
        list<AccessLogRow>('access_logs'),
        list<Named>('users'),
        list<Named>('portals'),
      ]);
      setLogs([...logRows].sort((a, b) => b.id - a.id));
      setUsers(userRows);
      setPortals(portalRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar os logs de acesso');
    } finally {
      setLoading(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = logs.filter(
    (log) =>
      (eventFilter === '' || log.event === eventFilter) &&
      (userFilter === '' || log.user_id === userFilter),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const field =
    'rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none';
  const button =
    'rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40 cursor-pointer';

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-white">Logs de Acesso</h2>
          <p className="text-sm text-slate-400 mt-1">Identificações registradas pela leitora</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <select
            aria-label="Filtrar por evento"
            className={field}
            value={eventFilter}
            onChange={(e) => {
              setEventFilter(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Todos os eventos</option>
            {Object.entries(EVENT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por usuário"
            className={field}
            value={userFilter}
            onChange={(e) => {
              setUserFilter(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Todos os usuários</option>
            {users.map((user) => (
              <option key={user.id} value={String(user.id)}>
                {user.name}
              </option>
            ))}
          </select>
          <button type="button" className={button} onClick={() => load()}>
            Atualizar
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-lg bg-rose-500/10 border border-rose-500/20 p-4 text-sm text-rose-400">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-hidden shadow-sm">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Carregando...</div>
        ) : visible.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">Nenhum log de acesso encontrado.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-900/50 text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  {['ID', 'Quando', 'Evento', 'Usuário', 'Portal', 'Credencial'].map((title) => (
                    <th key={title} className="px-4 py-3 font-semibold">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {visible.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">{log.id}</td>
                    <td className="px-4 py-3 text-slate-300">
                      {new Date(Number(log.time) * 1000).toLocaleString('pt-BR')}
                    </td>
                    <td className={`px-4 py-3 ${log.event === '7' ? 'text-emerald-400' : 'text-white'}`}>
                      {EVENT_LABELS[log.event] ?? log.event}
                    </td>
                    <td className="px-4 py-3 text-slate-300">{nameOf(users, log.user_id)}</td>
                    <td className="px-4 py-3 text-slate-300">{nameOf(portals, log.portal_id)}</td>
                    <td className="px-4 py-3 text-slate-400">{credentialOf(log)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between text-xs text-slate-400">
        <span>
          {filtered.length} registro(s) · página {current + 1} de {pages}
        </span>
        <div className="flex gap-2">
          <button type="button" className={button} disabled={current === 0} onClick={() => setPage(current - 1)}>
            Anterior
          </button>
          <button
            type="button"
            className={button}
            disabled={current >= pages - 1}
            onClick={() => setPage(current + 1)}
          >
            Próxima
          </button>
        </div>
      </div>
    </div>
  );
}
