"use client";

import { memberSince, roleLabel } from "@/lib/account-labels";
import { lazy, Suspense } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Link, useSearchParams } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { GuideLink } from "@/components/guides";
import { SETTINGS_TAB_GUIDES } from "@/content/guides";
import { useAiCredits } from "@/hooks/useAiCredits";
import { useSuitePlans } from "@/hooks/useSuitePlans";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { ChangePasswordCard } from "@/components/settings/ChangePasswordCard";
import { ConnectedAssistantsCard } from "@/components/settings/ConnectedAssistantsCard";
import { CalendarSettings } from "@/components/settings/CalendarSettings";
const BusinessProfileTabs = lazy(() => import("@/components/brain-check/BusinessProfileTabs"));
const PlaybooksTab = lazy(() => import("@/components/playbooks/PlaybooksTab"));
const CopilotSettings = lazy(() => import("@/components/settings/CopilotSettings"));
import { MeetingNotesSettings } from "@/components/settings/MeetingNotesSettings";
import { useStickyRails } from "@/components/ds/useStickyRails";
import {
  Shield,
  LogOut,

  User,
  Lock,
  ChevronRight,
  Sparkles,
  ContactRound,
  CalendarDays,
  Mic,
  Users,
  Building2,
  Workflow,
} from "lucide-react";

type Tab = "profile" | "business-profile" | "playbooks" | "copilot" | "usage" | "plans" | "calendar" | "meeting-notes" | "branding" | "account";

const tabs: { id: Tab; label: string; icon: React.ElementType; adminOnly?: boolean; creditsOnly?: boolean; plansOnly?: boolean }[] = [
  { id: "profile", label: "Profile", icon: User },
  { id: "business-profile", label: "Business profile", icon: Building2 },
  { id: "playbooks", label: "Playbooks", icon: Workflow },
  { id: "copilot", label: "Xupy", icon: Sparkles },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "meeting-notes", label: "Meeting notes", icon: Mic },
  { id: "account", label: "Account", icon: Shield },
];

