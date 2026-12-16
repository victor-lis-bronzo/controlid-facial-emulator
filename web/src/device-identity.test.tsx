import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DeviceIdentityPage } from './pages/DeviceIdentityPage.tsx';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

const IDENTITY = {
  deviceId: 339667,
  deviceSerial: '0M010000339667',
  generatedSerial: '0M010000339667',
  serialIsGenerated: true,
  deviceModel: 'idface',
  firmwareVersion: '6.24.0',
  firmwareLine: 'V6',
  locked: {},
  persistence: 'ephemeral',
};

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function mockApi(identity: Record<string, unknown> = IDENTITY, put?: (body: Record<string, unknown>) => Response) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return put ? put(body) : ok(200, { ...identity, ...body });
    }
    return ok(200, identity);
  });
}

function renderPage() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <DeviceIdentityPage />
      </MemoryRouter>
    </AuthProvider>,
  );
}

function sent(spy: ReturnType<typeof mockApi>) {
  const call = spy.mock.calls.find(([, init]) => init?.method === 'PUT');
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'tok');
  vi.restoreAllMocks();
});

describe('Device identity page', () => {
  it('shows serial, device id, model and firmware', async () => {
    mockApi();
    renderPage();
    expect(await screen.findByLabelText(/Device ID/)).toHaveValue('339667');
    expect(screen.getByLabelText(/Número de série/)).toHaveValue('0M010000339667');
    expect(screen.getByText('iDFace')).toBeInTheDocument();
    expect(screen.getByText('6.24.0')).toBeInTheDocument();
    expect(screen.getByText('V6')).toBeInTheDocument();
  });

  it('sends only the edited field', async () => {
    const spy = mockApi();
    renderPage();
    const id = await screen.findByLabelText(/Device ID/);
    await userEvent.clear(id);
    await userEvent.type(id, '1234');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(sent(spy)).toEqual({ deviceId: 1234 }));
    expect(await screen.findByText(/Identidade atualizada/)).toBeInTheDocument();
  });

  it('validates the serial before sending', async () => {
    const spy = mockApi();
    renderPage();
    const serial = await screen.findByLabelText(/Número de série/);
    await userEvent.clear(serial);
    await userEvent.type(serial, 'AB-12');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText(/1 a 17 letras ou números/)).toBeInTheDocument();
    expect(sent(spy)).toBeUndefined();
  });

  it('validates the device id before sending', async () => {
    const spy = mockApi();
    renderPage();
    const id = await screen.findByLabelText(/Device ID/);
    await userEvent.clear(id);
    await userEvent.type(id, '0');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText(/inteiro positivo/)).toBeInTheDocument();
    expect(sent(spy)).toBeUndefined();
  });

  it('shows the server error', async () => {
    mockApi(IDENTITY, () => ok(400, { 'error-description': "Field 'deviceId' must be a positive integer." }));
    renderPage();
    const id = await screen.findByLabelText(/Device ID/);
    await userEvent.clear(id);
    await userEvent.type(id, '5');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Field 'deviceId' must be a positive integer.");
  });

  it('restores the generated serial only when it was typed by hand', async () => {
    const custom = { ...IDENTITY, deviceSerial: 'HAND1', serialIsGenerated: false };
    const spy = mockApi(custom, () => ok(200, IDENTITY));
    renderPage();
    await screen.findByLabelText(/Número de série/);
    expect(screen.getByText(/Valor gerado: 0M010000339667/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Restaurar serial gerado' }));
    await waitFor(() => expect(sent(spy)).toEqual({ deviceSerial: null }));
    await waitFor(() => expect(screen.getByLabelText(/Número de série/)).toHaveValue('0M010000339667'));
    expect(screen.getByRole('button', { name: 'Restaurar serial gerado' })).toBeDisabled();
  });

  it('shows a field fixed by an environment variable as read-only with the variable name', async () => {
    mockApi({ ...IDENTITY, locked: { deviceId: 'EMULATOR_DEVICE_ID', deviceSerial: 'EMULATOR_DEVICE_SERIAL' } });
    renderPage();
    expect(await screen.findByLabelText(/Device ID/)).toBeDisabled();
    expect(screen.getByLabelText(/Número de série/)).toBeDisabled();
    expect(screen.getByText(/variável de ambiente EMULATOR_DEVICE_ID/)).toBeInTheDocument();
    expect(screen.getByText(/variável de ambiente EMULATOR_DEVICE_SERIAL/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  });

  it('is listed under Dispositivo in the sidebar', () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <WebGuiLayout>
            <div />
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole('link', { name: 'Identidade' })).toHaveAttribute('href', '/admin/device');
  });
});
