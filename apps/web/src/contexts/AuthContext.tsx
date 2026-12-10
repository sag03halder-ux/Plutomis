/**
 * Better Auth React Context
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
} from "react";
import { authClient } from "@/lib/auth-client";
import { authApi } from "@/lib/auth-api";
import { invalidateMe } from "@/lib/me-cache";
import { readOrganicSignupHandoff, submitOrganicSignupHandoff } from "@/lib/organic-signup-attribution";
import { detectUserLocation } from "@/lib/location-detector";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string;
  emailVerified?: boolean;
  /** when the account was made (GET /me sends it) */
  created_at?: string | null;
  country?: string | null;
  payment_provider_hint?: "stripe" | "razorpay";
  role?: string;
  organization_role?: "owner" | "admin" | "member" | null;
  active_organization_id?: string | null;
  organizations?: Array<{ id: string; name: string; slug: string; role: string }>;
}

interface AuthContextType {
  user: AuthUser | null;
  isLoading: boolean;
  isSignedIn: boolean;
  signInWithEmail: (
    email: string,
    password: string,
  ) => Promise<{ error: { message: string } | null }>;
  signUpWithEmail: (
    email: string,
    password: string,
    name: string,
  ) => Promise<{ error: { message: string } | null }>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { data: session, isPending: isSessionPending, refetch } = authClient.useSession();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isMeLoading, setIsMeLoading] = useState(false);
  const hasHadSessionRef = useRef(false);
  const locationAttemptedForRef = useRef<string | null>(null);

  useEffect(() => {
    readOrganicSignupHandoff();
  }, []);

  const authenticatedId = session?.user?.id;
  useEffect(() => {
    if (authenticatedId) {
      void submitOrganicSignupHandoff();
    }
  }, [authenticatedId]);

  // v1 parity: detect location once and store it in user_profiles.country.
  // Covers new signups and existing users who have no country yet. Non-critical:
  // failures are swallowed and retried on the next page load.
  useEffect(() => {
    if (!user || user.country || locationAttemptedForRef.current === user.id) return;
    locationAttemptedForRef.current = user.id;
    (async () => {
      try {
        const location = await detectUserLocation();
        const { data } = await authApi.saveLocation(location);
        const savedCountry = data?.country;
        const savedHint = data?.payment_provider_hint;
        if (savedCountry) {
          setUser((prev) =>
            prev
              ? {
                  ...prev,
                  country: savedCountry,
                  payment_provider_hint: savedHint ?? prev.payment_provider_hint,
                }
              : prev,
          );
        }
      } catch (err) {
        console.warn("[LOCATION] Could not save location (non-critical):", err);
      }
    })();
  }, [user]);

  useEffect(() => {
    const fetchMe = async () => {
      if (session?.user) {
        hasHadSessionRef.current = true;
        setIsMeLoading(true);
        try {
          const { data, error } = await authApi.me();
          if (!error && data) {
            setUser(data);
          } else {
            setUser({
              id: session.user.id,
              email: session.user.email,
              name: session.user.name,
              avatarUrl: session.user.image || "",
              emailVerified: session.user.emailVerified,
              role: "employee",
            });
          }
        } catch {
          setUser({
            id: session.user.id,
            email: session.user.email,
            name: session.user.name,
            avatarUrl: session.user.image || "",
            emailVerified: session.user.emailVerified,
            role: "employee",
          });
        } finally {
          setIsMeLoading(false);
        }
      } else if (!session && !isSessionPending && !hasHadSessionRef.current) {
        setUser(null);
      }
    };
    fetchMe();

    // A session that was there and is now gone (expired, revoked, signed out in another tab) used to leave
    // the signed-in shell on screen with every request failing. A refetch can blip to null for a moment, so
    // only treat it as signed out if it stays gone.
    if (!session && !isSessionPending && hasHadSessionRef.current) {
      const t = setTimeout(() => {
        hasHadSessionRef.current = false;
        setUser(null);
      }, 3000);
      return () => clearTimeout(t);
    }
  }, [session, isSessionPending]);

  const signInWithEmail = async (email: string, password: string) => {
    if (!email?.trim() || !password?.trim()) {
      return { error: { message: "Email and password are required" } };
    }
    invalidateMe();
    const { error } = await authClient.signIn.email({
      email: email.trim(),
      password,
    });
    if (error) {
      return { error: { message: error.message || "Sign in failed" } };
    }
    return { error: null };
  };

  const signUpWithEmail = async (email: string, password: string, name: string) => {
    if (!email?.trim() || !password?.trim() || !name?.trim()) {
      return { error: { message: "Email, password, and name are required" } };
    }
    const { error } = await authClient.signUp.email({
      email: email.trim(),
      password,
      name: name.trim(),
    });
    if (error) {
      return { error: { message: error.message || "Sign up failed" } };
    }
    return { error: null };
  };

  const signInWithGoogle = async () => {
    await authClient.signIn.social({
      provider: "google",
      callbackURL: window.location.origin + "/",
    });
  };

  const signOut = async () => {
    await authClient.signOut();
    invalidateMe();
    setUser(null);
  };

  const refreshUser = async () => {
    await refetch();
    try {
      const { data, error } = await authApi.me({ force: true });
      if (!error && data) {
        setUser({ ...data, id: String(data.id) });
      }
    } catch {
      // Ignored
    }
  };

  const isLoading = isSessionPending || isMeLoading;
  const isSignedIn = !!user || !!session?.user;

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isSignedIn,
        signInWithEmail,
        signUpWithEmail,
        signInWithGoogle,
        signOut,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}