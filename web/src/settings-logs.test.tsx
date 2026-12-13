import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccessLogsPage } from './pages/AccessLogsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function mockDevice(answers: Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const found = Object.entries(answers).find(([path]) => String(url).includes(path));
    return ok(200, found ? found[1] : {});
  });
}

function sent(spy: ReturnType<typeof mockDevice>, path: string): unknown {
  const call = spy.mock.calls.find(([url]) => String(url).includes(path));
  return JSON.parse(String(call?.[1]?.body));
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('Access logs screen', () => {
  it('lists the logs with names and filters them by event', async () => {
    mockDevice({
      'object=access_logs': {
        access_logs: [
          { id: 1, time: '1700000000', event: '7', user_id: '1', portal_id: '1', card_value: '123' },
          { id: 2, time: '1700000100', event: '3', user_id: '0', portal_id: '1', card_value: '999' },
        ],
      },
      'object=users': { users: [{ id: 1, name: 'Ana Souza' }] },
      'object=portals': { portals: [{ id: 1, name: 'Entrada' }] },
    });
    render(
      <AuthProvider>
        <AccessLogsPage />
      </AuthProvider>,
    );

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Ana Souza')).toBeInTheDocument();
    expect(within(table).getByText('Cartão 999')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por evento'), '7');
    expect(screen.queryByText('Cartão 999')).not.toBeInTheDocument();
    expect(screen.getByText(/1 registro\(s\)/)).toBeInTheDocument();
  });
});

describe('Settings screen', () => {
  const CONFIG = {
    push_server: { push_remote_address: '', push_request_period: '60', push_request_timeout: '5000' },
    monitor: { hostname: '', port: '', path: '', request_timeout: '5000' },
    general: { online: '0', local_identification: '1' },
    online_client: { server_id: '0' },
  };

  function renderSettings() {
    render(
      <AuthProvider>
        <SettingsPage />
      </AuthProvider>,
    );
  }

  it('points the device at a push server and asks it right away', async () => {
    const spy = mockDevice({ get_configuration: CONFIG, '/api/push/poll': { status: 'idle' } });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Modo Push' });
    await userEvent.type(within(form).getByLabelText(/endereço do servidor/i), '192.168.0.20:3000');
    await userEvent.click(within(form).getByRole('button', { name: /consultar agora/i }));

    expect(await within(form).findByText(/Nenhum comando pendente/)).toBeInTheDocument();
    expect(sent(spy, 'set_configuration')).toEqual({
      push_server: {
        push_remote_address: '192.168.0.20:3000',
        push_request_period: 60,
        push_request_timeout: 5000,
      },
    });
  });

  it('shows the online server already registered', async () => {
    mockDevice({
      get_configuration: { ...CONFIG, general: { online: '1', local_identification: '0' }, online_client: { server_id: '4' } },
      'object=devices': { devices: [{ id: '4', name: 'Servidor online', ip: '10.0.0.5:9000' }] },
    });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Modo Online' });
    expect(within(form).getByLabelText(/servidor online/i)).toHaveValue('10.0.0.5:9000');
  });

  it('registers the online server and turns online mode on', async () => {
    const spy = mockDevice({ get_configuration: CONFIG, 'create_objects': { ids: [4] } });
    renderSettings();

    const form = await screen.findByRole('form', { name: 'Modo Online' });
    await userEvent.selectOptions(within(form).getByLabelText('Modo online'), '1');
    await userEvent.type(within(form).getByLabelText(/servidor online/i), '10.0.0.5:9000');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));

    expect(await within(form).findByText('Configuração salva.')).toBeInTheDocument();
    expect(sent(spy, 'create_objects')).toEqual({
      object: 'devices',
      values: [{ name: 'Servidor online', ip: '10.0.0.5:9000' }],
    });
    expect(sent(spy, 'set_configuration')).toEqual({
      online_client: { server_id: 4 },
      general: { online: 1, local_identification: 1 },
    });
  });
});
