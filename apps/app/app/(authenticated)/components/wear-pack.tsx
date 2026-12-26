"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { wearPack } from "@/app/actions/preferences";

/**
 * Switch the app to a pack's theme without opening one. Opening a pack does
 * the same thing; this is the way back that does not cost anything.
 */
export function WearPack({
  packId,
  current,
  label,
}: {
  /** Null is the plain theme. */
  packId: string | null;
  current: boolean;
  label: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  if (current) {
    return <Badge variant="secondary">Current theme</Badge>;
  }

  return (
    <Button
      disabled={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await wearPack(packId);

            if (result.ok) {
              router.refresh();
              return;
            }

            toast.error(result.message);
          } catch {
            toast.error("That did not reach the server. Nothing changed.");
          }
        })
      }
      size="sm"
      variant="outline"
    >
      {label}
    </Button>
  );
}
