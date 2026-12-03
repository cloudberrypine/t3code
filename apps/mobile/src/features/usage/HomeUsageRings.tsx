import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import {
  equalizerTile,
  selectPooledSidebarRings,
  type SidebarRing,
} from "@t3tools/shared/sidebarUsageLimits";
import { formatLimitResetCountdown } from "@t3tools/shared/usageLimitFormatting";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import Svg, { Circle, Rect } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { environmentPresentations } from "../../state/presentation";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { AccountLimits } from "./UsageLimitsSection";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { providerColors } from "./providerColors";

// Two rings keep their 40 pt slots. More get 30 pt (the 28 pt ring, strokes 4 pt apart), so four
// take 120 pt and still fit beside the title on a 375 pt phone. An equalizer tile takes its own
// width plus its sideways total and 2 pt.
const TOTAL_WIDTH = 11;
const ringSlotWidth = (ring: SidebarRing, count: number) =>
  ring.plans.length > 1
    ? equalizerTile(ring.plans.length).width + TOTAL_WIDTH + 2
    : count > 2
      ? 30
      : 40;
const ringRowWidth = (presentations: Parameters<typeof selectPooledSidebarRings>[0]) => {
  const rings = selectPooledSidebarRings(presentations);
  return rings.reduce((width, ring) => width + ringSlotWidth(ring, rings.length), 0);
};

/** The ring row's width, for the header to leave the title the rest. Re-renders only when it
 * changes, not on every provider push. */
export function useHomeUsageRingsWidth() {
  return useAtomValue(environmentPresentations.presentationsWithProvidersAtom, ringRowWidth);
}

const DRIVER_NAMES = { codex: "OpenAI", claudeAgent: "Claude", antigravity: "Antigravity" };

/** Reads the same live config snapshots as the desktop sidebar, including hub accounts. It has
 * no primary environment, so its rings pool every connected environment's instances. */
