import { DEFAULT_TLD } from "./proxy-state.js";
export type ProxyConfigExplicitness = {
  useHttps: boolean;
  customCert: boolean;
  lanMode: boolean;
  lanIp: boolean;
  tld: boolean;
  useWildcard: boolean;
  unprivileged: boolean;
};

export type ProxyConfig = {
  useHttps: boolean;
  customCertPath: string | null;
  customKeyPath: string | null;
  lanMode: boolean;
  lanIp: string | null;
  lanIpExplicit: boolean;
  tld: string;
  tlds: string[];
  tldsExplicit: boolean;
  useWildcard: boolean;
  unprivileged: boolean;
};

export function normalizeTlds(tlds: readonly string[]): string[] {
  return [...new Set(tlds.length > 0 ? tlds : [DEFAULT_TLD])];
}

export function mergeLanTlds(tlds: readonly string[]): string[] {
  const normalized = normalizeTlds(tlds);
  return normalized.includes("local") ? normalized : [...normalized, "local"];
}

export function primaryTld(tlds: readonly string[]): string {
  return tlds[0] ?? DEFAULT_TLD;
}

export function resolveProxyConfig(options: {
  persistedTls?: boolean;
  persistedLanMode: boolean;
  persistedUseWildcard?: boolean;
  explicit: ProxyConfigExplicitness;
  defaultTlds: string[];
  useHttps: boolean;
  customCertPath: string | null;
  customKeyPath: string | null;
  lanMode: boolean;
  lanIp: string | null;
  tlds: string[];
  useWildcard: boolean;
  unprivileged: boolean;
}): ProxyConfig {
  const { explicit, unprivileged } = options;
  const lanIp = explicit.lanIp ? options.lanIp : null;
  const lanMode = Boolean(lanIp) || (explicit.lanMode ? options.lanMode : options.persistedLanMode);
  const requested = normalizeTlds(explicit.tld ? options.tlds : options.defaultTlds);
  const tlds = lanMode ? (explicit.tld ? mergeLanTlds(requested) : ["local"]) : requested;
  const useHttps =
    explicit.customCert ||
    (unprivileged && !explicit.useHttps
      ? !explicit.unprivileged && !!options.persistedTls
      : options.useHttps);
  return {
    useHttps,
    customCertPath: explicit.customCert ? options.customCertPath : null,
    customKeyPath: explicit.customCert ? options.customKeyPath : null,
    unprivileged,
    lanMode,
    lanIp,
    lanIpExplicit: !!lanIp,
    tld: primaryTld(tlds),
    tlds,
    tldsExplicit: explicit.tld,
    useWildcard: explicit.useWildcard ? options.useWildcard : !!options.persistedUseWildcard,
  };
}
