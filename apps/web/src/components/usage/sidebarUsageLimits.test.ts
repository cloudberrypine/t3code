import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  UsageLimitSourceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import {
  concentricRings,
  selectPooledSidebarRings,
  selectSidebarLimit,
} from "@t3tools/shared/sidebarUsageLimits";
import {
  sidebarLimitLabel,
  sidebarRingLabel,
  sidebarWindowName,
  selectSidebarRings,
} from "./sidebarUsageLimits";

const primary = EnvironmentId.make("primary");
const other = EnvironmentId.make("other");
const window = (
  id: string,
  kind: ServerProviderUsageWindow["kind"],
): ServerProviderUsageWindow => ({
  id,
  kind,
  label: id,
  usedPercent: 27,
});
const account = (
  driver: "codex" | "claudeAgent",
  environmentId: EnvironmentId,
  windows: ServerProviderUsageWindow[],
): LimitAccount => ({
  key: `${driver}:${environmentId}`,
  driver: ProviderDriverKind.make(driver),
  displayName: null,
  email: undefined,
  plan: undefined,
  accentColor: undefined,
  environments: [{ environmentId, label: environmentId }],
  sourceLabel: null,
  redeem: null,
  limits: { checkedAt: "2026-10-29T10:00:00Z", windows },
});

describe("sidebar limit selection", () => {
  it("prefers the primary environment's account and weekly allowance over a session", () => {
    const weekly = window("secondary", "weekly");
    const accounts = [
      account("codex", other, [window("secondary", "weekly")]),
      account("codex", primary, [window("primary", "session"), weekly]),
    ];
    expect(selectSidebarLimit(accounts, "codex", primary)).toBe(weekly);
  });
  it("uses collection order without a primary account and never shows Codex session as weekly", () => {
    const session = window("primary", "session");
    const accounts = [account("codex", other, [session])];
    expect(selectSidebarLimit(accounts, "codex", primary)).toBeUndefined();
    expect(selectSidebarLimit([], "claudeAgent", primary)).toBeUndefined();
  });
  it("uses only Claude regular weekly without a session fallback", () => {
    const session = window("five_hour", "session");
    const weekly = window("seven_day", "weekly");
    expect(
      selectSidebarLimit(
        [account("claudeAgent", primary, [session, weekly])],
        "claudeAgent",
        primary,
      ),
    ).toBe(weekly);
    expect(
      selectSidebarLimit([account("claudeAgent", primary, [session])], "claudeAgent", primary),
    ).toBeUndefined();
  });
});

const instance = (
  instanceId: string,
  driver: "codex" | "claudeAgent" | "antigravity",
  overrides: Partial<ServerProvider> & { email?: string } = {},
): ServerProvider => {
  const { email, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", ...(email ? { email } : {}) },
    checkedAt: "2026-10-29T10:00:00Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-10-29T10:00:00Z",
      windows: [
        { ...window("seven_day", "weekly"), usedPercent: email === "two@example.com" ? 90 : 27 },
      ],
    },
    ...rest,
  };
};
const primaryWith = (...providers: ServerProvider[]) =>
  new Map([[primary, { entry: { target: { label: "Primary" } }, serverConfig: { providers } }]]);
const ringSummary = (rings: ReturnType<typeof selectSidebarRings>) =>
  rings.flatMap((ring) =>
    ring.plans.map((plan) => [
      plan.title,
      plan.window?.usedPercent,
      plan.accentColor,
      plan.noDataReason,
    ]),
  );
const ringShape = (rings: ReturnType<typeof selectSidebarRings>) =>
  rings.map((ring) => [ring.key, ring.plans.length, ring.remaining]);
