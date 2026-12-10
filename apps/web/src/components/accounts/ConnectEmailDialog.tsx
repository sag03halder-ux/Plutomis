"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Mail, Eye, EyeOff, AlertCircle, CheckCircle2, Server } from "lucide-react";
import { accountsApi } from "@/lib/api/accounts-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";

type TestResult = { ok: boolean; message: string } | null;

interface ConnectEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected?: () => void;
}

export function ConnectEmailDialog({ open, onOpenChange, onConnected }: ConnectEmailDialogProps) {
  const { workspaceId } = useWorkspace();

  const [email, setEmail] = useState("");
  const [fromName, setFromName] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState<number | "">("");
  const [imapSecure, setImapSecure] = useState(true);
  const [useCustomImap, setUseCustomImap] = useState(false);
  // Warmup — when enabled, daily send limit scales from 2 to 50 over 14 days
  // per the EMAIL_WARMUP_SCHEDULE. Defaults to OFF — most new mailbox providers
  // (Gmail/Outlook) actively suppress outgoing mail on a brand-new sender IP.
  const [warmupEnabled, setWarmupEnabled] = useState(false);

  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setEmail("");
    setFromName("");
    setSmtpHost("");
    setSmtpPort(587);
    setSmtpSecure(false);
    setSmtpUser("");
    setSmtpPass("");
    setShowPass(false);
    setImapHost("");
    setImapPort("");
    setImapSecure(true);
    setUseCustomImap(false);
    setWarmupEnabled(false);
    setTesting(false);
    setConnecting(false);
    setTestResult(null);
    setError(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const canTest = !!smtpHost && !!smtpUser && !!smtpPass;
  const canConnect = !!email && !!smtpHost && !!smtpUser && !!smtpPass && /.+@.+\..+/.test(email);

  async function callTest() {
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const { data, error } = await accountsApi.testEmailConnection({
        workspace_id: workspaceId ?? "",
        smtp_host: smtpHost,
        smtp_port: smtpPort,
        smtp_secure: smtpSecure,
        smtp_user: smtpUser,
        smtp_pass: smtpPass,
        from_email: email || undefined,
      });
      if (data?.success || (!error && data)) {
        setTestResult({ ok: true, message: "Connection successful. You can save this account." });
      } else {
        setTestResult({
          ok: false,
          message:
            (error && "message" in error && error.message) ||
            "Connection failed. Check host/port/user/password.",
        });
      }
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : "Connection failed" });
    } finally {
      setTesting(false);
    }
  }

  async function handleConnect() {
    setConnecting(true);
    setError(null);
    try {
      const payload: {
        workspace_id: string;
        email: string;
        smtp_host: string;
        smtp_port: number;
        smtp_secure: boolean;
        smtp_user: string;
        smtp_pass: string;
        from_name?: string;
        from_email: string;
        imap_host?: string;
        imap_port?: number;
        imap_secure?: boolean;
        warmup_enabled?: boolean;
      } = {
        workspace_id: workspaceId ?? "",
        email,
        smtp_host: smtpHost,
        smtp_port: smtpPort,
        smtp_secure: smtpSecure,
        smtp_user: smtpUser,
        smtp_pass: smtpPass,
        from_name: fromName || undefined,
        from_email: email,
        warmup_enabled: warmupEnabled,
      };
      // Only send IMAP overrides when the user has explicitly chosen a custom
      // IMAP host/port. When the box is unchecked, we let the backend
      // auto-derive from the email domain (gmail.com, outlook.com, etc.).
      if (useCustomImap && imapHost) {
        payload.imap_host = imapHost;
        if (typeof imapPort === "number") payload.imap_port = imapPort;
        payload.imap_secure = imapSecure;
      }
      const { data, error } = await accountsApi.connectEmailAccount(payload);
      if (data?.success || (!error && data)) {
        onConnected?.();
        handleOpenChange(false);
      } else {
        setError(
          (error && "message" in error && error.message) ||
            "Failed to connect. Please verify your credentials."
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect");
    } finally {
      setConnecting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="left-0 top-0 flex h-[100dvh] max-w-none translate-x-0 translate-y-0 flex-col gap-4 rounded-none p-4 sm:left-[50%] sm:top-[50%] sm:h-auto sm:max-h-[92dvh] sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg sm:p-6">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" />
            Connect an email account
          </DialogTitle>
          <DialogDescription>
            Enter your mail server details. Plutomis uses them to send campaigns from your mailbox.
            For Gmail and Outlook, use an app password, not your main password.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-1 sm:flex-none sm:max-h-[60vh] sm:pr-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your mailbox</p>
          <div className="grid gap-2">
            <Label htmlFor="email">Email address</Label>
            <Input
              id="email"
              type="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="fromName">Display name (optional)</Label>
            <Input
              id="fromName"
              placeholder="Sales Team"
              value={fromName}
              onChange={(e) => setFromName(e.target.value)}
            />
          </div>

          <p className="mt-2 border-t pt-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">Sending server (SMTP)</p>
          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <div className="grid gap-2">
              <Label htmlFor="smtpHost">SMTP host</Label>
              <Input
                id="smtpHost"
                placeholder="smtp.gmail.com"
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="grid gap-2 w-24">
              <Label htmlFor="smtpPort">Port</Label>
              <Input
                id="smtpPort"
                type="number"
                min={1}
                max={65535}
                value={smtpPort}
                onChange={(e) => setSmtpPort(parseInt(e.target.value, 10) || 587)}
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="smtpSecure"
              type="checkbox"
              checked={smtpSecure}
              onChange={(e) => setSmtpSecure(e.target.checked)}
              className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
            />
            <Label htmlFor="smtpSecure" className="cursor-pointer">
              Use SSL/TLS (port 465 typically; leave off for STARTTLS on 587)
            </Label>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="smtpUser">SMTP username</Label>
            <Input
              id="smtpUser"
              placeholder="usually same as email"
              value={smtpUser}
              onChange={(e) => setSmtpUser(e.target.value)}
              autoComplete="username"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="smtpPass">SMTP password</Label>
            <div className="flex gap-2">
              <Input
                id="smtpPass"
                type={showPass ? "text" : "password"}
                placeholder="app password recommended"
                value={smtpPass}
                onChange={(e) => setSmtpPass(e.target.value)}
                autoComplete="new-password"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => setShowPass((s) => !s)}
                aria-label={showPass ? "Hide password" : "Show password"}
              >
                {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </Button>
            </div>
          </div>

          <details className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none font-medium">
              Replies and Sent copies: IMAP server (optional)
            </summary>
            <div className="mt-3 grid gap-3">
              <p className="text-xs">
                We auto-detect the IMAP server for common providers (Gmail, Outlook, Yahoo).
                Enable custom IMAP only if you use a custom server (cPanel, WorkMail, Fastmail, etc.)
                or auto-detection fails.
              </p>
              <div className="flex items-center gap-2">
                <input
                  id="useCustomImap"
                  type="checkbox"
                  checked={useCustomImap}
                  onChange={(e) => setUseCustomImap(e.target.checked)}
                  className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                />
                <Label htmlFor="useCustomImap" className="cursor-pointer">
                  Use custom IMAP server
                </Label>
              </div>
              {useCustomImap && (
                <>
                  <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                    <div className="grid gap-2">
                      <Label htmlFor="imapHost">IMAP host</Label>
                      <Input
                        id="imapHost"
                        placeholder="imap.yourdomain.com"
                        value={imapHost}
                        onChange={(e) => setImapHost(e.target.value)}
                        autoComplete="off"
                      />
                    </div>
                    <div className="grid gap-2 w-24">
                      <Label htmlFor="imapPort">Port</Label>
                      <Input
                        id="imapPort"
                        type="number"
                        min={1}
                        max={65535}
                        value={imapPort}
                        onChange={(e) => {
                          const v = e.target.value;
                          setImapPort(v === "" ? "" : parseInt(v, 10));
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="imapSecure"
                      type="checkbox"
                      checked={imapSecure}
                      onChange={(e) => setImapSecure(e.target.checked)}
                      className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                    />
                    <Label htmlFor="imapSecure" className="cursor-pointer">
                      Use SSL/TLS (port 993 typically)
                    </Label>
                  </div>
                  <p className="text-xs italic">
                    IMAP reuses your SMTP username and password (same app password works for both).
                  </p>
                </>
              )}
            </div>
          </details>

          {testResult && (
            <div
              className={`flex items-start gap-2 rounded-md border p-3 text-sm ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400"
                  : "border-destructive/30 bg-destructive/5 text-destructive"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-start gap-2">
            <input
              id="warmupEnabled"
              type="checkbox"
              checked={warmupEnabled}
              onChange={(e) => setWarmupEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-primary focus:ring-primary"
            />
            <div className="grid gap-0.5">
              <Label htmlFor="warmupEnabled" className="cursor-pointer">
                Enable warmup (recommended for new inboxes)
              </Label>
              <p className="text-xs text-muted-foreground">
                Daily limit ramps from 2 to 50 over 14 days so mailbox providers don't flag you.
                Skip if this is a long-established mailbox and you already send bulk email.
              </p>
            </div>
          </div>

          <details className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none font-medium">Common SMTP presets</summary>
            <ul className="mt-2 space-y-1">
              <li><strong>Gmail:</strong> smtp.gmail.com : 587 (STARTTLS) or 465 (SSL), use an app password</li>
              <li><strong>Outlook / M365:</strong> smtp.office365.com : 587 (STARTTLS)</li>
              <li><strong>Yahoo:</strong> smtp.mail.yahoo.com : 587 (STARTTLS) or 465 (SSL)</li>
              <li><strong>Zoho:</strong> smtp.zoho.com : 587 (STARTTLS) or 465 (SSL)</li>
            </ul>
          </details>
        </div>

        <DialogFooter className="gap-2 pb-[max(0rem,env(safe-area-inset-bottom))] sm:pb-0">
          <Button
            variant="outline"
            onClick={callTest}
            disabled={!canTest || testing || connecting}
          >
            {testing ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Testing...
              </>
            ) : (
              <>
                <Server className="h-4 w-4 mr-2" /> Test connection
              </>
            )}
          </Button>
          <Button variant="ghost" onClick={() => handleOpenChange(false)} disabled={connecting}>
            Cancel
          </Button>
          <Button onClick={handleConnect} disabled={!canConnect || connecting}>
            {connecting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Connecting...
              </>
            ) : (
              "Connect"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
