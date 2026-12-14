import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { errorText } from '../lib/format.ts';
import { useFcgi } from '../hooks/useFcgi.ts';
import { useDeviceInfo } from '../hooks/useDeviceInfo.ts';
import { sipAvailable } from '../lib/device.ts';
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
  type Tone,
} from '../components/ui.tsx';

const KEYS = [
  'enabled',
  'server_ip',
  'server_port',
  'login',
  'password',
  'audio_codecs_enabled',
  'auto_call_target',
  'auto_answer_enabled',
  'open_door_enabled',
];

type Values = Record<string, string>;

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_ICON_BYTES = 1024 * 1024;

interface Status {
  status: number;
  in_call: boolean;
}

interface Feedback {
  ok: boolean;
  text: string;
}

function FeedbackLine({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null;
  return (
    <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
      {feedback.text}
    </div>
  );
}

function SipContent() {
  const { fcgiFetch, fcgiUploadChunks, fcgiBinary, fcgiExists, fcgiBlob } = useFcgi();
  const [values, setValues] = useState<Values>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status | null>(null);
  const [target, setTarget] = useState('');
  const [hasAudio, setHasAudio] = useState(false);
  const [hasIcon, setHasIcon] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [callFeedback, setCallFeedback] = useState<Feedback | null>(null);
  const [formFeedback, setFormFeedback] = useState<Feedback | null>(null);
  const [audioFeedback, setAudioFeedback] = useState<Feedback | null>(null);
  const [iconFeedback, setIconFeedback] = useState<Feedback | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown = {}) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  const refreshStatus = useCallback(async () => setStatus(await post<Status>('/get_sip_status.fcgi')), [post]);

  useEffect(() => {
    (async () => {
      try {
        const [config, , audio, icon] = await Promise.all([
          post<{ pjsip?: Values }>('/get_configuration.fcgi', { pjsip: KEYS }),
          refreshStatus(),
          post<{ file_exists: boolean }>('/has_pjsip_audio_message.fcgi'),
          fcgiExists('/get_phone_icon.fcgi'),
        ]);
        setValues(config.pjsip ?? {});
        setHasAudio(audio.file_exists);
        setHasIcon(icon);
      } catch (err) {
        setLoadError(errorText(err, 'Erro ao carregar a interfonia'));
      } finally {
        setLoading(false);
      }
    })();
  }, [post, refreshStatus, fcgiExists]);

  if (loading) return <Loading />;

  const flag = (key: string) => values[key] === '1';
  const setFlag = (key: string, on: boolean) => setValues({ ...values, [key]: on ? '1' : '0' });
  const text = (key: string, label: string, hint?: string, type = 'text') => (
    <Field label={label} hint={hint} error={errors[key]}>
      <input
        type={type}
        className={INPUT}
        value={values[key] ?? ''}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
    </Field>
  );

  const call = async (conference: boolean) => {
    setCallFeedback(null);
    if (!conference && target.trim() === '') {
      setCallFeedback({ ok: false, text: 'Informe o ramal de destino.' });
      return;
    }
    try {
      await post(conference ? '/make_sip_conference.fcgi' : '/make_sip_call.fcgi', conference ? {} : { target: target.trim() });
      await refreshStatus();
      setCallFeedback({ ok: true, text: 'Notificação sip_call enviada ao servidor Monitor.' });
    } catch (err) {
      setCallFeedback({ ok: false, text: errorText(err, 'Erro ao iniciar a chamada') });
    }
  };

  const hangUp = async () => {
    setCallFeedback(null);
    try {
      await post('/finalize_sip_call.fcgi');
      await refreshStatus();
    } catch (err) {
      setCallFeedback({ ok: false, text: errorText(err, 'Erro ao encerrar a chamada') });
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setFormFeedback(null);
    const found: Record<string, string> = {};
    const port = Number(values.server_port);
    if (!/^\d+$/.test(values.server_port ?? '') || port < 1 || port > 65535) {
      found.server_port = 'A porta deve ficar entre 1 e 65535.';
    }
    if (flag('enabled') && (values.server_ip ?? '').trim() === '') {
      found.server_ip = 'Informe o servidor para ligar a interfonia.';
    }
    if ((values.password ?? '').length > 64) found.password = 'No máximo 64 caracteres.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    try {
      await post('/set_configuration.fcgi', {
        pjsip: {
          enabled: Number(flag('enabled')),
          server_ip: (values.server_ip ?? '').trim(),
          server_port: port,
          login: values.login ?? '',
          password: values.password ?? '',
          audio_codecs_enabled: values.audio_codecs_enabled ?? '',
          auto_call_target: values.auto_call_target ?? '',
          auto_answer_enabled: Number(flag('auto_answer_enabled')),
          open_door_enabled: Number(flag('open_door_enabled')),
        },
      });
      await refreshStatus();
      setFormFeedback({ ok: true, text: 'Configuração salva.' });
    } catch (err) {
      setFormFeedback({ ok: false, text: errorText(err, 'Erro ao salvar') });
    }
  };

  const uploadAudio = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAudioFeedback(null);
    if (!/\.wav$/i.test(file.name)) {
      setAudioFeedback({ ok: false, text: 'O toque deve ser um arquivo WAV.' });
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setAudioFeedback({ ok: false, text: 'O toque deve ter no máximo 5 MB.' });
      return;
    }
    try {
      await fcgiUploadChunks('/set_pjsip_audio_message.fcgi', file);
      setHasAudio(true);
      setAudioFeedback({ ok: true, text: `Toque ${file.name} enviado.` });
    } catch (err) {
      setAudioFeedback({ ok: false, text: errorText(err, 'Erro ao enviar o toque') });
    }
  };

  const downloadAudio = async () => {
    setAudioFeedback(null);
    try {
      const blob = await fcgiBlob('/get_pjsip_audio_message.fcgi');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'toque.wav';
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setAudioFeedback({ ok: false, text: errorText(err, 'Erro ao baixar o toque') });
    }
  };

  const uploadIcon = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setIconFeedback(null);
    if (!/\.png$/i.test(file.name)) {
      setIconFeedback({ ok: false, text: 'O ícone deve ser um arquivo PNG.' });
      return;
    }
    if (file.size > MAX_ICON_BYTES) {
      setIconFeedback({ ok: false, text: 'O ícone deve ter no máximo 1 MB.' });
      return;
    }
    try {
      await fcgiBinary('/set_phone_icon.fcgi', file);
      setHasIcon(true);
      setIconFeedback({ ok: true, text: `Ícone ${file.name} enviado.` });
    } catch (err) {
      setIconFeedback({ ok: false, text: errorText(err, 'Erro ao enviar o ícone') });
    }
  };

  const removeIcon = async () => {
    setIconFeedback(null);
    try {
      await post('/remove_phone_icon.fcgi');
      setHasIcon(false);
    } catch (err) {
      setIconFeedback({ ok: false, text: errorText(err, 'Erro ao restaurar o ícone') });
    }
  };

  const connected = status?.status === 200;
  const statusTone: Tone = connected ? 'ok' : 'neutral';
  const fileButton = `${SECONDARY} inline-block`;

  return (
    <>
      {loadError && <Notice tone="error">{loadError}</Notice>}

      <Panel
        title="Status"
        description={values.server_ip ? `Servidor ${values.server_ip}:${values.server_port ?? ''}` : 'Nenhum servidor configurado'}
        badge={
          <Badge tone={statusTone}>
            {connected ? 'Conectado (200)' : `Desligado (${String(status?.status ?? -1)})`}
          </Badge>
        }
      >
        {status?.in_call ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="warn">Em chamada</Badge>
            <button type="button" className={SECONDARY} onClick={() => void hangUp()}>
              Encerrar chamada
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56">
              <Field label="Ramal de destino" hint="A chamada só inicia com a leitora na tela inicial ou em identificação.">
                <input className={INPUT} value={target} onChange={(e) => setTarget(e.target.value)} />
              </Field>
            </div>
            <button type="button" className={PRIMARY} onClick={() => void call(false)}>
              Ligar
            </button>
            <button type="button" className={SECONDARY} onClick={() => void call(true)}>
              Conferência no destino padrão
            </button>
          </div>
        )}
        <FeedbackLine feedback={callFeedback} />
      </Panel>

      <form
        aria-label="Conta e servidor"
        onSubmit={save}
        className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
      >
        <h3 className="text-base font-semibold text-white">Conta e servidor</h3>
        <div className="grid sm:grid-cols-3 gap-4">
          {text('server_ip', 'Servidor')}
          {text('server_port', 'Porta')}
          {text('login', 'Ramal / login')}
          {text('password', 'Senha', undefined, 'password')}
          {text('audio_codecs_enabled', 'Codecs', 'Ex.: PCMU/8000/1;PCMA/8000/1')}
          {text('auto_call_target', 'Destino automático')}
        </div>
        <div className="flex flex-wrap gap-6">
          {(
            [
              ['enabled', 'SIP ligado'],
              ['auto_answer_enabled', 'Atender automaticamente'],
              ['open_door_enabled', 'Abrir porta com DTMF'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm text-slate-200">
              <input type="checkbox" checked={flag(key)} onChange={(e) => setFlag(key, e.target.checked)} />
              {label}
            </label>
          ))}
        </div>
        <button type="submit" className={PRIMARY}>
          Salvar
        </button>
        <FeedbackLine feedback={formFeedback} />
      </form>

      <div className="grid md:grid-cols-2 gap-6">
        <Panel title="Toque personalizado" description={hasAudio ? 'Toque personalizado enviado.' : 'WAV até 5 MB. Nenhum arquivo enviado.'}>
          <div className="flex flex-wrap gap-3">
            <label className={fileButton}>
              Enviar WAV
              <input type="file" accept=".wav,audio/wav" className="sr-only" aria-label="Enviar WAV" onChange={uploadAudio} />
            </label>
            <button type="button" className={SECONDARY} disabled={!hasAudio} onClick={() => void downloadAudio()}>
              Baixar
            </button>
          </div>
          <FeedbackLine feedback={audioFeedback} />
        </Panel>

        <Panel
          title="Ícone do botão de chamada"
          description={hasIcon ? 'Ícone personalizado em uso.' : 'PNG até 1 MB. Usando o ícone padrão.'}
        >
          <div className="flex flex-wrap gap-3">
            <label className={fileButton}>
              Enviar PNG
              <input type="file" accept=".png,image/png" className="sr-only" aria-label="Enviar PNG" onChange={uploadIcon} />
            </label>
            <button type="button" className={SECONDARY} disabled={!hasIcon} onClick={() => void removeIcon()}>
              Restaurar padrão
            </button>
          </div>
          <FeedbackLine feedback={iconFeedback} />
        </Panel>
      </div>
    </>
  );
}

export function SipPage() {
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
      <PageHeader title="Interfonia SIP" subtitle="Chamadas da leitora para um ramal" />
      {sipAvailable(info) ? (
        <SipContent />
      ) : (
        <Panel title="Interfonia SIP" badge={<Badge tone="warn">Requer licença Pro</Badge>}>
          <p className="text-sm text-slate-300">
            Esta leitora é um {info.model} com licença Lite. A interfonia SIP exige um degrau Pro.
          </p>
          <Link to="/admin/capacity" className={`${SECONDARY} inline-block`}>
            Ver licença e capacidade
          </Link>
        </Panel>
      )}
    </div>
  );
}
