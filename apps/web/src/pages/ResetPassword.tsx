"use client";

import * as React from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { AlertCircle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { useBrand } from "@/lib/BrandContext";
import { AuthShell } from "@/components/auth/AuthShell";
import { PasswordField } from "@/components/auth/PasswordField";
import { currentHostname, isWhiteLabel } from "@/components/auth/brand-panel";

const MIN_PASSWORD_LENGTH = 8;

/** Landing page of the emailed reset link: /reset-password?token=... (or ?error=INVALID_TOKEN). */
export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { brand } = useBrand();
  const whiteLabel = isWhiteLabel(brand, currentHostname());
  const token = searchParams.get("token");
  const linkError = searchParams.get("error");

  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setIsSaving(true);
    try {
      const { error: resetError } = await authClient.resetPassword({ newPassword: password, token });
      if (resetError) {
        setError(resetError.message || "This link is no longer valid. Ask for a new one.");
        return;
      }
      toast.success("Password changed. Log in with your new password.");
      navigate("/auth", { replace: true });
    } catch (err: any) {
      setError(err?.message || "Something went wrong. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const linkIsBad = !token || !!linkError;

  return (
    <AuthShell brand={brand} whiteLabel={whiteLabel} panel={false} legal={false}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">Choose a new password</h1>
          {!linkIsBad && <p className="text-[15px] text-muted-foreground">You will be signed out everywhere else once it is changed.</p>}
        </div>

        {linkIsBad ? (
          <div className="flex flex-col gap-4">
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-red-700 dark:text-red-300">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>This reset link is invalid or has expired.</span>
            </div>
            <Link to="/auth" className="text-sm font-medium underline underline-offset-4 hover:text-primary">
              Back to sign in to request a new one
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div aria-live="polite" aria-atomic="true" className="empty:hidden">
              {error && (
                <div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
            </div>
            <PasswordField
              id="new-password"
              label="New password"
              autoComplete="new-password"
              placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
              help={`Use at least ${MIN_PASSWORD_LENGTH} characters.`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={MIN_PASSWORD_LENGTH}
              required
            />
            <PasswordField id="confirm-password" label="Confirm password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            <Button type="submit" className="mt-1 h-11 w-full text-[15px]" disabled={isSaving}>
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Change password
            </Button>
          </form>
        )}
      </div>
    </AuthShell>
  );
}
