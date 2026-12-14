import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomizationPage } from './pages/CustomizationPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { callsTo, mockDevice, reply, sentTo, systemInfo } from './test/device-mock.ts';

function renderPage() {
  render(
    <AuthProvider>
      <CustomizationPage />
    </AuthProvider>,
  );
}

const BUZZER = {
  audio_message_authorized: 'default',
  audio_message_not_authorized: 'default',
  audio_message_not_identified: 'default',
  audio_message_use_mask: 'default',
  audio_message_volume_gain: '1',
};
const KIOSK = {
  kiosk_mode_enabled: '0',
  kiosk_header_title: '',
  kiosk_header_subtitle: '',
  kiosk_message_title: '',
  kiosk_message_subtitle: '',
  kiosk_text_color: '#FFFFFF',
  kiosk_device_name: '',
};

/** One `get_configuration` answers every module the screen asks for. */
function config(body: Record<string, unknown>) {
  return (_url: string, init?: RequestInit) => {
    const asked = Object.keys(JSON.parse(String(init?.body)) as object);
    return Object.fromEntries(asked.map((module) => [module, body[module] ?? {}]));
  };
}

function device(extra: Record<string, unknown> = {}) {
  return mockDevice({
    system_information: systemInfo(),
    get_configuration: config({
      buzzer: BUZZER,
      guiFaceID: KIOSK,
      guiFaceIDMax: KIOSK,
      onvif: { rtsp_enabled: '1', rtsp_port: '554', rtsp_codec: 'mjpeg' },
      video_stream: { max_bitrate: '2000' },
    }),
    has_audio_access_messages: { authorized: false, not_authorized: false, not_identified: false, use_mask: false },
    get_kiosk_icons_list: { icons: [{ filename: 'menu1.png' }], max_files: 4 },
    get_streaming_logo: reply(404),
    ...extra,
  });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('Customization screen', () => {
  it('shows loading, then the spoken messages, kiosk and streaming sections', async () => {
    device();
    renderPage();

    expect(screen.getByText('Carregando...')).toBeInTheDocument();
    expect(await screen.findByRole('form', { name: 'Mensagens sonoras' })).toBeInTheDocument();
    expect(await screen.findByRole('form', { name: 'Modo quiosque' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Streaming e vídeo' })).toBeInTheDocument();
    expect(screen.getByText('Ícones (1 de 4)')).toBeInTheDocument();
    expect(screen.getByText('rtsp://192.168.0.129:554/main_stream')).toBeInTheDocument();
  });

  it('saves the message sources and volume', async () => {
    const spy = device();
    renderPage();

    const form = await screen.findByRole('form', { name: 'Mensagens sonoras' });
    await userEvent.selectOptions(within(form).getByLabelText('Fonte de Acesso negado'), 'disabled');
    await userEvent.selectOptions(within(form).getByLabelText('Volume'), '3');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));

    expect(await within(form).findByText('Mensagens sonoras salvas.')).toBeInTheDocument();
    const calls = callsTo(spy, 'set_configuration').map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
    expect(calls.find((body) => 'buzzer' in body)).toEqual({
      buzzer: {
        audio_message_authorized: 'default',
        audio_message_not_authorized: 'disabled',
        audio_message_not_identified: 'default',
        audio_message_use_mask: 'default',
        audio_message_volume_gain: 3,
      },
    });
  });

  it('does not accept the custom source without an uploaded audio', async () => {
    const spy = device();
    renderPage();

    const form = await screen.findByRole('form', { name: 'Mensagens sonoras' });
    await userEvent.selectOptions(within(form).getByLabelText('Fonte de Use máscara'), 'custom');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));

    expect(within(form).getByText(/Envie um áudio para "Use máscara"/)).toBeInTheDocument();
    expect(callsTo(spy, 'set_configuration')).toHaveLength(0);
  });

  it('uploads a spoken message to its event', async () => {
    const spy = device({ set_audio_access_message: {} });
    renderPage();

    const input = await screen.findByLabelText('Enviar áudio de Acesso liberado');
    await userEvent.upload(input, new File(['abc'], 'ok.wav', { type: 'audio/wav' }));

    expect(await screen.findByText('Áudio de "Acesso liberado" enviado.')).toBeInTheDocument();
    const [upload] = callsTo(spy, 'set_audio_access_message');
    expect(String(upload![0])).toContain('event=authorized&');
    expect(String(upload![0])).toContain('current=1&total=1');
    expect(screen.getByLabelText('Substituir de Acesso liberado')).toBeInTheDocument();
  });

  it('refuses a fifth kiosk icon (limit state) and removes one', async () => {
    const spy = device({
      get_kiosk_icons_list: {
        icons: ['a.png', 'b.svg', 'c.jpg', 'd.jpeg'].map((filename) => ({ filename })),
        max_files: 4,
      },
      delete_kiosk_icon: {},
    });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Modo quiosque' });
    expect(within(form).getByText(/Limite de 4 ícones atingido/)).toBeInTheDocument();
    expect(within(form).getByLabelText('Adicionar ícone')).toBeDisabled();

    await userEvent.click(within(form).getByRole('button', { name: 'Remover a.png' }));
    await waitFor(() => expect(callsTo(spy, 'delete_kiosk_icon')).toHaveLength(1));
    expect(String(callsTo(spy, 'delete_kiosk_icon')[0]![0])).toContain('filename=a.png');
  });

  it('uploads a kiosk icon and validates the file name', async () => {
    const spy = device({ set_kiosk_icon: {} });
    renderPage();

    const input = await screen.findByLabelText('Adicionar ícone');
    await userEvent.upload(input, new File(['x'], 'ícone.gif', { type: 'image/gif' }), { applyAccept: false });
    expect(await screen.findByText(/Formatos aceitos: PNG, JPG e SVG/)).toBeInTheDocument();
    expect(callsTo(spy, 'set_kiosk_icon')).toHaveLength(0);

    await userEvent.upload(input, new File(['x'], 'menu2.svg', { type: 'image/svg+xml' }));
    expect(await screen.findByText('Ícone menu2.svg enviado.')).toBeInTheDocument();
    expect(String(callsTo(spy, 'set_kiosk_icon')[0]![0])).toContain('filename=menu2.svg');
  });

  it('validates the kiosk colour and saves with the V8 module name', async () => {
    const spy = device({ system_information: systemInfo({ version: '8.7.0' }) });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Modo quiosque' });
    const color = within(form).getByLabelText('Cor do texto');
    await userEvent.clear(color);
    await userEvent.type(color, 'branco');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(within(form).getByText('Use uma cor no formato #RRGGBB.')).toBeInTheDocument();

    await userEvent.clear(color);
    await userEvent.type(color, '#112233');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText('Quiosque salvo.')).toBeInTheDocument();
    const bodies = callsTo(spy, 'set_configuration').map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
    expect(bodies.some((body) => 'guiFaceIDMax' in body)).toBe(true);
  });

  it('shows the kiosk as unavailable when the device answers 404', async () => {
    device({ get_kiosk_icons_list: reply(404, { error: 'Kiosk mode is not available on this device.' }) });
    renderPage();

    const kiosk = await screen.findByRole('region', { name: 'Modo quiosque' });
    expect(within(kiosk).getByText('Indisponível')).toBeInTheDocument();
  });

  it('validates the bitrate and saves the streaming settings', async () => {
    const spy = device();
    renderPage();

    const form = await screen.findByRole('form', { name: 'Streaming' });
    const bitrate = within(form).getByLabelText(/bitrate máximo/i);
    await userEvent.clear(bitrate);
    await userEvent.type(bitrate, '100');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(within(form).getByText('O bitrate deve ficar entre 600 e 6000.')).toBeInTheDocument();

    await userEvent.clear(bitrate);
    await userEvent.type(bitrate, '4000');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText('Streaming salvo.')).toBeInTheDocument();
    const bodies = callsTo(spy, 'set_configuration').map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
    expect(bodies.find((body) => 'onvif' in body)).toEqual({
      onvif: { rtsp_enabled: 1, rtsp_port: 554, rtsp_codec: 'mjpeg' },
      video_stream: { max_bitrate: 4000 },
    });
  });

  it('uploads the welcome video in 1 MiB chunks and then activates it', async () => {
    const spy = device({ send_video: {}, set_custom_video: {} });
    renderPage();

    const input = await screen.findByLabelText('Enviar vídeo');
    await userEvent.upload(input, new File([new Uint8Array(2 * 1024 * 1024 + 5)], 'boas-vindas.mp4', { type: 'video/mp4' }));

    expect(await screen.findByText('Vídeo boas-vindas.mp4 enviado e ativado.')).toBeInTheDocument();
    const chunks = callsTo(spy, 'send_video');
    expect(chunks).toHaveLength(3);
    expect(String(chunks[2]![0])).toContain('current=3&total=3');
    expect(sentTo(spy, 'set_custom_video')).toEqual({ custom_video_enabled: 1, video_name: 'boas-vindas.mp4' });
  });

  it('shows the video as unavailable on V6 and uploads the streaming logo', async () => {
    const spy = device({
      system_information: systemInfo({ max: false, version: '6.24.0' }),
      get_kiosk_icons_list: reply(404),
      set_streaming_logo: {},
    });
    renderPage();

    expect(await screen.findByText('Indisponível na V6')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enviar vídeo')).not.toBeInTheDocument();

    await userEvent.upload(await screen.findByLabelText('Enviar logo'), new File(['png'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByText('Logo enviado.')).toBeInTheDocument();
    expect(callsTo(spy, 'set_streaming_logo')).toHaveLength(1);
  });

  it('shows the error when the device cannot be read', async () => {
    mockDevice({ system_information: reply(500, { error: 'Sem resposta' }) });
    renderPage();
    expect(await screen.findByText('Sem resposta')).toBeInTheDocument();
  });
});
