"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { sendMessage } from "@/app/actions/chat";

/**
 * The sticker picker offers only what the sender owns, because that is all the
 * server will accept. Offering the whole catalogue and failing on submit would
 * be v1's arrangement with better manners.
 */

interface OwnedSticker {
  count: number;
  id: string;
  name: string;
}

/**
 * How often an open room asks for new messages.
 *
 * This is polling, and it is the honest version of what is here: next-forge
 * ships Liveblocks and the key for it is optional, so a deployment without one
 * has no push channel at all. A refresh every few seconds is enough for two
 * browsers to see each other, and the comment is here so nobody mistakes it for
 * realtime.
 */
const REFRESH_MS = 4000;

export function Composer({
  roomSlug,
  owned,
}: {
  roomSlug: string;
  owned: OwnedSticker[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [body, setBody] = useState("");

  useEffect(() => {
    const poll = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(poll);
  }, [router]);

  function send(input: { body?: string; stickerId?: string }) {
    start(async () => {
      const result = await sendMessage(roomSlug, input);

      if (result.ok) {
        setBody("");
        router.refresh();
        return;
      }

      toast.error(result.message);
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
              variant="outline"
            >
              {sticker.name}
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
