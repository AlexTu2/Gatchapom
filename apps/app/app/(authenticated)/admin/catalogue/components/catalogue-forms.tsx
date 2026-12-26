"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createPack, createSticker } from "@/app/actions/catalogue";

const RARITIES = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"];

export function CatalogueForms({
  packs,
}: {
  packs: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const [pack, setPack] = useState({
    code: "",
    name: "",
    priceCoins: 40,
    cardCount: 1,
  });

  const [sticker, setSticker] = useState({
    packId: "",
    code: "",
    name: "",
    rarity: "COMMON",
    weight: 10,
    imageKey: "",
  });

  // Not `useState(packs[0]?.id)`: on a database with no packs that initialises
  // to "" and stays there, and a select with one option never fires onChange —
  // so the first pack anybody creates would show in the dropdown and submit an
  // empty id. Falling back on every render follows the list instead.
  const packId = sticker.packId || packs[0]?.id || "";

  function run(action: () => Promise<{ ok: boolean; message?: string }>) {
    start(async () => {
      const result = await action();

      if (result.ok) {
        toast.success("Written.");
        router.refresh();
        return;
      }

      toast.error(result.message ?? "Refused.");
    });
  }

  return (
    <div className="grid gap-8 md:grid-cols-2">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => createPack(pack));
        }}
      >
        <p className="font-semibold">New pack</p>

        <Label htmlFor="pack-code">Code</Label>
        <Input
          id="pack-code"
          onChange={(event) =>
            setPack((previous) => ({ ...previous, code: event.target.value }))
          }
          placeholder="starter"
          value={pack.code}
        />

        <Label htmlFor="pack-name">Name</Label>
        <Input
          id="pack-name"
          onChange={(event) =>
            setPack((previous) => ({ ...previous, name: event.target.value }))
          }
          placeholder="Starter pack"
          value={pack.name}
        />

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="pack-price">Price</Label>
            <Input
              id="pack-price"
              min={1}
              onChange={(event) =>
                setPack((previous) => ({
                  ...previous,
                  priceCoins: Number(event.target.value),
                }))
              }
              type="number"
              value={pack.priceCoins}
            />
          </div>
          <div>
            <Label htmlFor="pack-cards">Cards</Label>
            <Input
              id="pack-cards"
              max={10}
              min={1}
              onChange={(event) =>
                setPack((previous) => ({
                  ...previous,
                  cardCount: Number(event.target.value),
                }))
              }
              type="number"
              value={pack.cardCount}
            />
          </div>
        </div>

        <Button disabled={pending} type="submit">
          Create pack
        </Button>
      </form>

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => createSticker({ ...sticker, packId }));
        }}
      >
        <p className="font-semibold">New sticker</p>

        <Label htmlFor="sticker-pack">Pack</Label>
        <select
          className="h-9 rounded-md border bg-transparent px-3 text-sm"
          id="sticker-pack"
          onChange={(event) =>
            setSticker((previous) => ({
              ...previous,
              packId: event.target.value,
            }))
          }
          value={packId}
        >
          {packs.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>

        <Label htmlFor="sticker-code">Code</Label>
        <Input
          id="sticker-code"
          onChange={(event) =>
            setSticker((previous) => ({
              ...previous,
              code: event.target.value,
            }))
          }
          placeholder="starter_pebble"
          value={sticker.code}
        />

        <Label htmlFor="sticker-name">Name</Label>
        <Input
          id="sticker-name"
          onChange={(event) =>
            setSticker((previous) => ({
              ...previous,
              name: event.target.value,
            }))
          }
          placeholder="Pebble"
          value={sticker.name}
        />

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="sticker-rarity">Rarity</Label>
            <select
              className="h-9 w-full rounded-md border bg-transparent px-3 text-sm"
              id="sticker-rarity"
              onChange={(event) =>
                setSticker((previous) => ({
                  ...previous,
                  rarity: event.target.value,
                }))
              }
              value={sticker.rarity}
            >
              {RARITIES.map((rarity) => (
                <option key={rarity} value={rarity}>
                  {rarity.toLowerCase()}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="sticker-weight">Weight</Label>
            <Input
              id="sticker-weight"
              min={1}
              onChange={(event) =>
                setSticker((previous) => ({
                  ...previous,
                  weight: Number(event.target.value),
                }))
              }
              type="number"
              value={sticker.weight}
            />
          </div>
        </div>

        <Label htmlFor="sticker-image">Image key</Label>
        <Input
          id="sticker-image"
          onChange={(event) =>
            setSticker((previous) => ({
              ...previous,
              imageKey: event.target.value,
            }))
          }
          placeholder="stickers/starter_pebble.svg"
          value={sticker.imageKey}
        />

        <Button disabled={pending || packs.length === 0} type="submit">
          Create sticker
        </Button>
      </form>
    </div>
  );
}
