"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { sendMessage } from "@/app/actions/chat";
import { assetUrl } from "@/app/lib/themes";
import { StickerArt } from "../../../components/sticker-art";

/**
 * The sticker picker offers only what the sender owns, because that is all the
 * server will accept. Offering the whole catalogue and failing on submit would
 * be v1's arrangement with better manners.
 *
 * The transcript, and the poll that keeps it current, live in the parent. This
 * reports a successful send upwards rather than refreshing the route.
 */

interface OwnedSticker {
  count: number;
  id: string;
  imageKey: string;
  name: string;
}

export function Composer({
  onSent,
  owned,
  roomSlug,
}: {
  onSent: () => void;
  owned: OwnedSticker[];
  roomSlug: string;
}) {
  const [pending, start] = useTransition();
  const [body, setBody] = useState("");

  function send(input: { body?: string; stickerId?: string }) {
    start(async () => {
      // The action answers chat rules with `ok: false`, but a dropped request
      // still rejects, and an uncaught rejection inside a transition is an
      // error boundary rather than a message.
      try {
        const result = await sendMessage(roomSlug, input);

        if (result.ok) {
          setBody("");
          onSent();
          return;
        }

        toast.error(result.message);
      } catch {
        toast.error("That did not reach the server. Try again.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          send({ body });
        }}
      >
        <Input
          disabled={pending}
          maxLength={500}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Say something"
          value={body}
        />
        <Button disabled={pending || body.trim().length === 0} type="submit">
          Send
        </Button>
      </form>

      {owned.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          You own no stickers yet, so there are none to send. Finish a session,
          then open a pack.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {owned.map((sticker) => (
            <Button
              disabled={pending}
              key={sticker.id}
              onClick={() => send({ stickerId: sticker.id })}
              size="sm"
              title={sticker.name}
              variant="outline"
            >
              {assetUrl(sticker.imageKey) ? (
                <StickerArt
                  image={assetUrl(sticker.imageKey)}
                  name={sticker.name}
                  size={24}
                />
              ) : (
                sticker.name
              )}
              {sticker.count > 1 && (
                <span className="text-muted-foreground"> ×{sticker.count}</span>
              )}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
