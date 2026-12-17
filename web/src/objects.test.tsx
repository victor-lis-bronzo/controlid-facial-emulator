import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ObjectsPage } from './pages/ObjectsPage.tsx';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { base64Bytes, displayValue, formatBytes } from './lib/objects.ts';
import type { ObjectColumn, ObjectType } from './lib/objects.ts';

const col = (name: string, type: ObjectColumn['type'], extra: Partial<ObjectColumn> = {}): ObjectColumn => ({
  name,
  type,
  primaryKey: false,
  sensitive: false,
  blob: false,
  ...extra,
});

const TYPES: ObjectType[] = [
  {
    name: 'users',
    label: 'Usuários',
    columns: [
      col('id', 'int64', { primaryKey: true }),
      col('name', 'string'),
      col('password', 'string', { sensitive: true }),
      col('salt', 'string', { sensitive: true }),
    ],
    readOnly: false,
    custom: false,
    rowCount: 3,
  },
  {
    name: 'access_rules',
    label: 'Regras de acesso',
    columns: [col('id', 'int64', { primaryKey: true }), col('name', 'string'), col('type', 'int'), col('priority', 'int')],
    readOnly: false,
    custom: false,
    rowCount: 2,
  },
  {
    name: 'templates',
    label: 'Templates biométricos',
    columns: [col('id', 'int64', { primaryKey: true }), col('template', 'base64', { blob: true })],
    readOnly: false,
    custom: false,
    rowCount: 1,
  },
  {
    name: 'portal_access_rules',
    label: 'portal_access_rules',
    columns: [col('portal_id', 'int64', { primaryKey: true }), col('access_rule_id', 'int64', { primaryKey: true })],
    readOnly: false,
    custom: false,
    rowCount: 0,
  },
  {
    name: 'wiegand_modes',
    label: 'Modos Wiegand',
    columns: [col('id', 'int', { primaryKey: true }), col('name', 'string')],
    readOnly: true,
    custom: false,
    rowCount: 1,
  },
];

const ok = (body: unknown, status = 200): Response =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;

interface Call {
  url: string;
  body: Record<string, unknown>;
}

function mockApi(data: Record<string, Record<string, unknown>[]>, writeError?: { status: number; message: string }) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url: u, body });
    if (u.startsWith('/api/objects')) return ok({ objects: TYPES });
    if (u.includes('/load_objects.fcgi')) {
      const object = String(body.object);
      let rows = data[object] ?? [];
      const where = (body.where as { field: string; operator: string; value: unknown }[] | undefined)?.[0];
      if (where) {
        rows = rows.filter((r) => {
          const v = String(r[where.field]);
          return where.operator === 'LIKE' ? v.includes(String(where.value).replaceAll('%', '')) : v === String(where.value);
        });
      }
      const offset = Number(body.offset ?? 0);
      const limit = Number(body.limit ?? rows.length);
      return ok({ [object]: rows.slice(offset, offset + limit) });
    }
    if (/\/(create|modify|destroy)_objects\.fcgi/.test(u)) {
      if (writeError) return ok({ 'error-description': writeError.message }, writeError.status);
      return ok({ ids: [9], changes: 1 });
    }
    return ok({}, 404);
  });
  return calls;
}

function renderPage(initial = '/admin/objects') {
  render(
    <AuthProvider>
      <MemoryRouter initialEntries={[initial]}>
        <ObjectsPage />
      </MemoryRouter>
    </AuthProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('controlid_session', 'tok');
  vi.restoreAllMocks();
});

