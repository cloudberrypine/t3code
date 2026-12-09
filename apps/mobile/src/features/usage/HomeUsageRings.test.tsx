import { isValidElement, type ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ selection: null as unknown, presentations: new Map() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [
    state.selection,
    (value: unknown) => {
      state.selection = value;
    },
  ],
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select?: (value: unknown) => unknown) =>
    select ? select(state.presentations) : state.presentations,
}));
vi.mock("react-native", () => ({
  Modal: "modal",
  Pressable: "button",
  ScrollView: "scroll",
  View: "view",
}));
vi.mock("gt-react-native", () => ({
  useGT:
    () =>
    (strings: TemplateStringsArray, ...values: ReadonlyArray<Record<string, unknown>>) =>
      strings.reduce(
        (text, part, index) =>
          text + part + (index < values.length ? String(Object.values(values[index]!)[0]) : ""),
        "",
      ),
}));
vi.mock("react-native-svg", () => ({ default: "svg", Circle: "circle", Rect: "rect" }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 50, bottom: 34 }),
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: "text" }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: null },
}));
vi.mock("./UsageLimitsSection", () => ({ AccountLimits: "account" }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeAppearance: "dark",
    themeVariables: {
      "--color-sheet": "#202020",
      "--color-foreground": "#eeeeee",
      "--color-foreground-muted": "#aaaaaa",
    },
  }),
}));
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { HomeUsageRings, useHomeUsageRingsWidth } from "./HomeUsageRings";

type Props = {
  children?: unknown;
  accessibilityLabel?: string;
  onPress?: () => void;
  visible?: boolean;
  opacity?: number;
  limits?: unknown;
  instanceLabel?: string;
  accentColor?: string;
  style?: { width?: number; fontSize?: number };
  height?: number;
  fill?: string;
};
function nodes(value: unknown): ReactElement<Props>[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement<Props>(value)) return [];
  return [value, ...nodes(value.props.children)];
}
const instance = (
  instanceId: string,
  driver: "codex" | "claudeAgent" | "antigravity",
  email: string | undefined,
  windows: { id: string; kind: "session" | "weekly"; usedPercent: number }[],
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: email ? { status: "authenticated", email } : { status: "unauthenticated" },
  checkedAt: "2026-11-24T10:00:00Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: email
    ? {
        checkedAt: "2026-11-24T10:00:00Z",
        windows: windows.map((window) => ({ ...window, label: window.id })),
      }
    : undefined,
  ...overrides,
});
const environment = (...providers: ServerProvider[]) =>
  new Map([
    [
      EnvironmentId.make("mac"),
      {
        entry: { target: { label: "Mac" } },
        connection: { phase: "connected" },
        serverConfig: { providers },
      },
    ],
  ]);
const environments = (...entries: [label: string, providers: ServerProvider[]][]) =>
  new Map(
    entries.map(([label, providers]) => [
      EnvironmentId.make(label),
      {
        entry: { target: { label } },
        connection: { phase: "connected" },
        serverConfig: { providers },
      },
    ]),
  );
