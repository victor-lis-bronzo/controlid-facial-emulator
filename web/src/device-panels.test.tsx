import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { callsTo, mockDevice, reply, sentTo, systemInfo } from './test/device-mock.ts';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('Dashboard device summary', () => {
  it('shows identity, face capacity and integration status', async () => {
    mockDevice({
      system_information: systemInfo({ faces: 20000 }),
      user_list_images: { user_ids: [1, 2, 3, 4] },
      get_configuration: {
        monitor: { hostname: '10.0.0.2' },
        push_server: { push_remote_address: '' },
        general: { online: '0' },
      },
      load_objects: {},
    });
    render(
      <AuthProvider>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </AuthProvider>,
    );

    expect(await screen.findByText('iDFace Max')).toBeInTheDocument();
    expect(screen.getByText('Linha V7 · firmware 7.14.0')).toBeInTheDocument();
    expect(screen.getByText('0X010000478435')).toBeInTheDocument();
    expect(await screen.findByText(/4 de 20\.000 faces cadastradas · licença Pro 20k/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gerenciar licença' })).toHaveAttribute('href', '/admin/capacity');
    expect(await screen.findByText('Monitor')).toBeInTheDocument();
    expect(screen.getByText('Online desligado')).toBeInTheDocument();
  });
});

describe('Settings screen: Monitor test, TOTP and REX', () => {
  const CONFIG = {
    push_server: { push_remote_address: '', push_request_period: '60', push_request_timeout: '5000' },
    monitor: { hostname: '', port: '', path: '', request_timeout: '5000' },
    general: { online: '0', local_identification: '1' },
    online_client: { server_id: '0' },
    face_id: { totp_enabled: '1', totp_window_size: '30', totp_window_num: '1', totp_single_use: '0' },
  };
  const renderSettings = () =>
    render(
      <AuthProvider>
        <SettingsPage />
      </AuthProvider>,
    );

  it('sends a test event to the Monitor', async () => {
    const spy = mockDevice({ get_configuration: CONFIG });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Monitor' });
    await userEvent.click(within(form).getByRole('button', { name: 'Enviar evento de teste' }));

    expect(await within(form).findByText(/Evento de teste \(sip_call\) enviado/)).toBeInTheDocument();
    expect(callsTo(spy, '/api/sip-call')).toHaveLength(1);
  });

  it('shows the TOTP settings, validates the window and saves them', async () => {
    const spy = mockDevice({ get_configuration: CONFIG });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Auditoria e QR dinâmico' });
    expect(within(form).getByLabelText('TOTP')).toHaveValue('1');
    const size = within(form).getByLabelText('Janela (s)');
    await userEvent.clear(size);
    await userEvent.type(size, '0');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText('A janela deve ficar entre 1 e 3600 segundos.')).toBeInTheDocument();
    expect(callsTo(spy, 'set_configuration')).toHaveLength(0);

    await userEvent.clear(size);
    await userEvent.type(size, '60');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText('Configuração salva.')).toBeInTheDocument();
    expect(sentTo(spy, 'set_configuration')).toEqual({
      face_id: { totp_enabled: 1, totp_window_size: 60, totp_window_num: 1, totp_single_use: 0 },
    });
  });

  it('sends a REX log and shows the error when online mode is off', async () => {
    mockDevice({
      get_configuration: CONFIG,
      '/api/online/rex-log': reply(400, { error: 'Online mode is off (general.online = 0).' }),
    });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Log REX' });
    await userEvent.click(within(form).getByRole('button', { name: 'Enviar log' }));
    expect(await within(form).findByText(/Online mode is off/)).toBeInTheDocument();
  });

  it('sends a REX log', async () => {
    const spy = mockDevice({ get_configuration: CONFIG });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Log REX' });
    await userEvent.click(within(form).getByRole('button', { name: 'Enviar log' }));
    expect(await within(form).findByText(/Log REX enviado/)).toBeInTheDocument();
    expect(callsTo(spy, '/api/online/rex-log')).toHaveLength(1);
  });
});

describe('Sidebar device group', () => {
  it('links the four device modules under "Dispositivo"', () => {
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin/network']}>
          <WebGuiLayout>
            <div />
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>,
    );

    expect(screen.getByText('Dispositivo')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Licença e capacidade' })).toHaveAttribute('href', '/admin/capacity');
    expect(screen.getByRole('link', { name: 'Rede e Wi-Fi' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Interfonia SIP' })).toHaveAttribute('href', '/admin/sip');
    expect(screen.getByRole('link', { name: 'Personalização' })).toHaveAttribute('href', '/admin/customization');
  });
});
