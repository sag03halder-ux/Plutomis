"use client";

import React, { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { mapLegacyTrackerSearch } from "@/components/crm/outreach-state";
import { clearPostLoginPath, peekPostLoginPath, rememberPostLoginPath } from "@/lib/post-login-path";
import { useAuth } from "@/contexts/AuthContext";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { SiteHeader } from "@/components/site-header";
import { CommandMenuProvider } from "@/components/command-menu/CommandMenuContext";
import { PageTitleProvider } from "@/components/ds/page-title";
import { RecentsTracker } from "@/components/command-menu/RecentsTracker";
import { ErrorBoundaryWithRoute } from "@/components/ErrorBoundary";
import { BrandProvider } from "@/lib/BrandContext";
import { usePostHogIdentify } from "@/lib/posthog";
import { PageLoader } from "@/components/PageLoader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { ShellProvider } from "@/components/brand/shell-context";
import { FundingGate } from "@/components/funding/FundingGate";
import { RecruitGate } from "@/components/recruit/RecruitGate";
import { AgencyGate } from "@/components/recruit/agency/AgencyGate";
import { CareerGate } from "@/components/career/CareerGate";
import { RealtimeProvider } from "@/components/realtime/RealtimeProvider";
import { CopilotProvider, useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { CopilotDock } from "@/components/copilot/CopilotDock";
import { GuideStepHelper, TourProvider, WelcomeDialog } from "@/components/guides";
import ResetPasswordPage from "@/pages/ResetPassword";
import AuthPage from "@/pages/Auth";
import IndexPage from "@/pages/Index";
import UnipileCallbackPage from "@/pages/UnipileCallback";

// Eager-loaded pages — each manages its own data loading with a single
// PageLoader. Lazy-loading the JS chunk would trigger an additional Suspense
// fallback orb before the page's own isLoading orb — two visual events.
import AccountsPage from "@/pages/Accounts";
import DashboardPage from "@/pages/Dashboard";
import CampaignsPage from "@/pages/Campaigns";
import CampaignDetailsPage from "@/pages/CampaignDetails";
import ListsPage from "@/pages/Lists";
import LeadSheetDetailsPage from "@/pages/LeadSheetDetails";
import InboxPage from "@/pages/Inbox";
import FeedAutomationPage from "@/pages/FeedAutomation";
import TemplatesPage from "@/pages/Templates";
import MembersSettingsPage from "@/pages/MembersSettings";
import SettingsPage from "@/pages/Settings";
import InvitePage from "@/pages/Invite";
// Phase 9.5 — Trend Generation
import TrendsPage from "@/pages/Trends";
import TrendMonitorsPage from "@/pages/TrendMonitors";
import TrendTopicDetailPage from "@/pages/TrendTopicDetail";
import PostTemplatesPage from "@/pages/PostTemplates";
import TrendCalendarPage from "@/pages/TrendCalendar";
// Unified Posts page (merged GeneratedPosts + ScheduledPosts)
import PostsPage from "@/pages/Posts";
import { ContentAutomationLayout } from "@/components/content-automation/ContentAutomationLayout";
import ContentAutomationSetupPage from "@/pages/ContentAutomationSetup";
import { DialogHost } from "@/lib/dialogs";
const NotFoundPage = lazy(() => import("@/pages/NotFound"));
const CopilotPage = lazy(() => import("@/pages/Copilot"));
// Files is loaded on demand: the preview, upload queue and folder tree are not needed until the page is opened.
const FilesPage = React.lazy(() => import("@/pages/Files"));
// Tasks loads on first visit (it brings the drag and drop library).
const TasksPage = lazy(() => import("@/pages/Tasks"));
// The workspace bot configuration page loads on first visit.
const MemoryPage = lazy(() => import("@/pages/Memory"));
// Guides (the tutorial hub and the reading page) load on first visit.
const GuidesPage = lazy(() => import("@/pages/Guides"));
const GuidePage = lazy(() => import("@/pages/Guide"));
const MeetingNotesPage = lazy(() => import("@/pages/MeetingNotes"));
// The calendar, the meetings list and the booking settings load on first visit.
const CalendarPage = lazy(() => import("@/pages/Calendar"));
// The public booking pages: no login, no app shell. Loaded only for visitors who open a booking link.
const PublicBookingPage = lazy(() => import("@/pages/PublicBooking"));
// The review queue (drafts and handoffs of the Suggest mode bot).
const MessagesPage = React.lazy(() => import("@/pages/Messages"));
// Docs pulls in the editor (TipTap), so its chunk loads on first visit.
const DocsPage = React.lazy(() => import("@/pages/Docs"));

// CRM pages load on demand: the table, board and drag-and-drop code is not needed by the rest of the app.
const CrmLayoutPage = lazy(() => import("@/pages/Crm"));
const CrmIndexRedirect = lazy(() => import("@/pages/Crm").then((m) => ({ default: m.CrmIndexRedirect })));
const CrmPeopleTab = lazy(() => import("@/pages/Crm").then((m) => ({ default: m.CrmPeopleTab })));
const CrmCompaniesTab = lazy(() => import("@/pages/Crm").then((m) => ({ default: m.CrmCompaniesTab })));
const CrmDealsTab = lazy(() => import("@/pages/Crm").then((m) => ({ default: m.CrmDealsTab })));
const CrmPersonPage = lazy(() => import("@/pages/CrmPerson"));
const CrmCompanyPage = lazy(() => import("@/pages/CrmCompany"));
const CrmSettingsPage = lazy(() => import("@/pages/CrmSettings"));
// Canvas pulls in React Flow, so both pages are separate chunks that load on first visit.
const CanvasesPage = lazy(() => import("@/pages/Canvases"));
const FunnelsPage = lazy(() => import("@/pages/Funnels"));
const FundsPage = lazy(() => import("@/pages/Funds"));
const FundProfilePage = lazy(() => import("@/pages/FundProfile"));
// Funding suite, Raise (behind the per-workspace flag, see FundingGate)
const RaisePage = lazy(() => import("@/pages/RaiseHome"));
const RaiseProfilePage = lazy(() => import("@/pages/RaiseProfile"));
const RaiseMatchesPage = lazy(() => import("@/pages/RaiseMatches"));
const RaisePipelinePage = lazy(() => import("@/pages/RaisePipeline"));
// Plutomis Recruit (behind the per-workspace flag RECRUITER_SUITE, see RecruitGate)
const RecruitJobsPage = lazy(() => import("@/pages/RecruitJobs"));
const RecruitJobPage = lazy(() => import("@/pages/RecruitJob"));
const RecruitJobNewPage = lazy(() => import("@/pages/RecruitJobNew"));
// Recruit's agency mode (a per-workspace setting inside Recruit; the pages answer "agency mode is off" when it is)
const RecruitClientsPage = lazy(() => import("@/pages/RecruitClients"));
const RecruitClientPage = lazy(() => import("@/pages/RecruitClient"));
const RecruitPoolPage = lazy(() => import("@/pages/RecruitPool"));
const RecruitPlacementsPage = lazy(() => import("@/pages/RecruitPlacements"));
const RecruitFindClientsPage = lazy(() => import("@/pages/RecruitFindClients"));
// The page a client opens from a shortlist link: no login, no app shell
const PublicShortlistPage = lazy(() => import("@/pages/PublicShortlist"));
// The page a LinkedIn connect link opens (/connect-linkedin/<token>): someone without an account connects their LinkedIn into the member's workspace.
const PublicConnectLinkedInPage = lazy(() => import("@/pages/PublicConnectLinkedIn"));
// Career suite (behind the per-workspace flag CAREERS_SUITE, see CareerGate)
const CareerHomePage = lazy(() => import("@/pages/CareerHome"));
const CareerJobsPage = lazy(() => import("@/pages/CareerJobs"));
const CareerTrackerPage = lazy(() => import("@/pages/CareerTracker"));
const CareerApplicationPage = lazy(() => import("@/pages/CareerApplication"));
const CareerProfilePage = lazy(() => import("@/pages/CareerProfile"));
// The public page of a deck link: no login, no app shell. Loaded only for investors who open a link.
const PublicDeckPage = lazy(() => import("@/pages/PublicDeck"));
const FunnelDetailPage = lazy(() => import("@/pages/FunnelDetail"));
const FunnelEditorPage = lazy(() => import("@/pages/FunnelEditor"));
// Review page for the design system primitives. Registered only in dev builds (or with VITE_ENABLE_DS_SHOWCASE=true).
const DesignSystemPage = lazy(() => import("@/pages/DesignSystem"));
const SHOW_DS = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DS_SHOWCASE === "true";
const CanvasBoardPage = lazy(() => import("@/pages/CanvasBoard"));
// Public partner application and terms (migration 207): no login.
// Plutomis MCP OAuth (docs/mcp-oauth.md): the login hand-off and the consent page
const OAuthAuthorizePage = lazy(() => import("@/pages/OAuthAuthorize"));
const OAuthConsentPage = lazy(() => import("@/pages/OAuthConsent"));

// Auth check
function AuthCheck({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoading } = useAuth();
  const location = useLocation();
  useEffect(() => {
    // Arrived (back) at a protected page while signed in: the saved destination has been used.
    if (isSignedIn) clearPostLoginPath();
  }, [isSignedIn]);
  if (isLoading) {
    return <PageLoader />;
  }
  if (!isSignedIn) {
    // Remember where they were going so login can return them there.
    rememberPostLoginPath(location.pathname + location.search);
    return <Navigate to="/auth" replace />;
  }
  return <>{children}</>;
}

// Root page
function RootPage() {
  const { isSignedIn, isLoading } = useAuth();
  if (isLoading) {
    return <PageLoader />;
  }
  const pending = isSignedIn ? peekPostLoginPath() : null;
  if (pending) {
    return <Navigate to={pending} replace />;
  }
  if (isSignedIn) {
    return (
      <AuthCheck>
        <ProtectedLayout>
          <DashboardPage />
        </ProtectedLayout>
      </AuthCheck>
    );
  }
  return <IndexPage />;
}

// Auth layout
function AuthLayout({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoading } = useAuth();
  if (isLoading) {
    return <PageLoader />;
  }
  if (isSignedIn) {
    return <Navigate to={peekPostLoginPath() ?? "/"} replace />;
  }
  return <>{children}</>;
}

// Protected layout with sidebar
function ProtectedLayout({ children }: { children: React.ReactNode }) {
  // Xupy focus mode: on Xupy page the app sidebar and top bar are hidden so only the chat is on screen
  const focus = !!useCopilotOptional()?.focusActive;
  return (
    <ShellProvider value={true}>
    <PageTitleProvider>
      <CommandMenuProvider>
        <SidebarProvider>
          {/* First focusable element: keyboard users skip the sidebar and header. */}
          <a href="#main" className="skip-link">
            Skip to content
          </a>
          <RecentsTracker />
          <WelcomeDialog />
          <GuideStepHelper />
          <div className="flex min-h-svh w-full">
            {!focus && <AppSidebar />}
            <SidebarInset className="!m-0 !rounded-none !shadow-none min-w-0 flex-1">
              {!focus && <SiteHeader />}
              <main id="main" tabIndex={-1} className={focus ? "flex h-svh flex-1 flex-col overflow-auto p-0 outline-none" : "flex flex-1 flex-col gap-5 overflow-auto p-5 outline-none lg:data-[sticky-rails]:overflow-clip"}>
                {/* A page's code or data still loading shows a skeleton HERE, so the sidebar and header never disappear
                    (a lazy page used to fall through to the full-screen Suspense above and unmount the whole shell). */}
                <ErrorBoundaryWithRoute><Suspense fallback={<PageSkeleton />}>{children}</Suspense></ErrorBoundaryWithRoute>
              </main>
            </SidebarInset>
            {/* Xupy side panel sits beside the page so you keep working; its conversation lives above the routes */}
            <CopilotDock />
          </div>
        </SidebarProvider>
      </CommandMenuProvider>
    </PageTitleProvider>
    </ShellProvider>
  );
}

// Main app shell — Layout is OUTSIDE Routes, created once
/** Redirects to another path and keeps the query (?new=true, ?lead=...), so a deep link still means the same thing. */
function RedirectKeepingSearch({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

/** /lead-sheets/:id is now /lists/:id. */
function LeadSheetRedirect() {
  const { id } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/lists/${id ?? ""}${search}`} replace />;
}

/** /lead-tracker was folded into CRM People as the Outreach view. */
function LeadTrackerRedirect() {
  const { search } = useLocation();
  return <Navigate to={mapLegacyTrackerSearch(search)} replace />;
}

function AppShell({ children }: { children: React.ReactNode }) {
  // useLocation() here ensures AppShell re-renders on navigation.
  // Layout components inside (AppSidebar, etc.) will also re-render.
  useLocation();
  // Tawk.to live chat — hides on /auth, injects user attributes when signed in.
  // Keep PostHog's identified user in sync with auth state. No-op when
  // PostHog is not configured (see usePostHogIdentify in lib/posthog.tsx).
  const { user } = useAuth();
  usePostHogIdentify(
    user
      ? { id: user.id, email: user.email ?? undefined, name: user.name ?? undefined }
      : null,
  );
  return <>{children}</>;
}

// Routes — MUST be inside a component that calls useLocation()
function AppRoutes() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        {/* Public routes */}
        <Route
          path="/auth"
          element={<AuthLayout><AuthPage /></AuthLayout>}
        />
        <Route path="/invite" element={<InvitePage />} />
        {/* Plutomis MCP OAuth: AuthCheck sends a signed-out visitor to /auth and back here. No sidebar. */}
        <Route path="/oauth/authorize" element={<AuthCheck><Suspense fallback={<PageLoader />}><OAuthAuthorizePage /></Suspense></AuthCheck>} />
        <Route path="/oauth/consent" element={<AuthCheck><Suspense fallback={<PageLoader />}><OAuthConsentPage /></Suspense></AuthCheck>} />
        {/* Public on purpose: opened from the emailed link, signed in or not. */}
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/unipile-callback" element={<UnipileCallbackPage />} />
        {/* The api-server redirects to this spelling after the hosted LinkedIn login; without it the user fell through to /auth. */}
        <Route path="/UnipileCallback" element={<UnipileCallbackPage />} />
        {/* Public booking pages: a host's page (/book/<slug>), a lead-bound link (/book/bkl_... or /b/<token>) and the visitor's own manage page. No login, no sidebar. */}
        <Route path="/book/:ref" element={<Suspense fallback={<PageLoader />}><PublicBookingPage mode="book" /></Suspense>} />
        <Route path="/b/:ref" element={<Suspense fallback={<PageLoader />}><PublicBookingPage mode="link" /></Suspense>} />
        <Route path="/m/:ref" element={<Suspense fallback={<PageLoader />}><PublicBookingPage mode="manage" /></Suspense>} />
        {/* A founder's pitch deck link (/deck/<token>): no login, no sidebar. Unknown, expired and revoked links look the same. */}
        <Route path="/deck/:token" element={<Suspense fallback={<PageLoader />}><PublicDeckPage /></Suspense>} />
        {/* A recruitment agency's shortlist for its client (/shortlist/<token>): no login, no sidebar. Unknown, expired and revoked links look the same. */}
        <Route path="/shortlist/:token" element={<Suspense fallback={<PageLoader />}><PublicShortlistPage /></Suspense>} />
        {/* A LinkedIn connect link (/connect-linkedin/<token>): no login, no sidebar. Unipile returns here with ?step=done or ?step=failed. */}
        <Route path="/connect-linkedin/:token" element={<Suspense fallback={<PageLoader />}><PublicConnectLinkedInPage /></Suspense>} />
        {/* Public partner programme page, application form and terms: no login, no sidebar. */}

        {/* Root */}
        <Route path="/" element={<RootPage />} />

        {/* Protected routes */}
        <Route path="/dashboard" element={<Navigate to="/" replace />} />
        {/* Names from the redesign (Today, People, Lists, Message library, Engagement, Settings tabs) open the existing pages. */}
        <Route path="/today" element={<Navigate to="/" replace />} />
        <Route path="/people" element={<Navigate to="/crm/people" replace />} />
        <Route path="/message-library" element={<Navigate to="/templates" replace />} />
        <Route path="/engagement" element={<Navigate to="/feed-automation" replace />} />
        <Route path="/settings/members" element={<Navigate to="/members-settings" replace />} />
        <Route path="/accounts" element={<AuthCheck><ProtectedLayout><AccountsPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/campaigns" element={<AuthCheck><ProtectedLayout><CampaignsPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/campaigndetails" element={<AuthCheck><ProtectedLayout><CampaignDetailsPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/funnels" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><FunnelsPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/funds" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><FundsPage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        <Route path="/funds/:slug" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><FundProfilePage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        {/* Funding suite: the fund directory above and the Raise pages. Off for a workspace without the suite: FundingGate sends the person to Today. */}
        <Route path="/raise" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><RaisePage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        <Route path="/raise/profile" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><RaiseProfilePage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        <Route path="/raise/matches" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><RaiseMatchesPage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        <Route path="/raise/pipeline" element={<AuthCheck><ProtectedLayout><FundingGate><Suspense fallback={<PageLoader />}><RaisePipelinePage /></Suspense></FundingGate></ProtectedLayout></AuthCheck>} />
        {/* Recruit suite. Off for a workspace without the flag: RecruitGate sends the person to Today. */}
        <Route path="/recruit" element={<AuthCheck><ProtectedLayout><RecruitGate><Suspense fallback={<PageLoader />}><RecruitJobsPage /></Suspense></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/jobs/new" element={<AuthCheck><ProtectedLayout><RecruitGate><Suspense fallback={<PageLoader />}><RecruitJobNewPage /></Suspense></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/jobs/:id" element={<AuthCheck><ProtectedLayout><RecruitGate><Suspense fallback={<PageLoader />}><RecruitJobPage /></Suspense></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/clients" element={<AuthCheck><ProtectedLayout><RecruitGate><AgencyGate><Suspense fallback={<PageLoader />}><RecruitClientsPage /></Suspense></AgencyGate></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/clients/:id" element={<AuthCheck><ProtectedLayout><RecruitGate><AgencyGate><Suspense fallback={<PageLoader />}><RecruitClientPage /></Suspense></AgencyGate></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/pool" element={<AuthCheck><ProtectedLayout><RecruitGate><AgencyGate><Suspense fallback={<PageLoader />}><RecruitPoolPage /></Suspense></AgencyGate></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/placements" element={<AuthCheck><ProtectedLayout><RecruitGate><AgencyGate><Suspense fallback={<PageLoader />}><RecruitPlacementsPage /></Suspense></AgencyGate></RecruitGate></ProtectedLayout></AuthCheck>} />
        <Route path="/recruit/find-clients" element={<AuthCheck><ProtectedLayout><RecruitGate><AgencyGate><Suspense fallback={<PageLoader />}><RecruitFindClientsPage /></Suspense></AgencyGate></RecruitGate></ProtectedLayout></AuthCheck>} />
        {/* Career suite. Off for a workspace without the flag: CareerGate sends the person to Today. */}
        <Route path="/career" element={<AuthCheck><ProtectedLayout><CareerGate><Suspense fallback={<PageLoader />}><CareerHomePage /></Suspense></CareerGate></ProtectedLayout></AuthCheck>} />
        <Route path="/career/jobs" element={<AuthCheck><ProtectedLayout><CareerGate><Suspense fallback={<PageLoader />}><CareerJobsPage /></Suspense></CareerGate></ProtectedLayout></AuthCheck>} />
        <Route path="/career/tracker" element={<AuthCheck><ProtectedLayout><CareerGate><Suspense fallback={<PageLoader />}><CareerTrackerPage /></Suspense></CareerGate></ProtectedLayout></AuthCheck>} />
        <Route path="/career/applications/:id" element={<AuthCheck><ProtectedLayout><CareerGate><Suspense fallback={<PageLoader />}><CareerApplicationPage /></Suspense></CareerGate></ProtectedLayout></AuthCheck>} />
        <Route path="/career/profile" element={<AuthCheck><ProtectedLayout><CareerGate><Suspense fallback={<PageLoader />}><CareerProfilePage /></Suspense></CareerGate></ProtectedLayout></AuthCheck>} />
        <Route path="/funnels/new" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><FunnelEditorPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/funnels/:id" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><FunnelDetailPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/funnels/:id/edit" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><FunnelEditorPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/lists" element={<AuthCheck><ProtectedLayout><ListsPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/lists/:id" element={<AuthCheck><ProtectedLayout><LeadSheetDetailsPage /></ProtectedLayout></AuthCheck>} />
        {/* the lead sheet pages became Lists; old links, bookmarks and the sidebar keep working */}
        <Route path="/leads" element={<RedirectKeepingSearch to="/lists" />} />
        {/* The Lead Tracker became the Outreach view of CRM People; old links keep working (campaign, status and q carry over) */}
        <Route path="/lead-tracker" element={<LeadTrackerRedirect />} />
        <Route path="/lead-sheets/:id" element={<LeadSheetRedirect />} />
        {/* Legacy redirects for old tabs */}
        <Route path="/scheduled-posts" element={<Navigate to="/posts?tab=scheduled" replace />} />
        <Route path="/generated-posts" element={<Navigate to="/posts?tab=review" replace />} />
        <Route path="/messages" element={<AuthCheck><ProtectedLayout><MessagesPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/messages/:conversationId" element={<AuthCheck><ProtectedLayout><MessagesPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/inbox" element={<AuthCheck><ProtectedLayout><InboxPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/templates" element={<AuthCheck><ProtectedLayout><TemplatesPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/files" element={<AuthCheck><ProtectedLayout><FilesPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/tasks" element={<AuthCheck><ProtectedLayout><TasksPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/calendar" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><CalendarPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/meeting-notes" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><MeetingNotesPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/meeting-notes/:id" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><MeetingNotesPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/guides" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><GuidesPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/guides/:slug" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><GuidePage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/memory" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><MemoryPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/canvas" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><CanvasesPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/canvas/:id" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><CanvasBoardPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/members-settings" element={<AuthCheck><ProtectedLayout><MembersSettingsPage /></ProtectedLayout></AuthCheck>} />
        {/* Legacy redirect: /team-settings → /members-settings */}
        <Route path="/team-settings" element={<Navigate to="/members-settings" replace />} />
        <Route path="/settings" element={<AuthCheck><ProtectedLayout><SettingsPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/docs" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><DocsPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/docs/:id" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><DocsPage /></Suspense></ProtectedLayout></AuthCheck>} />
        <Route path="/settings/crm" element={<AuthCheck><ProtectedLayout><CrmSettingsPage /></ProtectedLayout></AuthCheck>} />
        {/* CRM: the list tabs share one layout; a record page stands on its own */}
        <Route path="/crm" element={<AuthCheck><ProtectedLayout><CrmIndexRedirect /></ProtectedLayout></AuthCheck>} />
        <Route element={<AuthCheck><ProtectedLayout><CrmLayoutPage /></ProtectedLayout></AuthCheck>}>
          <Route path="/crm/people" element={<CrmPeopleTab />} />
          <Route path="/crm/companies" element={<CrmCompaniesTab />} />
          <Route path="/crm/deals" element={<CrmDealsTab />} />
        </Route>
        <Route path="/crm/people/:id" element={<AuthCheck><ProtectedLayout><CrmPersonPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/crm/companies/:id" element={<AuthCheck><ProtectedLayout><CrmCompanyPage /></ProtectedLayout></AuthCheck>} />
        {/* Xupy full page (it replaced the Content Agent page; the old URL still works) */}
        <Route path="/copilot" element={<AuthCheck><ProtectedLayout><CopilotPage /></ProtectedLayout></AuthCheck>} />
        <Route path="/content-automation/agent" element={<RedirectKeepingSearch to="/copilot" />} />
        <Route path="/post-templates" element={<AuthCheck><ProtectedLayout><PostTemplatesPage /></ProtectedLayout></AuthCheck>} />
        {/* Content Automation suite: one layout (tab bar) over the trend, post and
            engagement pages. URLs are unchanged, so existing links and redirects work. */}
        <Route element={<AuthCheck><ProtectedLayout><ContentAutomationLayout /></ProtectedLayout></AuthCheck>}>
          <Route path="/content-automation" element={<ContentAutomationSetupPage />} />
          <Route path="/trends" element={<TrendsPage />} />
          <Route path="/trends/topics/:id" element={<TrendTopicDetailPage />} />
          <Route path="/trends/monitors" element={<TrendMonitorsPage />} />
          <Route path="/trend-calendar" element={<TrendCalendarPage />} />
          <Route path="/posts" element={<PostsPage />} />
          <Route path="/feed-automation" element={<FeedAutomationPage />} />
        </Route>
        {SHOW_DS && <Route path="/dev/design-system" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><DesignSystemPage /></Suspense></ProtectedLayout></AuthCheck>} />}
        {/* Unknown address: signed-out visitors are sent to sign in (the auth check), signed-in people see a plain "not found" page. */}
        <Route path="*" element={<AuthCheck><ProtectedLayout><Suspense fallback={<PageLoader />}><NotFoundPage /></Suspense></ProtectedLayout></AuthCheck>} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <BrandProvider>
        <DialogHost />
        <AppShell>
          {/* above the routes so the stream survives navigation */}
          <RealtimeProvider>
            <CopilotProvider>
              {/* above the routes, so a tour that starts on one screen and finishes on it is not reset by the navigation in between */}
              <TourProvider>
                <AppRoutes />
              </TourProvider>
            </CopilotProvider>
          </RealtimeProvider>
        </AppShell>
      </BrandProvider>
    </BrowserRouter>
  );
}
