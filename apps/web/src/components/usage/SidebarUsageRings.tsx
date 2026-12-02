import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  equalizerTile,
  type SidebarPlan,
  type SidebarRing,
} from "@t3tools/shared/sidebarUsageLimits";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { CompactLimitAccount } from "./UsageLimitsPooled";
import { selectSidebarRings, sidebarRingLabel } from "./sidebarUsageLimits";

const DRIVER_COLOR_CLASS = {
  codex: "text-usage-codex",
  claudeAgent: "text-usage-claude",
  antigravity: "text-usage-antigravity",
} as const;

const planLeft = (plan: SidebarPlan) => (plan.window ? remainingPercent(plan.window) : null);

export function SidebarUsageRings() {
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const providerInstances = usePrimarySettings((settings) => settings.providerInstances);
  const [now, setNow] = useState(Date.now);
  const rings = selectSidebarRings(
    presentations,
    primaryEnvironmentId,
    Object.keys(providerInstances),
  );
  return (
    <span className="flex shrink-0 items-center gap-1 pb-0.5 group-data-[collapsible=icon]:flex-col">
      {rings.map((ring) => {
        const combined = ring.plans.length > 1;
        const label = ring.remaining === null ? "–" : String(ring.remaining);
        return (
          <Tooltip
            key={ring.key}
            onOpenChange={(open) => {
              if (open) setNow(Date.now());
            }}
          >
            <TooltipTrigger
              delay={0}
              render={
                <span
                  role="img"
                  aria-label={sidebarRingLabel(ring, timestampFormat, now, m)}
                  tabIndex={0}
                  className={cn(
                    "inline-flex items-center justify-center text-3xs font-medium text-foreground tabular-nums",
                    combined ? "gap-px" : "relative size-7",
                  )}
                />
              }
            >
              {combined ? (
                <>
                  <span aria-hidden className="rotate-180 leading-none [writing-mode:vertical-rl]">
                    {label}
                  </span>
                  <EqualizerSvg ring={ring} />
                </>
              ) : (
                <>
                  <RingSvg ring={ring} />
                  <span aria-hidden>{label}</span>
                </>
              )}
            </TooltipTrigger>
            <TooltipPopup side="top">
              {combined ? (
                <CombinedDetails ring={ring} now={now} />
              ) : (
                <PlanDetails ring={ring} now={now} />
              )}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </span>
  );
}

/** A single plan's weekly percent left as a circle. */
function RingSvg({ ring }: { readonly ring: SidebarRing }) {
  const plan = ring.plans[0]!;
  const remaining = planLeft(plan);
  return (
    <svg
      aria-hidden
      className="absolute inset-0 size-full -rotate-90"
      viewBox="0 0 28 28"
      fill="none"
    >
      <circle
        cx="14"
        cy="14"
        r="12"
        stroke="currentColor"
        strokeWidth="2"
        className="text-muted-foreground/20"
      />
      <circle
        cx="14"
        cy="14"
        r="12"
        pathLength="100"
        stroke={normalizeProviderAccentColor(plan.accentColor) ?? "currentColor"}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${remaining ?? 0} 100`}
        opacity={remaining === null || remaining === 0 ? 0 : 1}
        className={DRIVER_COLOR_CLASS[ring.driver]}
      />
    </svg>
  );
}

/** One column per plan, as tall as its percent left; a spent plan shows a red stub. */
function EqualizerSvg({ ring }: { readonly ring: SidebarRing }) {
  const { width, height, columnTop, columnHeight, columns } = equalizerTile(ring.plans.length);
  const bottom = columnTop + columnHeight;
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      className="shrink-0"
    >
      <rect
        x=".5"
        y=".5"
        width={width - 1}
        height={height - 1}
        rx="7"
        stroke="currentColor"
        className="text-muted-foreground/20"
      />
      {ring.plans.map((plan, index) => {
        const { x, width: columnWidth } = columns[index]!;
        const remaining = planLeft(plan);
        const fill = remaining ? Math.max((remaining / 100) * columnHeight, 1.5) : 0;
        return (
          <g key={plan.key}>
            <rect
              x={x}
              y={columnTop}
              width={columnWidth}
              height={columnHeight}
              rx="1"
              fill="currentColor"
              className="text-muted-foreground/15"
            />
            {remaining === 0 ? (
              <rect
                x={x}
                y={bottom - 1.5}
                width={columnWidth}
                height="1.5"
                fill="currentColor"
                className="text-destructive"
              />
            ) : fill > 0 ? (
              <rect
                x={x}
                y={bottom - fill}
                width={columnWidth}
                height={fill}
                rx="1"
                fill={normalizeProviderAccentColor(plan.accentColor) ?? "currentColor"}
                className={DRIVER_COLOR_CLASS[ring.driver]}
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function PlanDetails({ ring, now }: { readonly ring: SidebarRing; readonly now: number }) {
  const gt = useGT();
  const plan = ring.plans[0]!;
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] min-w-0 flex-col gap-2 wrap-anywhere text-left">
      <span className="font-medium">
        {plan.window
          ? plan.title
          : gt("{provider} · no usage limit data yet", { provider: plan.title })}
      </span>
      {plan.window ? null : <span>{plan.noDataReason}</span>}
      {plan.account ? (
        <CompactLimitAccount account={plan.account} accentColor={plan.accentColor} now={now} />
      ) : null}
    </div>
  );
}

/** One row per plan in the tile's column order: its percent left, reset and a bar. */
function CombinedDetails({ ring, now }: { readonly ring: SidebarRing; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const withQuota = ring.plans.filter((plan) => (planLeft(plan) ?? 0) > 0);
  const best = withQuota.reduce<SidebarPlan | undefined>(
    (most, plan) => (!most || planLeft(plan)! > planLeft(most)! ? plan : most),
    undefined,
  );
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] min-w-0 flex-col gap-1.5 text-left">
      <span className="font-medium">{ring.title}</span>
      {ring.remaining === null ? null : (
        <span className="text-muted-foreground">
          {best
            ? gt("{count} of {total} accounts have quota · best: {account}, {percent}%", {
                count: withQuota.length,
                total: ring.plans.length,
                account: best.title,
                percent: planLeft(best)!,
              })
            : gt("No account has quota left")}
        </span>
      )}
      {ring.plans.map((plan) => {
        const remaining = planLeft(plan);
        const resetsIn = plan.window ? formatResetsIn(plan.window, now, m, "in") : null;
        const color = normalizeProviderAccentColor(plan.accentColor);
        return (
          <div
            key={plan.key}
            className="grid grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1 border-t border-border/60 pt-1.5"
          >
            <span
              aria-hidden
              className={`size-2 rounded-full bg-current ${DRIVER_COLOR_CLASS[ring.driver]}`}
              style={{ color }}
            />
            <span className="truncate">{plan.title}</span>
            <span className={cn("tabular-nums", !remaining && "text-muted-foreground")}>
              {remaining === null
                ? gt("No data")
                : resetsIn
                  ? gt("{percent}% left · {resetsIn}", { percent: remaining, resetsIn })
                  : gt("{percent}% left", { percent: remaining })}
            </span>
            {remaining === null ? (
              <span className="col-span-2 col-start-2 text-muted-foreground">
                {plan.noDataReason}
              </span>
            ) : (
              <span className="col-span-2 col-start-2 h-1 overflow-hidden rounded-full bg-muted-foreground/20">
                <span
                  className={`block h-full rounded-full bg-current ${DRIVER_COLOR_CLASS[ring.driver]}`}
                  style={{ width: `${remaining}%`, color }}
                />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
