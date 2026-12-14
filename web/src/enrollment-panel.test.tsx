import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { EnrollmentPanel } from './pages/EnrollmentPanel.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

const IDLE = { enroller_state: 'NORMAL_STATE', last_enroll: null, last_enroll_error: null, pending: null };
const pendingOf = (type: string) => ({
  ...IDLE,
  enroller_state: 'ENROLL_STATE',
  pending: { type, user_id: 7, save: true, sync: true, message: 'Aproxime' },
});

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function mockApi(state: unknown, onPost?: (url: string) => Response | undefined) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'POST') return onPost?.(String(url)) ?? ok(200, state);
    return ok(200, state);
  });
}

function posted(spy: ReturnType<typeof mockApi>) {
  const call = spy.mock.calls.find(([url, init]) => String(url).includes('/api/enrollment/complete') && init?.method === 'POST');
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

function renderPanel() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <EnrollmentPanel />
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('Enrollment panel (Debug Console)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  it('says there is nothing pending', async () => {
    mockApi(IDLE);
    renderPanel();
    expect(await screen.findByText('Nenhum cadastro pendente.')).toBeInTheDocument();
    expect(screen.getByText(/NORMAL_STATE/)).toBeInTheDocument();
  });

  it('completes a card enrollment with its number and bits', async () => {
    const spy = mockApi(pendingOf('card'));
    renderPanel();
    expect(await screen.findByText(/Pendente: Cartão do usuário 7/)).toBeInTheDocument();
    const complete = screen.getByRole('button', { name: 'Concluir captura' });
    expect(complete).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Número do cartão'), '123456');
    await userEvent.click(complete);
    await waitFor(() => expect(posted(spy)).toEqual({ value: '123456', num_bits: 26 }));
  });

  it('completes a PIN enrollment with just the value', async () => {
    const spy = mockApi(pendingOf('pin'));
    renderPanel();
    await userEvent.type(await screen.findByLabelText('PIN'), '4321');
    await userEvent.click(screen.getByRole('button', { name: 'Concluir captura' }));
    await waitFor(() => expect(posted(spy)).toEqual({ value: '4321' }));
  });

  it('completes a face enrollment with the chosen photo as base64', async () => {
    const spy = mockApi(pendingOf('face'));
    renderPanel();
    const file = new File([new Uint8Array([255, 216, 255, 224])], 'face.jpg', { type: 'image/jpeg' });
    await userEvent.upload(await screen.findByLabelText('Foto capturada'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Concluir captura' }));
    await waitFor(() => expect(posted(spy)).toEqual({ image_base64: '/9j/4A==' }));
  });

  it('fails the enrollment with the chosen error', async () => {
    const spy = mockApi(pendingOf('card'));
    renderPanel();
    await userEvent.selectOptions(await screen.findByLabelText('Falhar com o erro'), 'CARD_EXISTS');
    await userEvent.click(screen.getByRole('button', { name: 'Falhar cadastro' }));
    await waitFor(() => expect(posted(spy)).toEqual({ error: 'CARD_EXISTS' }));
  });

  it('shows the error the backend answered', async () => {
    mockApi(pendingOf('pin'), () => ok(400, { 'error-description': "Field 'value' must be a string or a number." }));
    renderPanel();
    await userEvent.type(await screen.findByLabelText('PIN'), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Concluir captura' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Field 'value' must be a string or a number.");
  });
});
