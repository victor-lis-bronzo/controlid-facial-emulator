import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { HardwarePanel } from './pages/HardwarePanel.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

const STATE = {
  doors: [{ id: 1, open: false, relay_open: false, sensor_open: false }],
  sec_boxes: [{ id: '122641794705017745', open: false }],
  gpios: [{ index: 2, name: 'tamper', value: 0, idle: 0 }],
  screen: { message: null, last_message: 'Bem-vindo' },
  buzzer: { active: false, total_calls: 3 },
  alarm: { active: false, cause: 0 },
  rfid_module: 'mifare',
  hid_last_card: null,
  wiegand_last_read: null,
  connection_result: true,
};

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function renderPanel() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <HardwarePanel />
      </MemoryRouter>
    </AuthProvider>
  );
}

function mockApi(overrides: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const custom = overrides(String(url), init);
    if (custom) return custom;
    if (String(url).includes('/api/hardware/state')) return ok(200, STATE);
    return ok(200, STATE);
  });
}

function posted(spy: ReturnType<typeof mockApi>, path: string) {
  const call = spy.mock.calls.find(([url, init]) => String(url).includes(path) && init?.method === 'POST');
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

describe('Hardware panel (Debug Console)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  it('shows the simulated state of doors, SecBoxes, GPIO, screen and buzzer', async () => {
    mockApi();
    renderPanel();
    expect(await screen.findByText(/Porta 1: fechada/)).toBeInTheDocument();
    expect(screen.getByText(/SecBox 122641794705017745: fechado/)).toBeInTheDocument();
    expect(screen.getByText(/tamper: 0/)).toBeInTheDocument();
    expect(screen.getByText(/Bem-vindo/)).toBeInTheDocument();
    expect(screen.getByText(/3 acionamento/)).toBeInTheDocument();
  });

  it('opens a door sensor and flips a GPIO input', async () => {
    const spy = mockApi();
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Abrir sensor da porta 1' }));
    await waitFor(() => expect(posted(spy, '/api/hardware/door-sensor')).toEqual({ door: 1, open: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Inverter tamper' }));
    await waitFor(() => expect(posted(spy, '/api/hardware/gpio')).toEqual({ index: 2, value: 1 }));
  });

  it('raises an alarm by cause', async () => {
    const spy = mockApi();
    renderPanel();
    await screen.findByText(/Porta 1/);
    await userEvent.selectOptions(screen.getByLabelText('Causa do alarme'), '9');
    await userEvent.click(screen.getByRole('button', { name: 'Disparar alarme' }));
    await waitFor(() => expect(posted(spy, '/api/hardware/alarm')).toEqual({ cause: 9 }));
  });

  it('explains why the alarm did not fire', async () => {
    mockApi((url, init) =>
      init?.method === 'POST' && url.includes('/api/hardware/alarm')
        ? ok(200, { triggered: false, reason: 'alarm.zone_enabled is off', alarm: { active: false, cause: 0 } })
        : undefined
    );
    renderPanel();
    await screen.findByText(/Porta 1/);
    await userEvent.click(screen.getByRole('button', { name: 'Disparar alarme' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Alarme não disparado: alarm.zone_enabled is off');
  });

  it('presents an HID card and a Wiegand card', async () => {
    const spy = mockApi();
    renderPanel();
    await screen.findByText(/Porta 1/);
    await userEvent.type(screen.getByLabelText('CSN'), 'AABB');
    await userEvent.click(screen.getByRole('button', { name: 'Apresentar cartão HID' }));
    await waitFor(() => expect(posted(spy, '/api/hardware/hid-card')).toEqual({ bits: 26, csn: 'AABB' }));

    await userEvent.type(screen.getByLabelText('Valor lido'), '00FF');
    await userEvent.type(screen.getByLabelText('Facility code'), '7');
    await userEvent.click(screen.getByRole('button', { name: 'Apresentar cartão Wiegand' }));
    await waitFor(() =>
      expect(posted(spy, '/api/hardware/wiegand-card')).toEqual({
        card_read_num_bits: 26,
        card_read_value: '00FF',
        facility_code: 7,
      })
    );
  });

  it('changes the RFID module and the connection result', async () => {
    const spy = mockApi();
    renderPanel();
    await screen.findByText(/Porta 1/);
    await userEvent.selectOptions(screen.getByLabelText('Módulo RFID'), 'HID');
    await waitFor(() => expect(posted(spy, '/api/hardware/rfid-module')).toEqual({ module: 'HID' }));
    await userEvent.click(screen.getByRole('button', { name: 'Alternar conexão' }));
    await waitFor(() => expect(posted(spy, '/api/hardware/connection')).toEqual({ connection_result: false }));
  });

  it('shows the error the backend answered', async () => {
    mockApi((url, init) =>
      init?.method === 'POST' && url.includes('/api/hardware/alarm')
        ? ok(400, { 'error-description': "Field 'cause' must be between 1 and 12." })
        : undefined
    );
    renderPanel();
    await screen.findByText(/Porta 1/);
    await userEvent.click(screen.getByRole('button', { name: 'Disparar alarme' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Field 'cause' must be between 1 and 12.");
  });
});
