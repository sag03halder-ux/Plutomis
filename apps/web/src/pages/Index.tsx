"use client";

import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { PageLoader } from "@/components/PageLoader";

/**
 * Public landing page — for guests, redirect them to the auth page.
 * Authenticated users get redirected to the dashboard via App.tsx RootLayout.
 */
export default function IndexPage() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate("/auth", { replace: true });
  }, [navigate]);

  return <PageLoader />;
}