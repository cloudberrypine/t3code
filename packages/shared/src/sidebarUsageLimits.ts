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

const mostLeft = (windows: readonly (ServerProviderUsageWindow | undefined)[]) =>
  windows.reduce<ServerProviderUsageWindow | undefined>(
    (best, window) => (window && (!best || window.usedPercent < best.usedPercent) ? window : best),
    undefined,
  );

/** The window a plan draws. Antigravity meters its model families apart, so it shows the weekly
 * family with the most left: what can still run this week. A family whose 5-hour limit is spent
 * cannot run, so it draws that spent window instead. Otherwise never a shorter window. */
function weeklyWindow(driver: SidebarDriver, account: LimitAccount | undefined) {
  const windows = account ? selectUsageLimitWindows(driver, account.limits).windows : [];
  const weekly = windows.filter((window) => window.kind === "weekly");
  if (driver !== "antigravity") return weekly[0];
  return mostLeft(
    weekly.map(
      (window) =>
        windows.find(
          (session) =>
            session.kind === "session" &&
            session.usedPercent >= 100 &&
            antigravityQuotaFamily(session.id) === antigravityQuotaFamily(window.id),
        ) ?? window,
    ),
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

/** One circle in the ring row per driver, each of its plans drawn as a concentric ring (see
 * `concentricRings`). */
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

// Today's single ring has radius 12 and stroke 2 in a 28 box. A combined ring steps 3 per plan
// with its second plan on that radius: with four plans, one ring inside it and two outside.
const RING_RADIUS = 12;
const RING_STEP = 3;
// Plans go in the provider settings' order from the inside out; false puts the first outermost.
const FIRST_PLAN_INNERMOST = true;

/** A ring's box size and each plan's radius, by plan index. Strokes are 2 wide. */
export function concentricRings(count: number) {
  const inner = count > 1 ? RING_RADIUS - RING_STEP : RING_RADIUS;
  const radii = Array.from({ length: Math.max(count, 1) }, (_, index) => inner + RING_STEP * index);
  return {
    size: 2 * (radii.at(-1)! + 2),
    radii: FIRST_PLAN_INNERMOST ? radii : [...radii].reverse(),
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
