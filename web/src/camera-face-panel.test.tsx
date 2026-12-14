import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { CameraFacePanel } from './pages/CameraFacePanel.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

const CAMERA = {
  calibration: { calibrated: true, discrepancy_offset: 3, running: false },
  snapshot: { mime: 'image/jpeg', bytes: 1234 },
};

function ok(status: number, body: unknown): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

function mockApi(answer: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    return answer(String(url), init) ?? ok(200, CAMERA);
  });
}

function call(spy: ReturnType<typeof mockApi>, path: string, method: string) {
  const found = spy.mock.calls.find(([url, init]) => String(url).includes(path) && init?.method === method);
  return found ? { body: found[1]?.body ? JSON.parse(String(found[1].body)) : undefined } : undefined;
}

function renderPanel() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <CameraFacePanel />
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('Camera and face panel (Debug Console)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  it('shows the calibration and the last snapshot', async () => {
    mockApi();
    renderPanel();
    expect(await screen.findByText(/Calibração: calibrada \(deslocamento 3\)/)).toBeInTheDocument();
    expect(screen.getByText(/image\/jpeg · 1234 bytes/)).toBeInTheDocument();
  });

  it('uploads a photo as base64 and clears it', async () => {
    const spy = mockApi();
    renderPanel();
    const file = new File([new Uint8Array([255, 216, 255, 224])], 'a.jpg', { type: 'image/jpeg' });
    await userEvent.upload(await screen.findByLabelText('Nova foto (JPEG ou PNG)'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Enviar foto' }));
    await waitFor(() => expect(call(spy, '/api/camera/snapshot', 'POST')?.body).toEqual({ image_base64: '/9j/4A==' }));
    await userEvent.click(screen.getByRole('button', { name: 'Limpar foto' }));
    await waitFor(() => expect(call(spy, '/api/camera/snapshot', 'DELETE')).toBeDefined());
  });

  it('forces and clears an analysis error', async () => {
    const spy = mockApi((url, init) =>
      url.includes('/api/face/force-error') && init?.method === 'POST'
        ? ok(200, { code: JSON.parse(String(init.body)).code })
        : undefined
    );
    renderPanel();
    await userEvent.selectOptions(await screen.findByLabelText('Erro a forçar'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'Forçar erro' }));
    await waitFor(() => expect(call(spy, '/api/face/force-error', 'POST')?.body).toEqual({ code: 12 }));
    expect(await screen.findByText('Erro forçado: 12')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Limpar erro' }));
    expect(await screen.findByText('Erro forçado: nenhum')).toBeInTheDocument();
  });

  it('flips what is_identifying reports', async () => {
    const spy = mockApi((url, init) =>
      url.includes('/api/face/identifying') && init?.method === 'POST'
        ? ok(200, { is_identifying: JSON.parse(String(init.body)).active })
        : undefined
    );
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Marcar como identificando' }));
    await waitFor(() => expect(call(spy, '/api/face/identifying', 'POST')?.body).toEqual({ active: true }));
    expect(await screen.findByText((_, el) => el?.tagName === 'P' && el.textContent === 'is_identifying: sim')).toBeInTheDocument();
  });

  it('shows the error the backend answered', async () => {
    mockApi((url, init) =>
      url.includes('/api/face/force-error') && init?.method === 'POST'
        ? ok(400, { 'error-description': "Field 'code' must be one of 2, 3 or null." })
        : undefined
    );
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Forçar erro' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Field 'code' must be one of 2, 3 or null.");
  });
});
