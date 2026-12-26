"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { readMessages, removeMessage } from "@/app/actions/chat";
import { assetUrl } from "@/app/lib/themes";
import { LocalTime } from "../../../components/local-time";
import { StickerArt } from "../../../components/sticker-art";
import { Composer } from "./composer";

/**
 * How often an open room asks for new messages.
 *
 * This is polling, and it is the honest version of what is here: next-forge
 * ships Liveblocks and the key for it is optional, so a deployment without one
 * has no push channel at all. A read every few seconds is enough for two
 * browsers to see each other, and the comment is here so nobody mistakes it
 * for realtime.
 *
 * What it polls matters as much as how often. It calls one server action that
 * reads one table; it used to call `router.refresh()`, which re-ran the route,
 * the layout, Arcjet and Clerk, and wrote to the database on every tick.
 */
const REFRESH_MS = 4000;

export interface RoomMessage {
  authorName: null | string;
  body: null | string;
  createdAt: Date | string;
  id: string;
  sticker: null | {
    id: string;
    imageKey: string;
    name: string;
    rarity: string;
  };
  userId: string;
}

interface OwnedSticker {
  count: number;
  id: string;
  imageKey: string;
  name: string;
}

export function RoomChat({
  initial,
  owned,
  roomSlug,
  viewerId,
}: {
  initial: RoomMessage[];
  owned: OwnedSticker[];
  roomSlug: string;
  viewerId: string;
}) {
  const [messages, setMessages] = useState(initial);
  const [removing, startRemoving] = useTransition();

  const reread = useCallback(async () => {
    try {
      const result = await readMessages(roomSlug);

      if (result.ok) {
        setMessages(result.data);
      }
    } catch {
      // A dropped poll is not worth a toast: the next tick covers it, and a
      // room that cannot reach the server has louder problems than this.
    }
  }, [roomSlug]);

  useEffect(() => {
    const poll = setInterval(reread, REFRESH_MS);
    return () => clearInterval(poll);
  }, [reread]);

  // `message_delete_own` is own-rows-only, so this is the policy made visible
  // rather than a privilege the UI grants. Somebody else's message reads as
  // absent rather than as forbidden, which is also what `deleteMessage` says.
  function remove(messageId: string) {
    startRemoving(async () => {
      try {
        const result = await removeMessage(roomSlug, messageId);

        if (result.ok) {
          await reread();
          return;
        }

        toast.error(result.message);
      } catch {
        toast.error("That did not reach the server. Try again.");
      }
    });
  }

  return (
    <>
      <div className="flex flex-1 flex-col gap-3 rounded-xl bg-muted/50 p-6">
        {messages.length === 0 && (
          <p className="text-muted-foreground text-sm">Nothing said yet.</p>
        )}

        {messages.map((message) => (
          <div className="flex flex-col gap-1" key={message.id}>
            <p className="flex items-center gap-1 text-muted-foreground text-xs">
              <span>
                {message.authorName ?? "Someone"} ·{" "}
                <LocalTime at={message.createdAt} />
                {message.userId === viewerId && " · you"}
              </span>
              {message.userId === viewerId && (
                <Button
                  className="h-auto px-1 py-0 text-xs"
                  disabled={removing}
                  onClick={() => remove(message.id)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  remove
                </Button>
              )}
            </p>
            {message.sticker && assetUrl(message.sticker.imageKey) && (
              <StickerArt
                image={assetUrl(message.sticker.imageKey)}
                name={message.sticker.name}
                size={72}
              />
            )}
            {message.sticker && !assetUrl(message.sticker.imageKey) && (
              <p className="font-medium text-sm">
                sent{" "}
                <span className="rounded bg-background px-2 py-1">
                  {message.sticker.name}
                </span>{" "}
                <span className="text-muted-foreground text-xs">
                  {message.sticker.rarity.toLowerCase()}
                </span>
              </p>
            )}
            {message.sticker ? null : <p className="text-sm">{message.body}</p>}
          </div>
        ))}
      </div>

      <div className="rounded-xl bg-muted/50 p-6">
        <Composer onSent={reread} owned={owned} roomSlug={roomSlug} />
      </div>
    </>
  );
}
