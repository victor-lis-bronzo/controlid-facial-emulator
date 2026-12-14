import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { DisclaimerFooter } from './components/DisclaimerFooter.tsx';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { LoginPage } from './pages/LoginPage.tsx';

const TEXT = 'NÃO OFICIAL. Emulador sem vínculo com a Control iD. Use apenas para testes.';

describe('rodape "NÃO OFICIAL"', () => {
  it('renderiza o texto do aviso', () => {
    render(<DisclaimerFooter />);
    expect(screen.getByRole('contentinfo')).toHaveTextContent(TEXT);
  });

  it('aparece no WebGuiLayout', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <WebGuiLayout>
            <p>conteudo</p>
          </WebGuiLayout>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('contentinfo')).toHaveTextContent(TEXT);
  });

  it('aparece na tela de login', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('contentinfo')).toHaveTextContent(TEXT);
  });
});
