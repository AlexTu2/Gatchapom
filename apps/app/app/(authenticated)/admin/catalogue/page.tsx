import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isAdmin, requireUser } from "@/app/lib/current-user";
import { Header } from "../../components/header";
import { CatalogueForms } from "./components/catalogue-forms";

export const metadata: Metadata = {
  title: "Catalogue",
  description: "Admin only.",
};

/**
 * v1's flaw, restated as a rule for v2: "Every signed-in user sees 'Upload
 * Stickers' → uploads are an admin route." This is that route.
 *
 * It is admin-only three times over, deliberately: this page 404s for a member,
 * the sidebar does not link it for one, and the `pack` and `sticker` policies
 * refuse the write regardless of either. Only the third is load-bearing — the
 * other two exist so nobody is shown a button that cannot work.
 */
const AdminCatalogue = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  if (!(await isAdmin())) {
    // Not a 403: a member has no business learning this route is here.
    notFound();
  }

  const packs = await withUser(userId, (tx) =>
    tx.pack.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        _count: { select: { stickers: true } },
        active: true,
        cardCount: true,
        code: true,
        id: true,
        name: true,
        priceCoins: true,
      },
    })
  );

  return (
    <>
      <Header page="Catalogue" pages={["Gatchapom", "Admin"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Packs</p>
          <ul className="text-sm">
            {packs.map((pack) => (
              <li className="flex justify-between gap-4 py-1" key={pack.id}>
                <span>
                  {pack.name}{" "}
                  <span className="text-muted-foreground">{pack.code}</span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {pack.priceCoins} coins · {pack.cardCount} card
                  {pack.cardCount === 1 ? "" : "s"} · {pack._count.stickers}{" "}
                  sticker
                  {pack._count.stickers === 1 ? "" : "s"}
                  {pack.active ? "" : " · inactive"}
                </span>
              </li>
            ))}
            {packs.length === 0 && (
              <li className="text-muted-foreground">None yet.</li>
            )}
          </ul>
        </div>

        <div className="rounded-xl bg-muted/50 p-6">
          <CatalogueForms
            packs={packs.map((pack) => ({
              id: pack.id,
              label: `${pack.name} (${pack.code})`,
            }))}
          />
        </div>

        <p className="text-muted-foreground text-xs">
          No image bytes go anywhere from here. <code>imageKey</code> is a path
          under the app&apos;s <code>public/</code> directory, so a pack created
          here has rows and no pictures until its files are added to the
          repository under <code>packs/</code>. Until then each sticker shows as
          its name.
        </p>
      </div>
    </>
  );
};

export default AdminCatalogue;
