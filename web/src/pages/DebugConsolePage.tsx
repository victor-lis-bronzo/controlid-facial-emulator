import { useState, useEffect, useCallback } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';
import { PresentCredentialPanel } from './PresentCredentialPanel.tsx';
import { HardwarePanel } from './HardwarePanel.tsx';
import { EnrollmentPanel } from './EnrollmentPanel.tsx';
import { CameraFacePanel } from './CameraFacePanel.tsx';
import { MonitorEventsPanel } from './MonitorEventsPanel.tsx';

interface IdentityRecord {
  id: number;
  registration: string;
  name: string;
}

type PushFailureCategory = 'no_target' | 'timeout' | 'unreachable' | 'http_error';

interface PushOutcome {
  success: boolean;
  target: string | null;
  statusCode?: number;
  timedOut?: boolean;
  attempts: number;
  failureCategory?: PushFailureCategory;
}

type InterceptionDirection = 'inbound' | 'outbound';
type InterceptionOutcome = 'success' | 'failure' | 'no_target';

interface InterceptionRecord {
  id: number;
  direction: InterceptionDirection;
  method: string;
  path: string;
  timestamp: string;
  outcome?: InterceptionOutcome;
  statusCode?: number;
  failureCategory?: PushFailureCategory;
  attempts?: number;
}

type SimulateAction = 'authorized' | 'denied' | 'keep-alive';

