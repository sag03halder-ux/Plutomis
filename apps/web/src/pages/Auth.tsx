"use client";

import * as React from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useBrand } from "@/lib/BrandContext";
import { authClient } from "@/lib/auth-client";
import { AuthCard } from "@/components/auth/AuthCard";
import { AuthShell } from "@/components/auth/AuthShell";
import { currentHostname, isWhiteLabel, modeFromQuery, queryForMode, type AuthMode } from "@/components/auth/brand-panel";

/**
  The sign-in page. The form is the one the app has always had (same calls, same OAuth return, same
  messages); what is new is how it looks (components/auth/*) and that `?mode=signup|signin|forgot`
  opens the right form, so a link from the marketing site can land on "Create account".
*/
export default function AuthPage() {
  const [resetSent, setResetSent] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [name, setName] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = React.useState(false);

  const { signInWithEmail, signUpWithEmail, signInWithGoogle, refreshUser } = useAuth();
  const { brand } = useBrand();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const mode = modeFromQuery(searchParams.get("mode"));
  const whiteLabel = isWhiteLabel(brand, currentHostname());

  /** Switching form updates the address (replacing it, so Back leaves the page) and starts the new form clean. */
  const changeMode = (next: AuthMode) => {
    if (next === mode) return;
    setError(null);
    setResetSent(false);
    const params = new URLSearchParams(searchParams);
    params.delete("error");
    const q = queryForMode(next);
    if (q) params.set("mode", q);
    else params.delete("mode");
    setSearchParams(params, { replace: true });
  };

  // A mouse user lands in the first field; a phone does not (the keyboard would cover the form). Not on a mode switch: that would pull focus off the tabs.
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: fine)").matches) return;
    document.getElementById(mode === "sign-up" ? "name" : "email")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle OAuth callback
  React.useEffect(() => {
    const token = searchParams.get("token");
    const oauthError = searchParams.get("error");

    if (oauthError === "account_suspended") {
      setError("Account suspended. Contact support.");
      setGoogleLoading(false);
      return;
    }

    if (oauthError) {
      setError(`Google sign in failed: ${oauthError}`);
      setGoogleLoading(false);
      return;
    }

    if (token) {
      // Store token and refresh auth state
      localStorage.setItem("auth_token", token);
      refreshUser().then(() => {
        navigate("/");
      });
    }
  }, [searchParams, navigate, refreshUser]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      if (mode === "forgot") {
        // The reply is the same whether or not the address has an account, so this can't be used to probe for users.
        const { error } = await authClient.requestPasswordReset({
          email: email.trim(),
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) {
          setError(error.message || "Couldn't send the reset email. Try again in a minute.");
        } else {
          setResetSent(true);
        }
        return;
      }
      if (mode === "sign-in") {
        const { error } = await signInWithEmail(email, password);
        if (error) {
          setError(error.message || "Sign in failed");
        } else {
          navigate("/");
        }
      } else {
        const { error } = await signUpWithEmail(email, password, name);
        if (error) {
          setError(error.message || "Sign up failed");
        } else {
          navigate("/");
        }
      }
    } catch (err: any) {
      setError(err?.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setGoogleLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      setError(err?.message || "Google sign in failed");
      setGoogleLoading(false);
    }
  };



  return (
    <AuthShell brand={brand} whiteLabel={whiteLabel}>
      <AuthCard
        mode={mode}
        whiteLabel={whiteLabel}
        onModeChange={changeMode}
        email={email}
        password={password}
        name={name}
        onEmail={setEmail}
        onPassword={setPassword}
        onName={setName}
        error={error}
        resetSent={resetSent}
        submitting={isLoading}
        googleLoading={googleLoading}
        onSubmit={handleSubmit}
        onGoogle={handleGoogleSignIn}
      />
    </AuthShell>
  );
}
