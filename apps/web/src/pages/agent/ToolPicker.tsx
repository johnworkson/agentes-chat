import { ACCESS_ROWS_MAX, type AccessResource, TooManyToolsError } from "@agenteschat/client/lib/access-levels";
import { errorText } from "@agenteschat/client/lib/errors";
import { matchTool } from "@agenteschat/client/lib/tool-review";
import { Button, Checkbox, Dialog, DialogFooter, DialogSearchList, Icon, Locked } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toolLabel, useSetTools } from "@/components/AccessLevels";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";

/**
 * "Escolher ferramentas" on a connector's row: its tools, checked one by one, saved at once as tools allowed on their
 * own (`tools.allow`). No `connector:*`, none of its scopes, no denial: a tool it gets later stays off until someone
 * allows it, and the row reads "Personalizado" (ADR 0016, addendum 2026-12-07). The agent's other grants stay.
 */
export function ToolPicker({
  resource,
  name,
  onClose,
}: {
  resource: AccessResource;
  name: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { agent, revert } = useAgentEdit();
  const toast = useToast();
  const save = useSetTools();
  // What it has on now, as saved.
  const [pick, setPick] = useState(
    () => new Set(resource.tools.filter((x) => x.state === "granted" || x.state === "inherited").map((x) => x.name)),
  );
  const [q, setQ] = useState("");
  const rows = resource.tools.map((tool) => ({ tool, label: toolLabel(t, resource, tool) }));
  const shown = rows.flatMap((r) => {
    const hit = matchTool({ label: r.label, name: r.tool.name }, q);
    return hit.ok ? [{ ...r, tech: hit.tech }] : [];
  });
  const checked = shown.filter((r) => pick.has(r.tool.name)).length;
  const toggle = (names: string[], on: boolean) =>
    setPick((p) => {
      const next = new Set(p);
      for (const n of names) {
        if (on) next.add(n);
        else next.delete(n);
      }
      return next;
    });
  const tooMany = pick.size > ACCESS_ROWS_MAX;
  const id = (s: string) => `tool-pick-${s.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const allId = "tool-pick-all";
  const onSave = () =>
    save.mutate(
      { agentId: agent.id, resourceId: resource.id, names: [...pick] },
      {
        onSuccess: () => {
          // A level picked for it and not saved yet would replace the list on Salvar.
          revert(`levels:${resource.id}`);
          onClose();
        },
        onError: (e) =>
          toast.show(
            e instanceof TooManyToolsError
              ? t("access.pickTooMany", { max: String(ACCESS_ROWS_MAX) })
              : errorText(t, e, i18n.language),
            "error",
          ),
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("access.pickTitle", { name })}
      description={t("access.pickText")}
      closeLabel={t("common.close")}
      className="agp-repodialog"
    >
      <Locked when={save.isPending}>
        <DialogSearchList
          query={q}
          onQueryChange={setQ}
          searchLabel={t("toolReview.search")}
          searchPlaceholder={t("toolReview.search")}
          listLabel={t("access.pickTitle", { name })}
          isEmpty={shown.length === 0}
          emptyText={t("toolReview.noMatch", { q })}
        >
          {/* Only what the search shows. */}
          <label htmlFor={allId} className="scope-row">
            <Checkbox
              id={allId}
              checked={checked === 0 ? false : checked === shown.length ? true : "indeterminate"}
              onCheckedChange={(on) =>
                toggle(
                  shown.map((r) => r.tool.name),
                  on,
                )
              }
            />
            <span className="scope-row__text">
              <b>{q.trim() ? t("access.pickAllFound") : t("access.pickAll")}</b>
            </span>
          </label>
          {shown.map((r) => (
            <label key={r.tool.name} htmlFor={id(r.tool.name)} className="scope-row">
              <Checkbox
                id={id(r.tool.name)}
                checked={pick.has(r.tool.name)}
                onCheckedChange={(on) => toggle([r.tool.name], on)}
              />
              <span className="scope-row__text">
                <b>{r.label}</b>
                {r.tech && <span className="small muted">{r.tool.name}</span>}
                {r.tool.sensitive && (
                  <span className="small muted ac-iconline">
                    <Icon name="lock" size={14} />
                    {t("access.asksLegend")}
                  </span>
                )}
              </span>
            </label>
          ))}
        </DialogSearchList>
      </Locked>
      <DialogFooter bar note={tooMany ? t("access.pickTooMany", { max: String(ACCESS_ROWS_MAX) }) : undefined}>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" loading={save.isPending} disabled={tooMany} onClick={onSave}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
