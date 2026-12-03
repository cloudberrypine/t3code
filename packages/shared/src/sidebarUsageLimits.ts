import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  antigravityQuotaFamily,
  collectLimitAccounts,
  instanceLimitAccounts,
  remainingPercent,
  selectUsageLimitWindows,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

const SIDEBAR_DRIVER_NAMES = {
  codex: "Codex",
  claudeAgent: "Claude",
  antigravity: "Antigravity",
} as const;
const SIDEBAR_DRIVERS = ["codex", "claudeAgent", "antigravity"] as const;
type SidebarDriver = (typeof SIDEBAR_DRIVERS)[number];

/** Limits pools all accounts. The footer instead prefers the primary environment's
 * first account, then the first connected account, preserving collectLimitAccounts order.
 * Never substitute a session allowance for Codex's weekly allowance. */
function selectSidebarAccount(
  accounts: readonly LimitAccount[],
  driver: SidebarDriver,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const candidates = accounts.filter((account) => account.driver === driver);
  return (
    candidates.find((candidate) =>
      candidate.environments.some(
        (environment) => environment.environmentId === primaryEnvironmentId,
      ),
    ) ?? candidates[0]
  );
}

/** The window a plan draws: its weekly window, never a shorter one. Antigravity instead draws
 * its default Gemini family's 5-hour or weekly window with less left, since either one stops it;
 * Argon and Carbon are metered apart and stand in only when it reports neither. */
function weeklyWindow(driver: SidebarDriver, account: LimitAccount | undefined) {
  const windows = account ? selectUsageLimitWindows(driver, account.limits).windows : [];
  if (driver !== "antigravity") return windows.find((window) => window.kind === "weekly");
  const limiting = windows.filter(
    (window) => window.kind === "weekly" || window.kind === "session",
  );
  const gemini = limiting.filter((window) => antigravityQuotaFamily(window.id) === "gemini");
  return (gemini.length > 0 ? gemini : limiting).reduce<ServerProviderUsageWindow | undefined>(
    (least, window) => (!least || window.usedPercent > least.usedPercent ? window : least),
    undefined,
  );
}

export function selectSidebarLimit(
  accounts: readonly LimitAccount[],
  driver: SidebarDriver,
  primaryEnvironmentId: EnvironmentId | null,
) {
  return weeklyWindow(driver, selectSidebarAccount(accounts, driver, primaryEnvironmentId));
}

function providerNoDataReason(provider: ServerProvider | undefined) {
  if (provider?.auth.status === "unauthenticated") return "not signed in";
  const unavailable = provider?.usageLimits?.unavailable;
  return (
    unavailable?.message ??
    (unavailable?.reason === "unsupported"
      ? "usage limits are not supported for this account"
      : unavailable?.reason === "probeFailed"
        ? "could not load usage limits"
        : "not loaded yet")
  );
}

function sidebarNoDataReason(
  presentations: LimitPresentations,
  driver: SidebarDriver,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const providers = [...presentations.values()].flatMap(
    (presentation) => presentation.serverConfig?.providers ?? [],
  );
  const primary = primaryEnvironmentId
    ? presentations
        .get(primaryEnvironmentId)
        ?.serverConfig?.providers?.find((provider) => provider.driver === driver)
    : undefined;
  return providerNoDataReason(primary ?? providers.find((provider) => provider.driver === driver));
}

/** One account's part of a ring. */
export interface SidebarPlan {
  /** Unique among the plans. On the phone it is the plan's account (its instance's key without
   * one), so it stays the same when another environment takes the plan over. */
  readonly key: string;
  readonly driver: SidebarDriver;
  /** The instance's name, plus the account's email when its driver has several plans. */
  readonly title: string;
  readonly account: LimitAccount | undefined;
  readonly window: ServerProviderUsageWindow | undefined;
  /** The instance's own accent colour; the ring uses the driver's colour without one. */
  readonly accentColor: string | undefined;
  /** Why there is no weekly window; null when there is one. */
  readonly noDataReason: string | null;
}

/** One indicator in the ring row per driver: a ring for one plan, an equalizer tile (see
 * `equalizerTile`) for several. */
export interface SidebarRing {
  /** The driver. */
  readonly key: string;
  readonly driver: SidebarDriver;
  readonly title: string;
  /** In the provider settings' order. */
  readonly plans: readonly SidebarPlan[];
  /** The weekly percent left the ring shows: the sum over its plans with data, so several plans
   * can pass 100. Null when none has data. */
  readonly remaining: number | null;
}

function ringsOf(plans: readonly SidebarPlan[]): readonly SidebarRing[] {
  return SIDEBAR_DRIVERS.flatMap((driver): SidebarRing[] => {
    const own = plans.filter((plan) => plan.driver === driver);
    if (own.length === 0) return [];
    const left = own.flatMap((plan) => (plan.window ? [remainingPercent(plan.window)] : []));
    return [
      {
        key: driver,
        driver,
        title: SIDEBAR_DRIVER_NAMES[driver],
        plans: own,
        remaining: left.length > 0 ? left.reduce((sum, percent) => sum + percent, 0) : null,
      },
    ];
  });
}

const TILE_SIZE = 28;
const TILE_PAD = 4;
const COLUMN_GAP = 2;
const MIN_COLUMN_WIDTH = 2;

/** A combined ring's equalizer tile: one column per plan, in the provider settings' order, each
 * as tall as its plan's percent left. Past five plans the tile widens to keep columns 2 wide. */