const signedOutCodex = instance("codex", "codex", {
  auth: { status: "unauthenticated" },
  usageLimits: undefined,
});
// A CLI Proxy on another machine that reports a Codex account no instance here signs into.
const hubReporting = (email: string) => [
  {
    id: UsageLimitSourceId.make("proxy"),
    kind: "cliproxy" as const,
    checkedAt: "2026-10-29T09:00:00Z",
    label: "Proxy",
    accounts: [
      {
        id: `${email}.json`,
        driver: ProviderDriverKind.make("codex"),
        email,
        usageLimits: account("codex", other, [
          { ...window("seven_day", "weekly"), usedPercent: 30 },
        ]).limits,
      },
    ],
  },
];

describe("sidebar rings per provider instance", () => {
  const codex = instance("codex", "codex", { email: "me@example.com" });
  const claude = instance("claudeAgent", "claudeAgent", { email: "one@example.com" });
  it("gives each account of the primary environment's instances a ring in settings order", () => {
    // The server sorts by display name; the provider settings list the default instance first.
    const second = instance("claude2", "claudeAgent", {
      displayName: "Claude 2",
      email: "two@example.com",
      accentColor: "#22aa44",
    });
    expect(
      ringSummary(
        selectSidebarRings(primaryWith(codex, second, claude), primary, [second.instanceId]),
      ),
    ).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude (one@example.com)", 27, undefined, null],
      ["Claude 2 (two@example.com)", 90, "#22aa44", null],
    ]);
    // Claude's plans share one ring showing the sum of their percent left; Antigravity is one
    // account showing its weekly model family with the most left, never a session window.
    const antigravity = instance("antigravity", "antigravity", {
      usageLimits: {
        checkedAt: "2026-10-29T10:00:00Z",
        windows: [
          { ...window("3p-weekly", "weekly"), usedPercent: 80 },
          { ...window("gemini-5h", "session"), usedPercent: 5 },
          { ...window("gemini-weekly", "weekly"), usedPercent: 30 },
        ],
        credentialFingerprint: "google",
      },
    });
    expect(
      ringShape(
        selectSidebarRings(primaryWith(codex, antigravity, second, claude), primary, [
          second.instanceId,
        ]),
      ),
    ).toEqual([
      ["codex", 1, 73],
      ["claudeAgent", 2, 83],
      ["antigravity", 1, 70],
    ]);
    // A family whose 5-hour limit is spent cannot run, so it counts as nothing left.
    const sessionSpent = (spent: readonly string[]) =>
      instance("antigravity", "antigravity", {
        usageLimits: {
          checkedAt: "2026-10-29T10:00:00Z",
          windows: [
            { ...window("3p-5h", "session"), usedPercent: spent.includes("3p-5h") ? 100 : 0 },
            { ...window("3p-weekly", "weekly"), usedPercent: 80 },
            { ...window("gemini-5h", "session"), usedPercent: 100 },
            { ...window("gemini-weekly", "weekly"), usedPercent: 48 },
            // Carbon's weekly bucket id carries a suffix its 5-hour bucket lacks.
            { ...window("gemini-carbon-5h", "session"), usedPercent: 100 },
            { ...window("gemini-carbon-wtu-weekly", "weekly"), usedPercent: 10 },
          ],
          credentialFingerprint: "google",
        },
      });
    expect(
      ringShape(selectSidebarRings(primaryWith(codex, sessionSpent([])), primary)).at(-1),
    ).toEqual(["antigravity", 1, 20]);
    expect(
      ringShape(selectSidebarRings(primaryWith(codex, sessionSpent(["3p-5h"])), primary)).at(-1),
    ).toEqual(["antigravity", 1, 0]);
    // Without a weekly family it shows no number rather than a shorter window's.
    const sessionOnly = instance("antigravity", "antigravity", {
      usageLimits: {
        checkedAt: "2026-10-29T10:00:00Z",
        windows: [{ ...window("gemini-5h", "session"), usedPercent: 5 }],
        credentialFingerprint: "google",
      },
    });
    expect(ringShape(selectSidebarRings(primaryWith(codex, sessionOnly), primary)).at(-1)).toEqual([
      "antigravity",
      1,
      null,
    ]);
    // The first plan sits inside today's 12-radius ring, the rest outside it.
    expect(concentricRings(4)).toEqual({ size: 40, radii: [9, 12, 15, 18] });
    expect(concentricRings(1)).toEqual({ size: 28, radii: [12] });
    // The shared ring belongs to the first instance and takes its colour, not the other's.
    const sameAccount = instance("claude2", "claudeAgent", {
      email: "One@example.com",
      accentColor: "#112233",
    });
    expect(
      ringSummary(selectSidebarRings(primaryWith(codex, claude, sameAccount), primary)),
    ).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude", 27, undefined, null],
    ]);
    const disabled = { ...second, enabled: false };
    expect(ringShape(selectSidebarRings(primaryWith(codex, claude, disabled), primary))).toEqual([
      ["codex", 1, 73],
      ["claudeAgent", 1, 73],
    ]);
    const signedOut = instance("claude2", "claudeAgent", {
      displayName: "Claude 2",
      auth: { status: "unauthenticated" },
      usageLimits: undefined,
    });
    expect(ringSummary(selectSidebarRings(primaryWith(codex, claude, signedOut), primary))).toEqual(
      [
        ["Codex", 27, undefined, null],
        ["Claude (one@example.com)", 27, undefined, null],
        ["Claude 2", undefined, undefined, "not signed in"],
      ],
    );
    // Codex's accounts share a ring too. A plan without data adds nothing; with none the ring
    // has no number.
    const codex2 = instance("codex2", "codex", { email: "two@example.com" });
    const signedOutCodex2 = { ...signedOutCodex, instanceId: ProviderInstanceId.make("codex3") };
    expect(
      ringShape(selectSidebarRings(primaryWith(codex, codex2, signedOutCodex2, claude), primary)),
    ).toEqual([
      ["codex", 3, 83],
      ["claudeAgent", 1, 73],
    ]);
    expect(
      ringShape(selectSidebarRings(primaryWith(signedOutCodex, signedOutCodex2), primary)),
    ).toEqual([["codex", 2, null]]);
    // Four fresh plans show 400.
    const fresh = (index: number) =>
      instance(`claude${index}`, "claudeAgent", {
        email: `fresh${index}@example.com`,
        usageLimits: {
          checkedAt: "2026-10-29T10:00:00Z",
          windows: [{ ...window("seven_day", "weekly"), usedPercent: 0 }],
        },
      });
    expect(
      ringShape(selectSidebarRings(primaryWith(fresh(0), fresh(1), fresh(2), fresh(3)), primary)),
    ).toEqual([["claudeAgent", 4, 400]]);
  });
  it("keeps one ring per driver when each has one instance or the primary is not loaded", () => {
    const presentations = primaryWith(codex, claude);
    const rings = selectSidebarRings(presentations, primary);
    expect(rings.map((ring) => [ring.driver, ring.title])).toEqual([
      ["codex", "Codex"],
      ["claudeAgent", "Claude"],
    ]);
    expect(rings[1]?.plans[0]?.window).toBe(
      selectSidebarLimit(collectLimitAccounts(presentations), "claudeAgent", primary),
    );
    // An accent set on the same account in another environment leaves the driver colour.
    const elsewhere = new Map([
      ...presentations,
      [
        other,
        {
          entry: { target: { label: "Other" } },
          serverConfig: {
            providers: [
              instance("claudeAgent", "claudeAgent", {
                email: "one@example.com",
                accentColor: "#abcdef",
              }),
            ],
          },
        },
      ],
    ]);
    expect(ringSummary(selectSidebarRings(elsewhere, primary))).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude", 27, undefined, null],
    ]);
    expect(ringSummary(selectSidebarRings(new Map(), primary))).toEqual([
      ["Codex", undefined, undefined, "not loaded yet"],
      ["Claude", undefined, undefined, "not loaded yet"],
    ]);
  });
  it("never gives a lone instance without an account another environment's or a hub's", () => {
    const presentations = new Map([
      ...(primaryWith(signedOutCodex, claude) as LimitPresentations),
      [
        other,
        {
          entry: { target: { label: "Other" } },
          serverConfig: {
            providers: [instance("codex", "codex", { email: "other@example.com" })],
            usageLimitSources: hubReporting("another@example.com"),
          },
        },
      ],
    ]);
    const rings = selectSidebarRings(presentations, primary);
    expect(ringSummary(rings)).toEqual([
      ["Codex", undefined, undefined, "not signed in"],
      ["Claude", 27, undefined, null],
    ]);
    expect(rings[0]?.plans[0]?.account).toBeUndefined();
  });
});