export default function SettingsPage() {
  const { user, signOut } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const userRole = (user as any)?.role;
  const isAdmin = userRole === "admin" || userRole === "super_admin";
  // The tab lives in the URL (?tab=account): the page reloads its session after a password change and used to land
  // back on Profile. Unknown or admin-only tabs fall back to Profile.
  const requestedTab = searchParams.get("tab");
  // the Usage and credits tab exists only where AI credits are switched on for the workspace (enforce mode)
  const creditsOn = !!useAiCredits().data?.enabled;
  // the Plans tab exists only where SUITE_PLANS is on for the workspace
  const plansOn = !!useSuitePlans().data?.enabled;
  const activeTab: Tab = tabs.some((t) => t.id === requestedTab && (!t.adminOnly || isAdmin) && (!t.creditsOnly || creditsOn) && (!t.plansOnly || plansOn)) ? (requestedTab as Tab) : "profile";
  const setActiveTab = (tab: Tab) => setSearchParams({ tab }, { replace: true });
  // the settings menu stays in view while a long tab scrolls (from lg up)
  useStickyRails();
  // this tab has a rail of its own ("Where this is used"): the pane must not be a scroll container or the rail cannot stay in view
  const railTab = activeTab === "business-profile";

  if (!user) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col md:flex-row">
      {/* Sidebar (a row of tabs above the content on phones) */}
      <aside className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r bg-card">
       <div className="flex flex-col lg:sticky lg:top-0 lg:max-h-svh lg:overflow-y-auto">
        <div className="p-4 md:p-6 md:border-b">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h1 className="text-lg font-semibold">Settings</h1>
              <p className="text-xs text-muted-foreground mt-0.5">Manage your preferences</p>
            </div>
            <GuideLink slug={SETTINGS_TAB_GUIDES[activeTab] ?? "welcome"} variant="icon" className="-mr-2 -mt-1" />
          </div>
        </div>
        <nav className="flex-1 p-3 flex gap-1 overflow-x-auto md:block md:space-y-1 md:overflow-visible">
          {tabs.map((tab) => {
            if (tab.adminOnly && !isAdmin) return null;
            if (tab.creditsOnly && !creditsOn) return null;
            if (tab.plansOnly && !plansOn) return null;
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`shrink-0 md:w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all text-left ${
                  isActive
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {tab.label}
                {isActive && <ChevronRight className="w-3 h-3 ml-auto opacity-50" />}
              </button>
            );
          })}
          {/* Members and Billing are pages of their own; they live here so Settings is the one place for account chrome. */}
          {[
            { to: "/members-settings", label: "Members", icon: Users },
            { to: "/settings/crm", label: "CRM", icon: ContactRound },
          ].map(({ to, label, icon: LinkIcon }) => (
            <Link
              key={to}
              to={to}
              className="shrink-0 md:w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all text-left text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <LinkIcon className="w-4 h-4 shrink-0" />
              {label}
              <ChevronRight className="w-3 h-3 ml-auto opacity-50" />
            </Link>
          ))}
        </nav>
       </div>
      </aside>

      {/* Content */}
      <div className={railTab ? "flex-1 min-w-0 overflow-auto lg:overflow-clip" : "flex-1 min-w-0 overflow-auto"}>
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className={activeTab === "business-profile" || activeTab === "playbooks" ? "p-4 md:p-8 max-w-6xl" : "p-4 md:p-8 max-w-3xl"}
          >
            {/* Profile */}
            {activeTab === "profile" && (
              <div className="space-y-8">
                <div>
                  <h2 className="text-2xl font-bold">Profile</h2>
                  <p className="text-sm text-muted-foreground mt-1">Your account information</p>
                </div>

                {/* Avatar card */}
                <Card>
                  <CardContent className="p-6">
                    <div className="flex items-center gap-6">
                      <div className="w-20 h-20 shrink-0 rounded-full bg-primary/10 flex items-center justify-center text-2xl font-bold text-primary">
                        {user.name?.[0]?.toUpperCase() || "?"}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <h3 className="font-semibold text-lg">{user.name}</h3>
                        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{user.email}</p>
                        <Badge
                          variant="outline"
                          className={`mt-2 ${
                            userRole === "super_admin"
                              ? "bg-amber-500/10 text-amber-600 border-amber-500/20"
                              : userRole === "admin"
                                ? "bg-purple-500/10 text-purple-600 border-purple-500/20"
                                : ""
                          }`}
                        >
                          {roleLabel(userRole)}
                        </Badge>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Info fields */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Account Details</CardTitle>
                    <CardDescription>Managed by your authentication provider</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground uppercase tracking-wide">Full Name</Label>
                        <Input value={user.name || ""} disabled className="bg-secondary/50" />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground uppercase tracking-wide">Email</Label>
                        <Input value={user.email || ""} disabled className="bg-secondary/50" />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground uppercase tracking-wide">Role</Label>
                        <Input value={roleLabel(userRole)} disabled className="bg-secondary/50" />
                      </div>
                      {memberSince(user.created_at) && (
                        <div className="space-y-2">
                          <Label className="text-xs text-muted-foreground uppercase tracking-wide">Member Since</Label>
                          <Input value={memberSince(user.created_at) ?? ""} disabled className="bg-secondary/50" />
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}

            {/* Business profile (lazy: the setup kit and its forms load only when the tab opens) */}
            {activeTab === "business-profile" && (
              <Suspense fallback={<Skeleton className="h-64 w-full" />}>
                <BusinessProfileTabs />
              </Suspense>
            )}

            {/* Playbooks (lazy: rules, the library and the inbox load only when the tab opens) */}
            {activeTab === "playbooks" && (
              <Suspense fallback={<Skeleton className="h-64 w-full" />}>
                <PlaybooksTab />
              </Suspense>
            )}

            {/* Xupy (name, switch, daily budget, modes, AI-created marking) */}
            {activeTab === "copilot" && (
              <Suspense fallback={<Skeleton className="h-64 w-full" />}>
                <CopilotSettings />
              </Suspense>
            )}

            {/* Calendar */}
            {activeTab === "calendar" && <CalendarSettings />}

            {/* Meeting notes tab */}
            {activeTab === "meeting-notes" && <MeetingNotesSettings />}

            {/* Account */}
            {activeTab === "account" && (
              <div className="space-y-8">
                <div>
                  <h2 className="text-2xl font-bold">Account</h2>
                  <p className="text-sm text-muted-foreground mt-1">Manage your account access</p>
                </div>

                <ChangePasswordCard email={user?.email} />

                <ConnectedAssistantsCard />

                <Card>
                  <CardHeader>
                    <div className="flex items-center gap-2">
                      <Lock className="w-4 h-4 text-primary" />
                      <CardTitle className="text-base">Sign Out</CardTitle>
                    </div>
                    <CardDescription>Sign out of your account on this device</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Button variant="destructive" onClick={signOut} className="gap-2">
                      <LogOut className="w-4 h-4" />
                      Sign Out
                    </Button>
                  </CardContent>
                </Card>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
