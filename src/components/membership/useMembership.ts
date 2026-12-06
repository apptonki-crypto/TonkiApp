"use client";

import { useEffect, useState } from "react";

import {
  fetchMembershipClient,
  type MembershipInfo,
} from "src/lib/membership/fetchMembershipClient";

/** Estado de la membresía del admin; `null` mientras carga. */
export function useMembership(): MembershipInfo | null {
  const [info, setInfo] = useState<MembershipInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchMembershipClient().then((r) => {
      if (!cancelled && r.ok) setInfo(r.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return info;
}