describe("pooled rings without a primary environment (the phone)", () => {
  const codex = instance("codex", "codex", { email: "me@example.com" });
  const claude = instance("claudeAgent", "claudeAgent", { email: "one@example.com" });
  const second = instance("claude2", "claudeAgent", {
    displayName: "Claude 2",
    email: "two@example.com",
    accentColor: "#22aa44",
  });
  const environment = (
    label: string,
    providers: ServerProvider[],
    instanceOrder: readonly string[] = [],
    phase = "connected",
    usageLimitSources: ReturnType<typeof hubReporting> = [],
  ) => ({
    entry: { target: { label } },
    connection: { phase },
    serverConfig: {
      providers,
      usageLimitSources,
      settings: { providerInstances: Object.fromEntries(instanceOrder.map((id) => [id, {}])) },
    },
  });
  const pooled = (...environments: ReturnType<typeof environment>[]) =>
    selectPooledSidebarRings(
      new Map(environments.map((entry) => [EnvironmentId.make(entry.entry.target.label), entry])),
    );
  it("gives each account of every environment's instances a ring, codex first, in settings order", () => {
    expect(ringSummary(pooled(environment("Mac", [second, claude, codex], ["claude2"])))).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude (one@example.com)", 27, undefined, null],
      ["Claude 2 (two@example.com)", 90, "#22aa44", null],
    ]);
    // The same account in another environment shares the first environment's ring, keyed by the
    // account. A ring without an account keeps its instance's key (below).
    const rings = pooled(
      environment("Mac", [codex, claude]),
      environment("Linux", [instance("claudeAgent", "claudeAgent", { email: "ONE@example.com" })]),
    );
    expect(rings.flatMap((ring) => ring.plans.map((plan) => [plan.key, plan.title]))).toEqual([
      ["codex:me@example.com", "Codex"],
      ["claudeAgent:one@example.com", "Claude"],
    ]);
    expect(
      ringShape(pooled(environment("Mac", [codex, claude, { ...second, enabled: false }]))),
    ).toEqual([
      ["codex", 1, 73],
      ["claudeAgent", 1, 73],
    ]);
    const signedOut = instance("claude2", "claudeAgent", {
      displayName: "Claude 2",
      auth: { status: "unauthenticated" },
      usageLimits: undefined,
    });
    expect(
      ringSummary(pooled(environment("Mac", [codex, claude]), environment("Linux", [signedOut]))),
    ).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude (one@example.com)", 27, undefined, null],
      ["Claude 2", undefined, undefined, "not signed in"],
    ]);
  });
  it("leaves a signed-out instance's ring empty when only a hub reports its driver", () => {
    const rings = pooled(
      environment("Mac", [signedOutCodex]),
      environment("Linux", [], [], "connected", hubReporting("another@example.com")),
    );
    expect(
      rings.flatMap((ring) =>
        ring.plans.map((plan) => [plan.key, plan.account, plan.window, plan.noDataReason]),
      ),
    ).toEqual([["Mac:codex", undefined, undefined, "not signed in"]]);
  });
  it("leaves out an environment that is not connected, cached limits and all", () => {
    const bob = instance("codex", "codex", { email: "bob@example.com" });
    for (const phase of ["reconnecting", "offline", "connecting", "error"]) {
      expect(
        pooled(environment("Mac", [codex], [], phase), environment("Linux", [bob])).flatMap(
          (ring) => ring.plans.map((plan) => [plan.key, plan.account?.email]),
        ),
      ).toEqual([["codex:bob@example.com", "bob@example.com"]]);
      // With no environment connected the phone keeps its two empty driver rings.
      expect(ringSummary(pooled(environment("Mac", [codex, claude], [], phase)))).toEqual([
        ["Codex", undefined, undefined, "not loaded yet"],
        ["Claude", undefined, undefined, "not loaded yet"],
      ]);
    }
  });
  it("keeps one ring per driver before any environment's providers load", () => {
    expect(ringSummary(selectPooledSidebarRings(new Map()))).toEqual([
      ["Codex", undefined, undefined, "not loaded yet"],
      ["Claude", undefined, undefined, "not loaded yet"],
    ]);
  });
});