describe('Objetos page: tabs and jump', () => {
  it('lists a tab per type with its count, the lock on read-only ones, and opens the first type', async () => {
    mockApi({ users: [{ id: 1, name: 'Ana' }] });
    renderPage();

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Usuários3',
      'Regras de acesso2',
      'Templates biométricos1',
      'portal_access_rules0',
      'Modos Wiegand1',
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(within(tabs[4]).getByRole('img', { name: 'somente leitura' })).toBeInTheDocument();
    expect(await screen.findByText('Ana')).toBeInTheDocument();
  });

  it('switches tab on click and loads that type', async () => {
    const calls = mockApi({ access_rules: [{ id: 1, name: 'Livre', type: 1, priority: 0 }] });
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: /regras de acesso/i }));
    expect(await screen.findByText('Livre')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /regras de acesso/i })).toHaveAttribute('aria-selected', 'true');
    expect(calls.some((c) => c.url.includes('object=access_rules'))).toBe(true);
  });

  it('jumps to a type by label or wire name from the search box', async () => {
    mockApi({ wiegand_modes: [{ id: 1, name: 'W26' }] });
    renderPage();
    await screen.findAllByRole('tab');
    await userEvent.type(screen.getByLabelText('Ir para o tipo'), 'wieg');
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: /modos wiegand/i }));
    expect(screen.getByRole('tab', { name: /modos wiegand/i })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('W26')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Ir para o tipo'), 'xyz');
    expect(screen.getByText('Nenhum tipo encontrado.')).toBeInTheDocument();
  });

  it('opens the tab named in the address (?tipo=) and scrolls the strip arrows', async () => {
    mockApi({});
    renderPage('/admin/objects?tipo=templates');
    expect(await screen.findByRole('tab', { name: /templates/i })).toHaveAttribute('aria-selected', 'true');
    const strip = screen.getByRole('tablist');
    const scrollBy = vi.fn();
    strip.scrollBy = scrollBy as unknown as typeof strip.scrollBy;
    await userEvent.click(screen.getByRole('button', { name: 'Rolar abas para a direita' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rolar abas para a esquerda' }));
    expect(scrollBy).toHaveBeenNthCalledWith(1, expect.objectContaining({ left: 240 }));
    expect(scrollBy).toHaveBeenNthCalledWith(2, expect.objectContaining({ left: -240 }));
  });
});

describe('Objetos page: Dados and Esquema', () => {
  it('switches between Dados and Esquema, with PK, types and links to association tables', async () => {
    mockApi({ access_rules: [] });
    renderPage('/admin/objects?tipo=access_rules');
    await screen.findByText('Nenhum registro neste tipo.');
    await userEvent.click(screen.getByRole('button', { name: 'Esquema' }));
    const schema = screen.getByRole('table', { name: 'Esquema de access_rules' });
    const idRow = within(schema).getByText('id').closest('tr')!;
    expect(within(idRow).getByText('int64')).toBeInTheDocument();
    expect(within(idRow).getByText('PK')).toBeInTheDocument();
    expect(screen.queryByLabelText('Coluna do filtro')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'portal_access_rules' }));
    expect(screen.getByRole('tab', { name: /portal_access_rules/ })).toHaveAttribute('aria-selected', 'true');
    // Back on the data view of the new tab.
    expect(screen.getByLabelText('Coluna do filtro')).toBeInTheDocument();
  });

  it('filters on one column: text contains, number equals, and clears', async () => {
    const calls = mockApi({
      users: [
        { id: 1, name: 'Ana' },
        { id: 2, name: 'Beto' },
      ],
    });
    renderPage();
    await screen.findByText('Beto');
    // sensitive columns are not offered
    const options = within(screen.getByLabelText('Coluna do filtro')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Escolha uma coluna', 'id', 'name']);

    await userEvent.selectOptions(screen.getByLabelText('Coluna do filtro'), 'name');
    await userEvent.type(screen.getByLabelText('Valor do filtro'), 'Ana');
    await userEvent.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(screen.queryByText('Beto')).not.toBeInTheDocument());
    expect(screen.getByText('Ana')).toBeInTheDocument();
    expect(calls.at(-1)?.body.where).toEqual([{ object: 'users', field: 'name', operator: 'LIKE', value: '%Ana%' }]);

    await userEvent.selectOptions(screen.getByLabelText('Coluna do filtro'), 'id');
    await userEvent.clear(screen.getByLabelText('Valor do filtro'));
    await userEvent.type(screen.getByLabelText('Valor do filtro'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(screen.getByText('Beto')).toBeInTheDocument());
    expect(calls.at(-1)?.body.where).toEqual([{ object: 'users', field: 'id', operator: '=', value: 2 }]);

    await userEvent.click(screen.getByRole('button', { name: 'Limpar filtro' }));
    await waitFor(() => expect(screen.getByText('Ana')).toBeInTheDocument());
    expect(calls.at(-1)?.body.where).toBeUndefined();
  });

  it('paginates with limit/offset using the shared page size (10 by default)', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: `Pessoa ${i + 1}` }));
    const calls = mockApi({ users: many });
    renderPage();
    await screen.findByText('Pessoa 10');
    expect(screen.queryByText('Pessoa 11')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    expect(calls.at(-1)?.body).toMatchObject({ limit: 11, offset: 0, order: ['id', 'ascending'] });
    expect(screen.getByLabelText('Linhas por página')).toHaveValue('10');

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await screen.findByText('Pessoa 20');
    expect(screen.queryByText('Pessoa 1')).not.toBeInTheDocument();
    expect(screen.getByText(/página 2/)).toBeInTheDocument();
    expect(calls.at(-1)?.body).toMatchObject({ limit: 11, offset: 10 });

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await screen.findByText('Pessoa 25');
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
    expect(calls.at(-1)?.body).toMatchObject({ offset: 20 });

    await userEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    await screen.findByText('Pessoa 11');
  });

  it('requests the chosen page size and restarts from page 1 when it changes', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: `Pessoa ${i + 1}` }));
    const calls = mockApi({ users: many });
    renderPage();
    await screen.findByText('Pessoa 10');
    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await screen.findByText('Pessoa 20');

    await userEvent.selectOptions(screen.getByLabelText('Linhas por página'), '20');
    await screen.findByText('Pessoa 1');
    expect(screen.getByText('Pessoa 20')).toBeInTheDocument();
    expect(screen.queryByText('Pessoa 21')).not.toBeInTheDocument();
    expect(calls.at(-1)?.body).toMatchObject({ limit: 21, offset: 0 });
    expect(screen.getByText(/página 1/)).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Linhas por página'), '50');
    await screen.findByText('Pessoa 25');
    expect(calls.at(-1)?.body).toMatchObject({ limit: 51, offset: 0 });
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
  });

  it('shows no total while a filter is applied', async () => {
    mockApi({ users: [{ id: 1, name: 'Ana' }, { id: 2, name: 'Beto' }] });
    renderPage();
    await screen.findByText('Ana');
    expect(screen.getByText('3 registro(s) · página 1 de 1')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Coluna do filtro'), 'name');
    await userEvent.type(screen.getByLabelText('Valor do filtro'), 'Ana');
    await userEvent.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(screen.queryByText('Beto')).not.toBeInTheDocument());
    expect(screen.getByText('Resultado do filtro · página 1')).toBeInTheDocument();
  });
});

