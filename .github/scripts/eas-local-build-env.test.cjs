const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const read = (path) => readFileSync(join(__dirname, "..", path), "utf8").replace(/\r\n/g, "\n");
const action = read("actions/eas-local-build/action.yml");
const script = action.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n {8}NODE/)?.[1];
assert.ok(script, "Could not find the EAS environment preparation script");

function prepareEnvironment({ platform = "android", required = "true", dotenv = "" } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "t3-eas-env-"));
  const envFile = join(directory, "github-env");
  try {
    writeFileSync(join(directory, ".env.local"), dotenv);
    writeFileSync(envFile, "");
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: directory,
      encoding: "utf8",
      env: {
        PLATFORM: platform,
        ENVIRONMENT: "production",
        REQUIRE_GOOGLE_SERVICES: required,
        GITHUB_ENV: envFile,
      },
    });
    assert.ifError(result.error);
    return { ...result, envFile: readFileSync(envFile, "utf8") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("Android APK releases can prepare an environment without Google Services", () => {
  const workflow = read("workflows/release-android.yml");
  const required = workflow.match(/^ {10}require-google-services: "(true|false)"$/m)?.[1];
  assert.equal(required, "false");
  const result = prepareEnvironment({ required });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.envFile, "");
  assert.match(result.stdout, /::warning::.*remote push notifications/);
});

test("Android builds still require Google Services by default", () => {
  const required = action.match(
    /  require-google-services:\n[\s\S]*?    default: "(true|false)"/,
  )?.[1];
  assert.equal(required, "true");
  const result = prepareEnvironment({ required });
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /T3CODE_ANDROID_GOOGLE_SERVICES_FILE is missing from the production environment/,
  );
  assert.equal(result.envFile, "");
});

for (const required of ["true", "false"]) {
  test(`exports the configured Google Services path when required=${required}`, () => {
    const result = prepareEnvironment({
      required,
      dotenv: 'T3CODE_ANDROID_GOOGLE_SERVICES_FILE="/tmp/google services.json"\n',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.envFile, "T3CODE_ANDROID_GOOGLE_SERVICES_FILE=/tmp/google services.json\n");
    assert.equal(result.stdout, "");
  });
}

test("iOS builds do not require Android Google Services", () => {
  const result = prepareEnvironment({ platform: "ios" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.envFile, "");
  assert.equal(result.stdout, "");
});
