import type { FormEvent } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GoogleButton } from "./GoogleButton";
import { ModeSwitch } from "./ModeSwitch";
import { PasswordField } from "./PasswordField";
import { copyFor, type AuthMode } from "./brand-panel";

export interface AuthCardProps {
  mode: AuthMode;
  whiteLabel: boolean;
  onModeChange: (m: AuthMode) => void;
  email: string;
  password: string;
  name: string;
  onEmail: (v: string) => void;
  onPassword: (v: string) => void;
  onName: (v: string) => void;
  error: string | null;
  resetSent: boolean;
  submitting: boolean;
  googleLoading: boolean;
  onSubmit: (e: FormEvent) => void;
  onGoogle: () => void;
}

const FIELD = "h-11";
const linkButton = "text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm";

/** Everything inside the card: the mode switch, the title, Google, the form, the way to the other form. */
export function AuthCard(p: AuthCardProps) {
  const copy = copyFor(p.mode, p.whiteLabel);
  const forgot = p.mode === "forgot";
  const busy = p.submitting || p.googleLoading;

  return (
    <div className="flex flex-col gap-6">
      {forgot ? (
        <button type="button" onClick={() => p.onModeChange("sign-in")} className={`${linkButton} -mb-2 flex w-fit items-center gap-1.5`}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to sign in
        </button>
      ) : (
        <ModeSwitch mode={p.mode as Exclude<AuthMode, "forgot">} onChange={p.onModeChange} panelId="auth-panel" />
      )}

      <div
        id="auth-panel"
        role={forgot ? undefined : "tabpanel"}
        aria-labelledby={forgot ? undefined : `auth-tab-${p.mode}`}
        key={p.mode}
        className="flex flex-col gap-6 animate-in fade-in slide-in-from-bottom-1 duration-200 motion-reduce:animate-none"
      >
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">{copy.title}</h1>
          <p className="text-[15px] text-muted-foreground">{copy.lead}</p>
        </div>

        <div aria-live="polite" aria-atomic="true" className="empty:hidden">
          {p.error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-red-700 dark:text-red-300">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{p.error}</span>
            </div>
          )}
          {forgot && p.resetSent && (
            <div role="status" className="flex items-start gap-2.5 rounded-lg border border-primary/20 bg-primary/10 p-3 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>If an account exists for {p.email.trim()}, a reset link is on its way. It expires in 1 hour.</span>
            </div>
          )}
        </div>

        {!forgot && (
          <>
            <GoogleButton loading={p.googleLoading} disabled={p.submitting} onClick={p.onGoogle} label={p.mode === "sign-up" ? "Sign up with Google" : "Continue with Google"} />
            <div className="relative text-center text-xs uppercase tracking-wider text-muted-foreground after:absolute after:inset-x-0 after:top-1/2 after:-z-0 after:border-t after:border-border">
              <span className="relative z-10 bg-background px-3">or use your email</span>
            </div>
          </>
        )}

        <form onSubmit={p.onSubmit} className="flex flex-col gap-4" noValidate={false}>
          {p.mode === "sign-up" && (
            <div className="grid gap-1.5">
              <Label htmlFor="name">Name</Label>
              <Input id="name" type="text" autoComplete="name" placeholder="Your name" value={p.name} onChange={(e) => p.onName(e.target.value)} required className={FIELD} />
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="you@company.com" value={p.email} onChange={(e) => p.onEmail(e.target.value)} required className={FIELD} />
          </div>

          {!forgot && (
            <PasswordField
              id="password"
              label="Password"
              autoComplete={p.mode === "sign-in" ? "current-password" : "new-password"}
              placeholder={p.mode === "sign-in" ? "Your password" : "At least 8 characters"}
              value={p.password}
              onChange={(e) => p.onPassword(e.target.value)}
              required
              // Only a new password has to meet the floor: people who signed up with 6-7 characters must still be able to sign in.
              minLength={p.mode === "sign-up" ? 8 : undefined}
              help={p.mode === "sign-up" ? "Use at least 8 characters." : undefined}
              aside={
                p.mode === "sign-in" ? (
                  <button type="button" onClick={() => p.onModeChange("forgot")} className={linkButton}>
                    Forgot password?
                  </button>
                ) : undefined
              }
            />
          )}

          <Button type="submit" className="mt-1 h-11 w-full text-[15px]" disabled={busy}>
            {p.submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {copy.submit}
          </Button>
        </form>

        {!forgot && (
          <p className="text-center text-sm text-muted-foreground">
            {p.mode === "sign-in" ? "New here? " : "Already have an account? "}
            <button type="button" onClick={() => p.onModeChange(p.mode === "sign-in" ? "sign-up" : "sign-in")} className="font-medium text-foreground underline underline-offset-4 hover:text-primary">
              {p.mode === "sign-in" ? "Create an account" : "Sign in"}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
