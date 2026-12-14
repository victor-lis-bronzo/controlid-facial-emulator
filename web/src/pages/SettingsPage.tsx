import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

/** Keys shown on this screen, per configuration module. */
const REQUESTED = {
  push_server: ['push_remote_address', 'push_request_period', 'push_request_timeout'],
  monitor: ['hostname', 'port', 'path', 'request_timeout'],
  general: ['online', 'local_identification'],
  online_client: ['server_id'],
  face_id: ['totp_enabled', 'totp_window_size', 'totp_window_num', 'totp_single_use'],
};

type Values = Record<string, string>;
type Section = 'push' | 'monitor' | 'online' | 'totp' | 'rex';

interface Feedback {
  section: Section;
  ok: boolean;
  text: string;
}

const INPUT =
  'w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500';
const PRIMARY =
  'rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer';

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-xs text-slate-500 mt-1">{hint}</span>}
    </label>
  );
}

interface CardProps {
  title: string;
  description: string;
  feedback: Feedback | null;
  onSubmit: (event: FormEvent) => void;
  extra?: ReactNode;
  submitLabel?: string;
  children?: ReactNode;
}

function Card({ title, description, feedback, onSubmit, extra, submitLabel = 'Salvar', children }: CardProps) {
  return (
    <form
      aria-label={title}
      onSubmit={onSubmit}
      className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
    >
      <div>
        <h3 className="text-base font-semibold text-white">{title}</h3>
        <p className="text-sm text-slate-400 mt-1">{description}</p>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={PRIMARY}>
          {submitLabel}
        </button>
        {extra}
      </div>
      {feedback && (
        <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
          {feedback.text}
        </div>
      )}
    </form>
  );
}

const POLL_RESULTS: Record<string, { ok: boolean; text: string }> = {
  disabled: { ok: false, text: 'Modo Push desligado: informe e salve o endereço do servidor.' },
  idle: { ok: true, text: 'Servidor respondeu. Nenhum comando pendente.' },
  executed: { ok: true, text: 'Servidor respondeu com um comando, que foi executado.' },
  failed: { ok: false, text: 'Não foi possível falar com o servidor.' },
};

