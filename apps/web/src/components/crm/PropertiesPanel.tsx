"use client";

import { Link } from "react-router-dom";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PropertyValueEditor } from "@/components/crm/PropertyValueEditor";
import type { CrmObjectType, PropertyValue, PropertyValues } from "@/lib/api/crm-api";
import { usePropertyDefinitions, useWorkspaceRole } from "@/hooks/useCrm";

interface Props {
  objectType: CrmObjectType;
  values: PropertyValues;
  onChange: (definitionId: string, value: PropertyValue) => void;
  readOnly?: boolean;
}

/** The editable custom properties of a record. Each field saves as soon as it is committed. */
export function PropertiesPanel({ objectType, values, onChange, readOnly }: Props) {
  const { data: defs, isLoading, isError } = usePropertyDefinitions(objectType);
  const { isAdmin } = useWorkspaceRole();

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    );
  }
  if (isError) return <p className="text-sm text-muted-foreground">Could not load the properties.</p>;
  if (!defs || defs.length === 0) {
    return (
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>No custom properties yet.</p>
        {isAdmin && (
          <Button asChild variant="outline" size="sm">
            <Link to="/settings/crm">
              <Settings2 /> Add properties
            </Link>
          </Button>
        )}
      </div>
    );
  }
  return (
    <dl className="space-y-3">
      {defs.map((d) => (
        <div key={d.id} className="grid grid-cols-[8rem_1fr] items-center gap-3">
          <dt className="truncate text-sm text-muted-foreground" title={d.label}>
            {d.label}
          </dt>
          <dd className="min-w-0">
            <PropertyValueEditor def={d} value={values[d.id]} disabled={readOnly} onCommit={(v) => onChange(d.id, v)} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
