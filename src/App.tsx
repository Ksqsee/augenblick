import { type ReactNode, useEffect, useState } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { useCatalog, useCategories, useMe } from "./api";
import { setClientVocab } from "../shared/vocab";
import { autoMonthlyReports } from "./automation";
import { registerCategories } from "./categories";
import { setDisplayTimeZone } from "./format";
import { LegalGate, LegalPage } from "./components/Legal";
import { Shell } from "./components/Shell";
import { Spinner } from "./components/ui";
import { AssetPage, AssetByCode } from "./pages/Asset";
import { AssetsPage } from "./pages/Assets";
import { InviteAccept, Login, Register, ResetPassword } from "./pages/Auth";
import { FloorPlanPage } from "./pages/FloorPlan";
import { HelpPage } from "./pages/Help";
import { ImportPage } from "./pages/Import";
import { OfflinePage, OfflineRun } from "./pages/Offline";
import {
  ExternalTaskPage,
  PartnerPage,
  SubcontractorsPage,
} from "./pages/Subcontractors";
import {
  WalkthroughProtocol,
  WalkthroughRun,
  WalkthroughsPage,
} from "./pages/Walkthroughs";
import { InspectionRun } from "./pages/InspectionRun";
import { Moved, MOVED, OffenMoved, PruefenMoved } from "./moved";
import { InspectionsPage } from "./pages/Inspections";
import { KalenderPage } from "./pages/Kalender";
import { MaengelPage } from "./pages/Offen";
import { Protocol } from "./pages/Protocol";
import { PropertiesPage } from "./pages/Properties";
import { PropertyPage } from "./pages/Property";
import {
  ComplianceReport,
  DefectReport,
  LabelSheet,
  ReportsPage,
} from "./pages/Reports";
import { OAuthAuthorize } from "./pages/OAuthAuthorize";
import { CustomerView } from "./pages/CustomerView";
import { RoundPage } from "./pages/Round";
import { ScanPage } from "./pages/Scan";
import { SettingsFrame, SettingsPage } from "./pages/Settings";
import { ReportLibrary } from "./pages/Work";
import { SignPage } from "./pages/Sign";
import { ChecklistPage } from "./pages/Checklist";
import { TeamPage } from "./pages/Team";

