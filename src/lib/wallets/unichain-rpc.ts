import { createPublicClient, erc20Abi, formatEther, formatUnits, http, isAddress } from "viem";
import { UNICHAIN_NETWORKS } from "@/lib/networks";
import type {
  UnichainAccountInspection,
  UnichainEnvironment,
} from "@/types/onboarding";

function formatDecimalString(value: string, maxDecimals: number): string {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return value;
  return parsed.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
}

const inflightUnichainInspections = new Map<string, Promise<UnichainAccountInspection>>();

export async function inspectUnichainAccount(
  address: string,
  network: UnichainEnvironment,
  rpcUrlOverride?: string
): Promise<UnichainAccountInspection> {
  const net = UNICHAIN_NETWORKS[network];
  if (!isAddress(address)) {
    return {
      address,
      network,
      status: "error",
      nativeEthBalance: null,
      usdcBalance: null,
      fetchedAt: null,
      error: "Invalid EVM address format.",
    };
  }

  const rpcUrl = rpcUrlOverride ?? net.rpcOrMirrorUrl;
  const inflightKey = `${network}:${address.toLowerCase()}:${rpcUrl}`;
  const existing = inflightUnichainInspections.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<UnichainAccountInspection> => {
    try {
      const client = createPublicClient({
        transport: http(rpcUrl, {
          timeout: 5_000,
          retryCount: 0,
        }),
      });

      const [nativeWei, rawUsdc] = await Promise.all([
        client.getBalance({ address }),
        client.readContract({
          address: net.usdcAsset.identifier as `0x${string}`,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [address],
        }),
      ]);

      return {
        address,
        network,
        status: "ready",
        nativeEthBalance: formatDecimalString(formatEther(nativeWei), 4),
        usdcBalance: formatDecimalString(
          formatUnits(rawUsdc, net.usdcAsset.decimals),
          2
        ),
        nativeWei: nativeWei.toString(),
        usdcBaseUnits: rawUsdc.toString(),
        fetchedAt: new Date().toISOString(),
        error: null,
      };
    } catch (err) {
      return {
        address,
        network,
        status: "error",
        nativeEthBalance: null,
        usdcBalance: null,
        fetchedAt: null,
        error:
          err instanceof Error
            ? `Unichain RPC query unavailable: ${err.message}`
            : "Unable to fetch Unichain balances from public RPC.",
      };
    }
  })().finally(() => {
    inflightUnichainInspections.delete(inflightKey);
  });

  inflightUnichainInspections.set(inflightKey, promise);
  return promise;
}
