import { Routes, Route, Navigate } from 'react-router-dom';
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';
import { GroupsPage } from './pages/GroupsPage.tsx';
import { TimeZonesPage } from './pages/TimeZonesPage.tsx';
import { PortalsPage } from './pages/PortalsPage.tsx';
import { AccessRulesPage } from './pages/AccessRulesPage.tsx';
import { AccessLogsPage } from './pages/AccessLogsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { CapacityPage } from './pages/CapacityPage.tsx';
import { NetworkPage } from './pages/NetworkPage.tsx';
import { SipPage } from './pages/SipPage.tsx';
import { CustomizationPage } from './pages/CustomizationPage.tsx';
import { DeviceIdentityPage } from './pages/DeviceIdentityPage.tsx';
import { ObjectsPage } from './pages/ObjectsPage.tsx';
import { DebugConsolePage } from './pages/DebugConsolePage.tsx';
import { ProtectedRoute } from './components/ProtectedRoute.tsx';
import { WebGuiLayout } from './components/WebGuiLayout.tsx';
import { useAuth } from './context/AuthContext.tsx';

function RootRedirect() {
  const { isAuthenticated } = useAuth();
  return <Navigate to={isAuthenticated ? '/admin/dashboard' : '/admin/login'} replace />;
}

export function AppRouter() {
  return (
    <Routes>
      <Route path="/admin/login" element={<LoginPage />} />
      <Route
        path="/admin/dashboard"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <DashboardPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/users"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <UsersPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/groups"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <GroupsPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/time-zones"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <TimeZonesPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/portals"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <PortalsPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/access-rules"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <AccessRulesPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/access-logs"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <AccessLogsPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/settings"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <SettingsPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/capacity"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <CapacityPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/network"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <NetworkPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/sip"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <SipPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/customization"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <CustomizationPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/device"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <DeviceIdentityPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/objects"
        element={
          <ProtectedRoute>
            <WebGuiLayout>
              <ObjectsPage />
            </WebGuiLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/debug"
        element={
          <ProtectedRoute>
            <DebugConsolePage />
          </ProtectedRoute>
        }
      />
      <Route path="/admin" element={<RootRedirect />} />
      <Route path="/" element={<RootRedirect />} />
      <Route path="*" element={<RootRedirect />} />
    </Routes>
  );
}
