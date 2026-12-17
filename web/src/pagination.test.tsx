import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { Pager } from './components/Pager.tsx';
import { PAGE_SIZE_STORAGE_KEY, resetPageSizeCache, usePagination } from './lib/pagination.ts';
import { UsersPage } from './pages/UsersPage.tsx';
import { AccessLogsPage } from './pages/AccessLogsPage.tsx';
import { AuthProvider } from './context/AuthContext.tsx';

const ok = (body: unknown, status = 200): Response =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;

/** A list paged by the shared hook, the way the list screens use it. */
function Harness({ count }: { count: number }) {
  const items = Array.from({ length: count }, (_, i) => i + 1);
  const paging = usePagination(items);
  return (
    <div>
      <ul>
        {paging.visible.map((n) => (
          <li key={n}>Item {n}</li>
        ))}
      </ul>
      <Pager
        page={paging.page}
        pageSize={paging.pageSize}
        total={paging.total}
        onPageChange={paging.setPage}
        onPageSizeChange={paging.setPageSize}
      />
    </div>
  );
}

const sizeSelect = () => screen.getByLabelText('Linhas por página') as HTMLSelectElement;

describe('Pager', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to 10 rows and offers exactly 10, 20, 50 and 100', () => {
    render(<Harness count={25} />);
    expect(sizeSelect().value).toBe('10');
    expect(within(sizeSelect()).getAllByRole('option').map((o) => o.textContent)).toEqual(['10', '20', '50', '100']);
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('25 registro(s) · página 1 de 3')).toBeInTheDocument();
  });

  it('disables Anterior on the first page and Próxima on the last', async () => {
    render(<Harness count={25} />);
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeEnabled();

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(screen.getByText('25 registro(s) · página 3 de 3')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled();
  });

  it('goes back to page 1 when the page size changes', async () => {
    render(<Harness count={120} />);
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(screen.getByText(/página 3 de 12/)).toBeInTheDocument();

    await userEvent.selectOptions(sizeSelect(), '20');
    expect(screen.getByText('120 registro(s) · página 1 de 6')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getByText('Item 1')).toBeInTheDocument();
  });

  it('keeps the choice for the session and falls back to 10 on an invalid stored value', async () => {
    const { unmount } = render(<Harness count={120} />);
    await userEvent.selectOptions(sizeSelect(), '50');
    expect(sessionStorage.getItem(PAGE_SIZE_STORAGE_KEY)).toBe('50');
    unmount();

    // A new screen reads the same value.
    resetPageSizeCache();
    const second = render(<Harness count={120} />);
    expect(sizeSelect().value).toBe('50');
    second.unmount();

    for (const bad of ['7', 'abc', '', '-20']) {
      sessionStorage.setItem(PAGE_SIZE_STORAGE_KEY, bad);
      resetPageSizeCache();
      const r = render(<Harness count={30} />);
      expect(sizeSelect().value).toBe('10');
      r.unmount();
    }
  });

  it('shares the size between two tables on screen', async () => {
    render(
      <>
        <Harness count={60} />
        <Harness count={60} />
      </>,
    );
    await userEvent.selectOptions(screen.getAllByLabelText('Linhas por página')[0], '50');
    expect((screen.getAllByLabelText('Linhas por página')[1] as HTMLSelectElement).value).toBe('50');
  });

  it('still works when sessionStorage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    resetPageSizeCache();
    render(<Harness count={30} />);
    expect(sizeSelect().value).toBe('10');
    await userEvent.selectOptions(sizeSelect(), '20');
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    vi.restoreAllMocks();
  });

  it('shows only the page when the total is unknown and follows hasNext', async () => {
    function Server() {
      const [page, setPage] = useState(0);
      return (
        <Pager
          page={page}
          pageSize={10}
          total={null}
          hasNext={page < 1}
          onPageChange={setPage}
          onPageSizeChange={() => {}}
        />
      );
    }
    render(<Server />);
    expect(screen.getByText('Resultado do filtro · página 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(screen.getByText('Resultado do filtro · página 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
  });
});

