import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

interface WorkspaceOption {
  id: string;
  name: string;
}

interface WorkspacePickerProps {
  workspaces: WorkspaceOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  idPrefix: string;
}

/** Checklist of the workspaces the signed-in user can hand out to a teammate. */
export function WorkspacePicker({ workspaces, selectedIds, onChange, disabled, idPrefix }: WorkspacePickerProps) {
  const toggle = (id: string, checked: boolean) => {
    onChange(checked ? [...selectedIds, id] : selectedIds.filter((existing) => existing !== id));
  };

  if (workspaces.length === 0) {
    return <p className="text-sm text-muted-foreground">You don&apos;t have any workspaces to assign yet.</p>;
  }

  return (
    <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
      {workspaces.map((workspace) => {
        const inputId = `${idPrefix}-${workspace.id}`;
        return (
          <div key={workspace.id} className="flex items-center gap-2 rounded-md p-2 hover:bg-muted/50">
            <Checkbox
              id={inputId}
              checked={selectedIds.includes(workspace.id)}
              disabled={disabled}
              onCheckedChange={(checked) => toggle(workspace.id, checked === true)}
            />
            <Label htmlFor={inputId} className="flex-1 cursor-pointer text-sm font-normal">
              {workspace.name}
            </Label>
          </div>
        );
      })}
    </div>
  );
}
