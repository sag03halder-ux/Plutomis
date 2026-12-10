"use client";

import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { motion } from "motion/react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { errorTextFromBody } from "@/lib/api/http";
import { LINKEDIN_CLAIMED_CODE, LINKEDIN_OTHER_WORKSPACE_CODE, connectRefusalMessage } from "@/components/accounts/ConnectBlockedNotice";
import { Loader2, CheckCircle2, XCircle, Linkedin } from "lucide-react";

const API_URL = (() => {
  const raw = (import.meta as any).env?.VITE_API_URL;
  return raw === "" ? "" : (raw || "");
})();

type Status = "loading" | "success" | "error" | "claimed";

export default function UnipileCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState<Status>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refusalCode, setRefusalCode] = useState<string | null>(null);

  // Unipile redirects here with these query params after OAuth flow
  const unipileStatus = searchParams.get("status");
  const accountId = searchParams.get("account_id");
  const userId = searchParams.get("user_id");
  const workspaceId = searchParams.get("workspace_id");
  const error = searchParams.get("error");

  useEffect(() => {
    // Handle failure redirect from Unipile
    if (unipileStatus === "failure" || error) {
      setStatus("error");
      setErrorMessage(
        error || "LinkedIn account connection failed. Please try again."
      );
      return;
    }

    // Handle success redirect from Unipile
    if (unipileStatus === "success" && accountId && userId && workspaceId) {
      const connectAccount = async () => {
        try {
          // Call create_from_callback so the backend creates the linkedin_accounts record
          const res = await fetch(
            `${API_URL}/api/v1/linkedin-accounts/callback`,
            {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "create_from_callback",
                account_id: accountId,
                user_id: userId,
                workspace_id: workspaceId,
              }),
            }
          );

          const data = await res.json();

          if (res.ok && data.success !== false) {
            setStatus("success");
            // Redirect to accounts page after 2 seconds
            setTimeout(() => {
              navigate("/accounts");
            }, 2000);
          } else if (data?.error?.code === LINKEDIN_CLAIMED_CODE || data?.error?.code === LINKEDIN_OTHER_WORKSPACE_CODE) {
            // the LinkedIn account belongs to a different Plutomis account, or is already in another workspace of this person (connecting
            // never moves it): say so, and say nothing about that other account
            setRefusalCode(data.error.code);
            setStatus("claimed");
          } else {
            setStatus("error");
            setErrorMessage(errorTextFromBody(data, "Failed to connect LinkedIn account. Please try again."));
          }
        } catch (err: any) {
          setStatus("error");
          setErrorMessage(
            err.message || "An unexpected error occurred. Please try again."
          );
        }
      };

      connectAccount();
      return;
    }

    // Redirect from the server without an account id: Unipile's own notification creates the account in
    // the background, so there is nothing to submit. Show the accounts list, which reflects what exists.
    if (unipileStatus === "success" && userId && workspaceId) {
      // `connect=1`: the Accounts page also looks for a connect that was refused in the background
      navigate("/accounts?connect=1", { replace: true });
      return;
    }

    // Missing required params
    setStatus("error");
    setErrorMessage(
      "Missing required parameters from LinkedIn callback. Please try connecting your account again."
    );
  }, [unipileStatus, accountId, userId, workspaceId, error, navigate]);

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="w-full max-w-md"
      >
        <Card>
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
              <Linkedin className="h-7 w-7 text-primary" />
            </div>
            <CardTitle className="text-xl">
              {status === "loading" && "Connecting LinkedIn..."}
              {status === "success" && "LinkedIn Connected!"}
              {status === "error" && "Connection Failed"}
              {status === "claimed" && "Can't connect this LinkedIn account"}
            </CardTitle>
          </CardHeader>

          <CardContent className="space-y-6">
            {status === "loading" && (
              <>
                <div className="flex flex-col items-center gap-4">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-sm text-muted-foreground text-center">
                    Connecting your LinkedIn account. This may take a moment...
                  </p>
                </div>
              </>
            )}

            {status === "success" && (
              <>
                <div className="flex flex-col items-center gap-4">
                  <motion.div
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    transition={{ type: "spring", stiffness: 300, damping: 20 }}
                  >
                    <CheckCircle2 className="h-12 w-12 text-emerald-500" />
                  </motion.div>
                  <div className="text-center">
                    <p className="font-medium">Your LinkedIn account is now connected!</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Redirecting you to your accounts page...
                    </p>
                  </div>
                </div>
              </>
            )}

            {status === "claimed" && (
              <div role="alert" className="flex flex-col items-center gap-4">
                <XCircle className="h-12 w-12 text-destructive" />
                <p className="text-center text-sm text-muted-foreground">{connectRefusalMessage(refusalCode)}</p>
                <Button onClick={() => navigate("/accounts")} className="w-full">
                  Back to Accounts
                </Button>
              </div>
            )}

            {status === "error" && (
              <>
                <div className="flex flex-col items-center gap-4">
                  <motion.div
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    transition={{ type: "spring", stiffness: 300, damping: 20 }}
                  >
                    <XCircle className="h-12 w-12 text-destructive" />
                  </motion.div>
                  <div className="text-center">
                    <p className="font-medium">Failed to connect LinkedIn account</p>
                    <p className="mt-1 text-sm text-muted-foreground">{errorMessage}</p>
                  </div>
                  <Button
                    onClick={() => navigate("/accounts")}
                    className="w-full gap-2"
                  >
                    Try Again
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => navigate("/")}
                    className="w-full"
                  >
                    Go to Dashboard
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </div>
  );
}
