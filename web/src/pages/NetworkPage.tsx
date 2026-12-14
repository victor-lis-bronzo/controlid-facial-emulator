import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorText } from '../lib/format.ts';
import { useFcgi } from '../hooks/useFcgi.ts';
import { useDeviceInfo } from '../hooks/useDeviceInfo.ts';
import type { DeviceInfo } from '../lib/device.ts';
import {
  Badge,
  Field,
  INPUT,
  Loading,
  Notice,
  PageHeader,
  Panel,
  PRIMARY,
  SECONDARY,
  Unavailable,
} from '../components/ui.tsx';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isIpv4(value: string): boolean {
  return IPV4.test(value) && value.split('.').every((part) => Number(part) <= 255);
}

function isNetmask(value: string): boolean {
  if (!isIpv4(value)) return false;
  const bits = value
    .split('.')
    .map((part) => Number(part).toString(2).padStart(8, '0'))
    .join('');
  return /^1*0*$/.test(bits);
}

/** `set_system_network` answers `{ result }` on V8 (docs). */
const NETWORK_RESULTS: Record<number, string> = {
  0: 'IP inválido.',
  1: 'Máscara inválida.',
  2: 'Gateway inválido.',
  3: 'Porta inválida.',
  4: 'A leitora não conseguiu aplicar a rede.',
  6: 'Falha ao configurar o SSL.',
  7: 'IP indisponível.',
};

const WIFI_RESULTS: Record<number, { ok: boolean; text: string }> = {
  0: { ok: true, text: 'Conectado à rede.' },
  1: { ok: false, text: 'Senha incorreta.' },
  2: { ok: false, text: 'Rede não encontrada.' },
  3: { ok: false, text: 'Tempo esgotado ao conectar.' },
  4: { ok: false, text: 'Erro desconhecido ao conectar.' },
};

interface Form {
  ip: string;
  netmask: string;
  gateway: string;
  web_server_port: string;
  primary_dns: string;
  secondary_dns: string;
  device_hostname: string;
  dhcp_enabled: boolean;
  ten_mbps: boolean;
  ssl_enabled: boolean;
}

function formFrom(info: DeviceInfo): Form {
  const n = info.network;
  return {
    ip: String(n.ip ?? ''),
    netmask: String(n.netmask ?? ''),
    gateway: String(n.gateway ?? ''),
    web_server_port: String(n.web_server_port ?? ''),
    primary_dns: String(n.primary_dns ?? ''),
    secondary_dns: String(n.secondary_dns ?? ''),
    device_hostname: String(n.device_hostname ?? ''),
    dhcp_enabled: n.dhcp_enabled === true,
    ten_mbps: n.ten_mbps === true,
    ssl_enabled: n.ssl_enabled === true,
  };
}

type Errors = Partial<Record<keyof Form, string>>;

function validateNetwork(form: Form): Errors {
  const errors: Errors = {};
  if (!isIpv4(form.ip)) errors.ip = `Endereço IPv4 inválido${form.ip ? ` (${form.ip})` : ''}.`;
  if (!isNetmask(form.netmask)) errors.netmask = 'Máscara inválida.';
  if (!isIpv4(form.gateway)) errors.gateway = 'Gateway inválido.';
  const port = Number(form.web_server_port);
  if (!/^\d+$/.test(form.web_server_port) || port < 1 || port > 65535) {
    errors.web_server_port = 'A porta deve ficar entre 1 e 65535.';
  }
  if (!isIpv4(form.primary_dns)) errors.primary_dns = 'DNS inválido.';
  if (form.secondary_dns !== '' && !isIpv4(form.secondary_dns)) errors.secondary_dns = 'DNS inválido.';
  if (form.device_hostname.length > 63) errors.device_hostname = 'No máximo 63 caracteres.';
  return errors;
}

interface WifiNetwork {
  ssid: string;
  bssid: string;
  freq: number;
  signal: number;
}

interface WifiData {
  source?: string;
  status?: string;
  connected_ssid?: string;
  priority?: string;
}

const WIFI_SOURCES = [
  { value: 'disabled', label: 'Desligado' },
  { value: 'internal', label: 'Interno' },
  { value: 'usb', label: 'USB' },
];

