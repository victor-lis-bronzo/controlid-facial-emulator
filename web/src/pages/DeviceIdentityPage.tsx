import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';
import { Badge, Field, INPUT, Loading, Notice, PageHeader, Panel, PRIMARY, SECONDARY } from '../components/ui.tsx';

/** What `GET /api/device/identity` returns. */
interface Identity {
  deviceId: number;
  deviceSerial: string;
  generatedSerial: string;
  serialIsGenerated: boolean;
  deviceModel: string;
  firmwareVersion: string;
  firmwareLine: string;
  locked: { deviceId?: string; deviceSerial?: string };
  persistence: 'persistent' | 'ephemeral';
}

const MODEL_LABEL: Record<string, string> = { idface: 'iDFace', 'idface-max': 'iDFace Max' };
const SERIAL_PATTERN = /^[A-Za-z0-9]{1,17}$/;

/** Serial number and device id of the emulated reader, editable at runtime (emulator-only control). */
export function DeviceIdentityPage() {
  const { fcgiFetch } = useFcgi();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [serial, setSerial] = useState('');
  const [errors, setErrors] = useState<{ deviceId?: string; deviceSerial?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((next: Identity) => {
    setIdentity(next);
    setDeviceId(String(next.deviceId));
    setSerial(next.deviceSerial);
  }, []);

  useEffect(() => {
    fcgiFetch<Identity>('/api/device/identity')
      .then(apply)
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Erro ao carregar a identidade'));
  }, [fcgiFetch, apply]);

  if (loadError) {
    return (
      <div className="max-w-4xl mx-auto">
        <Notice tone="error">{loadError}</Notice>
      </div>
    );
  }
  if (!identity) return <Loading />;

  const idLocked = identity.locked.deviceId !== undefined;
  const serialLocked = identity.locked.deviceSerial !== undefined;

  const save = async (body: Record<string, unknown>, message: string) => {
    setBusy(true);
    setFailure(null);
    setDone(null);
    try {
      apply(await fcgiFetch<Identity>('/api/device/identity', { method: 'PUT', body: JSON.stringify(body) }));
      setDone(message);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Erro ao salvar a identidade');
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    const body: Record<string, unknown> = {};
    if (!idLocked && deviceId.trim() !== String(identity.deviceId)) {
      if (!/^\d+$/.test(deviceId.trim()) || Number(deviceId) <= 0 || !Number.isSafeInteger(Number(deviceId))) {
        next.deviceId = 'Informe um número inteiro positivo.';
      } else {
        body.deviceId = Number(deviceId);
      }
    }
    if (!serialLocked && serial.trim() !== identity.deviceSerial) {
      if (!SERIAL_PATTERN.test(serial.trim())) {
        next.deviceSerial = 'Use de 1 a 17 letras ou números, sem outros caracteres.';
      } else {
        body.deviceSerial = serial.trim();
      }
    }
    setErrors(next);
    setDone(null);
    if (Object.keys(next).length > 0) return;
    if (Object.keys(body).length === 0) {
      setFailure(null);
      setDone('Nada para salvar: os valores não mudaram.');
      return;
    }
    void save(body, 'Identidade atualizada. A mudança já vale para o system_information, o Monitor, o Push e o Online.');
  };

  const lockNote = (variable: string) => `Fixado pela variável de ambiente ${variable}; não pode ser alterado aqui.`;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <PageHeader
        title="Identidade da leitora"
        subtitle="Número de série e device id, alteráveis sem reiniciar (controle exclusivo do emulador)"
      />

      <Panel
        title="Serial e device id"
        badge={<Badge tone="neutral">{identity.persistence === 'persistent' ? 'Persistente' : 'Efêmero'}</Badge>}
        description={
          identity.persistence === 'persistent' ?
            'O valor alterado é mantido após reiniciar.'
          : 'O valor alterado é perdido ao reiniciar o emulador.'
        }
      >
        <form aria-label="Identidade" onSubmit={submit} className="space-y-4" noValidate>
          <Field
            label="Device ID"
            hint={idLocked ? lockNote(identity.locked.deviceId ?? '') : 'Número inteiro positivo.'}
            error={errors.deviceId}
          >
            <input
              className={INPUT}
              inputMode="numeric"
              value={deviceId}
              disabled={idLocked}
              onChange={(e) => setDeviceId(e.target.value)}
            />
          </Field>
          <Field
            label="Número de série"
            hint={
              serialLocked ? lockNote(identity.locked.deviceSerial ?? '')
              : identity.serialIsGenerated ? 'Gerado a partir do device id; acompanha o id enquanto não for editado.'
              : `Definido manualmente. Valor gerado: ${identity.generatedSerial}.`
            }
            error={errors.deviceSerial}
          >
            <input
              className={INPUT}
              value={serial}
              maxLength={64}
              disabled={serialLocked}
              onChange={(e) => setSerial(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={PRIMARY} disabled={busy || (idLocked && serialLocked)}>
              Salvar
            </button>
            <button
              type="button"
              className={SECONDARY}
              disabled={busy || serialLocked || identity.serialIsGenerated}
              onClick={() => void save({ deviceSerial: null }, 'Serial restaurado para o valor gerado.')}
            >
              Restaurar serial gerado
            </button>
          </div>
        </form>
        {failure && <Notice tone="error">{failure}</Notice>}
        {done && <Notice tone="ok">{done}</Notice>}
      </Panel>

      <Panel
        title="Modelo e firmware"
        description="Somente leitura: escolhem o catálogo de configuração e os endpoints, e são lidos apenas na inicialização."
      >
        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-muted">Modelo</dt>
            <dd className="text-ink">{MODEL_LABEL[identity.deviceModel] ?? identity.deviceModel}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-muted">Versão do firmware</dt>
            <dd className="text-ink">{identity.firmwareVersion}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wider text-muted">Linha do firmware</dt>
            <dd className="text-ink">{identity.firmwareLine}</dd>
          </div>
        </dl>
      </Panel>
    </div>
  );
}