const sheet = () => {
  const tree = nodes(HomeUsageRings());
  return {
    visible: tree.find((node) => node.type === "modal")?.props.visible,
    accounts: tree
      .filter((node) => node.type === "account")
      .map((node) => node.props.instanceLabel),
  };
};
const weekly = (usedPercent: number) => [{ id: "seven_day", kind: "weekly" as const, usedPercent }];
beforeEach(() => {
  state.selection = null;
  state.presentations = new Map();
});
it("opens provider details on tap and dismisses them from the backdrop", () => {
  let tree = nodes(HomeUsageRings());
  const buttons = tree.filter((node) => node.type === "button");
  expect(buttons.slice(0, 2).map((node) => node.props.accessibilityLabel)).toEqual([
    "OpenAI usage, unavailable",
    "Claude usage, unavailable",
  ]);
  expect(tree.find((node) => node.type === "modal")?.props.visible).toBe(false);
  buttons[1]!.props.onPress!();
  tree = nodes(HomeUsageRings());
  expect(tree.find((node) => node.type === "modal")?.props.visible).toBe(true);
  expect(state.selection).toMatchObject({ key: "claudeAgent" });
  tree.find((node) => node.props.accessibilityLabel === "Dismiss usage details")!.props.onPress!();
  expect(nodes(HomeUsageRings()).find((node) => node.type === "modal")?.props.visible).toBe(false);
});
it("uses the shared weekly selection and leaves a provider without data empty", () => {
  state.presentations = environment(
    instance("codex", "codex", "me@example.com", [
      { id: "five_hour", kind: "session", usedPercent: 5 },
      { id: "seven_day", kind: "weekly", usedPercent: 72 },
    ]),
    instance("claudeAgent", "claudeAgent", undefined, []),
  );
  const tree = nodes(HomeUsageRings());
  expect(
    tree.find((node) => node.props.accessibilityLabel === "OpenAI usage, 28% left"),
  ).toBeDefined();
  expect(
    tree.find((node) => node.props.accessibilityLabel === "Claude usage, unavailable"),
  ).toBeDefined();
  expect(tree.filter((node) => node.type === "circle" && node.props.opacity === 0)).toHaveLength(1);
});
it("draws Claude's accounts as one equalizer tile with their sum left and lists them all on tap", () => {
  state.presentations = environment(
    instance("codex", "codex", "me@example.com", weekly(27)),
    instance("claudeAgent", "claudeAgent", "one@example.com", weekly(27)),
    instance("claude2", "claudeAgent", "two@example.com", weekly(90), {
      displayName: "Claude 2",
      accentColor: "#22aa44",
    }),
  );
  let tree = nodes(HomeUsageRings());
  const buttons = tree.filter((node) => node.type === "button");
  expect(buttons.slice(0, 2).map((node) => node.props.accessibilityLabel)).toEqual([
    "OpenAI usage, 73% left",
    "Claude usage, 83% left in total across all plans",
  ]);
  // Each account's column fills its share of the tile's 20 pt: 73% and 10% left.
  const columns = tree.filter((node) => node.type === "rect" && node.props.fill !== "#aaaaaa");
  expect(columns.slice(1).map((node) => [node.props.height, node.props.fill])).toEqual([
    [14.6, "#d97757"],
    [2, "#22aa44"],
  ]);
  buttons[1]!.props.onPress!();
  tree = nodes(HomeUsageRings());
  expect(tree.find((node) => node.type === "modal")?.props.visible).toBe(true);
  expect(
    tree
      .filter((node) => node.type === "account")
      .map((node) => [node.props.instanceLabel, node.props.accentColor]),
  ).toEqual([
    ["one@example.com", undefined],
    ["two@example.com", "#22aa44"],
  ]);
  // The sum runs sideways beside the tile, so three digits keep the full size.
  state.presentations = environment(
    instance("codex", "codex", "me@example.com", weekly(0)),
    instance("claudeAgent", "claudeAgent", "one@example.com", weekly(0)),
    instance("claude2", "claudeAgent", "two@example.com", weekly(0)),
  );
  expect(
    nodes(HomeUsageRings())
      .filter((node) => node.type === "text")
      .slice(0, 2)
      .map((node) => [node.props.children, node.props.style?.fontSize]),
  ).toEqual([
    [100, 9],
    [200, 9],
  ]);
});
it("keeps the sheet on the tapped provider's ring and closes it for good when that ring goes", () => {
  const alice = instance("codex", "codex", "alice@example.com", weekly(20));
  const bob = instance("codex", "codex", "bob@example.com", weekly(90));
  state.presentations = environments(["Mac", [alice]], ["Linux", [bob]]);
  // Two Codex accounts on different machines share one ring with their sum.
  nodes(HomeUsageRings()).find(
    (node) => node.props.accessibilityLabel === "OpenAI usage, 90% left in total across all plans",
  )!.props.onPress!();
  expect(sheet()).toEqual({ visible: true, accounts: ["alice@example.com", "bob@example.com"] });
  // The Mac leaving keeps the sheet on Codex's ring with the accounts that remain.
  state.presentations = environments(["Linux", [bob]]);
  expect(sheet()).toEqual({ visible: true, accounts: ["bob@example.com"] });
  // Codex's ring goes: the sheet closes, and Codex's return does not reopen it.
  state.presentations = environments(["Linux", []]);
  expect(sheet().visible).toBe(false);
  state.presentations = environments(["Linux", [bob]], ["Mac", [alice]]);
  expect(sheet()).toEqual({ visible: false, accounts: [] });
});
it("tells the header the ring row's width: 40 pt slots for two rings, 30 pt for more, tiles their own", () => {
  const claude = (index: number) =>
    instance(`claude${index}`, "claudeAgent", `claude${index}@example.com`, weekly(10));
  const antigravity = instance("antigravity", "antigravity", "me@example.com", weekly(10));
  const widths = (
    [
      [1, []],
      [4, []],
      [4, [antigravity]],
      [4, [antigravity, instance("codex2", "codex", "two@example.com", weekly(10))]],
    ] as const
  ).map(([claudes, rest]) => {
    state.presentations = environment(
      instance("codex", "codex", "me@example.com", weekly(10)),
      ...Array.from({ length: claudes }, (_, index) => claude(index)),
      ...rest,
    );
    const buttons = nodes(HomeUsageRings()).filter(
      (node) => node.type === "button" && node.props.style?.width,
    );
    const drawn = buttons.reduce((sum, node) => sum + node.props.style!.width!, 0);
    return [buttons.length, drawn, useHomeUsageRingsWidth()];
  });
  // A tile takes 28 pt, 11 pt for its sideways sum and 2 pt: 41 pt whatever the ring count.
  expect(widths).toEqual([
    [2, 80, 80],
    [2, 81, 81],
    [3, 101, 101],
    [3, 112, 112],
  ]);
});
