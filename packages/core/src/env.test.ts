import { describe, expect, it } from "vitest";
import { EnvError, REQUIRED_ENV, readEnv, requiredEnv } from "./env.js";

const base = {
  MODEL_PROVIDER: "anthropic",
  MODEL_API_KEY: "model-key-value",
  SONAR_TOKEN: "sonar-token-value",
  SONAR_ORG: "example-org",
  GITHUB_TOKEN: "github-token-value",
  TARGET_ORG: "example-org",
};

function envError(source: Record<string, string>): EnvError {
  try {
    readEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error;
    throw error;
  }
  throw new Error("expected an EnvError");
}

describe("readEnv", () => {
  it("reads the required variables and leaves optional groups out", () => {
    const env = readEnv(base);
    expect(env).toEqual({
      modelProvider: "anthropic",
      modelApiKey: "model-key-value",
      sonarToken: "sonar-token-value",
      sonarOrg: "example-org",
      githubToken: "github-token-value",
      targetOrg: "example-org",
    });
  });

  it("reads every optional group", () => {
    const env = readEnv({
      ...base,
      TIRION_VORTEX_TOKEN: "vt",
      TIRION_VORTEX_CLOUD: "eu",
      TIRION_VORTEX_ORGANIZATION: "org",
      TIRION_VORTEX_PROJECT: "proj",
      FI_API_KEY: "a",
      FI_SECRET_KEY: "b",
      FI_PROJECT_NAME: "c",
      SLACK_WEBHOOK_URL: "https://hooks.example.com/s",
      DISCORD_WEBHOOK_URL: "https://discord.example.com/d",
      SLACK_SIGNING_SECRET: "sig",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_USER: "u",
      SMTP_PASSWORD: "p",
      SMTP_FROM: "crew@example.com",
      SMTP_TO: "owner@example.com",
      OMEGA_TOOL_JOURNAL_DIR: "/data/journal",
    });
    expect(env.vortex).toEqual({ token: "vt", cloud: "eu", organization: "org", project: "proj" });
    expect(env.futureAgi).toEqual({ apiKey: "a", secretKey: "b", projectName: "c" });
    expect(env.smtp).toEqual({
      host: "smtp.example.com",
      port: 587,
      from: "crew@example.com",
      to: "owner@example.com",
      auth: { user: "u", password: "p" },
    });
    expect(env.slackWebhookUrl).toBe("https://hooks.example.com/s");
    expect(env.discordWebhookUrl).toBe("https://discord.example.com/d");
    expect(env.slackSigningSecret).toBe("sig");
    expect(env.omegaToolJournalDir).toBe("/data/journal");
  });

  it("treats the defaults shipped in .env.example as unconfigured groups", () => {
    const env = readEnv({ ...base, FI_PROJECT_NAME: "sunset-shift", SMTP_PORT: "587" });
    expect(env.futureAgi).toBeUndefined();
    expect(env.smtp).toBeUndefined();
  });

  it("configures a group from a key without a default and keeps the defaults", () => {
    const env = readEnv({
      ...base,
      FI_PROJECT_NAME: "sunset-shift",
      FI_API_KEY: "a",
      FI_SECRET_KEY: "b",
      SMTP_PORT: "587",
      SMTP_HOST: "smtp.example.com",
      SMTP_FROM: "crew@example.com",
      SMTP_TO: "owner@example.com",
    });
    expect(env.futureAgi).toEqual({ apiKey: "a", secretKey: "b", projectName: "sunset-shift" });
    expect(env.smtp?.port).toBe(587);
    expect(
      envError({ ...base, FI_PROJECT_NAME: "sunset-shift", FI_SECRET_KEY: "b" }).variables,
    ).toEqual(["FI_API_KEY"]);
  });

  it("names a missing variable", () => {
    const { MODEL_API_KEY: _omitted, ...rest } = base;
    const error = envError({ ...rest, GITHUB_TOKEN: "   " });
    expect(error.variables).toEqual(["MODEL_API_KEY", "GITHUB_TOKEN"]);
    expect(error.message).toContain("MODEL_API_KEY: is not set");
  });

  it("needs no MODEL_API_KEY with the claude_code provider, set or not", () => {
    const { MODEL_API_KEY: _omitted, ...rest } = base;
    const expected = {
      modelProvider: "claude_code",
      sonarToken: "sonar-token-value",
      sonarOrg: "example-org",
      githubToken: "github-token-value",
      targetOrg: "example-org",
    };
    expect(readEnv({ ...rest, MODEL_PROVIDER: "claude_code" })).toEqual(expected);
    const withKey = readEnv({ ...base, MODEL_PROVIDER: " claude_code " });
    expect(withKey).toEqual(expected);
    expect("modelApiKey" in withKey).toBe(false);
  });

  it("still names the other missing variables with the claude_code provider", () => {
    const error = envError({ MODEL_PROVIDER: "claude_code" });
    expect(error.variables).toEqual(["SONAR_TOKEN", "SONAR_ORG", "GITHUB_TOKEN", "TARGET_ORG"]);
  });

  it("lists the required variables by provider", () => {
    expect(requiredEnv({ MODEL_PROVIDER: "anthropic" })).toContain("MODEL_API_KEY");
    expect(requiredEnv({ MODEL_PROVIDER: "claude_code" })).not.toContain("MODEL_API_KEY");
    expect(requiredEnv({})).toEqual(REQUIRED_ENV);
  });

  it("names invalid variables without printing their values", () => {
    const error = envError({
      ...base,
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "secret-port-value",
      SMTP_USER: "secret-user-value",
      SLACK_WEBHOOK_URL: "http://secret-hook-value",
    });
    expect(error.variables).toEqual([
      "SMTP_PORT",
      "SMTP_FROM",
      "SMTP_TO",
      "SMTP_PASSWORD",
      "SLACK_WEBHOOK_URL",
    ]);
    for (const value of ["secret-port-value", "secret-user-value", "secret-hook-value"]) {
      expect(error.message).not.toContain(value);
    }
  });

  it("requires the whole FI group and both SMTP credentials", () => {
    expect(envError({ ...base, FI_API_KEY: "a" }).variables).toEqual([
      "FI_SECRET_KEY",
      "FI_PROJECT_NAME",
    ]);
    expect(
      envError({
        ...base,
        SMTP_PASSWORD: "p",
        SMTP_HOST: "h",
        SMTP_PORT: "70000",
        SMTP_FROM: "f",
        SMTP_TO: "t",
      }).variables,
    ).toEqual(["SMTP_PORT", "SMTP_USER"]);
    expect(envError({ ...base, SMTP_USER: "u" }).variables).toContain("SMTP_PORT");
  });

  it("reads DASHBOARD_PUBLIC_URL as its origin and leaves it out when unset", () => {
    expect(readEnv(base).dashboardPublicUrl).toBeUndefined();
    expect(
      readEnv({ ...base, DASHBOARD_PUBLIC_URL: "https://night.example.com/" }).dashboardPublicUrl,
    ).toBe("https://night.example.com");
  });

  it("rejects a DASHBOARD_PUBLIC_URL that is not a bare https origin, naming only the variable", () => {
    const secret = "secret-public-value";
    for (const value of [
      `http://${secret}.example.com`,
      `https://${secret}.example.com/path`,
      `https://${secret}.example.com?x=1`,
      `https://${secret}.example.com#frag`,
      `https://user:${secret}@${secret}.example.com`,
      "not a url",
      "https://",
    ]) {
      const error = envError({ ...base, DASHBOARD_PUBLIC_URL: value });
      expect(error.variables).toEqual(["DASHBOARD_PUBLIC_URL"]);
      expect(error.message).toContain("DASHBOARD_PUBLIC_URL");
      expect(error.message).not.toContain(secret);
    }
  });
});
