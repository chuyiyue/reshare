// Release identity. APP_VERSION is this project's date release version
// (YY.MM.DD.x, no v prefix) injected at build time by
// scripts/deploy-release.mjs; local dev/preview builds show the dev
// placeholder and claim no number. UPSTREAM_VERSION is the Magic Resume
// baseline this fork is built on and matches package.json "version",
// which is never rewritten to a date string.
export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION || "dev";
export const UPSTREAM_VERSION = "2.0.15";