const now = Date.parse("2026-10-29T09:00:00Z");
describe("sidebar limit accessible tooltip summary", () => {
  it("names only weekly allowance, usage, countdown, reset, plan and update", () => {
    const weekly = { ...window("seven_day", "weekly"), resetsAt: "2026-10-31T14:00:00Z" };
    const session = { ...window("five_hour", "session"), windowDurationMins: 300, usedPercent: 59 };
    const selected = {
      ...account("claudeAgent", primary, [weekly, session]),
      email: "one@example.com",
      plan: "Max",
    };
    const label = sidebarLimitLabel(
      {
        key: "claudeAgent",
        driver: "claudeAgent",
        title: "Claude (one@example.com)",
        account: selected,
        window: weekly,
        accentColor: undefined,
        noDataReason: null,
      },
      "24-hour",
      now,
    );
    expect(label).toContain("Claude (one@example.com): weekly limit: 73% left (27% used)");
    expect(label).toContain("resets in 2 days 5 h");
    expect(label).not.toContain("session");
    expect(label).toContain("Max; updated");
    expect(label).not.toContain("undefined");
  });
  it("names fallback windows and the reason a ring has no data", () => {
    const session = window("five_hour", "session");
    expect(sidebarWindowName(session)).toBe("5-hour session");
    const [, ring] = selectSidebarRings(
      primaryWith(
        instance("codex", "codex"),
        instance("claudeAgent", "claudeAgent", {
          email: "one@example.com",
          usageLimits: { checkedAt: "2026-10-29T10:00:00Z", windows: [session] },
        }),
      ),
      primary,
    );
    expect(ring && sidebarRingLabel(ring, "24-hour", now)).toBe(
      "Claude: no usage limit data yet (not loaded yet)",
    );
  });
  it("feeds an instance's ring from a hub report of the same account", () => {
    const presentations = new Map([
      [
        primary,
        {
          entry: { target: { label: "Primary" } },
          serverConfig: {
            providers: [
              instance("codex", "codex"),
              instance("claudeAgent", "claudeAgent", { email: "one@example.com" }),
              instance("claude2", "claudeAgent", {
                email: "two@example.com",
                usageLimits: undefined,
              }),
            ],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("hub"),
                kind: "cliproxy" as const,
                checkedAt: "2026-10-29T09:00:00Z",
                label: "Hub",
                accounts: [
                  {
                    id: "two",
                    driver: ProviderDriverKind.make("claudeAgent"),
                    email: "two@example.com",
                    usageLimits: account("claudeAgent", primary, [
                      { ...window("seven_day", "weekly"), usedPercent: 64 },
                    ]).limits,
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const rings = selectSidebarRings(presentations, primary);
    expect(ringSummary(rings)).toEqual([
      ["Codex", 27, undefined, null],
      ["Claude (one@example.com)", 27, undefined, null],
      ["Claude (two@example.com)", 64, undefined, null],
    ]);
    // A combined ring leads with the total, then each plan's own sentence.
    expect(rings[1] && sidebarRingLabel(rings[1], "24-hour", now)).toMatch(
      /^Claude: 109% left in total across all plans\. Claude \(one@example\.com\): weekly limit: 73% left/,
    );
  });
});
