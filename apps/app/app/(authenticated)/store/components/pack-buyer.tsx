"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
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

/** How long between cards appearing. v1 called this "an animated experience". */
const REVEAL_MS = 220;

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
  const router = useRouter();
  const [pending, start] = useTransition();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [revealed, setRevealed] = useState(0);

  // The cards appear one at a time. Nothing about the draw depends on this —
  // it already happened, on the server, before this component heard about it.
  useEffect(() => {
    if (!opened || revealed >= opened.drawn.length) {
      return;
    }

    const next = setTimeout(() => setRevealed((count) => count + 1), REVEAL_MS);
    return () => clearTimeout(next);
  }, [opened, revealed]);

  // `pack_price_coins_positive` makes a zero price impossible now, but this
  // divided by it before that constraint existed and produced NaN, which
  // compares false against everything — so all three buttons enabled and the
  // "you cannot afford this" line never appeared. Guarding the divisor costs
  // nothing and does not depend on a constraint added later.
  const affordable =
    priceCoins > 0 ? Math.min(10, Math.floor(balance / priceCoins)) : 0;

  function buy(count: number) {
    start(async () => {
      // The action answers a refused purchase with `ok: false`, but a dropped
      // request still rejects, and an uncaught rejection inside a transition
      // reaches the error boundary instead of the person pressing the button.
      try {
        const result = await buyPacks(packId, count);

        if (result.ok) {
          setRevealed(0);
          setOpened(result.data);
          // The action revalidates "/", not this page, so the balance above
          // the buttons would otherwise stay at its old value.
          router.refresh();
          return;
        }

        toast.error(result.message);
      } catch {
        toast.error(
          "That did not reach the server. Nothing was spent — check your balance before trying again."
        );
      }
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
            {opened.drawn.slice(0, revealed).map((card) => (
              <Badge
                className="fade-in zoom-in-95 animate-in"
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
          {revealed < opened.drawn.length && (
            <p className="text-muted-foreground text-sm">Opening…</p>
          )}
          <p className="text-muted-foreground text-xs">
            Drawn by the server with crypto.randomInt and recorded, so an
            opening can be audited after the fact. This reveal is decoration
            over a result that already exists.
          </p>
        </div>
      )}
    </div>
  );
}
