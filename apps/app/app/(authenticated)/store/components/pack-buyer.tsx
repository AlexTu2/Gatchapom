"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { buyPacks } from "@/app/actions/economy";

/**
 * The browser asks for a number of packs and nothing else. It does not send a
 * price, it does not send a balance, and it does not send what was drawn —
 * which is what v1 did, rolling `Math.random()` here and telling the server
 * which sticker it had won.
 *
 * What comes back is the server's record of what it drew, read out of the
 * `pack_opening_card` rows it wrote.
 */

interface Drawn {
  key: string;
  name: string;
  rarity: string;
}

interface Opened {
  balance: number;
  drawn: Drawn[];
  spent: number;
}

const RARITY_TONE: Record<string, string> = {
  COMMON: "secondary",
  UNCOMMON: "secondary",
  RARE: "default",
  EPIC: "default",
  LEGENDARY: "destructive",
};

export function PackBuyer({
  packId,
  priceCoins,
  balance,
}: {
  packId: string;
  priceCoins: number;
  balance: number;
}) {
  const [pending, start] = useTransition();
  const [opened, setOpened] = useState<Opened | null>(null);

  const affordable = Math.min(10, Math.floor(balance / priceCoins));

  function buy(count: number) {
    start(async () => {
      const result = await buyPacks(packId, count);

      if (result.ok) {
        setOpened(result.data);
        return;
      }

      toast.error(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {[1, 5, 10].map((count) => (
          <Button
            disabled={pending || count > affordable}
            key={count}
            onClick={() => buy(count)}
            variant={count === 1 ? "default" : "outline"}
          >
            Open {count} — {priceCoins * count}
          </Button>
        ))}
      </div>

      {affordable === 0 && (
        <p className="text-muted-foreground text-sm">
          A pack costs {priceCoins} and you have {balance}. Finish a session.
        </p>
      )}

      {opened && (
        <div className="flex flex-col gap-2 rounded-lg border p-4">
          <p className="text-muted-foreground text-sm">
            Spent {opened.spent}, balance now {opened.balance}.
          </p>
          <div className="flex flex-wrap gap-2">
            {opened.drawn.map((card) => (
              <Badge
                key={card.key}
                variant={
                  (RARITY_TONE[card.rarity] ?? "secondary") as
                    | "default"
                    | "secondary"
                    | "destructive"
                }
              >
                {card.name} · {card.rarity.toLowerCase()}
              </Badge>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">
            Drawn by the server with crypto.randomInt and recorded, so an
            opening can be audited after the fact.
          </p>
        </div>
      )}
    </div>
  );
}
