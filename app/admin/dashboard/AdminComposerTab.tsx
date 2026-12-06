"use client";

import { useMembership } from "src/components/membership/useMembership";

import { PostComposerForm } from "../../(app)/dashboard/PostComposerForm";

export function AdminComposerTab() {
  const membership = useMembership();
  return (
    <PostComposerForm
      dynamicsLocked={membership !== null && !membership.active}
      className="flex flex-col gap-4 border-x border-tonki-border border-t-0 px-4 py-4 sm:px-5"
    />
  );
}
