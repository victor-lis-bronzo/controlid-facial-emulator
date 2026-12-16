import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { DisclaimerFooter } from './DisclaimerFooter.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface WebGuiLayoutProps {
  children: React.ReactNode;
}

interface NavModule {
  name: string;
  path?: string;
  enabled: boolean;
}

const NAV_MODULES: NavModule[] = [
  { name: 'Início', path: '/admin/dashboard', enabled: true },
  { name: 'Usuários', path: '/admin/users', enabled: true },
  { name: 'Grupos', path: '/admin/groups', enabled: true },
  { name: 'Horários', path: '/admin/time-zones', enabled: true },
  { name: 'Portais', path: '/admin/portals', enabled: true },
  { name: 'Regras de Acesso', path: '/admin/access-rules', enabled: true },
  { name: 'Logs de Acesso', path: '/admin/access-logs', enabled: true },
  { name: 'Configurações', path: '/admin/settings', enabled: true },
];

const NAV_DEVICE: NavModule[] = [
  { name: 'Licença e capacidade', path: '/admin/capacity', enabled: true },
  { name: 'Rede e Wi-Fi', path: '/admin/network', enabled: true },
  { name: 'Interfonia SIP', path: '/admin/sip', enabled: true },
  { name: 'Personalização', path: '/admin/customization', enabled: true },
  { name: 'Identidade', path: '/admin/device', enabled: true },
  { name: 'Objetos', path: '/admin/objects', enabled: true },
];

export function WebGuiLayout({ children }: WebGuiLayoutProps) {
  const { logout } = useAuth();
  const location = useLocation();

  const renderModule = (module: NavModule) => {
    if (module.enabled && module.path) {
      const isActive = location.pathname === module.path;
      return (
        <NavLink
          key={module.name}
          to={module.path}
          aria-current={isActive ? 'page' : undefined}
          className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
            isActive
              ? 'bg-side-active text-side-active-ink font-semibold'
              : 'text-side-muted hover:bg-side-hover hover:text-side-ink'
          }`}
        >
          <span>{module.name}</span>
        </NavLink>
      );
    }

    return (
      <div
        key={module.name}
        className="flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium text-side-muted cursor-not-allowed select-none"
      >
        <span>{module.name}</span>
        <span className="text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded bg-side-hover text-side-muted border border-side-line">
          Em breve
        </span>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col font-sans">
      {/* Top Header */}
      <header className="border-b border-line bg-surface sticky top-0 z-40 px-4 md:px-6 py-3 flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="h-9 w-9 rounded-lg bg-primary text-on-primary flex items-center justify-center font-bold text-base">
            iD
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h1 className="text-base font-bold text-ink leading-tight">Control-iD WebGUI</h1>
              <span className="inline-flex items-center rounded-full bg-success-soft px-2 py-0.5 text-[10px] font-medium text-success border border-success-line">
                <span className="mr-1 h-1.5 w-1.5 rounded-full bg-success animate-pulse"></span>
                Conectado
              </span>
            </div>
            <p className="text-xs text-muted">Emulador Facial</p>
          </div>
        </div>

        <div className="flex items-center space-x-4">
          <button
            onClick={logout}
            className="text-xs font-semibold text-ink px-3 py-1.5 rounded-lg border border-line hover:bg-surface-2 transition-colors cursor-pointer"
          >
            Sair
          </button>
        </div>
      </header>

      {/* Main layout with Sidebar + Content */}
      <div className="flex-1 flex flex-col md:flex-row">
        {/* Persistent Navigation Sidebar */}
        <aside className="w-full md:w-64 border-b md:border-b-0 md:border-r border-side-line bg-side text-side-ink p-4 shrink-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-side-muted px-3 mb-2">
            Módulos da Leitora
          </div>
          <nav className="space-y-1" aria-label="Navegação do WebGUI">
            {NAV_MODULES.map(renderModule)}
          </nav>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-side-muted px-3 mt-6 mb-2">
            Dispositivo
          </div>
          <nav className="space-y-1" aria-label="Navegação do dispositivo">
            {NAV_DEVICE.map(renderModule)}
          </nav>
        </aside>

        {/* Content Area */}
        <main className="flex-1 bg-bg p-4 md:p-8 overflow-y-auto">
          {children}
        </main>
      </div>
      <DisclaimerFooter />
    </div>
  );
}
