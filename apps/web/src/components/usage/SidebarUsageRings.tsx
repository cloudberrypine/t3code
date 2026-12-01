import { useGT, useMessages } from "gt-react";
import { useState, type CSSProperties } from "react";
import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { concentricRings, type SidebarRing } from "@t3tools/shared/sidebarUsageLimits";
import { remainingPercent } from "@t3tools/shared/usageLimits";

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

/** The folded (icon) sidebar leaves 2rem: a wider combined ring scales down to it. */
const ICON_MODE_MAX_SIZE = 32;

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
        const { size } = concentricRings(ring.plans.length);
        const label = ring.remaining === null ? "–" : String(ring.remaining);
        // Three digits need about 2em; a combined ring's innermost circle leaves 16px, 12.8px
        // once the folded sidebar scales a four-plan ring down.
        const small = ring.plans.length > 1 && label.length > 2;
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
                    "relative inline-flex size-(--ring-size) items-center justify-center font-medium text-foreground tabular-nums",
                    small ? "text-6xs" : "text-3xs",
                    size > ICON_MODE_MAX_SIZE && "group-data-[collapsible=icon]:size-8",
                    size > ICON_MODE_MAX_SIZE &&
                      (small
                        ? "group-data-[collapsible=icon]:text-7xs"
                        : "group-data-[collapsible=icon]:text-4xs"),
                  )}
                  style={{ "--ring-size": `${size}px` } as CSSProperties}
                />
              }
            >
              <RingSvg ring={ring} />
              <span aria-hidden>{label}</span>
            </TooltipTrigger>
            <TooltipPopup side="top">
              <RingDetails ring={ring} now={now} />
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </span>
  );
}

/** One circle per plan, each its plan's weekly percent left, around the ring's shared centre. */
function RingSvg({ ring }: { readonly ring: SidebarRing }) {
  const { size, radii } = concentricRings(ring.plans.length);
  const center = size / 2;
  return (
    <svg
      aria-hidden
      className="absolute inset-0 size-full -rotate-90"
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
    >
      {ring.plans.map((plan, index) => {
        const remaining = plan.window ? remainingPercent(plan.window) : null;
        return (
          <g key={plan.key}>
            <circle
              cx={center}
              cy={center}
              r={radii[index]}
              stroke="currentColor"
              strokeWidth="2"
              className="text-muted-foreground/20"
            />
            <circle
              cx={center}
              cy={center}
              r={radii[index]}
              pathLength="100"
              stroke={normalizeProviderAccentColor(plan.accentColor) ?? "currentColor"}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${remaining ?? 0} 100`}
              opacity={remaining === null || remaining === 0 ? 0 : 1}
              className={DRIVER_COLOR_CLASS[ring.driver]}
            />
          </g>
        );
      })}
    </svg>
  );
}

function RingDetails({ ring, now }: { readonly ring: SidebarRing; readonly now: number }) {
  const gt = useGT();
  const combined = ring.plans.length > 1;
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] min-w-0 flex-col gap-2 wrap-anywhere text-left">
      {combined ? <span className="font-medium">{ring.title}</span> : null}
      {ring.plans.map((plan) => (
        <div key={plan.key} className="flex min-w-0 flex-col gap-2">
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {combined ? (
              <span
                aria-hidden
                className={`size-2 shrink-0 rounded-full bg-current ${DRIVER_COLOR_CLASS[ring.driver]}`}
                style={{ color: normalizeProviderAccentColor(plan.accentColor) }}
              />
            ) : null}
            {plan.window
              ? plan.title
              : gt("{provider} · no usage limit data yet", { provider: plan.title })}
          </span>
          {plan.window ? null : <span>{plan.noDataReason}</span>}
          {plan.account ? (
            <CompactLimitAccount account={plan.account} accentColor={plan.accentColor} now={now} />
          ) : null}
        </div>
      ))}
    </div>
  );
}
