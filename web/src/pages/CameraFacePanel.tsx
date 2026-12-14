import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

interface CameraState {
  calibration: { calibrated: boolean; discrepancy_offset: number; running: boolean };
  snapshot: { mime: string; bytes: number };
}

/** Analysis errors the emulator can force (documented codes of `user_set_image`). */
const FACE_ERRORS: [number, string][] = [
  [2, 'Face não detectada'],
  [3, 'Face já existe'],
  [4, 'Face não centralizada'],
  [5, 'Face distante'],
  [6, 'Face próxima demais'],
  [7, 'Pose não centralizada'],
  [8, 'Pouca nitidez'],
  [9, 'Face perto das bordas'],
  [11, 'Imagem em tons de cinza'],
  [12, 'Várias faces na imagem'],
];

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

export function CameraFacePanel() {
  const { fcgiFetch } = useFcgi();
  const [camera, setCamera] = useState<CameraState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<File | null>(null);
  const [forced, setForced] = useState<number | null | undefined>(undefined);
  const [forceCode, setForceCode] = useState(2);
  const [identifying, setIdentifying] = useState<boolean | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setError(null);
      setCamera(await fcgiFetch<CameraState>('/api/camera'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar a câmera');
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (task: () => Promise<void>) => {
    try {
      setBusy(true);
      setError(null);
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao falar com o emulador');
    } finally {
      setBusy(false);
    }
  };

  const sendSnapshot = () =>
    run(async () => {
      if (photo === null) return;
      await fcgiFetch('/api/camera/snapshot', {
        method: 'POST',
        body: JSON.stringify({ image_base64: await readAsBase64(photo) }),
      });
      await load();
    });

  const clearSnapshot = () =>
    run(async () => {
      await fcgiFetch('/api/camera/snapshot', { method: 'DELETE' });
      await load();
    });

  const force = (code: number | null) =>
    run(async () => {
      const res = await fcgiFetch<{ code: number | null }>('/api/face/force-error', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      setForced(res.code);
    });

  const setActive = (active: boolean) =>
    run(async () => {
      const res = await fcgiFetch<{ is_identifying: boolean }>('/api/face/identifying', {
        method: 'POST',
        body: JSON.stringify({ active }),
      });
      setIdentifying(res.is_identifying);
    });

  return (
    <div className="rounded-xl border border-line bg-surface p-6 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-ink">Câmera e face</h3>
        <button type="button" onClick={() => void load()} disabled={busy} className={button}>
          Recarregar câmera
        </button>
      </div>
      <p className="text-sm text-muted mb-4">
        Troque a foto de <code>get_last_snapshot</code>, force um erro de análise de foto ou simule o reconhecimento em andamento.
      </p>

      {error && (
        <div role="alert" className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
          {error}
        </div>
      )}

      {camera && (
        <div className="grid gap-6 md:grid-cols-2">
          <section aria-label="Câmera">
            <h4 className="text-sm font-bold text-ink mb-2">Câmera</h4>
            <p className="text-sm text-ink">
              Calibração: {camera.calibration.running ? 'em andamento' : camera.calibration.calibrated ? 'calibrada' : 'não calibrada'}
              {camera.calibration.calibrated ? ` (deslocamento ${camera.calibration.discrepancy_offset})` : ''}
            </p>
            <p className="text-sm text-ink mb-3">
              Última foto: {camera.snapshot.mime} · {camera.snapshot.bytes} bytes
            </p>
            <label htmlFor="snapshot-file" className={label}>
              Nova foto (JPEG ou PNG)
            </label>
            <input
              id="snapshot-file"
              type="file"
              accept="image/jpeg,image/png"
              onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
              className="text-sm text-ink mb-2"
            />
            <div className="flex gap-2">
              <button type="button" className={button} disabled={busy || photo === null} onClick={() => void sendSnapshot()}>
                Enviar foto
              </button>
              <button type="button" className={button} disabled={busy} onClick={() => void clearSnapshot()}>
                Limpar foto
              </button>
            </div>
          </section>

          <section aria-label="Face">
            <h4 className="text-sm font-bold text-ink mb-2">Análise de face</h4>
            <p className="text-sm text-ink mb-2">
              Erro forçado: {forced === undefined ? 'desconhecido' : forced === null ? 'nenhum' : forced}
            </p>
            <label htmlFor="force-code" className={label}>
              Erro a forçar
            </label>
            <div className="flex gap-2 mb-4">
              <select id="force-code" value={forceCode} onChange={(e) => setForceCode(Number(e.target.value))} className={input}>
                {FACE_ERRORS.map(([code, name]) => (
                  <option key={code} value={code}>
                    {code} · {name}
                  </option>
                ))}
              </select>
              <button type="button" className={button} disabled={busy} onClick={() => void force(forceCode)}>
                Forçar erro
              </button>
              <button type="button" className={button} disabled={busy} onClick={() => void force(null)}>
                Limpar erro
              </button>
            </div>
            <p className="text-sm text-ink mb-2">
              <code>is_identifying</code>: {identifying === undefined ? 'desconhecido' : identifying ? 'sim' : 'não'}
            </p>
            <div className="flex gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => void setActive(true)}>
                Marcar como identificando
              </button>
              <button type="button" className={button} disabled={busy} onClick={() => void setActive(false)}>
                Marcar como ocioso
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