export function HomeUsageRings() {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const rings = selectPooledSidebarRings(presentations);
  const [selection, setSelection] = useState<{ key: string; now: number } | null>(null);
  const { themeAppearance } = useAppearancePreferences();
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const colors = providerColors(themeAppearance === "dark" ? "dark" : "light");
  const driverColor = {
    codex: colors.codex,
    claudeAgent: themeAppearance === "dark" ? "#d97757" : "#b85e40",
    antigravity: colors.antigravity,
  };
  const selected = rings.find((ring) => ring.key === selection?.key);
  // The sheet follows its provider's ring. Once that ring is gone the sheet closes for good, so the
  // provider's return never reopens it without a tap.
  if (selection && !selected) setSelection(null);
  return (
    <View style={{ flexDirection: "row" }}>
      {rings.map((ring) => {
        const remaining = ring.remaining;
        const label = DRIVER_NAMES[ring.driver];
        return (
          <Pressable
            key={ring.key}
            accessibilityRole="button"
            accessibilityLabel={
              remaining === null
                ? gt("{provider} usage, unavailable", { provider: label })
                : ring.plans.length > 1
                  ? gt("{provider} usage, {remaining}% left in total across all plans", {
                      provider: label,
                      remaining,
                    })
                  : gt("{provider} usage, {remaining}% left", { provider: label, remaining })
            }
            accessibilityHint={gt("Shows usage limits and reset times")}
            onPress={() => setSelection({ key: ring.key, now: Date.now() })}
            style={{
              width: ringSlotWidth(ring, rings.length),
              height: 44,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {ring.plans.length > 1
              ? equalizerTileView(ring, driverColor[ring.driver], theme)
              : singleRingView(ring, driverColor[ring.driver])}
          </Pressable>
        );
      })}
      <Modal
        transparent
        visible={selected !== undefined}
        animationType="fade"
        onRequestClose={() => setSelection(null)}
      >
        <View style={{ flex: 1, justifyContent: "flex-end", paddingTop: insets.top + 44 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Dismiss usage details")}
            onPress={() => setSelection(null)}
            style={{ position: "absolute", inset: 0, backgroundColor: "rgba(0,0,0,0.6)" }}
          />
          <View
            accessibilityViewIsModal
            className="rounded-t-2xl"
            style={{
              // A Modal renders outside the themed tree, so className colours resolve to
              // transparent here: give the sheet its theme colour explicitly.
              backgroundColor: theme["--color-sheet"],
              maxHeight: "80%",
              paddingBottom: Math.max(insets.bottom, 16),
            }}
          >
            <ScrollView>
              {selection && selected ? (
                <>
                  <Text
                    className="px-4 pt-4 text-lg font-t3-bold"
                    style={{ color: theme["--color-foreground"] }}
                  >
                    {gt("{provider} usage limits", { provider: DRIVER_NAMES[selected.driver] })}
                  </Text>
                  {selected.plans.map((plan, index) => (
                    <View key={plan.key}>
                      {!plan.window ? (
                        <Text className="p-4" style={{ color: theme["--color-foreground-muted"] }}>
                          {selected.plans.length > 1
                            ? gt("{provider}: no usage limit data yet: {reason}", {
                                provider: plan.title,
                                reason: plan.noDataReason ?? "",
                              })
                            : gt("No usage limit data yet: {reason}", {
                                reason: plan.noDataReason ?? "",
                              })}
                        </Text>
                      ) : null}
                      {plan.account ? (
                        <AccountLimits
                          key={plan.account.key}
                          driver={plan.account.driver}
                          accentColor={plan.accentColor}
                          label={
                            selected.plans.length > 1
                              ? plan.account.displayName || DRIVER_NAMES[plan.driver]
                              : DRIVER_NAMES[plan.driver]
                          }
                          instanceLabel={plan.account.email ?? plan.account.displayName ?? ""}
                          detail={plan.account.plan}
                          footer={
                            <View className="gap-1">
                              {plan.account.limits.windows.map((window) =>
                                window.resetsAt ? (
                                  <Text
                                    key={window.id}
                                    className="text-xs"
                                    style={{ color: theme["--color-foreground-muted"] }}
                                  >
                                    {window.label}:{" "}
                                    {formatLimitResetCountdown(window, selection.now)} (
                                    {new Date(window.resetsAt).toLocaleString()})
                                  </Text>
                                ) : null,
                              )}
                            </View>
                          }
                          limits={plan.account.limits}
                          now={selection.now}
                          first={index === 0}
                          dense
                        />
                      ) : null}
                    </View>
                  ))}
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const planLeft = (plan: SidebarRing["plans"][number]) =>
  plan.window ? remainingPercent(plan.window) : null;

function singleRingView(ring: SidebarRing, driverColor: string) {
  const plan = ring.plans[0]!;
  const left = planLeft(plan);
  const color = normalizeProviderAccentColor(plan.accentColor) ?? driverColor;
  const circumference = 2 * 12 * Math.PI;
  return (
    <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
      <Svg width={28} height={28} style={{ position: "absolute" }} viewBox="0 0 28 28">
        <Circle
          cx={14}
          cy={14}
          r={12}
          fill="none"
          stroke={color}
          strokeOpacity={0.2}
          strokeWidth={2}
        />
        <Circle
          cx={14}
          cy={14}
          r={12}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={`${((left ?? 0) * circumference) / 100} ${circumference}`}
          opacity={left === null || left === 0 ? 0 : 1}
          rotation={-90}
          origin="14, 14"
        />
      </Svg>
      <Text allowFontScaling={false} className="text-foreground" style={{ fontSize: 9 }}>
        {ring.remaining ?? "–"}
      </Text>
    </View>
  );
}

/** One column per plan, as tall as its percent left, with the plans' total reading bottom to top
 * on its left, like the desktop sidebar's. */
function equalizerTileView(
  ring: SidebarRing,
  driverColor: string,
  theme: ReturnType<typeof useUniwindTheme>,
) {
  const { width, height, columnTop, columnHeight, columns } = equalizerTile(ring.plans.length);
  const bottom = columnTop + columnHeight;
  const muted = theme["--color-foreground-muted"];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
      <View style={{ width: TOTAL_WIDTH, height, alignItems: "center", justifyContent: "center" }}>
        <Text
          allowFontScaling={false}
          numberOfLines={1}
          className="text-foreground"
          style={{
            width: height,
            textAlign: "center",
            fontSize: 9,
            transform: [{ rotate: "-90deg" }],
          }}
        >
          {ring.remaining ?? "–"}
        </Text>
      </View>
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <Rect
          x={0.5}
          y={0.5}
          width={width - 1}
          height={height - 1}
          rx={7}
          fill="none"
          stroke={muted}
          strokeOpacity={0.35}
        />
        {ring.plans.flatMap((plan, index) => {
          const { x, width: columnWidth } = columns[index]!;
          const left = planLeft(plan);
          const fill = left ? Math.max((left / 100) * columnHeight, 1.5) : 0;
          const color = normalizeProviderAccentColor(plan.accentColor) ?? driverColor;
          return [
            <Rect
              key={`${plan.key}:track`}
              x={x}
              y={columnTop}
              width={columnWidth}
              height={columnHeight}
              rx={1}
              fill={muted}
              fillOpacity={0.2}
            />,
            left === 0 ? (
              <Rect
                key={plan.key}
                x={x}
                y={bottom - 1.5}
                width={columnWidth}
                height={1.5}
                fill={theme["--color-danger-foreground"]}
              />
            ) : fill > 0 ? (
              <Rect
                key={plan.key}
                x={x}
                y={bottom - fill}
                width={columnWidth}
                height={fill}
                rx={1}
                fill={color}
              />
            ) : null,
          ];
        })}
      </Svg>
    </View>
  );
}
