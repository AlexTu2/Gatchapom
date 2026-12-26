import { auth } from "@repo/auth/server";
import { ChatError, readRoom } from "@repo/database/chat";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/app/lib/current-user";
import { Header } from "../../components/header";
import { RoomChat } from "./components/room-chat";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return { title: slug, description: "A room." };
}

const Room = async ({ params }: { params: Promise<{ slug: string }> }) => {
  const { slug } = await params;
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  let page: {
    owned: { count: number; id: string; imageKey: string; name: string }[];
  } & Awaited<ReturnType<typeof readRoom>>;

  try {
    // One transaction, not two. Both of these need the same identity and the
    // same instant, and `withUser` is a transaction each time it is called.
    page = await withUser(userId, async (tx) => {
      const room = await readRoom(tx, slug);

      // Only what the sender owns, because that is all the server will accept.
      const owned = await tx.userSticker.findMany({
        orderBy: { count: "desc" },
        select: {
          count: true,
          sticker: { select: { id: true, imageKey: true, name: true } },
        },
      });

      return {
        ...room,
        owned: owned.map((row) => ({
          count: row.count,
          id: row.sticker.id,
          imageKey: row.sticker.imageKey,
          name: row.sticker.name,
        })),
      };
    });
  } catch (error) {
    if (error instanceof ChatError && error.code === "ROOM_NOT_FOUND") {
      notFound();
    }
    throw error;
  }

  return (
    <>
      <Header page={page.room.name} pages={["Gatchapom", "Rooms"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <RoomChat
          initial={page.messages}
          owned={page.owned}
          roomSlug={slug}
          viewerId={userId}
        />

        <p className="text-muted-foreground text-xs">
          Everyone here sees everyone&apos;s messages — the one read policy in
          this schema that is not own-rows-only. A sticker has to be one you
          own, which a foreign key onto your collection enforces, not a check
          the server could forget.
        </p>
      </div>
    </>
  );
};

export default Room;
