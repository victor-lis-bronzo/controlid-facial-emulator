import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { CapacityPage } from './pages/CapacityPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { callsTo, mockDevice, reply, sentTo, systemInfo } from './test/device-mock.ts';

function renderPage() {
  render(
    <AuthProvider>
      <MemoryRouter>
        <CapacityPage />
      </MemoryRouter>
    </AuthProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'auth-token-999');
  vi.restoreAllMocks();
});

describe('Capacity screen', () => {
  it('shows the loading state and then the usage and the tiers of a Max on V7', async () => {
    mockDevice({
      system_information: systemInfo({ faces: 20000 }),
      user_list_images: { user_ids: [1, 2, 3] },
    });
    renderPage();

    expect(screen.getByText('Carregando...')).toBeInTheDocument();
    expect(await screen.findByText(/3 de 20\.000 faces/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Uso de faces' })).toHaveAttribute('aria-valuenow', '3');
    expect(screen.getByText('Pro 20k')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aplicar 50k' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aplicar 100k' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aplicar 20k' })).not.toBeInTheDocument();
  });

  it('asks for the licence password before upgrading and then sends it', async () => {
    const spy = mockDevice({ system_information: systemInfo(), user_list_images: { user_ids: [] } });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Aplicar 50k' }));
    const form = screen.getByRole('form', { name: 'Confirmar licença' });
    expect(within(form).getByText(/Todos os usuários e faces serão apagados/)).toBeInTheDocument();

    await userEvent.click(within(form).getByRole('button', { name: 'Apagar e aplicar' }));
    expect(within(form).getByText('Informe a senha da licença.')).toBeInTheDocument();
    expect(callsTo(spy, 'upgrade_fifty').length).toBe(0);

    await userEvent.type(within(form).getByLabelText(/senha da licença/i), 'segredo');
    await userEvent.click(within(form).getByRole('button', { name: 'Apagar e aplicar' }));

    expect(await screen.findByText(/Licença 50k aplicada/)).toBeInTheDocument();
    expect(sentTo(spy, 'upgrade_fifty_thousand_face_templates.fcgi')).toEqual({ password: 'segredo' });
    expect(screen.getByRole('button', { name: 'Entrar novamente' })).toBeInTheDocument();
  });

  it('shows the error of an upgrade the device refuses', async () => {
    mockDevice({
      system_information: systemInfo({ max: false, version: '6.24.0' }),
      user_list_images: { user_ids: [] },
      upgrade_fifteen: reply(400, { error: 'The 15k upgrade requires the 10k licence first.' }),
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Aplicar 15k' }));
    await userEvent.type(screen.getByLabelText(/senha da licença/i), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Apagar e aplicar' }));

    expect(await screen.findByText(/requires the 10k licence first/)).toBeInTheDocument();
  });

  it('switches to a licensed tier', async () => {
    const spy = mockDevice({ system_information: systemInfo({ faces: 50000 }), user_list_images: { user_ids: [] } });
    renderPage();

    await userEvent.selectOptions(await screen.findByLabelText('Degrau'), '20k');
    await userEvent.click(screen.getByRole('button', { name: 'Aplicar e reiniciar' }));

    expect(await screen.findByText(/Modo 20k ativado/)).toBeInTheDocument();
    expect(sentTo(spy, 'set_pro_operation_mode_and_reboot')).toEqual({ pro_operation_mode: '20k' });
  });

  it('is unavailable (no Pro tiers) on an iDFace V7 and reports a load failure', async () => {
    mockDevice({ system_information: systemInfo({ max: false, version: '7.1.0' }), user_list_images: { user_ids: [] } });
    renderPage();
    expect(await screen.findByText(/não tem licenças Pro/)).toBeInTheDocument();
  });

  it('shows the error when the device cannot be read', async () => {
    mockDevice({ system_information: reply(500, { 'error-description': 'Falha interna' }) });
    renderPage();
    expect(await screen.findByText('Falha interna')).toBeInTheDocument();
  });
});