describe('Objetos page: writes', () => {
  it('creates a record from the schema form', async () => {
    const calls = mockApi({ access_rules: [] });
    renderPage('/admin/objects?tipo=access_rules');
    await screen.findByText('Nenhum registro neste tipo.');
    await userEvent.click(screen.getByRole('button', { name: 'Novo registro' }));
    expect(screen.queryByLabelText('Novo id')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Novo name'), 'Noturna');
    await userEvent.type(screen.getByLabelText('Novo priority'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Criar registro' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('/create_objects.fcgi'))).toBe(true));
    const create = calls.find((c) => c.url.includes('/create_objects.fcgi'))!;
    expect(create.body).toEqual({ object: 'access_rules', values: [{ name: 'Noturna', priority: 4 }] });
  });

  it('asks for every key column when the type is an association table', async () => {
    const calls = mockApi({});
    renderPage('/admin/objects?tipo=portal_access_rules');
    await screen.findByText('Nenhum registro neste tipo.');
    await userEvent.click(screen.getByRole('button', { name: 'Novo registro' }));
    await userEvent.type(screen.getByLabelText('Novo portal_id'), '1');
    await userEvent.type(screen.getByLabelText('Novo access_rule_id'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Criar registro' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('/create_objects.fcgi'))).toBe(true));
    expect(calls.find((c) => c.url.includes('/create_objects.fcgi'))!.body.values).toEqual([
      { portal_id: 1, access_rule_id: 2 },
    ]);
    // there is nothing to edit in a table made only of keys, but rows can be deleted
  });

  it('edits in the row, sending only what changed', async () => {
    const calls = mockApi({ access_rules: [{ id: 2, name: 'Visitantes', type: 1, priority: 5 }] });
    renderPage('/admin/objects?tipo=access_rules');
    await userEvent.click(await screen.findByRole('button', { name: /editar registro/i }));
    expect(screen.queryByLabelText('Editar id')).not.toBeInTheDocument();
    const priority = screen.getByLabelText('Editar priority');
    await userEvent.clear(priority);
    await userEvent.type(priority, '10');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('/modify_objects.fcgi'))).toBe(true));
    expect(calls.find((c) => c.url.includes('/modify_objects.fcgi'))!.body).toEqual({
      object: 'access_rules',
      values: { priority: 10 },
      where: { id: 2 },
    });
  });

  it('shows the API error text in the row when the edit is refused (400)', async () => {
    mockApi(
      { access_rules: [{ id: 2, name: 'Visitantes', type: 1, priority: 5 }] },
      { status: 400, message: "Field 'priority' of 'access_rules' must be an integer." },
    );
    renderPage('/admin/objects?tipo=access_rules');
    await userEvent.click(await screen.findByRole('button', { name: /editar registro/i }));
    const priority = screen.getByLabelText('Editar priority');
    await userEvent.clear(priority);
    await userEvent.type(priority, 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Field 'priority' of 'access_rules' must be an integer.");
    // the row stays in edit mode with the typed value
    expect(screen.getByLabelText('Editar priority')).toHaveValue('abc');
  });

  it('shows a 409 from a delete in the confirmation dialog', async () => {
    mockApi(
      { access_rules: [{ id: 2, name: 'Visitantes', type: 1, priority: 5 }] },
      { status: 409, message: 'Record is referenced elsewhere.' },
    );
    renderPage('/admin/objects?tipo=access_rules');
    await userEvent.click(await screen.findByRole('button', { name: /excluir registro/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'Record is referenced elsewhere.',
    );
  });

  it('deletes a row by its primary key and refreshes', async () => {
    const calls = mockApi({ access_rules: [{ id: 2, name: 'Visitantes', type: 1, priority: 5 }] });
    renderPage('/admin/objects?tipo=access_rules');
    await userEvent.click(await screen.findByRole('button', { name: /excluir registro/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('/destroy_objects.fcgi'))).toBe(true));
    expect(calls.find((c) => c.url.includes('/destroy_objects.fcgi'))!.body).toEqual({
      object: 'access_rules',
      where: { id: 2 },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('Objetos page: read-only, masking, blobs', () => {
  it('hides every write action on a read-only type and says so', async () => {
    mockApi({ wiegand_modes: [{ id: 1, name: 'W26' }] });
    renderPage('/admin/objects?tipo=wiegand_modes');
    await screen.findByText('W26');
    expect(screen.getByRole('status')).toHaveTextContent('Somente leitura');
    expect(screen.queryByRole('button', { name: 'Novo registro' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /editar registro/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /excluir registro/i })).not.toBeInTheDocument();
  });

  it('shows sensitive columns as dots and never asks for their values', async () => {
    const calls = mockApi({ users: [{ id: 1, name: 'Ana', password: 'SEGREDO', salt: 'SAL' }] });
    renderPage();
    await screen.findByText('Ana');
    expect(screen.getAllByLabelText('valor oculto')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('SEGREDO');
    expect(document.body.textContent).not.toContain('SAL');
    const load = calls.find((c) => c.url.includes('/load_objects.fcgi'))!;
    expect(load.body.fields).toEqual(['id', 'name']);

    // not editable, not in the create form
    await userEvent.click(screen.getByRole('button', { name: /editar registro/i }));
    expect(screen.getAllByLabelText('valor oculto')).toHaveLength(2);
    expect(screen.queryByLabelText('Editar password')).not.toBeInTheDocument();
  });

  it('shows blob columns as a size, not as content', async () => {
    const b64 = Buffer.alloc(2048, 7).toString('base64');
    mockApi({ templates: [{ id: 1, template: b64 }] });
    renderPage('/admin/objects?tipo=templates');
    expect(await screen.findByText('2,0 KB')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(b64);
  });
});

describe('Objetos navigation', () => {
  it('has the Objetos entry under Dispositivo, after Identidade', () => {
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/admin/objects']}>
          <WebGuiLayout>
            <div />
          </WebGuiLayout>
        </MemoryRouter>
      </AuthProvider>,
    );
    const nav = screen.getByRole('navigation', { name: 'Navegação do dispositivo' });
    const links = within(nav).getAllByRole('link');
    expect(links.at(-1)).toHaveTextContent('Objetos');
    expect(links.at(-1)).toHaveAttribute('href', '/admin/objects');
    expect(links.at(-2)).toHaveTextContent('Identidade');
    expect(links.at(-1)).toHaveAttribute('aria-current', 'page');
  });
});

describe('object helpers', () => {
  it('sizes base64 data and masks sensitive values', () => {
    expect(base64Bytes(Buffer.from('abcd').toString('base64'))).toBe(4);
    expect(base64Bytes('')).toBe(0);
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(displayValue(col('password', 'string', { sensitive: true }), 'x')).toBe('••••••••');
    expect(displayValue(col('t', 'base64', { blob: true }), null)).toBe('—');
  });
});
