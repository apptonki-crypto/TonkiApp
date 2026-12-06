import type { ReactNode } from "react";

import { redirectIfMembershipMissing } from "src/lib/membership/gate";

export default async function Layout({ children }: { children: ReactNode }) {
  await redirectIfMembershipMissing();
  return children;
}
