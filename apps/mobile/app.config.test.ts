import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_EXPO_PROJECT_ID: process.env.T3CODE_EXPO_PROJECT_ID,
    T3CODE_EXPO_OWNER: process.env.T3CODE_EXPO_OWNER,
    T3CODE_EXPO_SLUG: process.env.T3CODE_EXPO_SLUG,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(
  variant: string | undefined,
  expoProjectId?: string,
  expoOwner?: string,
  expoSlug?: string,
) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  vi.stubEnv("T3CODE_EXPO_PROJECT_ID", expoProjectId);
  vi.stubEnv("T3CODE_EXPO_OWNER", expoOwner);
  vi.stubEnv("T3CODE_EXPO_SLUG", expoSlug);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("uses the fork's Expo project for EAS and updates, with an optional owner override", async () => {
  const projectId = "e063b1e0-5582-410f-b44b-e9bebf2e4619";
  const config = await loadConfig("production");
  expect(config.extra?.eas).toMatchObject({ projectId });
  expect(config.slug).toBe("oh-my-t3code");
  expect(config.updates?.url).toBe(`https://u.expo.dev/${projectId}`);
  expect(config.owner).toBeUndefined();

  const ownedConfig = await loadConfig(
    "production",
    "fork-project-id",
    "fork-owner",
    "custom-slug",
  );
  expect(ownedConfig.extra?.eas).toMatchObject({ projectId: "fork-project-id" });
  expect(ownedConfig.slug).toBe("custom-slug");
  expect(ownedConfig.updates?.url).toBe("https://u.expo.dev/fork-project-id");
  expect(ownedConfig.owner).toBe("fork-owner");
});
