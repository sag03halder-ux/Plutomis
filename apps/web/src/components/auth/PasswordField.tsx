import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface PasswordFieldProps extends Omit<React.ComponentProps<typeof Input>, "type" | "id"> {
  id: string;
  label: string;
  /** Text under the box, for example the minimum length. */
  help?: string;
  /** Something on the label row's right, for example "Forgot your password?". */
  aside?: React.ReactNode;
}

/** A password box with a show and hide button and a Caps Lock hint. */
export function PasswordField({ id, label, help, aside, className, ...inputProps }: PasswordFieldProps) {
  const [visible, setVisible] = React.useState(false);
  const [caps, setCaps] = React.useState(false);
  const helpId = `${id}-help`;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        {aside}
      </div>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          className={`h-11 pr-11 ${className ?? ""}`}
          aria-describedby={help || caps ? helpId : undefined}
          onKeyUp={(e) => setCaps(e.getModifierState?.("CapsLock") ?? false)}
          onBlur={() => setCaps(false)}
          {...inputProps}
        />
        <button
          type="button"
          className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
        >
          {visible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
        </button>
      </div>
      {(caps || help) && (
        <p id={helpId} className={caps ? "text-xs text-amber-700 dark:text-amber-400" : "text-xs text-muted-foreground"}>
          {caps ? "Caps Lock is on." : help}
        </p>
      )}
    </div>
  );
}