describe('Usuários paged in the browser', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  function mockUsers(initial: number) {
    let users = Array.from({ length: initial }, (_, i) => ({ id: i + 1, name: `Pessoa ${i + 1}`, registration: `R${i + 1}` }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.includes('/load_objects.fcgi')) return ok({ users });
      if (u.includes('/destroy_objects.fcgi')) {
        const id = (JSON.parse(String(init?.body)) as { where: { id: number } }).where.id;
        users = users.filter((x) => x.id !== id);
        return ok({ changes: 1 });
      }
      return ok({}, 404);
    });
  }

  const renderUsers = () =>
    render(
      <AuthProvider>
        <MemoryRouter>
          <UsersPage />
        </MemoryRouter>
      </AuthProvider>,
    );

  it('shows 10 of 25 users, three pages, and all of them with 50 rows', async () => {
    mockUsers(25);
    renderUsers();
    await screen.findByText('Pessoa 1');
    expect(screen.getByText('Pessoa 10')).toBeInTheDocument();
    expect(screen.queryByText('Pessoa 11')).not.toBeInTheDocument();
    expect(screen.getByText('25 registro(s) · página 1 de 3')).toBeInTheDocument();

    await userEvent.selectOptions(sizeSelect(), '50');
    expect(screen.getByText('Pessoa 25')).toBeInTheDocument();
    expect(screen.getByText('25 registro(s) · página 1 de 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
  });

  it('moves to the previous page when the last row of the last page is deleted', async () => {
    mockUsers(11);
    renderUsers();
    await screen.findByText('Pessoa 1');
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(screen.getByText('11 registro(s) · página 2 de 2')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(2); // header + Pessoa 11

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Pessoa 11' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar Exclusão' }));

    expect(await screen.findByText('10 registro(s) · página 1 de 1')).toBeInTheDocument();
    expect(screen.getByText('Pessoa 10')).toBeInTheDocument();
    expect(screen.queryByText('Nenhum usuário cadastrado no momento.')).not.toBeInTheDocument();
  });
});

describe('Logs de Acesso paged in the browser', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('controlid_session', 'tok');
    vi.restoreAllMocks();
  });

  it('pages the filtered list and goes back to page 1 when a filter changes', async () => {
    // 30 logs: even ids are "Acesso autorizado" (7), odd ones "Não identificado" (3).
    const logs = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      time: '1700000000',
      event: (i + 1) % 2 === 0 ? '7' : '3',
      user_id: '1',
      portal_id: '1',
      card_value: `C${i + 1}`,
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('object=access_logs')) return ok({ access_logs: logs });
      if (u.includes('object=users')) return ok({ users: [{ id: 1, name: 'Ana' }] });
      if (u.includes('object=portals')) return ok({ portals: [{ id: 1, name: 'Entrada' }] });
      return ok({}, 404);
    });
    render(
      <AuthProvider>
        <AccessLogsPage />
      </AuthProvider>,
    );

    await screen.findByText('Cartão C30');
    expect(screen.getAllByRole('row')).toHaveLength(11); // newest first, 10 rows
    expect(screen.getByText('30 registro(s) · página 1 de 3')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(screen.getByText('30 registro(s) · página 2 de 3')).toBeInTheDocument();
    expect(screen.getByText('Cartão C20')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por evento'), '7');
    expect(screen.getByText('15 registro(s) · página 1 de 2')).toBeInTheDocument();
    expect(screen.getByText('Cartão C30')).toBeInTheDocument();
    expect(screen.queryByText('Cartão C29')).not.toBeInTheDocument();

    await userEvent.selectOptions(sizeSelect(), '20');
    expect(screen.getByText('15 registro(s) · página 1 de 1')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(16);
  });
});