function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const cats = useCategories();
  // Katalog (Begriffe, typische Mängel) für Diktat und Vorschläge im Browser – ab Prüfer lesbar
  const catalog = useCatalog(!!me.data && me.data.user.role !== "viewer");
  const loc = useLocation();
  const [, force] = useState(0);
  useEffect(() => {
    if (cats.data) {
      registerCategories(cats.data);
      force((n) => n + 1);
    }
  }, [cats.data]);
  useEffect(() => {
    if (catalog.data) setClientVocab(catalog.data);
  }, [catalog.data]);
  // Autopilot „Monatsberichte“ (Stufe Automatisch): einmal je Sitzung prüfen, PDFs entstehen im Hintergrund
  useEffect(() => {
    if (me.data) void autoMonthlyReports(me.data);
  }, [me.data]);
  if (me.isLoading || (cats.isLoading && navigator.onLine))
    return <Spinner className="min-h-dvh items-center" />;
  if (me.isError)
    return (
      <Navigate
        to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`}
        replace
      />
    );
  // vor dem Rendern der Seiten, damit alle Datumsangaben die Workspace-Zeitzone nutzen
  setDisplayTimeZone(me.data?.tenant.timeZone);
  return (
    <>
      {children}
      {me.data && me.data.pendingLegal?.length > 0 && navigator.onLine && (
        <LegalGate pending={me.data.pendingLegal} />
      )}
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/registrieren" element={<Register />} />
        <Route path="/einladung/:token" element={<InviteAccept />} />
        <Route path="/extern/:token" element={<ExternalTaskPage />} />
        <Route path="/partner/:code" element={<PartnerPage />} />
        <Route path="/passwort/:token" element={<ResetPassword />} />
        <Route path="/oauth/authorize" element={<OAuthAuthorize />} />
        <Route path="/kunde/:token" element={<CustomerView />} />
        <Route path="/rechtliches" element={<LegalPage />} />
        <Route path="/rechtliches/:doc" element={<LegalPage />} />
        <Route
          path="/druck/begehung/:id"
          element={
            <RequireAuth>
              <WalkthroughProtocol />
            </RequireAuth>
          }
        />
        <Route
          path="/begehung/:id"
          element={
            <RequireAuth>
              <WalkthroughRun />
            </RequireAuth>
          }
        />
        <Route
          path="/offline/pruefen/:assetId"
          element={
            <RequireAuth>
              <OfflineRun />
            </RequireAuth>
          }
        />
        <Route
          path="/druck/protokoll/:id"
          element={
            <RequireAuth>
              <Protocol />
            </RequireAuth>
          }
        />
        <Route
          path="/druck/checkliste"
          element={
            <RequireAuth>
              <ChecklistPage />
            </RequireAuth>
          }
        />
        <Route
          path="/druck/compliance"
          element={
            <RequireAuth>
              <ComplianceReport />
            </RequireAuth>
          }
        />
        <Route
          path="/druck/maengel"
          element={
            <RequireAuth>
              <DefectReport />
            </RequireAuth>
          }
        />
        <Route
          path="/druck/etiketten"
          element={
            <RequireAuth>
              <LabelSheet />
            </RequireAuth>
          }
        />
        <Route
          path="/pruefung/:id"
          element={
            <RequireAuth>
              <InspectionRun />
            </RequireAuth>
          }
        />
        <Route
          element={
            <RequireAuth>
              <Shell />
            </RequireAuth>
          }
        >
          {/* Zwei Orte (docs/plan/v8.md 1): Objekte und Kalender – alles andere unter Einstellungen bzw. im Konto-Menü */}
          <Route index element={<Navigate to="/objekte" replace />} />
          <Route path="berichte" element={<ReportLibrary />} />
          <Route path="objekte" element={<PropertiesPage />} />
          <Route path="objekte/:id" element={<PropertyPage />} />
          <Route path="elemente" element={<AssetsPage />} />
          <Route path="elemente/:id" element={<AssetPage />} />
          <Route path="e/:code" element={<AssetByCode />} />
          <Route path="kalender" element={<KalenderPage />} />
          {/* Seiten ohne eigenen Ort (Konto-Menü, Links aus Objekt und Kalender) */}
          <Route path="maengel" element={<MaengelPage />} />
          <Route path="pruefungen" element={<InspectionsPage />} />
          <Route path="begehungen" element={<WalkthroughsPage />} />
          <Route path="unterschreiben" element={<SignPage />} />
          <Route path="grundrisse/:id" element={<FloorPlanPage />} />
          <Route path="offline" element={<OfflinePage />} />
          <Route path="einstellungen" element={<SettingsPage />} />
          <Route
            path="einstellungen/team"
            element={
              <SettingsFrame current="team">
                <TeamPage />
              </SettingsFrame>
            }
          />
          <Route
            path="einstellungen/subunternehmer"
            element={
              <SettingsFrame current="subunternehmer">
                <SubcontractorsPage />
              </SettingsFrame>
            }
          />
          <Route
            path="einstellungen/berichte"
            element={
              <SettingsFrame current="berichte">
                <ReportsPage />
              </SettingsFrame>
            }
          />
          <Route
            path="einstellungen/import"
            element={
              <SettingsFrame current="import">
                <ImportPage />
              </SettingsFrame>
            }
          />
          <Route
            path="einstellungen/hilfe"
            element={
              <SettingsFrame current="hilfe">
                <HelpPage />
              </SettingsFrame>
            }
          />
          <Route path="scan" element={<ScanPage />} />
          <Route path="rundgang/:id" element={<RoundPage />} />
          {/* alte Adressen (Lesezeichen, Benachrichtigungen, Mails, PDFs, Connector) – Query-Parameter bleiben erhalten */}
          <Route path="pruefen" element={<PruefenMoved />} />
          <Route path="offen" element={<OffenMoved />} />
          {MOVED.map((m) => (
            <Route key={m.from} path={m.from} element={<Moved to={m.to} />} />
          ))}
          <Route path="*" element={<Navigate to="/objekte" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
