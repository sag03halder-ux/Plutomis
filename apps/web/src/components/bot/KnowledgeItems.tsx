/**
 * Written knowledge: FAQ answers, product facts, pricing items and objection guidance. One list per kind, one dialog to
 * add or edit. The class (shareable or internal) is chosen per item; a pricing item also says whether the bot may quote it.
 */
import { useState } from "react";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { useBotActions } from "@/hooks/useBot";
import type { Classification, ItemKind, ItemView } from "@/lib/api/bot-api";
import { CLASS_INFO, ITEM_KIND_INFO, violationsByField } from "@/lib/bot";
import { ClassBadge, OptionCards } from "./BotBits";

type Actions = ReturnType<typeof useBotActions>;
const KINDS: ItemKind[] = ["faq", "product_fact", "pricing_item", "objection"];

export function ItemsEditor(props: { items: ItemView[] | undefined; loading: boolean; error: boolean; onRetry: () => void; actions: Actions; canEdit: boolean }) {
  const [dialog, setDialog] = useState<{ kind: ItemKind; item: ItemView | null } | null>(null);
  if (props.loading) return <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>;
  if (props.error)
    return (
      <p role="alert" className="text-sm text-destructive">
        We could not load your saved answers. <button className="underline" onClick={props.onRetry}>Try again</button>
      </p>
    );
  const items = props.items ?? [];
  return (
    <div className="space-y-6">
      {KINDS.map((kind) => {
        const info = ITEM_KIND_INFO[kind];
        const rows = items.filter((i) => i.kind === kind);
        return (
          <div key={kind} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">{info.plural}</h3>
                <p className="text-xs text-muted-foreground">{info.hint}</p>
              </div>
              {props.canEdit && (
                <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ kind, item: null })}>
                  <PlusIcon /> Add
                </Button>
              )}
            </div>
            {rows.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {rows.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-start gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="text-sm font-medium">{i.title}</p>
                      <p className="line-clamp-2 text-sm text-muted-foreground">{i.body}</p>
                      {kind === "pricing_item" && i.amount_text && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {i.amount_text} {i.quote_allowed ? <Badge variant="secondary" className="ml-1">Quotable</Badge> : <Badge variant="outline" className="ml-1">Not quotable</Badge>}
                        </p>
                      )}
                    </div>
                    <ClassBadge classification={i.classification} />
                    {props.canEdit && (
                      <div className="flex gap-1">
                        <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${i.title}`} onClick={() => setDialog({ kind, item: i })}>
                          <PencilIcon />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${i.title}`} onClick={() => props.actions.deleteItem.mutate(i.id)}>
                          <Trash2Icon />
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {dialog && <ItemDialog key={dialog.item?.id ?? dialog.kind} kind={dialog.kind} item={dialog.item} actions={props.actions} onClose={() => setDialog(null)} />}
    </div>
  );
}

function ItemDialog(props: { kind: ItemKind; item: ItemView | null; actions: Actions; onClose: () => void }) {
  const info = ITEM_KIND_INFO[props.kind];
  const [title, setTitle] = useState(props.item?.title ?? "");
  const [body, setBody] = useState(props.item?.body ?? "");
  const [amount, setAmount] = useState(props.item?.amount_text ?? "");
  const [quotable, setQuotable] = useState(props.item?.quote_allowed ?? false);
  const [classification, setClassification] = useState<Classification | null>(props.item?.classification ?? (props.kind === "objection" ? "internal" : "shareable"));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const pending = props.actions.createItem.isPending || props.actions.updateItem.isPending;

  const submit = async () => {
    setErrors({});
    setMessage("");
    const base = { title, body, classification, ...(props.kind === "pricing_item" ? { amount_text: amount.trim() || null, quote_allowed: quotable } : {}) };
    try {
      if (props.item) await props.actions.updateItem.mutateAsync({ id: props.item.id, ...base });
      else await props.actions.createItem.mutateAsync({ kind: props.kind, ...base });
      props.onClose();
    } catch (err) {
      const v = violationsByField(err);
      setErrors(v.fields);
      setMessage(Object.keys(v.fields).length === 0 ? v.message : "");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.item ? `Edit ${info.label.toLowerCase()}` : `Add ${info.label.toLowerCase()}`}</DialogTitle>
          <DialogDescription>{info.hint}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="item-title">{info.titleLabel}</Label>
            <Input id="item-title" maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={!!errors.title} />
            {errors.title && <p role="alert" className="text-sm text-destructive">{errors.title}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="item-body">{info.bodyLabel}</Label>
            <Textarea id="item-body" rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} aria-invalid={!!errors.body} />
            {errors.body && <p role="alert" className="text-sm text-destructive">{errors.body}</p>}
          </div>
          {props.kind === "pricing_item" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="item-amount">Amount as written</Label>
                <Input id="item-amount" maxLength={120} placeholder="USD 99 per month" value={amount} onChange={(e) => setAmount(e.target.value)} />
                {errors.amount_text && <p role="alert" className="text-sm text-destructive">{errors.amount_text}</p>}
              </div>
              <label className="flex items-start gap-3 text-sm">
                <Switch checked={quotable} onCheckedChange={setQuotable} aria-label="The bot may state this amount" />
                <span>
                  <span className="block font-medium">The bot may state this amount</span>
                  <span className="block text-muted-foreground">Only works if the pricing policy of the bot allows quoting. Discounts and custom quotes always go to a person.</span>
                </span>
              </label>
            </div>
          )}
          <OptionCards<Classification>
            name="item-class"
            legend="Class"
            columns={2}
            value={classification}
            onChange={setClassification}
            options={(["shareable", "internal"] as Classification[]).map((c) => ({ value: c, label: CLASS_INFO[c].label, summary: CLASS_INFO[c].hint }))}
          />
          {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>Cancel</Button>
          <Button onClick={submit} disabled={pending || !title.trim() || !body.trim()}>{pending ? "Saving" : props.item ? "Save" : "Add"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
