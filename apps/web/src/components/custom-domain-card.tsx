"use client";

/**
 * Custom Domain sub-card — Phase 5 of the Org Migration.
 *
 * Shown inside the Settings → Branding tab. Lets an org owner/admin:
 *   1. Set a custom domain (e.g. portal.acme.com)
 *   2. See the DNS records they need to add (CNAME + TXT)
 *   3. Click "Verify domain" — checks DNS, triggers Caddy cert issuance
 *
 * Phase 5 status badge reflects the org.domain_ssl_status column.
 */

import { useEffect, useState, useCallback } from "react";
import { motion } from "motion/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Globe, Copy, Check, Loader2, AlertCircle } from "lucide-react";
import { brandApi, type CustomDomainInstructions } from "@/lib/brand-api";

const statusColors: Record<string, string> = {
  none:    "bg-slate-500/10 text-slate-700 dark:text-slate-400",
  pending: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  active:  "bg-green-500/10 text-green-700 dark:text-green-400",
};

const statusLabels: Record<string, string> = {
  none:    "No custom domain set",
  pending: "DNS verified, waiting for SSL cert",
  active:  "Live and secured",
};

interface CustomDomainCardProps {
  organizationId: string;
}

export function CustomDomainCard({ organizationId }: CustomDomainCardProps) {
  const [domain, setDomain] = useState("");
  const [instructions, setInstructions] = useState<CustomDomainInstructions | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const fetchInstructions = useCallback(async () => {
    setLoading(true);
    const { data } = await brandApi.customDomainInstructions(organizationId);
    setInstructions(data);
    if (data?.current_domain) setDomain(data.current_domain);
    setLoading(false);
  }, [organizationId]);

  useEffect(() => {
    fetchInstructions();
  }, [fetchInstructions]);

  const saveDomain = async () => {
    if (!domain.trim()) {
      toast.error("Enter a domain");
      return;
    }
    setSaving(true);
    const { error } = await brandApi.update({ custom_domain: domain.trim(), organization_id: organizationId });
    setSaving(false);
    if (error) {
      toast.error(`Failed to save: ${error.message}`);
      return;
    }
    toast.success("Domain saved. Add the DNS records below, then click Verify.");
    fetchInstructions();
  };

  const verifyDomain = async () => {
    setVerifying(true);
    const { data, error } = await brandApi.verifyCustomDomain(organizationId, domain.trim());
    setVerifying(false);
    if (error) {
      toast.error(`Verification failed: ${error.message}`);
      return;
    }
    if (data?.status === "pending") {
      toast.success(data.message);
    } else {
      toast.success("Domain verified");
    }
    fetchInstructions();
  };

  const copy = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1500);
  };

  const status = instructions?.current_status ?? "none";

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Globe className="h-5 w-5" />
                Custom Domain
              </CardTitle>
              <CardDescription>
                Serve your portal on your own domain (e.g. portal.acme.com).
              </CardDescription>
            </div>
            <Badge className={statusColors[status] ?? ""} variant="secondary">
              {statusLabels[status] ?? status}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <Skeleton className="h-10 w-full" />
          ) : (
            <>
              <div className="flex gap-2">
                <Input
                  placeholder="portal.yourcompany.com"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                />
                <Button onClick={saveDomain} disabled={saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
                </Button>
              </div>

              {instructions?.instructions && (
                <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
                  <div className="flex items-start gap-2 text-sm text-muted-foreground">
                    <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                    <p>
                      Add these two records to your DNS provider, then click Verify.
                      It can take a few minutes for DNS changes to propagate.
                    </p>
                  </div>

                  <DnsRecord
                    label="CNAME (point your domain to our edge)"
                    type={instructions.instructions.cname.type}
                    host={instructions.instructions.cname.host}
                    value={instructions.instructions.cname.value}
                    note={instructions.instructions.cname.note}
                    onCopyHost={() => copy(instructions.instructions.cname.host, "cname-host")}
                    onCopyValue={() => copy(instructions.instructions.cname.value, "cname-value")}
                    copiedField={copiedField}
                    copyKey="cname"
                  />

                  <DnsRecord
                    label="TXT (prove you own the domain)"
                    type={instructions.instructions.txt.type}
                    host={instructions.instructions.txt.host}
                    value={instructions.instructions.txt.value}
                    note={instructions.instructions.txt.note}
                    onCopyHost={() => copy(instructions.instructions.txt.host, "txt-host")}
                    onCopyValue={() => copy(instructions.instructions.txt.value, "txt-value")}
                    copiedField={copiedField}
                    copyKey="txt"
                  />
                </div>
              )}

              {status !== "none" && (
                <Button
                  onClick={verifyDomain}
                  disabled={verifying}
                  variant="default"
                  className="w-full"
                >
                  {verifying ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Globe className="h-4 w-4 mr-2" />
                  )}
                  Verify domain &amp; issue SSL
                </Button>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}

function DnsRecord({
  label,
  type,
  host,
  value,
  note,
  onCopyHost,
  onCopyValue,
  copiedField,
  copyKey,
}: {
  label: string;
  type: string;
  host: string;
  value: string;
  note: string;
  onCopyHost: () => void;
  onCopyValue: () => void;
  copiedField: string | null;
  copyKey: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{label}</p>
        <Badge variant="outline" className="text-xs">{type}</Badge>
      </div>
      <div className="grid grid-cols-[120px_1fr_auto] items-center gap-2 text-sm">
        <span className="text-muted-foreground">Host:</span>
        <code className="rounded bg-background px-2 py-1 font-mono text-xs">{host}</code>
        <Button
          size="sm"
          variant="ghost"
          onClick={onCopyHost}
          className="h-7"
          title="Copy host"
        >
          {copiedField === `${copyKey}-host` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        </Button>
      </div>
      <div className="grid grid-cols-[120px_1fr_auto] items-center gap-2 text-sm">
        <span className="text-muted-foreground">Value:</span>
        <code className="rounded bg-background px-2 py-1 font-mono text-xs break-all">{value}</code>
        <Button
          size="sm"
          variant="ghost"
          onClick={onCopyValue}
          className="h-7"
          title="Copy value"
        >
          {copiedField === `${copyKey}-value` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}
