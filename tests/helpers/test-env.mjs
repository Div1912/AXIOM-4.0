import path from "node:path";
import { pathToFileURL } from "node:url";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

export function loadSource(relPath) {
  return import(pathToFileURL(path.join(REPO_ROOT, relPath)).href);
}

export function installMockBrowserGlobals() {
  const memoryStorage = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => memoryStorage.get(key) ?? null,
      setItem: (key, val) => memoryStorage.set(key, String(val)),
      removeItem: (key) => memoryStorage.delete(key),
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.Event = class Event {
    constructor(type) {
      this.type = type;
    }
  };
  return memoryStorage;
}

export const DISCONNECTED_WALLETS = {
  hedera: {
    connected: false,
    status: "disconnected",
    walletId: null,
    walletName: null,
    accountId: null,
    network: null,
    sessionTopic: null,
    extensionId: null,
    verifiedOwnership: false,
    error: null,
  },
  evm: {
    connected: false,
    status: "disconnected",
    walletId: null,
    walletName: null,
    address: null,
    chainId: null,
    networkName: null,
    providerRdns: null,
    verifiedOwnership: false,
    error: null,
  },
};
