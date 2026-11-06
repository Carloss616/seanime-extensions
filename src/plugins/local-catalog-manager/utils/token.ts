import { K_OAUTH_TOKEN } from "./constants";

export const oauthToken = (): string =>
  ($storage.get<string>(K_OAUTH_TOKEN) ?? "").trim();

export const patToken = (): string =>
  ($getUserPreference("githubToken") ?? "").trim();

export const syncToken = (): string => oauthToken() || patToken();
