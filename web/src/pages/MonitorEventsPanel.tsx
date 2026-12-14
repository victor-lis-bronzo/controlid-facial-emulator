import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

interface OperationModeState {
  mode: number;
  mode_name: string;
  last_offline: number;
}

const button =
  'rounded-lg border border-line px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors';
const input =
  'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm text-ink focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus';
const label = 'block text-xs font-semibold uppercase tracking-wider text-ink mb-1';

export function MonitorEventsPanel() {
  const { fcgiFetch } = useFcgi();
  const [mode, setMode] = useState<OperationModeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [usbEvent, setUsbEvent] = useState('');

  const load = useCallback(async () => {
    try {
      setError(null);
      setMode(await fcgiFetch<OperationModeState>('/api/operation-mode'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o modo de operação');
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (task: () => Promise<void>) => {
    try {
      setBusy(true);
      setError(null);
      setNotice(null);
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao falar com o emulador');
    } finally {
      setBusy(false);
    }
  };

  const changeMode = (name: 'DEFAULT' | 'CONTINGENCY') =>
    run(async () => {
      setMode(
        await fcgiFetch<OperationModeState>('/api/operation-mode', {
          method: 'POST',
          body: JSON.stringify({ mode: name }),
        }),
      );
      setNotice(`Modo ${name} enviado ao Monitor.`);
    });

  const sipCall = () =>
    run(async () => {
      await fcgiFetch('/api/sip-call', { method: 'POST', body: JSON.stringify({}) });
      setNotice('Notificação sip_call enviada.');
    });

  const usbDrive = () =>
    run(async () => {
      await fcgiFetch('/api/usb-drive', { method: 'POST', body: JSON.stringify({ event: usbEvent }) });
      setNotice('Notificação usb_drive enviada.');
    });

  return (
    <div className="rounded-xl border border-line bg-surface p-6 mb-6">
      <h3 className="text-lg font-bold text-ink mb-1">Eventos do Monitor</h3>
      <p className="text-sm text-muted mb-4">
        Dispare as notificações <code>operation_mode</code>, <code>sip_call</code> e <code>usb_drive</code> para o servidor do Monitor.
      </p>

      {error && (
        <div role="alert" className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink">
          {notice}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-3">
        <section aria-label="Modo de operação">
          <h4 className="text-sm font-bold text-ink mb-2">Modo de operação</h4>
          <p className="text-sm text-ink mb-2">Atual: {mode?.mode_name ?? '—'}</p>
          <div className="flex gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => void changeMode('DEFAULT')}>
              Modo padrão
            </button>
            <button type="button" className={button} disabled={busy} onClick={() => void changeMode('CONTINGENCY')}>
              Modo contingência
            </button>
          </div>
        </section>

        <section aria-label="Chamada SIP">
          <h4 className="text-sm font-bold text-ink mb-2">Chamada SIP</h4>
          <button type="button" className={button} disabled={busy} onClick={() => void sipCall()}>
            Enviar chamada SIP
          </button>
        </section>

        <section aria-label="Pen drive">
          <h4 className="text-sm font-bold text-ink mb-2">Pen drive</h4>
          <label htmlFor="usb-event" className={label}>
            Evento do pen drive
          </label>
          <div className="flex gap-2">
            <input id="usb-event" value={usbEvent} onChange={(e) => setUsbEvent(e.target.value)} className={`${input} w-56`} />
            <button type="button" className={button} disabled={busy || usbEvent === ''} onClick={() => void usbDrive()}>
              Enviar evento USB
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