const ACTION_LABELS: Record<SimulateAction, string> = {
  authorized: 'Acesso Autorizado',
  denied: 'Acesso Negado',
  'keep-alive': 'Keep-Alive',
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function outcomeLabel(record: InterceptionRecord): string {
  const attempts =
    typeof record.attempts === 'number' && record.attempts > 1
      ? `${record.attempts} tentativas`
      : undefined;
  const parts = [record.outcome, record.statusCode, record.failureCategory, attempts].filter(
    (part) => part !== undefined && part !== null
  );
  return parts.length > 0 ? parts.join(' · ') : '—';
}

export function DebugConsolePage() {
  const { fcgiFetch } = useFcgi();

  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [identitiesError, setIdentitiesError] = useState<string | null>(null);
  const [selectedIdentityId, setSelectedIdentityId] = useState<number | null>(null);

  const [pendingAction, setPendingAction] = useState<SimulateAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<{ label: string; outcome: PushOutcome } | null>(null);

  const [interceptionRecords, setInterceptionRecords] = useState<InterceptionRecord[]>([]);
  const [interceptionLoading, setInterceptionLoading] = useState(true);
  const [interceptionError, setInterceptionError] = useState<string | null>(null);

  const loadIdentities = useCallback(async () => {
    try {
      setIdentitiesError(null);
      const data = await fcgiFetch<IdentityRecord[]>('/api/identities');
      setIdentities(data);
    } catch (err) {
      setIdentitiesError(err instanceof Error ? err.message : 'Erro ao carregar identidades');
    }
  }, [fcgiFetch]);

  const loadInterceptionLog = useCallback(async () => {
    try {
      setInterceptionLoading(true);
      setInterceptionError(null);
      const data = await fcgiFetch<InterceptionRecord[]>('/api/interception');
      setInterceptionRecords(data);
    } catch (err) {
      setInterceptionError(err instanceof Error ? err.message : 'Erro ao carregar o log de interceptação');
    } finally {
      setInterceptionLoading(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    loadIdentities();
    loadInterceptionLog();
  }, [loadIdentities, loadInterceptionLog]);

  const runAction = async (action: SimulateAction, endpoint: string, body: Record<string, unknown>) => {
    try {
      setPendingAction(action);
      setActionError(null);
      const outcome = await fcgiFetch<PushOutcome>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setLastOutcome({ label: ACTION_LABELS[action], outcome });
      void loadInterceptionLog();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao simular evento');
    } finally {
      setPendingAction(null);
    }
  };

  const handleAuthorized = () => {
    if (selectedIdentityId === null) return;
    runAction('authorized', '/api/simulate/authorized', { userId: selectedIdentityId });
  };

  const handleDenied = () => runAction('denied', '/api/simulate/denied', {});
  const handleKeepAlive = () => runAction('keep-alive', '/api/simulate/keep-alive', {});

  return (
    <div className="max-w-6xl mx-auto p-6">
      <div className="mb-6">
        <h2 aria-label="Debug Console" className="text-2xl font-bold tracking-tight text-ink">
          Debug Console
        </h2>
        <p className="text-sm text-muted mt-1">
          Simule eventos de acesso e acompanhe o log de interceptação sem hardware físico.
        </p>
      </div>

      {/* Simulate panel */}
      <div className="rounded-xl border border-line bg-surface p-6 mb-6">
        <h3 className="text-lg font-bold text-ink mb-4">Simular Evento</h3>

        {identitiesError && (
          <div className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
            {identitiesError}
          </div>
        )}

        <div className="mb-4">
          <label
            htmlFor="identity-select"
            className="block text-xs font-semibold uppercase tracking-wider text-ink mb-1"
          >
            Identity
          </label>
          <select
            id="identity-select"
            aria-label="Identity"
            value={selectedIdentityId ?? ''}
            onChange={(e) => setSelectedIdentityId(e.target.value === '' ? null : Number(e.target.value))}
            disabled={identities.length === 0}
            className="w-full max-w-sm rounded-lg border border-line bg-surface-2 px-3.5 py-2 text-sm text-ink focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus"
          >
            <option value="">Selecione uma identidade</option>
            {identities.map((identity) => (
              <option key={identity.id} value={identity.id}>
                {identity.name} (#{identity.registration})
              </option>
            ))}
          </select>
        </div>

        {actionError && (
          <div className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
            {actionError}
          </div>
        )}

        <div className="flex flex-wrap gap-3 mb-4">
          <button
            onClick={handleAuthorized}
            disabled={selectedIdentityId === null || pendingAction !== null}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50 transition-colors"
          >
            Simular Acesso Autorizado
          </button>
          <button
            onClick={handleDenied}
            disabled={pendingAction !== null}
            className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            Simular Acesso Negado
          </button>
          <button
            onClick={handleKeepAlive}
            disabled={pendingAction !== null}
            className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            Forçar Keep-Alive
          </button>
        </div>

        {lastOutcome && (
          <div role="status" aria-live="polite" className="rounded-lg border border-line bg-bg p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-semibold text-ink">{lastOutcome.label}</span>
              <span
                className={
                  lastOutcome.outcome.success
                    ? 'text-xs font-semibold text-success'
                    : 'text-xs font-semibold text-danger'
                }
              >
                {lastOutcome.outcome.success ? 'Sucesso' : 'Falha'}
              </span>
            </div>
            <dl className="text-xs text-muted space-y-1">
              <div>
                <dt className="inline font-semibold text-ink">Alvo: </dt>
                <dd className="inline">{lastOutcome.outcome.target ?? '(nenhum alvo configurado)'}</dd>
              </div>
              <div>
                <dt className="inline font-semibold text-ink">Tentativas: </dt>
                <dd className="inline">{lastOutcome.outcome.attempts}</dd>
              </div>
              {typeof lastOutcome.outcome.statusCode === 'number' && (
                <div>
                  <dt className="inline font-semibold text-ink">Código de status: </dt>
                  <dd className="inline">{lastOutcome.outcome.statusCode}</dd>
                </div>
              )}
              {lastOutcome.outcome.timedOut === true && (
                <div>
                  <dt className="inline font-semibold text-ink">Tempo esgotado: </dt>
                  <dd className="inline">sim</dd>
                </div>
              )}
              {lastOutcome.outcome.failureCategory && (
                <div>
                  <dt className="inline font-semibold text-ink">Falha: </dt>
                  <dd className="inline">{lastOutcome.outcome.failureCategory}</dd>
                </div>
              )}
            </dl>
          </div>
        )}
      </div>

      <PresentCredentialPanel userId={selectedIdentityId} onSent={() => void loadInterceptionLog()} />

      <HardwarePanel />

      <EnrollmentPanel />

      <CameraFacePanel />

      <MonitorEventsPanel />

      {/* Interception Log panel */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-line">
          <h3 className="text-lg font-bold text-ink">Interception Log</h3>
          <button
            onClick={loadInterceptionLog}
            disabled={interceptionLoading}
            className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            Atualizar
          </button>
        </div>

        {interceptionError && (
          <div className="m-6 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
            {interceptionError}
          </div>
        )}

        {interceptionLoading ? (
          <div className="p-8 text-center text-sm text-muted">Carregando log de interceptação...</div>
        ) : interceptionRecords.length === 0 ? (
          interceptionError ? null : (
          <div className="p-8 text-center text-sm text-muted">
            Nenhum registro de interceptação ainda. Simule um evento para ver requisições e webhooks
            aqui.
          </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-6 py-3.5 font-semibold">Direção</th>
                  <th className="px-6 py-3.5 font-semibold">Método</th>
                  <th className="px-6 py-3.5 font-semibold">Caminho / Alvo</th>
                  <th className="px-6 py-3.5 font-semibold">Data/Hora</th>
                  <th className="px-6 py-3.5 font-semibold">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {interceptionRecords.map((record) => (
                  <tr key={record.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-6 py-4">
                      <span
                        className={
                          record.direction === 'inbound'
                            ? 'rounded px-2 py-0.5 text-xs font-semibold bg-surface-2 text-link'
                            : 'rounded px-2 py-0.5 text-xs font-semibold bg-surface-2 text-muted'
                        }
                      >
                        {record.direction === 'inbound' ? 'Entrada' : 'Saída'}
                      </span>
                    </td>
                    <td className="px-6 py-4 font-mono text-xs text-ink">{record.method}</td>
                    <td className="px-6 py-4">
                      <code className="text-xs text-ink">{record.path}</code>
                    </td>
                    <td className="px-6 py-4 text-xs text-muted">{formatTimestamp(record.timestamp)}</td>
                    <td className="px-6 py-4 text-xs text-muted">{outcomeLabel(record)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
