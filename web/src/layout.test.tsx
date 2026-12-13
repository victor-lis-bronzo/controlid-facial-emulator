import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

describe('WebGuiLayout (Issue #23)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'active-session-token');
    vi.restoreAllMocks();
  });

  it('renders header with branding, status badge, and children content', () => {
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin/users']}>
          <WebGuiLayout>
            <div data-testid="child-content">Conteúdo da Tela</div>
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>
    );

    expect(screen.getByText('Control-iD WebGUI')).toBeInTheDocument();
    expect(screen.getByText('Emulador Facial')).toBeInTheDocument();
    expect(screen.getByText(/online|conectado/i)).toBeInTheDocument();
    expect(screen.getByTestId('child-content')).toHaveTextContent('Conteúdo da Tela');
  });

  it('renders navigation sidebar with active link on Usuários and a link per module', () => {
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin/users']}>
          <WebGuiLayout>
            <div>Conteúdo</div>
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>
    );

    const dashboardLink = screen.getByRole('link', { name: /início/i });
    expect(dashboardLink).toBeInTheDocument();
    expect(dashboardLink).toHaveAttribute('href', '/admin/dashboard');

    const usersLink = screen.getByRole('link', { name: /usuários/i });
    expect(usersLink).toBeInTheDocument();
    expect(usersLink).toHaveAttribute('href', '/admin/users');
    expect(usersLink).toHaveAttribute('aria-current', 'page');

    const groupsLink = screen.getByRole('link', { name: /grupos/i });
    expect(groupsLink).toBeInTheDocument();
    expect(groupsLink).toHaveAttribute('href', '/admin/groups');

    const timeZonesLink = screen.getByRole('link', { name: /horários/i });
    expect(timeZonesLink).toBeInTheDocument();
    expect(timeZonesLink).toHaveAttribute('href', '/admin/time-zones');

    const portalsLink = screen.getByRole('link', { name: /portais/i });
    expect(portalsLink).toBeInTheDocument();
    expect(portalsLink).toHaveAttribute('href', '/admin/portals');

    const accessRulesLink = screen.getByRole('link', { name: /regras de acesso/i });
    expect(accessRulesLink).toBeInTheDocument();
    expect(accessRulesLink).toHaveAttribute('href', '/admin/access-rules');

    expect(screen.getByRole('link', { name: /logs de acesso/i })).toHaveAttribute('href', '/admin/access-logs');
    expect(screen.getByRole('link', { name: /configurações/i })).toHaveAttribute('href', '/admin/settings');
    expect(screen.queryByText('Em breve')).not.toBeInTheDocument();
  });

  it('triggers logout when Sair button is clicked', async () => {
    const user = userEvent.setup();

    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin/users']}>
          <WebGuiLayout>
            <div>Conteúdo</div>
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>
    );

    const logoutBtn = screen.getByRole('button', { name: /sair/i });
    expect(logoutBtn).toBeInTheDocument();

    await user.click(logoutBtn);
    expect(localStorage.getItem('controlid_session')).toBeNull();
  });
});
