import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

interface EnrollmentState {
  enroller_state: string;
  last_enroll: unknown;
  last_enroll_error: string | null;
  pending: { type: string; user_id: number | null; save: boolean; sync: boolean; message: string } | null;
}

const ENROLL_ERRORS = [
  'UNKNOWN',
  'USER_NONEXISTENT',
  'CARD_EXISTS',
  'DIFFERENT_FINGERPRINTS',
  'FACE_EXISTS',
  'PIN_EXISTS',
  'TEMPLATE_EXISTS',
  'TEMPLATE_LIMIT_REACHED',
  'REMOTE_TIMEOUT',
  'REMOTE_COULD_NOT_CONNECT',
  'REMOTE_SERVER_ERROR',
  'TIMEOUT',
  'CANCELLED',
];

const TYPE_LABELS: Record<string, string> = {
  face: 'Face',
  card: 'Cartão',
  pin: 'PIN',
  password: 'Senha',
};

const button =
  'rounded-lg border border-line px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors';
const input =
  'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm text-ink focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus';
const label = 'block text-xs font-semibold uppercase tracking-wider text-ink mb-1';

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem'));
    reader.readAsDataURL(file);
  });
}

export function EnrollmentPanel() {
  const { fcgiFetch } = useFcgi();
  const [state, setState] = useState<EnrollmentState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState<File | null>(null);
  const [value, setValue] = useState('');
  const [bits, setBits] = useState('26');
  const [failWith, setFailWith] = useState('TIMEOUT');

  const load = useCallback(async () => {
    try {
      setError(null);
      setState(await fcgiFetch<EnrollmentState>('/api/enrollment'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o cadastro remoto');
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const complete = async (body: Record<string, unknown>) => {
    try {
      setBusy(true);
      setError(null);
      await fcgiFetch('/api/enrollment/complete', { method: 'POST', body: JSON.stringify(body) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao concluir o cadastro');
    } finally {
      setBusy(false);
    }
  };

  const capture = async () => {
    const type = state?.pending?.type;
    if (type === 'face') {
      if (image === null) return;
      await complete({ image_base64: await readAsBase64(image) });
    } else if (type === 'card') {
      await complete({ value, num_bits: Number(bits) });
    } else {
      await complete({ value });
    }
  };

  const pending = state?.pending ?? null;
  const missingInput = pending?.type === 'face' ? image === null : value === '';

  return (
    <div className="rounded-xl border border-line bg-surface p-6 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-ink">Cadastro remoto</h3>
        <button type="button" onClick={() => void load()} disabled={busy} className={button}>
          Recarregar cadastro
        </button>
      </div>
      <p className="text-sm text-muted mb-4">
        Injete a captura de um <code>remote_enroll</code> em andamento, ou faça-o falhar.
      </p>

      {error && (
        <div role="alert" className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
          {error}
        </div>
      )}

      {state && (
        <>
          <p className="text-sm text-ink">Estado: {state.enroller_state}</p>
          <p className="text-sm text-muted mb-4">
            Último erro: {state.last_enroll_error ?? '—'}
          </p>

          {pending === null ? (
            <p className="text-sm text-muted">Nenhum cadastro pendente.</p>
          ) : (
            <section aria-label="Cadastro pendente">
              <p className="text-sm text-ink mb-3">
                Pendente: {TYPE_LABELS[pending.type] ?? pending.type}
                {pending.user_id !== null ? ` do usuário ${pending.user_id}` : ''}
                {pending.message !== '' ? ` — ${pending.message}` : ''}
              </p>
              <div className="flex flex-wrap items-end gap-2 mb-4">
                {pending.type === 'face' && (
                  <div>
                    <label htmlFor="enroll-image" className={label}>
                      Foto capturada
                    </label>
                    <input
                      id="enroll-image"
                      type="file"
                      accept="image/jpeg,image/png"
                      onChange={(e) => setImage(e.target.files?.[0] ?? null)}
                      className="text-sm text-ink"
                    />
                  </div>
                )}
                {pending.type !== 'face' && (
                  <div>
                    <label htmlFor="enroll-value" className={label}>
                      {pending.type === 'card' ? 'Número do cartão' : pending.type === 'pin' ? 'PIN' : 'Senha'}
                    </label>
                    <input
                      id="enroll-value"
                      value={value}
                      type={pending.type === 'card' ? 'text' : 'password'}
                      onChange={(e) => setValue(e.target.value)}
                      className={`${input} w-44`}
                    />
                  </div>
                )}
                {pending.type === 'card' && (
                  <div>
                    <label htmlFor="enroll-bits" className={label}>
                      Bits
                    </label>
                    <input id="enroll-bits" value={bits} onChange={(e) => setBits(e.target.value)} className={`${input} w-20`} />
                  </div>
                )}
                <button type="button" className={button} disabled={busy || missingInput} onClick={() => void capture()}>
                  Concluir captura
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="enroll-error" className={label}>
                    Falhar com o erro
                  </label>
                  <select id="enroll-error" value={failWith} onChange={(e) => setFailWith(e.target.value)} className={input}>
                    {ENROLL_ERRORS.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="button" className={button} disabled={busy} onClick={() => void complete({ error: failWith })}>
                  Falhar cadastro
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
