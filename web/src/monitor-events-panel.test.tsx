import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { MonitorEventsPanel } from './pages/MonitorEventsPanel.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function mockApi(answer: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    return answer(String(url), init) ?? ok(200, { mode: 0, mode_name: 'DEFAULT', last_offline: 0 });
  });
}

function body(spy: ReturnType<typeof mockApi>, path: string) {
  const found = spy.mock.calls.find(([url, init]) => String(url).includes(path) && init?.method === 'POST');
  return found ? JSON.parse(String(found[1]?.body)) : undefined;
}

function renderPanel() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <MonitorEventsPanel />
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('Monitor events panel (Debug Console)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  it('shows the operation mode and switches it', async () => {
    const spy = mockApi((url, init) =>
      url.includes('/api/operation-mode') && init?.method === 'POST'
        ? ok(200, { mode: 1, mode_name: 'CONTINGENCY', last_offline: 5 })
        : undefined
    );
    renderPanel();
    expect(await screen.findByText('Atual: DEFAULT')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Modo contingência' }));
    await waitFor(() => expect(body(spy, '/api/operation-mode')).toEqual({ mode: 'CONTINGENCY' }));
    expect(await screen.findByText('Atual: CONTINGENCY')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Modo CONTINGENCY enviado ao Monitor.');
  });

  it('sends the sip_call notification', async () => {
    const spy = mockApi();
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Enviar chamada SIP' }));
    await waitFor(() => expect(body(spy, '/api/sip-call')).toEqual({}));
    expect(await screen.findByRole('status')).toHaveTextContent('sip_call');
  });

  it('sends the usb_drive notification with the typed event', async () => {
    const spy = mockApi();
    renderPanel();
    const send = await screen.findByRole('button', { name: 'Enviar evento USB' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Evento do pen drive'), 'Export succeeded');
    await userEvent.click(send);
    await waitFor(() => expect(body(spy, '/api/usb-drive')).toEqual({ event: 'Export succeeded' }));
  });

  it('shows the error the backend answered', async () => {
    mockApi((url, init) =>
      url.includes('/api/sip-call') && init?.method === 'POST' ? ok(500, { error: 'boom' }) : undefined
    );
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Enviar chamada SIP' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });
});