export function equalizerTile(count: number) {
  const width = Math.max(
    TILE_SIZE,
    TILE_PAD * 2 + count * MIN_COLUMN_WIDTH + (count - 1) * COLUMN_GAP,
  );
  const columnWidth = (width - TILE_PAD * 2 - (count - 1) * COLUMN_GAP) / count;
  return {
    width,
    height: TILE_SIZE,
    columnTop: TILE_PAD,
    columnHeight: TILE_SIZE - TILE_PAD * 2,
    columns: Array.from({ length: count }, (_, index) => ({
      x: TILE_PAD + index * (columnWidth + COLUMN_GAP),
      width: columnWidth,
    })),
  };
}

type InstanceEntry = ReturnType<typeof instanceLimitAccounts>[number] & { readonly key: string };

/** The provider settings' order: each driver's default instance, then `instanceOrder` (the
 * settings' providerInstances keys). The server sorts its providers by display name instead. */
function inSettingsOrder(
  instances: ReturnType<typeof instanceLimitAccounts>,
  instanceOrder: readonly string[],
) {
  const rank = ({ provider }: (typeof instances)[number]) => {
    const index = instanceOrder.indexOf(provider.instanceId);
    return provider.instanceId === defaultInstanceIdForDriver(provider.driver)
      ? -1
      : index === -1
        ? instanceOrder.length
        : index;
  };
  return [...instances].sort((left, right) => rank(left) - rank(right));
}

/** Codex and Claude each get one plan from any environment, preferring the primary's account;
 * Antigravity only when some environment reports an account. */
function driverRings(
  presentations: LimitPresentations,
  primaryEnvironmentId: EnvironmentId | null,
): readonly SidebarRing[] {
  const accounts = collectLimitAccounts(presentations);
  return ringsOf(
    SIDEBAR_DRIVERS.flatMap((driver): SidebarPlan[] => {
      const account = selectSidebarAccount(accounts, driver, primaryEnvironmentId);
      if (driver === "antigravity" && !account) return [];
      const window = weeklyWindow(driver, account);
      return [
        {
          key: driver,
          driver,
          title: SIDEBAR_DRIVER_NAMES[driver],
          account,
          window,
          accentColor: undefined,
          noDataReason: window
            ? null
            : sidebarNoDataReason(presentations, driver, primaryEnvironmentId),
        },
      ];
    }),
  );
}

/** One plan per account of `instances` (already in ring order); the first instance on an
 * account owns its plan. A plan shows only its own instance's account: an instance without one
 * (signed out, or its limits not loaded) shows its own reason, never another account's quota. */
function instanceRings(instances: readonly InstanceEntry[]): readonly SidebarRing[] {
  const plans = SIDEBAR_DRIVERS.flatMap((driver) => {
    const own = instances
      .filter((entry) => entry.provider.driver === driver)
      .filter(
        (entry, index, all) =>
          all.findIndex((other) => other.accountKey === entry.accountKey) === index,
      );
    return own.map(({ key, provider, account }): SidebarPlan => {
      const window = weeklyWindow(driver, account);
      const name = provider.displayName?.trim() || SIDEBAR_DRIVER_NAMES[driver];
      const email = own.length > 1 ? account?.email : undefined;
      return {
        key,
        driver,
        title: email ? `${name} (${email})` : name,
        account,
        window,
        // The instance's own colour only: a merged account carries the first accent of any
        // instance on it, in any environment.
        accentColor: provider.accentColor,
        noDataReason: window ? null : providerNoDataReason(provider),
      };
    });
  });
  return ringsOf(plans);
}

/** One plan per account of the primary environment's enabled Codex, Claude and Antigravity
 * instances, in the provider settings' order. Until the primary environment's providers load, or
 * without one, each driver gets one plan from any environment. */
export function selectSidebarRings(
  presentations: LimitPresentations,
  primaryEnvironmentId: EnvironmentId | null,
  instanceOrder: readonly string[] = [],
): readonly SidebarRing[] {
  const loaded = primaryEnvironmentId
    ? presentations.get(primaryEnvironmentId)?.serverConfig
    : undefined;
  if (!primaryEnvironmentId || !loaded) return driverRings(presentations, primaryEnvironmentId);
  const instances = inSettingsOrder(
    instanceLimitAccounts(presentations, primaryEnvironmentId),
    instanceOrder,
  ).map((entry) => ({ ...entry, key: entry.provider.instanceId }));
  return instanceRings(instances);
}

type PooledRingPresentations = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly target: { readonly label: string } };
    readonly connection: { readonly phase: string };
    readonly serverConfig: {
      readonly providers: readonly ServerProvider[];
      readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
      readonly settings?: { readonly providerInstances: Readonly<Record<string, unknown>> };
    } | null;
  }
>;

/** The phone's rings: one plan per account of every connected environment's enabled Codex,
 * Claude and Antigravity instances, each environment in its own settings order, a shared
 * account's plan owned by the first environment with it. One not connected keeps stale limits,
 * so it is left out. Before any connected environment's providers load, each driver gets one. */
export function selectPooledSidebarRings(
  presentations: PooledRingPresentations,
): readonly SidebarRing[] {
  const connected = new Map(
    [...presentations].filter(([, { connection }]) => connection.phase === "connected"),
  );
  if (![...connected.values()].some(({ serverConfig }) => serverConfig))
    return driverRings(connected, null);
  const instances = [...connected].flatMap(([environmentId, { serverConfig }]) =>
    serverConfig
      ? inSettingsOrder(
          instanceLimitAccounts(connected, environmentId),
          Object.keys(serverConfig.settings?.providerInstances ?? {}),
        ).map((entry) => ({ ...entry, key: entry.accountKey }))
      : [],
  );
  return instanceRings(instances);
}
