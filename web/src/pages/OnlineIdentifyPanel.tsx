import { useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

type IdentificationType = 'user' | 'card' | 'qrcode' | 'pin' | 'user_password' | 'face';

const TYPE_LABELS: Record<IdentificationType, string> = {
  user: 'Usuário identificado (Pro)',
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

interface IdentificationOutcome {
  mode: 'pro' | 'enterprise' | 'contingency';
  success: boolean;
  operation_mode: string;
  target?: string | null;
  statusCode?: number;
  attempts?: number;
  failureCategory?: string;
  applied?: { event: number; message: string; actions: { action: string; status: string }[] };
}

export function OnlineIdentifyPanel({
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
  const [outcome, setOutcome] = useState<IdentificationOutcome | null>(null);
  const field = VALUE_FIELD[type];

  const send = async () => {
    try {
      setSending(true);
      setError(null);
      setOutcome(null);
      const data = await fcgiFetch<IdentificationOutcome>('/api/online/identify', {
        method: 'POST',
        body: JSON.stringify({
          type,
          ...(userId === null ? {} : { user_id: userId }),
          ...(field ? { [field.key]: value } : {}),
        }),
      });
      setOutcome(data);
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar a identificação');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-sm mb-6">
      <h3 className="text-lg font-bold text-white mb-1">Identificação Online</h3>
      <p className="text-sm text-slate-400 mb-4">
        Apresenta uma credencial ao equipamento em modo online. Usa a identidade selecionada acima.
      </p>

      <div className="flex flex-wrap gap-3 mb-4">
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
          Enviar Identificação
        </button>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/20 p-4 text-sm text-rose-400">{error}</div>
      )}

      {outcome && (
        <div role="status" aria-live="polite" className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-xs text-slate-400 space-y-1">
          <div className={outcome.success ? 'font-semibold text-emerald-400' : 'font-semibold text-rose-400'}>
            {outcome.mode === 'contingency'
              ? 'Em contingência: nada foi enviado ao servidor'
              : outcome.success
                ? 'Sucesso'
                : `Falha${outcome.failureCategory ? `: ${outcome.failureCategory}` : ''}`}
          </div>
          {outcome.target && <div>Alvo: {outcome.target}</div>}
          <div>Modo de operação: {outcome.operation_mode}</div>
          {outcome.applied && (
            <div>
              Evento {outcome.applied.event}
              {outcome.applied.message && ` · ${outcome.applied.message}`}
              {outcome.applied.actions.map((a) => ` · ${a.action} ${a.status === 'executed' ? '✓' : '✗'}`).join('')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
