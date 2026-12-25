import { useEffect, useState } from "react";
import { type GatewayListing, listGatewayReferences } from "../api/unmanaged/gateway-references";

export function useGatewayReferences(): GatewayListing {
  const [listing, setListing] = useState<GatewayListing>({ state: "loading" });

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      const next = await listGatewayReferences();

      if (active) {
        setListing(next);
        timer = setTimeout(() => void refresh(), 30_000);
      }
    };

    void refresh();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  return listing;
}