export function SettingsPage() {
  const { fcgiFetch } = useFcgi();
  const [push, setPush] = useState<Values>({});
  const [monitor, setMonitor] = useState<Values>({});
  const [online, setOnline] = useState('0');
  const [local, setLocal] = useState('1');
  const [serverId, setServerId] = useState(0);
  const [serverAddress, setServerAddress] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [totp, setTotp] = useState<Values>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  const load = useCallback(async () => {
    try {
      const [config, devices] = await Promise.all([
        post<Record<string, Values | undefined>>('/get_configuration.fcgi', REQUESTED),
        post<{ devices?: { id: string; ip: string }[] }>('/load_objects.fcgi?object=devices', { object: 'devices' }),
      ]);
      setPush(config.push_server ?? {});
      setMonitor(config.monitor ?? {});
      setTotp(config.face_id ?? {});
      setOnline(config.general?.online ?? '0');
      setLocal(config.general?.local_identification ?? '1');
      const id = Number(config.online_client?.server_id ?? 0);
      const server = (devices.devices ?? []).find((device) => Number(device.id) === id);
      setServerId(server ? id : 0);
      setServerAddress(server?.ip ?? '');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Erro ao carregar as configurações');
    } finally {
      setLoading(false);
    }
  }, [post]);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (section: Section, action: () => Promise<{ ok: boolean; text: string }>) => {
    setFeedback(null);
    try {
      setFeedback({ section, ...(await action()) });
    } catch (err) {
      setFeedback({ section, ok: false, text: err instanceof Error ? err.message : 'Erro ao salvar' });
    }
  };
  const saved = { ok: true, text: 'Configuração salva.' };
  const feedbackFor = (section: Section) => (feedback?.section === section ? feedback : null);

  const savePush = () =>
    post('/set_configuration.fcgi', {
      push_server: {
        push_remote_address: (push.push_remote_address ?? '').trim(),
        push_request_period: Number(push.push_request_period),
        push_request_timeout: Number(push.push_request_timeout),
      },
    });

  const submitPush = (event: FormEvent) => {
    event.preventDefault();
    run('push', async () => {
      await savePush();
      return saved;
    });
  };

  const testPush = () =>
    run('push', async () => {
      await savePush();
      const outcome = await fcgiFetch<{ status: string }>('/api/push/poll', { method: 'POST', body: '{}' });
      return POLL_RESULTS[outcome.status] ?? { ok: false, text: `Resposta inesperada: ${outcome.status}` };
    });

  const submitMonitor = (event: FormEvent) => {
    event.preventDefault();
    run('monitor', async () => {
      await post('/set_configuration.fcgi', {
        monitor: {
          hostname: (monitor.hostname ?? '').trim(),
          port: (monitor.port ?? '').trim(),
          path: (monitor.path ?? '').trim(),
          request_timeout: (monitor.request_timeout ?? '').trim(),
        },
      });
      return saved;
    });
  };

  const testMonitor = () =>
    run('monitor', async () => {
      await fcgiFetch('/api/sip-call', { method: 'POST', body: '{}' });
      return { ok: true, text: 'Evento de teste (sip_call) enviado ao Monitor.' };
    });

  const submitTotp = (event: FormEvent) => {
    event.preventDefault();
    run('totp', async () => {
      const size = Number(totp.totp_window_size);
      const windows = Number(totp.totp_window_num);
      if (!Number.isInteger(size) || size < 1 || size > 3600) {
        return { ok: false, text: 'A janela deve ficar entre 1 e 3600 segundos.' };
      }
      if (!Number.isInteger(windows) || windows < 0 || windows > 10) {
        return { ok: false, text: 'As janelas aceitas devem ficar entre 0 e 10.' };
      }
      await post('/set_configuration.fcgi', {
        face_id: {
          totp_enabled: Number(totp.totp_enabled ?? '0'),
          totp_window_size: size,
          totp_window_num: windows,
          totp_single_use: Number(totp.totp_single_use ?? '0'),
        },
      });
      return saved;
    });
  };

  const submitRex = (event: FormEvent) => {
    event.preventDefault();
    run('rex', async () => {
      await fcgiFetch('/api/online/rex-log', { method: 'POST', body: '{}' });
      return { ok: true, text: 'Log REX enviado ao servidor (new_rex_log).' };
    });
  };

  const submitOnline = (event: FormEvent) => {
    event.preventDefault();
    run('online', async () => {
      const ip = serverAddress.trim();
      if (online === '1' && ip === '') {
        return { ok: false, text: 'Informe o endereço do servidor para ligar o modo online.' };
      }
      // The online server is a `devices` object that online_client.server_id points at.
      let id = serverId;
      if (ip !== '' && id > 0) {
        await post('/modify_objects.fcgi?object=devices', { object: 'devices', values: { ip }, where: { id } });
      } else if (ip !== '') {
        const created = await post<{ ids: number[] }>('/create_objects.fcgi?object=devices', {
          object: 'devices',
          values: [{ name: 'Servidor online', ip }],
        });
        id = created.ids[0]!;
        setServerId(id);
      }
      await post('/set_configuration.fcgi', {
        online_client: { server_id: id },
        general: { online: Number(online), local_identification: Number(local) },
      });
      return saved;
    });
  };

  const text = (values: Values, set: (next: Values) => void, key: string, placeholder = '') => (
    <input
      className={INPUT}
      value={values[key] ?? ''}
      placeholder={placeholder}
      onChange={(e) => set({ ...values, [key]: e.target.value })}
    />
  );

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">Configurações</h2>
        <p className="text-sm text-slate-400 mt-1">Para onde a leitora se conecta</p>
      </div>

      {loadError && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/20 p-4 text-sm text-rose-400">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-400">Carregando...</div>
      ) : (
        <>
          <Card
            title="Modo Push"
            description="A leitora pergunta ao seu servidor (GET /push) se há comandos, executa e responde em POST /result."
            feedback={feedbackFor('push')}
            onSubmit={submitPush}
            extra={
              <button
                type="button"
                onClick={testPush}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
              >
                Salvar e consultar agora
              </button>
            }
          >
            <Field
              label="Endereço do servidor"
              hint="IP:porta ou URL. Vazio desliga. Com Docker, um servidor no seu computador é host.docker.internal:porta."
            >
              {text(push, setPush, 'push_remote_address', 'host.docker.internal:3000')}
            </Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Intervalo entre consultas (s)">
                {text(push, setPush, 'push_request_period')}
              </Field>
              <Field label="Tempo limite (ms)">{text(push, setPush, 'push_request_timeout')}</Field>
            </div>
          </Card>

          <Card
            title="Monitor"
            description="A leitora envia os eventos (logs de acesso, portas, alarmes) para este endereço."
            feedback={feedbackFor('monitor')}
            onSubmit={submitMonitor}
            extra={
              <button
                type="button"
                onClick={testMonitor}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
              >
                Enviar evento de teste
              </button>
            }
          >
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Host">{text(monitor, setMonitor, 'hostname', 'host.docker.internal')}</Field>
              <Field label="Porta">{text(monitor, setMonitor, 'port', '8000')}</Field>
              <Field label="Caminho">{text(monitor, setMonitor, 'path', 'api/notifications')}</Field>
              <Field label="Tempo limite do envio (ms)">{text(monitor, setMonitor, 'request_timeout')}</Field>
            </div>
          </Card>

          <Card
            title="Modo Online"
            description="A cada identificação, a leitora consulta o servidor, que decide o acesso."
            feedback={feedbackFor('online')}
            onSubmit={submitOnline}
          >
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Modo online">
                <select className={INPUT} value={online} onChange={(e) => setOnline(e.target.value)}>
                  <option value="0">Desligado</option>
                  <option value="1">Ligado</option>
                </select>
              </Field>
              <Field label="Quem identifica">
                <select className={INPUT} value={local} onChange={(e) => setLocal(e.target.value)}>
                  <option value="1">A leitora (Pro)</option>
                  <option value="0">O servidor (Enterprise)</option>
                </select>
              </Field>
            </div>
            <Field label="Servidor online" hint="IP:porta ou URL do servidor que autoriza os acessos.">
              <input
                className={INPUT}
                value={serverAddress}
                placeholder="host.docker.internal:3000"
                onChange={(e) => setServerAddress(e.target.value)}
              />
            </Field>
          </Card>

          <Card
            title="Auditoria e QR dinâmico"
            description="Código TOTP exibido no app do usuário e validado pela leitora."
            feedback={feedbackFor('totp')}
            onSubmit={submitTotp}
          >
            <Field label="TOTP">
              <select
                className={INPUT}
                value={totp.totp_enabled ?? '0'}
                onChange={(e) => setTotp({ ...totp, totp_enabled: e.target.value })}
              >
                <option value="0">Desligado</option>
                <option value="1">Ligado</option>
              </select>
            </Field>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="Janela (s)">{text(totp, setTotp, 'totp_window_size')}</Field>
              <Field label="Janelas aceitas">{text(totp, setTotp, 'totp_window_num')}</Field>
              <Field label="Uso único">
                <select
                  className={INPUT}
                  value={totp.totp_single_use ?? '0'}
                  onChange={(e) => setTotp({ ...totp, totp_single_use: e.target.value })}
                >
                  <option value="0">Não</option>
                  <option value="1">Sim</option>
                </select>
              </Field>
            </div>
          </Card>

          <Card
            title="Log REX"
            description="Registra um acionamento de botoeira e envia new_rex_log ao servidor (exige o modo online ligado)."
            feedback={feedbackFor('rex')}
            onSubmit={submitRex}
            submitLabel="Enviar log"
          />
        </>
      )}
    </div>
  );
}
