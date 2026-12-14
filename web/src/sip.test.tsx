import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SipPage } from './pages/SipPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { callsTo, mockDevice, reply, sentTo, systemInfo } from './test/device-mock.ts';

function renderPage() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <SipPage />
      </MemoryRouter>
    </AuthProvider>,
  );
}

const PJSIP = {
  enabled: '1',
  server_ip: 'sip.empresa.local',
  server_port: '5060',
  login: '501',
  password: '',
  audio_codecs_enabled: 'PCMU/8000/1;PCMA/8000/1',
  auto_call_target: '',
  auto_answer_enabled: '0',
  open_door_enabled: '0',
};

function sipDevice(extra: Record<string, unknown> = {}) {
  return mockDevice({
    system_information: systemInfo(),
    get_configuration: { pjsip: PJSIP },
    get_sip_status: { status: 200, in_call: false },
    has_pjsip_audio_message: { file_exists: false },
    get_phone_icon: reply(404),
    ...extra,
  });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('SIP screen', () => {
  it('shows loading, then the status and the account', async () => {
    sipDevice();
    renderPage();

    expect(screen.getByText('Carregando...')).toBeInTheDocument();
    expect(await screen.findByText('Conectado (200)')).toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'Conta e servidor' });
    expect(within(form).getByLabelText('Servidor')).toHaveValue('sip.empresa.local');
    expect(screen.getByText(/Usando o ícone padrão/)).toBeInTheDocument();
  });

  it('places a call and ends it', async () => {
    let inCall = false;
    const spy = sipDevice({
      get_sip_status: () => ({ status: 200, in_call: inCall }),
      make_sip_call: () => {
        inCall = true;
        return {};
      },
      finalize_sip_call: () => {
        inCall = false;
        return {};
      },
    });
    renderPage();

    await userEvent.type(await screen.findByLabelText(/ramal de destino/i), '503');
    await userEvent.click(screen.getByRole('button', { name: 'Ligar' }));

    expect(await screen.findByText('Em chamada')).toBeInTheDocument();
    expect(sentTo(spy, 'make_sip_call')).toEqual({ target: '503' });
    expect(screen.getByText(/sip_call enviada ao servidor Monitor/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Encerrar chamada' }));
    expect(await screen.findByRole('button', { name: 'Ligar' })).toBeInTheDocument();
  });

  it('refuses a call without a target', async () => {
    const spy = sipDevice();
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Ligar' }));
    expect(screen.getByText('Informe o ramal de destino.')).toBeInTheDocument();
    expect(callsTo(spy, 'make_sip_call')).toHaveLength(0);
  });

  it('validates the account and saves it', async () => {
    const spy = sipDevice();
    renderPage();

    const form = await screen.findByRole('form', { name: 'Conta e servidor' });
    const port = within(form).getByLabelText('Porta');
    await userEvent.clear(port);
    await userEvent.type(port, '70000');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(within(form).getByText('A porta deve ficar entre 1 e 65535.')).toBeInTheDocument();
    expect(callsTo(spy, 'set_configuration')).toHaveLength(0);

    await userEvent.clear(port);
    await userEvent.type(port, '5070');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText('Configuração salva.')).toBeInTheDocument();
    expect(sentTo(spy, 'set_configuration')).toMatchObject({
      pjsip: { enabled: 1, server_ip: 'sip.empresa.local', server_port: 5070, login: '501' },
    });
  });

  it('uploads the ringtone in chunks and rejects a non-WAV file', async () => {
    const spy = sipDevice({ set_pjsip_audio_message: {} });
    renderPage();

    const input = await screen.findByLabelText('Enviar WAV');
    await userEvent.upload(input, new File(['abc'], 'toque.mp3', { type: 'audio/mpeg' }), { applyAccept: false });
    expect(await screen.findByText('O toque deve ser um arquivo WAV.')).toBeInTheDocument();

    await userEvent.upload(input, new File([new Uint8Array(1024 * 1024 + 10)], 'toque.wav', { type: 'audio/wav' }));
    expect(await screen.findByText('Toque toque.wav enviado.')).toBeInTheDocument();
    const uploads = callsTo(spy, 'set_pjsip_audio_message');
    expect(uploads).toHaveLength(2);
    expect(String(uploads[0]![0])).toContain('current=1&total=2');
    expect(String(uploads[1]![0])).toContain('current=2&total=2');
    expect((uploads[0]![1]?.headers as Record<string, string>)['Content-Type']).toBe('application/octet-stream');
  });

  it('uploads and restores the call icon', async () => {
    const spy = sipDevice({ set_phone_icon: {}, remove_phone_icon: {} });
    renderPage();

    await userEvent.upload(await screen.findByLabelText('Enviar PNG'), new File(['png'], 'icone.png', { type: 'image/png' }));
    expect(await screen.findByText('Ícone icone.png enviado.')).toBeInTheDocument();
    expect(callsTo(spy, 'set_phone_icon')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));
    expect(await screen.findByText(/Usando o ícone padrão/)).toBeInTheDocument();
  });

  it('asks for a Pro licence on a Lite iDFace and does not call the SIP endpoints', async () => {
    const spy = mockDevice({ system_information: systemInfo({ max: false }) });
    renderPage();

    expect(await screen.findByText('Requer licença Pro')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver licença e capacidade' })).toHaveAttribute('href', '/admin/capacity');
    expect(callsTo(spy, 'get_sip_status')).toHaveLength(0);
  });

  it('is available on an iDFace with a Pro licence', async () => {
    sipDevice({ system_information: systemInfo({ max: false, faces: 10000 }) });
    renderPage();
    expect(await screen.findByText('Conectado (200)')).toBeInTheDocument();
  });

  it('shows the error when loading the intercom fails', async () => {
    sipDevice({ get_sip_status: reply(400, { error: 'The SIP intercom requires the Pro licence on the iDFace.' }) });
    renderPage();
    expect(await screen.findByText(/requires the Pro licence/)).toBeInTheDocument();
  });
});
