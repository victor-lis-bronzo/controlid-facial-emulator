import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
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
  PRIMARY,
  SECONDARY,
  Unavailable,
} from '../components/ui.tsx';

type Values = Record<string, string>;
interface Feedback {
  ok: boolean;
  text: string;
}

const MB = 1024 * 1024;

function FeedbackLine({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null;
  return (
    <div role="status" className={`text-sm ${feedback.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
      {feedback.text}
    </div>
  );
}

function FileButton({ label, accept, onChange, disabled }: { label: string; accept: string; onChange: (e: ChangeEvent<HTMLInputElement>) => void; disabled?: boolean }) {
  return (
    <label className={`${SECONDARY} inline-block ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}>
      {label.split(' de ')[0]}
      <input type="file" accept={accept} className="sr-only" aria-label={label} onChange={onChange} disabled={disabled} />
    </label>
  );
}

// --- spoken messages -------------------------------------------------------------

const EVENTS = [
  { id: 'authorized', label: 'Acesso liberado' },
  { id: 'not_authorized', label: 'Acesso negado' },
  { id: 'not_identified', label: 'Usuário não identificado' },
  { id: 'use_mask', label: 'Use máscara' },
] as const;

const SOURCES = [
  { value: 'disabled', label: 'Desligada' },
  { value: 'default', label: 'Padrão' },
  { value: 'custom', label: 'Personalizada' },
];

const VOLUMES = [
  { value: '1', label: 'Normal' },
  { value: '2', label: 'Médio' },
  { value: '3', label: 'Alto' },
];

function MessagesPanel() {
  const { fcgiFetch, fcgiUploadChunks } = useFcgi();
  const [values, setValues] = useState<Values>({});
  const [has, setHas] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown = {}) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  useEffect(() => {
    (async () => {
      try {
        const [config, exists] = await Promise.all([
          post<{ buzzer?: Values }>('/get_configuration.fcgi', {
            buzzer: [...EVENTS.map((e) => `audio_message_${e.id}`), 'audio_message_volume_gain'],
          }),
          post<Record<string, boolean>>('/has_audio_access_messages.fcgi'),
        ]);
        setValues(config.buzzer ?? {});
        setHas(exists);
      } catch (err) {
        setLoadError(errorText(err, 'Erro ao carregar as mensagens sonoras'));
      } finally {
        setLoading(false);
      }
    })();
  }, [post]);

  const upload = async (event: string, label: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);
    if (!/\.wav$/i.test(file.name)) {
      setFeedback({ ok: false, text: 'O áudio deve ser um arquivo WAV.' });
      return;
    }
    if (file.size > 5 * MB) {
      setFeedback({ ok: false, text: 'O áudio deve ter no máximo 5 MB.' });
      return;
    }
    try {
      await fcgiUploadChunks(`/set_audio_access_message.fcgi?event=${event}`, file);
      setHas({ ...has, [event]: true });
      setFeedback({ ok: true, text: `Áudio de "${label}" enviado.` });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao enviar o áudio') });
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    for (const item of EVENTS) {
      if (values[`audio_message_${item.id}`] === 'custom' && !has[item.id]) {
        setFeedback({ ok: false, text: `Envie um áudio para "${item.label}" antes de usar a fonte Personalizada.` });
        return;
      }
    }
    try {
      const buzzer: Record<string, string | number> = {};
      for (const item of EVENTS) {
        buzzer[`audio_message_${item.id}`] = values[`audio_message_${item.id}`] ?? 'default';
      }
      buzzer.audio_message_volume_gain = Number(values.audio_message_volume_gain ?? '1');
      await post('/set_configuration.fcgi', { buzzer });
      setFeedback({ ok: true, text: 'Mensagens sonoras salvas.' });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao salvar') });
    }
  };

  if (loading) return <Loading />;

  return (
    <form
      aria-label="Mensagens sonoras"
      onSubmit={save}
      className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
    >
      <div>
        <h3 className="text-base font-semibold text-white">Mensagens sonoras</h3>
        <p className="text-sm text-slate-400 mt-1">O que a leitora fala após cada resultado. Áudio WAV até 5 MB.</p>
      </div>
      {loadError && <Notice tone="error">{loadError}</Notice>}
      <div className="space-y-3">
        {EVENTS.map((item) => (
          <div key={item.id} className="flex flex-wrap items-end gap-3 border-b border-slate-800/60 pb-3">
            <div className="flex-1 min-w-40">
              <div className="text-sm font-medium text-white">{item.label}</div>
              <div className="font-mono text-xs text-slate-500">{item.id}</div>
            </div>
            <div className="w-44">
              <Field label="Fonte">
                <select
                  className={INPUT}
                  aria-label={`Fonte de ${item.label}`}
                  value={values[`audio_message_${item.id}`] ?? 'default'}
                  onChange={(e) => setValues({ ...values, [`audio_message_${item.id}`]: e.target.value })}
                >
                  {SOURCES.map((source) => (
                    <option key={source.value} value={source.value}>
                      {source.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <FileButton
              label={`${has[item.id] ? 'Substituir' : 'Enviar áudio'} de ${item.label}`}
              accept=".wav,audio/wav"
              onChange={(e) => void upload(item.id, item.label, e)}
            />
            {has[item.id] && <Badge tone="ok">Enviado</Badge>}
          </div>
        ))}
      </div>
      <div className="w-44">
        <Field label="Volume">
          <select
            className={INPUT}
            value={values.audio_message_volume_gain ?? '1'}
            onChange={(e) => setValues({ ...values, audio_message_volume_gain: e.target.value })}
          >
            {VOLUMES.map((volume) => (
              <option key={volume.value} value={volume.value}>
                {volume.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <button type="submit" className={PRIMARY}>
        Salvar
      </button>
      <FeedbackLine feedback={feedback} />
    </form>
  );
}

// --- kiosk -----------------------------------------------------------------------

const KIOSK_KEYS = [
  'kiosk_mode_enabled',
  'kiosk_header_title',
  'kiosk_header_subtitle',
  'kiosk_message_title',
  'kiosk_message_subtitle',
  'kiosk_text_color',
  'kiosk_device_name',
];
const ICON_NAME = /^[A-Za-z0-9._-]{1,64}\.(png|jpe?g|svg)$/i;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function KioskPanel({ info }: { info: DeviceInfo }) {
  const { fcgiFetch, fcgiBinary } = useFcgi();
  const module = info.line === 'V8' ? 'guiFaceIDMax' : 'guiFaceID';
  const [state, setState] = useState<'loading' | 'unavailable' | 'ready'>('loading');
  const [values, setValues] = useState<Values>({});
  const [icons, setIcons] = useState<string[]>([]);
  const [maxFiles, setMaxFiles] = useState(4);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [iconFeedback, setIconFeedback] = useState<Feedback | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown = {}) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  const loadIcons = useCallback(async () => {
    const list = await fcgiFetch<{ icons?: { filename: string }[]; max_files?: number }>('/get_kiosk_icons_list.fcgi');
    setIcons((list.icons ?? []).map((icon) => icon.filename));
    setMaxFiles(list.max_files ?? 4);
  }, [fcgiFetch]);

  useEffect(() => {
    (async () => {
      try {
        await loadIcons();
      } catch {
        // 404: kiosk mode is only offered on the Max / V8.
        setState('unavailable');
        return;
      }
      try {
        const config = await post<Record<string, Values>>('/get_configuration.fcgi', { [module]: KIOSK_KEYS });
        setValues(config[module] ?? {});
      } catch (err) {
        setFeedback({ ok: false, text: errorText(err, 'Erro ao carregar o quiosque') });
      }
      setState('ready');
    })();
  }, [loadIcons, post, module]);

  if (state === 'loading') return <Loading />;
  if (state === 'unavailable') {
    return <Unavailable title="Modo quiosque" reason="Disponível no iDFace Max (V7) e em qualquer leitora V8." />;
  }

  const full = icons.length >= maxFiles;
  const text = (key: string, label: string) => (
    <Field label={label} error={errors[key]}>
      <input className={INPUT} value={values[key] ?? ''} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
    </Field>
  );

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    const color = values.kiosk_text_color ?? '';
    const found: Record<string, string> = {};
    if (!HEX_COLOR.test(color)) found.kiosk_text_color = 'Use uma cor no formato #RRGGBB.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    try {
      await post('/set_configuration.fcgi', {
        [module]: {
          kiosk_mode_enabled: values.kiosk_mode_enabled === '1' ? 1 : 0,
          kiosk_header_title: values.kiosk_header_title ?? '',
          kiosk_header_subtitle: values.kiosk_header_subtitle ?? '',
          kiosk_message_title: values.kiosk_message_title ?? '',
          kiosk_message_subtitle: values.kiosk_message_subtitle ?? '',
          kiosk_text_color: color,
          kiosk_device_name: values.kiosk_device_name ?? '',
        },
      });
      setFeedback({ ok: true, text: 'Quiosque salvo.' });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao salvar o quiosque') });
    }
  };

  const addIcon = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIconFeedback(null);
    if (full) {
      setIconFeedback({ ok: false, text: `Limite de ${String(maxFiles)} ícones atingido. Remova um para enviar outro.` });
      return;
    }
    if (!ICON_NAME.test(file.name)) {
      setIconFeedback({ ok: false, text: 'Formatos aceitos: PNG, JPG e SVG, com nome simples (letras, números, ponto, - e _).' });
      return;
    }
    if (file.size > MB) {
      setIconFeedback({ ok: false, text: 'O ícone deve ter no máximo 1 MB.' });
      return;
    }
    try {
      await fcgiBinary(`/set_kiosk_icon.fcgi?filename=${encodeURIComponent(file.name)}`, file);
      await loadIcons();
      setIconFeedback({ ok: true, text: `Ícone ${file.name} enviado.` });
    } catch (err) {
      setIconFeedback({ ok: false, text: errorText(err, 'Erro ao enviar o ícone') });
    }
  };

  const removeIcon = async (filename: string) => {
    setIconFeedback(null);
    try {
      await post(`/delete_kiosk_icon.fcgi?filename=${encodeURIComponent(filename)}`);
      await loadIcons();
    } catch (err) {
      setIconFeedback({ ok: false, text: errorText(err, 'Erro ao remover o ícone') });
    }
  };

  return (
    <form
      aria-label="Modo quiosque"
      onSubmit={save}
      className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">Modo quiosque</h3>
          <p className="text-sm text-slate-400 mt-1">Tela de recepção com título, mensagem e atalhos.</p>
        </div>
        <Badge tone={values.kiosk_mode_enabled === '1' ? 'ok' : 'neutral'}>
          {values.kiosk_mode_enabled === '1' ? 'Ligado' : 'Desligado'}
        </Badge>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-200">
        <input
          type="checkbox"
          checked={values.kiosk_mode_enabled === '1'}
          onChange={(e) => setValues({ ...values, kiosk_mode_enabled: e.target.checked ? '1' : '0' })}
        />
        Modo quiosque ligado
      </label>
      <div className="grid sm:grid-cols-2 gap-4">
        {text('kiosk_header_title', 'Título do cabeçalho')}
        {text('kiosk_header_subtitle', 'Subtítulo')}
        {text('kiosk_message_title', 'Título da mensagem')}
        {text('kiosk_message_subtitle', 'Subtítulo da mensagem')}
        {text('kiosk_text_color', 'Cor do texto')}
        {text('kiosk_device_name', 'Nome do dispositivo')}
      </div>
      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Ícones ({icons.length} de {maxFiles})
        </h4>
        <ul className="space-y-2">
          {icons.map((icon) => (
            <li key={icon} className="flex items-center justify-between rounded-lg border border-slate-800 px-3 py-2 text-sm">
              <span className="font-mono text-xs text-slate-300">{icon}</span>
              <button type="button" className="text-xs font-semibold text-rose-400 hover:text-rose-300 cursor-pointer" aria-label={`Remover ${icon}`} onClick={() => void removeIcon(icon)}>
                Remover
              </button>
            </li>
          ))}
        </ul>
        <FileButton label="Adicionar ícone" accept=".png,.jpg,.jpeg,.svg" onChange={(e) => void addIcon(e)} disabled={full} />
        {full ? (
          <p className="text-xs text-amber-400">Limite de {maxFiles} ícones atingido. Remova um para enviar outro.</p>
        ) : (
          <p className="text-xs text-slate-500">Formatos: PNG, JPG, SVG. O envio de um ícone além do limite é recusado.</p>
        )}
        <FeedbackLine feedback={iconFeedback} />
      </div>
      <button type="submit" className={PRIMARY}>
        Salvar
      </button>
      <FeedbackLine feedback={feedback} />
    </form>
  );
}

// --- streaming and video ---------------------------------------------------------

function StreamingPanel({ info }: { info: DeviceInfo }) {
  const { fcgiFetch, fcgiBinary, fcgiUploadChunks, fcgiExists } = useFcgi();
  const [values, setValues] = useState<Values>({});
  const [loading, setLoading] = useState(true);
  const [hasLogo, setHasLogo] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [logoFeedback, setLogoFeedback] = useState<Feedback | null>(null);
  const [videoFeedback, setVideoFeedback] = useState<Feedback | null>(null);
  const [progress, setProgress] = useState<{ name: string; current: number; total: number; size: number } | null>(null);
  const abort = useRef<AbortController | null>(null);

  const post = useCallback(
    <T,>(endpoint: string, body: unknown = {}) => fcgiFetch<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    [fcgiFetch],
  );

  useEffect(() => {
    (async () => {
      try {
        const [config, logo] = await Promise.all([
          post<{ onvif?: Values; video_stream?: Values }>('/get_configuration.fcgi', {
            onvif: ['rtsp_enabled', 'rtsp_port', 'rtsp_codec'],
            video_stream: ['max_bitrate'],
          }),
          fcgiExists('/get_streaming_logo.fcgi'),
        ]);
        setValues({ ...config.onvif, ...config.video_stream });
        setHasLogo(logo);
      } catch (err) {
        setFeedback({ ok: false, text: errorText(err, 'Erro ao carregar o streaming') });
      } finally {
        setLoading(false);
      }
    })();
  }, [post, fcgiExists]);

  if (loading) return <Loading />;

  const rtspOn = values.rtsp_enabled === '1';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    const found: Record<string, string> = {};
    const port = Number(values.rtsp_port);
    const bitrate = Number(values.max_bitrate);
    if (!/^\d+$/.test(values.rtsp_port ?? '') || port < 1 || port > 65535) found.rtsp_port = 'A porta deve ficar entre 1 e 65535.';
    if (!/^\d+$/.test(values.max_bitrate ?? '') || bitrate < 600 || bitrate > 6000) {
      found.max_bitrate = 'O bitrate deve ficar entre 600 e 6000.';
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    try {
      await post('/set_configuration.fcgi', {
        onvif: { rtsp_enabled: rtspOn ? 1 : 0, rtsp_port: port, rtsp_codec: values.rtsp_codec ?? 'mjpeg' },
        video_stream: { max_bitrate: bitrate },
      });
      setFeedback({ ok: true, text: 'Streaming salvo.' });
    } catch (err) {
      setFeedback({ ok: false, text: errorText(err, 'Erro ao salvar o streaming') });
    }
  };

  const uploadLogo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoFeedback(null);
    if (!/\.png$/i.test(file.name)) {
      setLogoFeedback({ ok: false, text: 'O logo deve ser um arquivo PNG.' });
      return;
    }
    if (file.size > MB) {
      setLogoFeedback({ ok: false, text: 'O logo deve ter no máximo 1 MB.' });
      return;
    }
    try {
      await fcgiBinary('/set_streaming_logo.fcgi', file);
      setHasLogo(true);
      setLogoFeedback({ ok: true, text: 'Logo enviado.' });
    } catch (err) {
      setLogoFeedback({ ok: false, text: errorText(err, 'Erro ao enviar o logo') });
    }
  };

  const removeLogo = async () => {
    setLogoFeedback(null);
    try {
      await post('/remove_streaming_logo.fcgi');
      setHasLogo(false);
    } catch (err) {
      setLogoFeedback({ ok: false, text: errorText(err, 'Erro ao remover o logo') });
    }
  };

  const uploadVideo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setVideoFeedback(null);
    if (!/\.mp4$/i.test(file.name)) {
      setVideoFeedback({ ok: false, text: 'O vídeo deve ser um arquivo MP4.' });
      return;
    }
    if (file.size > 20 * MB) {
      setVideoFeedback({ ok: false, text: 'O vídeo deve ter no máximo 20 MB.' });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    try {
      await fcgiUploadChunks('/send_video.fcgi', file, {
        signal: controller.signal,
        onProgress: (current, total) => setProgress({ name: file.name, current, total, size: file.size }),
      });
      await post('/set_custom_video.fcgi', { custom_video_enabled: 1, video_name: file.name });
      setVideoFeedback({ ok: true, text: `Vídeo ${file.name} enviado e ativado.` });
    } catch (err) {
      setVideoFeedback(
        controller.signal.aborted
          ? { ok: false, text: 'Envio cancelado.' }
          : { ok: false, text: errorText(err, 'Erro ao enviar o vídeo') },
      );
    } finally {
      abort.current = null;
      setProgress(null);
    }
  };

  const removeVideo = async () => {
    setVideoFeedback(null);
    try {
      await post('/remove_custom_video.fcgi');
      setVideoFeedback({ ok: true, text: 'Vídeo removido.' });
    } catch (err) {
      setVideoFeedback({ ok: false, text: errorText(err, 'Erro ao remover o vídeo') });
    }
  };

  const doneMb = progress ? Math.min(progress.size, (progress.current - 1) * 1024 * 1024) / MB : 0;

  return (
    <section aria-label="Streaming e vídeo" className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">Streaming e vídeo</h3>
          <p className="text-sm text-slate-400 mt-1 font-mono">
            rtsp://{info.ip}:{values.rtsp_port ?? '554'}/main_stream
          </p>
        </div>
        <Badge tone={rtspOn ? 'ok' : 'neutral'}>{rtspOn ? 'RTSP ligado' : 'RTSP desligado'}</Badge>
      </div>

      <form aria-label="Streaming" onSubmit={save} className="space-y-4">
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={rtspOn}
            onChange={(e) => setValues({ ...values, rtsp_enabled: e.target.checked ? '1' : '0' })}
          />
          RTSP ligado
        </label>
        <div className="grid sm:grid-cols-3 gap-4">
          <Field label="Porta RTSP" error={errors.rtsp_port}>
            <input className={INPUT} value={values.rtsp_port ?? ''} onChange={(e) => setValues({ ...values, rtsp_port: e.target.value })} />
          </Field>
          <Field label="Codec">
            <select className={INPUT} value={values.rtsp_codec ?? 'mjpeg'} onChange={(e) => setValues({ ...values, rtsp_codec: e.target.value })}>
              <option value="mjpeg">mjpeg</option>
              <option value="h264">h264</option>
            </select>
          </Field>
          <Field label="Bitrate máximo (600 a 6000)" error={errors.max_bitrate}>
            <input className={INPUT} value={values.max_bitrate ?? ''} onChange={(e) => setValues({ ...values, max_bitrate: e.target.value })} />
          </Field>
        </div>
        <button type="submit" className={PRIMARY}>
          Salvar
        </button>
        <FeedbackLine feedback={feedback} />
      </form>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-800 p-4 space-y-3">
          <div>
            <h4 className="text-sm font-semibold text-white">Logo da transmissão</h4>
            <p className="text-xs text-slate-400 mt-1">{hasLogo ? 'Logo personalizado enviado.' : 'PNG até 1 MB. Nenhum logo enviado.'}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <FileButton label="Enviar logo" accept=".png,image/png" onChange={(e) => void uploadLogo(e)} />
            <button type="button" className={SECONDARY} disabled={!hasLogo} onClick={() => void removeLogo()}>
              Remover logo
            </button>
          </div>
          <FeedbackLine feedback={logoFeedback} />
        </div>

        {info.line === 'V6' ? (
          <div className="rounded-lg border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <h4 className="text-sm font-semibold text-white">Vídeo de boas-vindas</h4>
              <Badge>Indisponível na V6</Badge>
            </div>
            <p className="text-xs text-slate-400">Vídeos personalizados exigem firmware V7 ou V8.</p>
          </div>
        ) : (
          <div className="rounded-lg border border-slate-800 p-4 space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-white">Vídeo de boas-vindas</h4>
              <p className="text-xs text-slate-400 mt-1">MP4 até 20 MB, enviado em partes.</p>
            </div>
            {progress ? (
              <div className="space-y-2">
                <div className="text-sm text-white">Enviando {progress.name}</div>
                <div className="text-xs text-slate-400">
                  Parte {progress.current} de {progress.total} · {doneMb.toFixed(0)} MB de {(progress.size / MB).toFixed(0)} MB
                </div>
                <button type="button" className={SECONDARY} onClick={() => abort.current?.abort()}>
                  Cancelar
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                <FileButton label="Enviar vídeo" accept=".mp4,video/mp4" onChange={(e) => void uploadVideo(e)} />
                <button type="button" className={SECONDARY} onClick={() => void removeVideo()}>
                  Remover vídeo
                </button>
              </div>
            )}
            <FeedbackLine feedback={videoFeedback} />
          </div>
        )}
      </div>
    </section>
  );
}

export function CustomizationPage() {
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
      <PageHeader title="Personalização" subtitle="Mensagens de voz, quiosque e transmissão de vídeo" />
      <MessagesPanel />
      <KioskPanel info={info} />
      <StreamingPanel info={info} />
    </div>
  );
}

