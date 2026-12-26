import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { currentTheme } from "@/app/lib/current-theme";
import { requireUser } from "@/app/lib/current-user";
import { themeFor } from "@/app/lib/themes";
import { Header } from "../components/header";
import { WearPack } from "../components/wear-pack";
import { PreferencesForm } from "./components/preferences-form";

export const metadata: Metadata = {
  title: "Settings",
  description: "Timer preferences, and nothing load-bearing.",
};

const Settings = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  const { preferences, packs } = await withUser(userId, async (tx) => ({
    preferences: await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        workMinutes: true,
        shortBreakMinutes: true,
        longBreakMinutes: true,
        volume: true,
      },
    }),
    packs: await tx.pack.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, theme: true },
      where: { active: true },
    }),
  }));
  const wearing = await currentTheme();

  return (
    <>
      <Header page="Settings" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Timer</p>
          <p className="mb-6 text-muted-foreground text-sm">
            v1 kept these as JSON in an Appwrite account preference, alongside
            the balance and the collection. Here they are four columns, and the
            balance is not stored anywhere.
          </p>
          <PreferencesForm initial={preferences} />
        </div>

        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Theme</p>
          <p className="mb-4 text-muted-foreground text-sm">
            The theme follows a sticker pack: its colours, its music, its sounds
            and what the currency is called. Opening a pack switches to its
            theme; this is how to switch without opening one. Your collection
            keeps every sticker whichever you choose.
          </p>
          <ul className="flex flex-col gap-2">
            <li className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <span className="text-sm">
                No pack{" "}
                <span className="text-muted-foreground">· Plain theme</span>
              </span>
              <WearPack
                current={wearing.packId === null}
                label="Use"
                packId={null}
              />
            </li>
            {packs.map((pack) => (
              <li
                className="flex items-center justify-between gap-4 rounded-lg border p-3"
                key={pack.id}
              >
                <span className="text-sm">
                  {pack.name}{" "}
                  <span className="text-muted-foreground">
                    · {themeFor(pack.theme).label} theme
                  </span>
                </span>
                <WearPack
                  current={wearing.packId === pack.id}
                  label="Use"
                  packId={pack.id}
                />
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Profile</p>
          <p className="text-muted-foreground text-sm">
            Your name and picture come from your account — use the menu at the
            bottom of the sidebar. Changing them there updates them here the
            next time you load a page.
          </p>
        </div>
      </div>
    </>
  );
};

export default Settings;
