import { useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

type IdentificationType = 'user' | 'card' | 'qrcode' | 'pin' | 'user_password' | 'face';

const TYPE_LABELS: Record<IdentificationType, string> = {
  user: 'Usuário identificado',
  card: 'Cartão',
  qrcode: 'QR Code',
  pin: 'PIN',
  user_password: 'ID e senha',
  face: 'Face',
};

/** The extra field each credential needs (the identity selector supplies `user_id`). */
const VALUE_FIELD: Partial<Record<IdentificationType, { key: string; label: string; secret?: boolean }>> = {
  card: { key: 'card_value', label: 'Número do cartão' },
  qrcode: { key: 'qrcode_value', label: 'Conteúdo do QR Code' },
  pin: { key: 'pin', label: 'PIN', secret: true },
  user_password: { key: 'password', label: 'Senha', secret: true },
};

interface ServerExchange {
  mode: 'pro' | 'enterprise' | 'contingency';
  success: boolean;
  target?: string | null;
  failureCategory?: string;
  applied?: { event: number; message: string; actions: { action: string; status: string }[] };
}

interface RuleTrace {
  rule_id: number;
  name: string;
  type: number;
  via: string[];
  active: boolean;
  time_zones: { id: number; active: boolean }[];
}

interface Outcome {
  source: 'local' | 'online';
  operation_mode: string;
  online?: ServerExchange;
  event?: number;
  reason?: string;
  user?: { id: number; name: string } | null;
  duress?: boolean;
  access_log_id?: number;
  rule_ids?: number[];
  trace?: RuleTrace[];
  doors?: number[];
}

const REASONS: Record<string, string> = {
  allow_rule: 'Acesso concedido',
  contingency_card: 'Cartão de contingência',
  not_identified: 'Não identificado',
  block_rule: 'Regra de bloqueio',
  no_active_rule: 'Nenhuma regra de permissão ativa',
  not_yet_valid: 'Usuário ainda não é válido',
  expired: 'Usuário expirado',
  mask_required: 'Máscara obrigatória',
  antipassback: 'Anti-passback',
  second_person_required: 'Aguardando segunda pessoa',
};

function LocalDecision({ outcome }: { outcome: Outcome }) {
  return (
    <>
      <div className={outcome.event === 7 ? 'font-semibold text-emerald-400' : 'font-semibold text-rose-400'}>
        Evento {outcome.event} · {REASONS[outcome.reason ?? ''] ?? outcome.reason}
      </div>
      <div>
        Usuário: {outcome.user ? `${outcome.user.name} (#${outcome.user.id})` : '—'}
        {outcome.duress && ' · coação'}
      </div>
      <div>
        Access log #{outcome.access_log_id}
        {outcome.doors?.length ? ` · porta ${outcome.doors.join(', ')} aberta` : ''}
      </div>
      {outcome.trace && outcome.trace.length > 0 && (
        <ul aria-label="Regras avaliadas" className="list-disc pl-4">
          {outcome.trace.map((rule) => (
            <li key={rule.rule_id}>
              {rule.name} ({rule.type === 0 ? 'bloqueio' : 'permissão'}, via{' '}
              {rule.via.map((v) => (v === 'user' ? 'usuário' : 'grupo')).join(' e ')}):{' '}
              {rule.active ? 'ativa' : 'fora do horário'}
              {rule.time_zones.map((z) => ` · horário ${z.id} ${z.active ? '✓' : '✗'}`).join('')}
              {outcome.rule_ids?.includes(rule.rule_id) && ' · decidiu'}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ServerAnswer({ exchange }: { exchange: ServerExchange }) {
  return (
    <>
      <div className={exchange.success ? 'font-semibold text-emerald-400' : 'font-semibold text-rose-400'}>
        {exchange.success ? 'Servidor respondeu' : `Falha no servidor${exchange.failureCategory ? `: ${exchange.failureCategory}` : ''}`}
      </div>
      {exchange.target && <div>Alvo: {exchange.target}</div>}
      {exchange.applied && (
        <div>
          Evento {exchange.applied.event}
          {exchange.applied.message && ` · ${exchange.applied.message}`}
          {exchange.applied.actions.map((a) => ` · ${a.action} ${a.status === 'executed' ? '✓' : '✗'}`).join('')}
        </div>
      )}
    </>
  );
}

export function PresentCredentialPanel({
  userId,
  onSent,
}: {
  userId: number | null;
  onSent: () => void;
}) {
  const { fcgiFetch } = useFcgi();
  const [type, setType] = useState<IdentificationType>('card');
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [portals, setPortals] = useState<{ id: number; name: string }[]>([]);
  const [portalId, setPortalId] = useState(1);
  const field = VALUE_FIELD[type];

  useEffect(() => {
    // Without the list (not signed in, no portals) the device's portal 1 is used.
    fcgiFetch<{ id: number; name: string }[]>('/api/admin/portals')
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) {
          setPortals(list);
          setPortalId(list[0]!.id);
        }
      })
      .catch(() => undefined);
  }, [fcgiFetch]);

  const send = async () => {
    try {
      setSending(true);
      setError(null);
      setOutcome(null);
      const data = await fcgiFetch<Outcome>('/api/simulate/identify', {
        method: 'POST',
        body: JSON.stringify({
          type,
          portal_id: portalId,
          ...(userId === null ? {} : { user_id: userId }),
          ...(field ? { [field.key]: value } : {}),
        }),
      });
      setOutcome(data);
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao apresentar a credencial');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-sm mb-6">
      <h3 className="text-lg font-bold text-white mb-1">Apresentar Credencial</h3>
      <p className="text-sm text-slate-400 mb-4">
        O equipamento decide pelas regras de acesso (ou consulta o servidor, em modo online). Usa a identidade
        selecionada acima para face, usuário e ID e senha.
      </p>

      <div className="flex flex-wrap gap-3 mb-4">
        {portals.length > 0 && (
          <select
            aria-label="Portal"
            value={portalId}
            onChange={(e) => setPortalId(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          >
            {portals.map((portal) => (
              <option key={portal.id} value={portal.id}>
                {portal.name}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Tipo de identificação"
          value={type}
          onChange={(e) => {
            setType(e.target.value as IdentificationType);
            setValue('');
          }}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
        >
          {Object.entries(TYPE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {field && (
          <input
            aria-label={field.label}
            placeholder={field.label}
            type={field.secret ? 'password' : 'text'}
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          />
        )}
        <button
          onClick={send}
          disabled={sending || (field !== undefined && value === '')}
          className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-400 disabled:opacity-50 transition-colors"
        >
          Apresentar Credencial
        </button>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/20 p-4 text-sm text-rose-400">{error}</div>
      )}

      {outcome && (
        <div role="status" aria-live="polite" className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-xs text-slate-400 space-y-1">
          {outcome.online && <ServerAnswer exchange={outcome.online} />}
          {outcome.source === 'local' && <LocalDecision outcome={outcome} />}
          <div>Modo de operação: {outcome.operation_mode}</div>
        </div>
      )}
    </div>
  );
}
