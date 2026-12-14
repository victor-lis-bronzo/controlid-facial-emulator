import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NetworkPage } from './pages/NetworkPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { callsTo, mockDevice, reply, sentTo, systemInfo } from './test/device-mock.ts';

function renderPage() {
  render(
    <AuthProvider>
      <NetworkPage />
    </AuthProvider>,
  );
}

const SNMP_OFF = { get_configuration: { snmp_agent: { snmp_enabled: '0' } } };

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('Network screen', () => {
  it('loads the wired settings and saves them', async () => {
    const spy = mockDevice({ system_information: systemInfo(), ...SNMP_OFF, set_system_network: {} });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Rede cabeada' });
    expect(within(form).getByLabelText('IP')).toHaveValue('192.168.0.129');

    const ip = within(form).getByLabelText('IP');
    await userEvent.clear(ip);
    await userEvent.type(ip, '192.168.0.50');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));

    expect(await within(form).findByText('Rede salva.')).toBeInTheDocument();
    expect(sentTo(spy, 'set_system_network')).toMatchObject({
      ip: '192.168.0.50',
      netmask: '255.255.255.0',
      web_server_port: 80,
      dhcp_enabled: false,
    });
  });

  it('flags invalid fields without calling the device', async () => {
    const spy = mockDevice({ system_information: systemInfo(), ...SNMP_OFF });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Rede cabeada' });
    const ip = within(form).getByLabelText('IP');
    await userEvent.clear(ip);
    await userEvent.type(ip, '999.1.1.1');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));

    expect(within(form).getByText('Endereço IPv4 inválido (999.1.1.1).')).toBeInTheDocument();
    expect(within(form).getByText(/Não foi possível salvar/)).toBeInTheDocument();
    expect(callsTo(spy, 'set_system_network')).toHaveLength(0);
  });

  it('explains the result code a V8 reader answers', async () => {
    mockDevice({
      system_information: systemInfo({ version: '8.7.0' }),
      ...SNMP_OFF,
      get_wifi_data: { source: 'disabled', status: 'not_connected' },
      set_system_network: { result: 7 },
    });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Rede cabeada' });
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await within(form).findByText(/IP indisponível/)).toBeInTheDocument();
  });

  it('reports an IP conflict and its absence', async () => {
    const spy = mockDevice({
      system_information: systemInfo(),
      ...SNMP_OFF,
      check_ip_conflict: { conflict: true },
    });
    renderPage();

    const form = await screen.findByRole('form', { name: 'Rede cabeada' });
    await userEvent.click(within(form).getByRole('button', { name: 'Verificar conflito de IP' }));
    expect(await within(form).findByText(/Conflito/)).toBeInTheDocument();
    expect(sentTo(spy, 'check_ip_conflict')).toEqual({ ip: '192.168.0.129', interface: '0' });
  });

  it('shows Wi-Fi as unavailable on a V7 reader', async () => {
    const spy = mockDevice({ system_information: systemInfo(), ...SNMP_OFF });
    renderPage();

    const wifi = await screen.findByRole('region', { name: 'Wi-Fi' });
    expect(within(wifi).getByText('Indisponível')).toBeInTheDocument();
    expect(within(wifi).getByText(/Esta leitora está na linha V7/)).toBeInTheDocument();
    expect(callsTo(spy, 'get_wifi_data')).toHaveLength(0);
  });

  it('scans and connects to a Wi-Fi network on a V8 reader, showing a wrong password', async () => {
    const spy = mockDevice({
      system_information: systemInfo({ version: '8.7.0' }),
      ...SNMP_OFF,
      get_wifi_data: { source: 'internal', status: 'not_connected', connected_ssid: '' },
      wifi_scan: { networks: [{ ssid: 'Corporativa', bssid: 'a1:b2', freq: 5180, signal: -45 }] },
      set_wifi_settings: { result: 1 },
    });
    renderPage();

    const wifi = await screen.findByRole('region', { name: 'Wi-Fi' });
    await userEvent.click(within(wifi).getByRole('button', { name: 'Buscar redes' }));
    await userEvent.click(await within(wifi).findByRole('button', { name: 'Conectar a Corporativa' }));
    await userEvent.type(within(wifi).getByLabelText(/senha de corporativa/i), 'errada');
    await userEvent.click(within(wifi).getByRole('button', { name: 'Conectar à rede' }));

    expect(await within(wifi).findByText('Senha incorreta.')).toBeInTheDocument();
    expect(sentTo(spy, 'set_wifi_settings')).toEqual({ ssid: 'Corporativa', psk: 'errada' });
  });

  it('turns SNMP on', async () => {
    const spy = mockDevice({ system_information: systemInfo(), ...SNMP_OFF });
    renderPage();

    const snmp = await screen.findByRole('region', { name: 'SNMP' });
    const toggle = await within(snmp).findByRole('checkbox');
    await vi.waitFor(() => expect(toggle).toBeEnabled());
    await userEvent.click(toggle);

    expect(await within(snmp).findByText('SNMP ligado.')).toBeInTheDocument();
    expect(sentTo(spy, 'set_configuration')).toEqual({ snmp_agent: { snmp_enabled: 1 } });
  });

  it('shows the error when the device cannot be read', async () => {
    mockDevice({ system_information: reply(500, { error: 'Sem resposta' }) });
    renderPage();
    expect(await screen.findByText('Sem resposta')).toBeInTheDocument();
  });
});