function WiredCard({ info }: { info: DeviceInfo }) {
  const { fcgiFetch } = useFcgi();
  const [form, setForm] = useState<Form>(() => formFrom(info));
  const [errors, setErrors] = useState<Errors>({});
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [conflict, setConflict] = useState<{ ok: boolean; text: string } | null>(null);
  const [iface, setIface] = useState('0');

  const post = <T,>(endpoint: string, body: unknown) =>
    fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) });
  const set = (key: keyof Form, value: string | boolean) => setForm({ ...form, [key]: value });

  const text = (key: keyof Form, label: string, hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      <input className={INPUT} value={String(form[key])} onChange={(e) => set(key, e.target.value)} />
    </Field>
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    const found = validateNetwork(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setFeedback({ ok: false, text: 'Não foi possível salvar: corrija os campos indicados.' });
      return;
    }
    try {
      const body: Record<string, unknown> = {
        ip: form.ip,
        netmask: form.netmask,
        gateway: form.gateway,
        web_server_port: Number(form.web_server_port),
        primary_dns: form.primary_dns,
        device_hostname: form.device_hostname,
        dhcp_enabled: form.dhcp_enabled,
        ten_mbps: form.ten_mbps,
        ssl_enabled: form.ssl_enabled,
      };
      if (form.secondary_dns !== '') body.secondary_dns = form.secondary_dns;
      const out = await post<{ result?: number }>('/set_system_network.fcgi', body);
      if (out.result !== undefined && out.result !== 5) {
        setFeedback({ ok: false, text: `Não foi possível salvar: ${NETWORK_RESULTS[out.result] ?? `resultado ${String(out.result)}`}` });
        return;
      }
      setFeedback({ ok: true, text: 'Rede salva.' });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao salvar a rede') });
    }
  };

  const checkConflict = async () => {
    setConflict(null);
    if (!isIpv4(form.ip)) {
      setErrors({ ...errors, ip: `Endereço IPv4 inválido${form.ip ? ` (${form.ip})` : ''}.` });
      return;
    }
    try {
      const out = await post<{ conflict: boolean }>('/check_ip_conflict.fcgi', { ip: form.ip, interface: iface });
      setConflict(
        out.conflict
          ? { ok: false, text: 'Conflito: outro dispositivo já usa este IP.' }
          : { ok: true, text: 'Nenhum conflito encontrado.' },
      );
    } catch (err) {
      setConflict({ ok: false, text: errorText(err, 'Erro ao verificar o IP') });
    }
  };

  const checkbox = (key: 'dhcp_enabled' | 'ten_mbps' | 'ssl_enabled', label: string) => (
    <label className="flex items-center gap-2 text-sm text-slate-200">
      <input type="checkbox" checked={form[key]} onChange={(e) => set(key, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <form
      aria-label="Rede cabeada"
      onSubmit={submit}
      className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
    >
      <div>
        <h3 className="text-base font-semibold text-white">Rede cabeada</h3>
        <p className="text-sm text-slate-400 mt-1">O emulador guarda os valores; não muda a rede de verdade.</p>
      </div>
      <div className="grid sm:grid-cols-3 gap-4">
        {text('ip', 'IP')}
        {text('netmask', 'Máscara')}
        {text('gateway', 'Gateway')}
        {text('web_server_port', 'Porta do servidor web')}
        {text('primary_dns', 'DNS primário')}
        {text('secondary_dns', 'DNS secundário')}
        {text('device_hostname', 'Hostname')}
      </div>
      <div className="flex flex-wrap gap-6">
        {checkbox('dhcp_enabled', 'DHCP')}
        {checkbox('ten_mbps', 'Forçar 10 Mbps')}
        {checkbox('ssl_enabled', 'SSL')}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <button type="submit" className={PRIMARY}>
          Salvar
        </button>
        {info.line === 'V8' && (
          <div className="w-36">
            <Field label="Interface">
              <select className={INPUT} value={iface} onChange={(e) => setIface(e.target.value)}>
                <option value="0">Cabeada</option>
                <option value="1">Wi-Fi</option>
              </select>
            </Field>
          </div>
        )}
        <button type="button" className={SECONDARY} onClick={checkConflict}>
          Verificar conflito de IP
        </button>
        {conflict && (
          <span role="status" className={`text-sm ${conflict.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
            {conflict.text}
          </span>
        )}
      </div>
      {feedback && (
        <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
          {feedback.text}
        </div>
      )}
    </form>
  );
}

function WifiCard() {
  const { fcgiFetch } = useFcgi();
  const [data, setData] = useState<WifiData | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [psk, setPsk] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown = {}) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  const load = useCallback(async () => {
    try {
      setData(await post<WifiData>('/get_wifi_data.fcgi'));
    } catch (err) {
      setLoadError(errorText(err, 'Erro ao carregar o Wi-Fi'));
    }
  }, [post]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<void>) => {
    setFeedback(null);
    try {
      await action();
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro na operação de Wi-Fi') });
    }
  };

  const changeSource = (source: string) =>
    run(async () => {
      await post('/set_wifi_source.fcgi', { source });
      setNetworks([]);
      await load();
    });

  const scan = () =>
    run(async () => {
      const out = await post<{ networks?: WifiNetwork[] }>('/wifi_scan.fcgi');
      setNetworks(out.networks ?? []);
    });

  const connect = () =>
    run(async () => {
      const out = await post<{ result: number }>('/set_wifi_settings.fcgi', { ssid: selected, psk });
      setFeedback(WIFI_RESULTS[out.result] ?? { ok: false, text: `Resultado inesperado: ${String(out.result)}` });
      if (out.result === 0) {
        setSelected(null);
        setPsk('');
        await load();
      }
    });

  const forget = () =>
    run(async () => {
      await post('/forget_wifi_connected_network.fcgi');
      await load();
    });

  const connected = data?.status === 'connected';

  return (
    <Panel
      title="Wi-Fi"
      description="Leitora V8 · adaptador interno"
      badge={<Badge tone={connected ? 'ok' : 'neutral'}>{connected ? 'Conectado' : 'Desconectado'}</Badge>}
    >
      {loadError && <Notice tone="error">{loadError}</Notice>}
      <div className="grid sm:grid-cols-3 gap-4">
        <Field label="Origem">
          <select
            className={INPUT}
            value={data?.source ?? 'disabled'}
            onChange={(e) => void changeSource(e.target.value)}
          >
            {WIFI_SOURCES.map((source) => (
              <option key={source.value} value={source.value}>
                {source.label}
              </option>
            ))}
          </select>
        </Field>
        <div>
          <div className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">Rede atual</div>
          <div className="text-sm text-white py-2">
            {data?.connected_ssid ? `${data.connected_ssid} (prioridade: ${data.priority === 'wireless' ? 'Wi-Fi' : 'cabeada'})` : '—'}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={SECONDARY} onClick={() => void scan()}>
          Buscar redes
        </button>
        <button type="button" className={SECONDARY} onClick={() => void forget()} disabled={!data?.connected_ssid}>
          Esquecer rede
        </button>
      </div>
      {networks.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="py-2 pr-4 font-semibold">Rede</th>
                <th className="py-2 pr-4 font-semibold">BSSID</th>
                <th className="py-2 pr-4 font-semibold">Canal</th>
                <th className="py-2 pr-4 font-semibold">Sinal</th>
                <th className="py-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {networks.map((network) => (
                <tr key={network.bssid}>
                  <td className="py-3 pr-4 text-white">{network.ssid}</td>
                  <td className="py-3 pr-4 font-mono text-xs text-slate-400">{network.bssid}</td>
                  <td className="py-3 pr-4 text-slate-300">{network.freq} MHz</td>
                  <td className="py-3 pr-4 text-slate-300">{network.signal} dBm</td>
                  <td className="py-3">
                    {data?.connected_ssid === network.ssid ? (
                      <Badge tone="ok">Conectada</Badge>
                    ) : (
                      <button
                        type="button"
                        className={SECONDARY}
                        aria-label={`Conectar a ${network.ssid}`}
                        onClick={() => {
                          setSelected(network.ssid);
                          setPsk('');
                        }}
                      >
                        Conectar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-64">
            <Field label={`Senha de ${selected}`} hint="Deixe vazio para uma rede aberta.">
              <input type="password" className={INPUT} value={psk} onChange={(e) => setPsk(e.target.value)} />
            </Field>
          </div>
          <button type="button" className={PRIMARY} onClick={() => void connect()}>
            Conectar à rede
          </button>
        </div>
      )}
      {feedback && (
        <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
          {feedback.text}
        </div>
      )}
      <p className="text-xs text-slate-500">
        Ao conectar, a leitora informa: senha incorreta, rede não encontrada, tempo esgotado ou erro desconhecido.
      </p>
    </Panel>
  );
}

function SnmpCard() {
  const { fcgiFetch } = useFcgi();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fcgiFetch<{ snmp_agent?: { snmp_enabled?: string } }>('/get_configuration.fcgi', {
      method: 'POST',
      body: JSON.stringify({ snmp_agent: ['snmp_enabled'] }),
    })
      .then((out) => setEnabled(out.snmp_agent?.snmp_enabled === '1'))
      .catch((err) => setFeedback({ ok: false, text: errorText(err, 'Erro ao carregar o SNMP') }));
  }, [fcgiFetch]);

  const toggle = async (next: boolean) => {
    setFeedback(null);
    try {
      await fcgiFetch('/set_configuration.fcgi', {
        method: 'POST',
        body: JSON.stringify({ snmp_agent: { snmp_enabled: next ? 1 : 0 } }),
      });
      setEnabled(next);
      setFeedback({ ok: true, text: next ? 'SNMP ligado.' : 'SNMP desligado.' });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao salvar o SNMP') });
    }
  };

  return (
    <Panel
      title="SNMP"
      description="Expõe dados da leitora para monitoramento via SNMP."
      badge={<Badge tone={enabled ? 'ok' : 'neutral'}>{enabled ? 'Ligado' : 'Desligado'}</Badge>}
    >
      <label className="flex items-center gap-2 text-sm text-slate-200">
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Agente SNMP ligado
      </label>
      {feedback && (
        <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
          {feedback.text}
        </div>
      )}
    </Panel>
  );
}

export function NetworkPage() {
  const { info, loading, error } = useDeviceInfo();

  if (loading) return <Loading />;
  if (error || !info) {
    return (
      <div className="max-w-4xl mx-auto">
        <Notice tone="error">{error ?? 'Não foi possível ler a leitora.'}</Notice>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <PageHeader title="Rede e Wi-Fi" subtitle="Endereço da leitora, Wi-Fi e SNMP" />
      <WiredCard info={info} />
      {info.line === 'V8' ? (
        <WifiCard />
      ) : (
        <Unavailable
          title="Wi-Fi"
          reason={`Disponível apenas em firmware V8. Esta leitora está na linha ${info.line}. Troque o firmware para 8.x para usar Wi-Fi.`}
        />
      )}
      <SnmpCard />
    </div>
  );
}
