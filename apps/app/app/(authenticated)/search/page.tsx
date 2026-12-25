import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import { redirect } from "next/navigation";
import { requireUser } from "@/app/lib/current-user";
import { Header } from "../components/header";

interface SearchPageProperties {
  searchParams: Promise<{
    q: string;
  }>;
}

export const generateMetadata = async ({
  searchParams,
}: SearchPageProperties) => {
  const { q } = await searchParams;

  return {
    title: `${q} - Search results`,
    description: `Search results for ${q}`,
  };
};

const SearchPage = async ({ searchParams }: SearchPageProperties) => {
  const { q } = await searchParams;
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  if (!q) {
    redirect("/");
  }

  // The catalogue is readable by any identified user and writable only by an
  // admin, which is the policy answer to v1 showing "Upload Stickers" to
  // everyone. The read still goes through withUser: with no identity set, the
  // policy returns nothing.
  const stickers = await withUser(userId, (tx) =>
    tx.sticker.findMany({
      where: {
        active: true,
        name: { contains: q, mode: "insensitive" },
      },
      select: {
        id: true,
        name: true,
        rarity: true,
        pack: { select: { name: true } },
      },
      orderBy: { name: "asc" },
      take: 60,
    })
  );

  return (
    <>
      <Header page="Search" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        {stickers.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nothing matches “{q}”.
          </p>
        ) : (
          <div className="grid auto-rows-min gap-4 md:grid-cols-3">
            {stickers.map((sticker) => (
              <div className="rounded-xl bg-muted/50 p-4" key={sticker.id}>
                <p className="font-medium">{sticker.name}</p>
                <p className="text-muted-foreground text-xs">
                  {sticker.pack.name} · {sticker.rarity.toLowerCase()}
                </p>
              </div>
            ))}
          </div>
        )}
        <div className="min-h-[100vh] flex-1 rounded-xl bg-muted/50 md:min-h-min" />
      </div>
    </>
  );
};

export default SearchPage;
