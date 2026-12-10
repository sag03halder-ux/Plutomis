"use client";

import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";

const MIN_PASSWORD_LENGTH = 8;

/**
 * Settings > Account: change the password. Accounts that only ever signed in with Google have no password to change,
 * so they get a "set one" button that emails the same reset link as "Forgot password".
 */
export function ChangePasswordCard({ email }: { email?: string | null }) {
  // null = still checking which sign-in methods the account has
  const [hasPassword, setHasPassword] = React.useState<boolean | null>(null);
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [linkSent, setLinkSent] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await authClient.listAccounts();
        if (!cancelled) setHasPassword(Array.isArray(data) && data.some((a: any) => a.providerId === "credential"));
      } catch {
        // Unknown: show the form. A wrong guess only costs a clear error message from the server.
        if (!cancelled) setHasPassword(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters for the new password.`);
      return;
    }
    if (next !== confirm) {
      setError("The two new passwords don't match.");
      return;
    }
    if (next === current) {
      setError("The new password is the same as the current one.");
      return;
    }
    setIsSaving(true);
    try {
      const { error: changeError } = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: true,
      });
      if (changeError) {
        setError(changeError.message || "Couldn't change the password. Check the current password and try again.");
        return;
      }
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success("Password changed", { description: "Your other devices were signed out." });
    } catch (err: any) {
      setError(err?.message || "Couldn't change the password. Try again in a minute.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSendLink = async () => {
    if (!email) return;
    setError(null);
    setIsSaving(true);
    try {
      const { error: sendError } = await authClient.requestPasswordReset({
        email,
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (sendError) setError(sendError.message || "Couldn't send the email. Try again in a minute.");
      else setLinkSent(true);
    } catch (err: any) {
      setError(err?.message || "Couldn't send the email. Try again in a minute.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-primary" />
          <CardTitle className="text-base">{hasPassword === false ? "Set a password" : "Change Password"}</CardTitle>
        </div>
        <CardDescription>
          {hasPassword === false
            ? "You sign in with Google, so there is no password yet. Add one to also log in with your email."
            : `Choose a new password of at least ${MIN_PASSWORD_LENGTH} characters. Your other devices will be signed out.`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {hasPassword === null ? (
          <Skeleton className="h-24 w-full max-w-sm" />
        ) : hasPassword ? (
          <form onSubmit={handleChange} className="flex flex-col gap-4 max-w-sm">
            <div className="grid gap-2">
              <Label htmlFor="current-password">Current password</Label>
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                placeholder={`Min ${MIN_PASSWORD_LENGTH} characters`}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                required
                minLength={MIN_PASSWORD_LENGTH}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="confirm-password">Confirm new password</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" disabled={isSaving} className="w-fit gap-2">
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              Change password
            </Button>
          </form>
        ) : (
          <div className="flex flex-col gap-4 max-w-sm">
            {linkSent ? (
              <p className="text-sm bg-primary/10 p-3 rounded-md" role="status">
                We emailed a link to {email}. It expires in 1 hour.
              </p>
            ) : (
              <>
                {error && (
                  <p className="text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
                <Button onClick={handleSendLink} disabled={isSaving || !email} className="w-fit gap-2">
                  {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Email me a link to set a password
                </Button>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
