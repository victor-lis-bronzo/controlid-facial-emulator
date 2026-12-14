import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { errorText, fmt } from '../lib/format.ts';
import { useFcgi } from '../hooks/useFcgi.ts';
import { useDeviceInfo } from '../hooks/useDeviceInfo.ts';
import { licenseLabel, liteFaces, offeredTiers, isLite, type Tier } from '../lib/device.ts';
import {
  Badge,
  DANGER,
  Field,
  INPUT,
  Loading,
  Meter,
  Notice,
  PageHeader,
  Panel,
  PRIMARY,
  SECONDARY,
} from '../components/ui.tsx';

export function CapacityPage() {
  const { fcgiFetch } = useFcgi();
  const { logout } = useAuth();
  const { info, loading, error } = useDeviceInfo();
  const [used, setUsed] = useState<number | null>(null);
  const [pending, setPending] = useState<Tier | null>(null);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [switchTo, setSwitchTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  useEffect(() => {
    post<{ user_ids?: number[] }>('/user_list_images.fcgi', {})
      .then((out) => setUsed((out.user_ids ?? []).length))
      .catch(() => setUsed(null));
  }, [post]);

  if (loading) return <Loading />;
  if (error || !info) {
    return (
      <div className="max-w-4xl mx-auto">
        <Notice tone="error">{error ?? 'Não foi possível ler a leitora.'}</Notice>
      </div>
    );
  }

  if (done) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <PageHeader title="Licença e capacidade" subtitle="Quantas faces a leitora comporta e qual licença está ativa" />
        <Notice tone="ok">{done}</Notice>
        <button type="button" className={PRIMARY} onClick={logout}>
          Entrar novamente
        </button>
      </div>
    );
  }

  const tiers = offeredTiers(info);
  const activeId = isLite(info) ? null : `${String(info.maxFaces / 1000)}k`;
  const noPhotos = info.maxFaces >= 50_000;

  const openConfirm = (tier: Tier) => {
    setPending(tier);
    setPassword('');
    setPasswordError('');
    setFailure(null);
  };

  const apply = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    if (password.trim() === '') {
      setPasswordError('Informe a senha da licença.');
      return;
    }
    setPasswordError('');
    setBusy(true);
    setFailure(null);
    try {
      await post(`/${pending.endpoint}.fcgi`, { password });
      setDone(
        `Licença ${pending.id} aplicada. A leitora reiniciou e a base de faces está vazia (0 de ${fmt(pending.faces)}). Entre novamente.`,
      );
    } catch (err) {
      setFailure(errorText(err, 'Erro ao aplicar a licença'));
    } finally {
      setBusy(false);
    }
  };

  const switchMode = async (event: FormEvent) => {
    event.preventDefault();
    if (switchTo === '') {
      setFailure('Escolha o degrau para alternar.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await post('/set_pro_operation_mode_and_reboot.fcgi', { pro_operation_mode: switchTo });
      setDone(`Modo ${switchTo} ativado. A leitora reiniciou e a base de faces está vazia. Entre novamente.`);
    } catch (err) {
      setFailure(errorText(err, 'Erro ao trocar o modo'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <PageHeader title="Licença e capacidade" subtitle="Quantas faces a leitora comporta e qual licença está ativa" />

      <Panel
        title="Uso atual"
        description={`${info.model} · licença ${licenseLabel(info)}`}
        badge={<Badge tone={isLite(info) ? 'neutral' : 'ok'}>{licenseLabel(info)}</Badge>}
      >
        <Meter used={used ?? 0} max={info.maxFaces} label="Uso de faces" />
        <p className="text-sm text-slate-300">
          {used === null ? '—' : fmt(used)} de {fmt(info.maxFaces)} faces
          {noPhotos && '. Em 50k e 100k a leitora deixa de guardar as fotos originais.'}
        </p>
      </Panel>

      <Panel title="Degraus de capacidade" description="Aplicar um degrau apaga os usuários e as faces e reinicia a leitora.">
        {tiers.length === 0 ? (
          <p className="text-sm text-slate-400">Este modelo, nesta linha de firmware ({info.line}), não tem licenças Pro.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="py-2 pr-4 font-semibold">Degrau</th>
                  <th className="py-2 pr-4 font-semibold">Detalhe</th>
                  <th className="py-2 font-semibold">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                <tr>
                  <td className="py-3 pr-4 text-white">{fmt(liteFaces(info))}</td>
                  <td className="py-3 pr-4 text-slate-400">Lite · padrão do {info.model}</td>
                  <td className="py-3">{isLite(info) ? <Badge tone="ok">Ativo</Badge> : <Badge>Licença atual superior</Badge>}</td>
                </tr>
                {tiers.map((tier) => (
                  <tr key={tier.id}>
                    <td className="py-3 pr-4 text-white">{tier.id}</td>
                    <td className="py-3 pr-4 text-slate-400">{tier.note}</td>
                    <td className="py-3">
                      {tier.id === activeId ? (
                        <Badge tone="ok">Ativo</Badge>
                      ) : (
                        <button
                          type="button"
                          className={SECONDARY}
                          aria-label={`Aplicar ${tier.id}`}
                          onClick={() => openConfirm(tier)}
                        >
                          Aplicar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pending && (
          <form
            aria-label="Confirmar licença"
            onSubmit={apply}
            className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-4 space-y-3"
          >
            <h4 className="text-sm font-semibold text-white">Aplicar licença de {fmt(pending.faces)} faces?</h4>
            <p className="text-sm text-slate-300">
              Todos os usuários e faces serão apagados e a leitora será reiniciada. A configuração é mantida.
            </p>
            <Field
              label="Senha da licença"
              hint="Na leitora real vem do fornecedor; aqui qualquer valor não vazio vale."
              error={passwordError}
            >
              <input
                type="password"
                className={INPUT}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <div className="flex gap-3">
              <button type="button" className={SECONDARY} onClick={() => setPending(null)}>
                Cancelar
              </button>
              <button type="submit" className={DANGER} disabled={busy}>
                Apagar e aplicar
              </button>
            </div>
          </form>
        )}
      </Panel>

      {tiers.length > 0 && (
        <Panel
          title="Alternar degrau licenciado"
          description="Troca para um degrau já licenciado. Apaga os dados e reinicia a leitora."
        >
          <form onSubmit={switchMode} className="flex flex-wrap items-end gap-3">
            <div className="w-48">
              <Field label="Degrau">
                <select className={INPUT} value={switchTo} onChange={(e) => setSwitchTo(e.target.value)}>
                  <option value="">Selecione</option>
                  {tiers
                    .filter((tier) => tier.id !== activeId)
                    .map((tier) => (
                      <option key={tier.id} value={tier.id}>
                        {tier.id}
                      </option>
                    ))}
                </select>
              </Field>
            </div>
            <button type="submit" className={PRIMARY} disabled={busy}>
              Aplicar e reiniciar
            </button>
          </form>
        </Panel>
      )}

      {failure && <Notice tone="error">{failure}</Notice>}
    </div>
  );
}
