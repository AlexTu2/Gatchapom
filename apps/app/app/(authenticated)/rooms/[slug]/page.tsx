import { auth } from "@repo/auth/server";
import { ChatError, readRoom } from "@repo/database/chat";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/app/lib/current-user";
import { Header } from "../../components/header";
import { Composer } from "./components/composer";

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

  let room: Awaited<ReturnType<typeof readRoom>>;

  try {
    room = await withUser(userId, (tx) => readRoom(tx, slug));
  } catch (error) {
    if (error instanceof ChatError && error.code === "ROOM_NOT_FOUND") {
      notFound();
    }
    throw error;
  }

  // Only what the sender owns, because that is all the server will accept.
  const owned = await withUser(userId, (tx) =>
    tx.userSticker.findMany({
      orderBy: { count: "desc" },
      select: { count: true, sticker: { select: { id: true, name: true } } },
    })
  );

  return (
    <>
      <Header page={room.room.name} pages={["Gatchapom", "Rooms"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="flex flex-1 flex-col gap-3 rounded-xl bg-muted/50 p-6">
          {room.messages.length === 0 && (
            <p className="text-muted-foreground text-sm">Nothing said yet.</p>
          )}

          {room.messages.map((message) => (
            <div className="flex flex-col gap-1" key={message.id}>
              <p className="text-muted-foreground text-xs">
                {message.authorName ?? "Someone"} ·{" "}
                {message.createdAt.toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                {message.userId === userId && " · you"}
              </p>
              {message.sticker ? (
                <p className="font-medium text-sm">
                  sent{" "}
                  <span className="rounded bg-background px-2 py-1">
                    {message.sticker.name}
                  </span>{" "}
                  <span className="text-muted-foreground text-xs">
                    {message.sticker.rarity.toLowerCase()}
                  </span>
                </p>
              ) : (
                <p className="text-sm">{message.body}</p>
              )}
            </div>
          ))}
        </div>

        <div className="rounded-xl bg-muted/50 p-6">
          <Composer
            owned={owned.map((row) => ({
              id: row.sticker.id,
              name: row.sticker.name,
              count: row.count,
            }))}
            roomSlug={slug}
          />
        </div>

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
